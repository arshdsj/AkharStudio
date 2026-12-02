#!/usr/bin/env node
/**
 * appwrite-migrate-row-permissions.mjs - Phase 5.2.3A Test-Safe Row Permission Migration
 *
 * Normalizes row-level permissions on `projects` and `project_chunks` to strict owner-read-only:
 *   [Permission.read(Role.user(ownerId))]
 *
 * Safety Guarantees:
 * - Loads ONLY ~/.config/akhar/appwrite-test.env (never process.env production credentials).
 * - Enforces exact TEST project ID (6b084aac001611494b41) and database ID (akhar-test).
 * - Explicitly rejects PRODUCTION project ID (6b07d492000e1f198c79).
 * - Dry-run by default (zero writes unless --apply is passed).
 * - Never deletes rows and never touches `sync_state`.
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { pathToFileURL } from 'url';
import { Client, TablesDB, Query, Permission, Role } from 'node-appwrite';

export const TEST_PROJECT_ID = '6b084aac001611494b41';
export const PRODUCTION_PROJECT_ID = '6b07d492000e1f198c79';
export const TEST_DATABASE_ID = 'akhar-test';
export const TEST_ENDPOINT = 'https://sgp.cloud.appwrite.io/v1';
export const MIGRATION_TABLES = ['projects', 'project_chunks'];

export function assertTestTarget({ projectId, databaseId }) {
  if (!projectId || projectId === PRODUCTION_PROJECT_ID) {
    throw new Error(`SAFETY ABORT: Production project ID (${PRODUCTION_PROJECT_ID}) is strictly forbidden.`);
  }
  if (projectId !== TEST_PROJECT_ID) {
    throw new Error(`SAFETY ABORT: Expected test project ID ${TEST_PROJECT_ID}, got ${projectId}.`);
  }
  if (databaseId !== TEST_DATABASE_ID) {
    throw new Error(`SAFETY ABORT: Expected test database ID ${TEST_DATABASE_ID}, got ${databaseId}.`);
  }
}

export function isValidOwnerId(ownerId) {
  return (
    typeof ownerId === 'string' &&
    ownerId.length > 0 &&
    ownerId === ownerId.trim() &&
    !/\s/.test(ownerId)
  );
}

export function loadIsolatedTestEnv(envFilePath = path.join(os.homedir(), '.config', 'akhar', 'appwrite-test.env')) {
  if (!fs.existsSync(envFilePath)) {
    throw new Error(`Test environment file not found at ${envFilePath}`);
  }
  const raw = fs.readFileSync(envFilePath, 'utf8');
  const envMap = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    envMap[key] = val;
  }

  assertTestTarget({
    projectId: envMap.VITE_APPWRITE_PROJECT_ID,
    databaseId: envMap.AKHAR_DATABASE_ID || TEST_DATABASE_ID,
  });

  return envMap;
}

export async function migrateRowPermissions({
  tables,
  projectId,
  databaseId = TEST_DATABASE_ID,
  apply = false,
  pageSize = 100,
  log = console.log,
}) {
  assertTestTarget({ projectId, databaseId });

  const boundedPageSize = Math.max(1, Math.min(100, Number(pageSize) || 100));
  const summary = {
    apply: Boolean(apply),
    tables: {},
    totals: {
      inspected: 0,
      alreadyCorrect: 0,
      changed: 0,
      skipped: 0,
      failed: 0,
    },
    quarantined: [],
    failures: [],
  };

  for (const tableId of MIGRATION_TABLES) {
    const tableStats = {
      total: null,
      emptyConfirmed: false,
      inspected: 0,
      alreadyCorrect: 0,
      changed: 0,
      skipped: 0,
      failed: 0,
    };
    const seenIds = new Set();
    let cursor = null;

    while (true) {
      const queries = [Query.orderAsc('$id'), Query.limit(boundedPageSize)];
      if (cursor) {
        queries.push(Query.cursorAfter(cursor));
      }

      const page = await tables.listRows(databaseId, tableId, queries);
      const rows = page?.rows || page?.documents || [];
      if (cursor === null && typeof page?.total === 'number') {
        tableStats.total = page.total;
        if (page.total === 0 && rows.length === 0) {
          tableStats.emptyConfirmed = true;
        } else if (page.total > 0 && rows.length === 0) {
          throw new Error(`Pagination anomaly in ${tableId}: Appwrite reported total=${page.total} but returned 0 rows.`);
        }
      }
      if (rows.length === 0) {
        break;
      }

      for (const row of rows) {
        const rowId = row?.$id;
        if (!rowId || typeof rowId !== 'string') {
          throw new Error(`Invalid row without $id encountered in ${tableId}`);
        }
        if (seenIds.has(rowId)) {
          throw new Error(`Duplicate row ID detected during pagination in ${tableId}: ${rowId}`);
        }
        seenIds.add(rowId);

        tableStats.inspected++;
        summary.totals.inspected++;

        if (!isValidOwnerId(row.ownerId)) {
          tableStats.skipped++;
          summary.totals.skipped++;
          summary.quarantined.push({
            tableId,
            rowId,
            reason: row.ownerId === undefined || row.ownerId === null
              ? 'missing_ownerId'
              : row.ownerId === ''
                ? 'empty_ownerId'
                : 'invalid_ownerId',
          });
          continue;
        }

        const expectedPerm = Permission.read(Role.user(row.ownerId));
        const expectedPerms = [expectedPerm];
        const actualPerms = Array.isArray(row.$permissions) ? row.$permissions : [];

        if (actualPerms.length === 1 && actualPerms[0] === expectedPerm) {
          tableStats.alreadyCorrect++;
          summary.totals.alreadyCorrect++;
          continue;
        }

        if (!apply) {
          tableStats.changed++;
          summary.totals.changed++;
          continue;
        }

        try {
          await tables.updateRow(databaseId, tableId, rowId, {}, expectedPerms);
          tableStats.changed++;
          summary.totals.changed++;
        } catch (err) {
          tableStats.failed++;
          summary.totals.failed++;
          summary.failures.push({
            tableId,
            rowId,
            error: err?.message || String(err),
          });
        }
      }

      if (rows.length < boundedPageSize) {
        break;
      }
      cursor = rows[rows.length - 1].$id;
    }

    summary.tables[tableId] = tableStats;
    log(`[MIGRATION] ${tableId}: total=${tableStats.total ?? 'n/a'}, emptyConfirmed=${tableStats.emptyConfirmed}, inspected=${tableStats.inspected}, alreadyCorrect=${tableStats.alreadyCorrect}, changed=${tableStats.changed}, skipped=${tableStats.skipped}, failed=${tableStats.failed}`);
  }

  return summary;
}

export function selectMigrationApiKey(envMap, apply) {
  if (apply) {
    const applyKey = envMap?.APPWRITE_PROVISIONING_API_KEY;
    if (!applyKey || typeof applyKey !== 'string' || applyKey.trim().length === 0) {
      throw new Error('Missing APPWRITE_PROVISIONING_API_KEY in ~/.config/akhar/appwrite-test.env for --apply mode.');
    }
    return applyKey.trim();
  }
  const auditKey = envMap?.APPWRITE_ROW_AUDIT_API_KEY;
  if (!auditKey || typeof auditKey !== 'string' || auditKey.trim().length === 0) {
    throw new Error('Missing APPWRITE_ROW_AUDIT_API_KEY in ~/.config/akhar/appwrite-test.env for read-only audit (fail-closed, no fallback).');
  }
  return auditKey.trim();
}

async function main() {
  const apply = process.argv.includes('--apply');
  const envMap = loadIsolatedTestEnv();
  const endpoint = envMap.VITE_APPWRITE_ENDPOINT || TEST_ENDPOINT;
  const projectId = envMap.VITE_APPWRITE_PROJECT_ID;
  const databaseId = envMap.AKHAR_DATABASE_ID || TEST_DATABASE_ID;
  const apiKey = selectMigrationApiKey(envMap, apply);

  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
  const tables = new TablesDB(client);

  console.log(`[MIGRATION TARGET] projectId=${projectId} databaseId=${databaseId} mode=${apply ? 'APPLY' : 'DRY-RUN'}`);
  const summary = await migrateRowPermissions({ tables, projectId, databaseId, apply });
  console.log('[SUMMARY]', JSON.stringify(summary, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[MIGRATION ERROR]', err?.message || err);
    process.exit(1);
  });
}
