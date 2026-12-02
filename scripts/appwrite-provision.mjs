#!/usr/bin/env node
/**
 * appwrite-provision.mjs - Idempotent, Safety-Checked Appwrite TablesDB Audit & Provisioning Script
 *
 * Security Model:
 * - `sync_state`: NO direct client Create/Read/Update/Delete table permissions (`[]`), `rowSecurity: true`.
 *   Only the trusted server-side `commit-gatekeeper` Function may mutate commit leases/tokens.
 * - `project_chunks`: `Permission.create(Role.users())` + `rowSecurity: true` (owner-only row permissions).
 * - `projects`: `Permission.create(Role.users())` + `rowSecurity: true` (owner-only row permissions).
 * - `project_members`: `[]` + `rowSecurity: true`.
 *
 * Usage:
 *   node scripts/appwrite-provision.mjs           # Strictly read-only audit, schema diff & plan
 *   node scripts/appwrite-provision.mjs --apply   # Idempotently apply missing database/tables/columns/indexes/permissions
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { pathToFileURL } from 'url';
import { Client, TablesDB, Permission, Role } from 'node-appwrite';

export const PRODUCTION_PROJECT_ID = '6b07d492000e1f198c79';
export const TARGET_TABLES = ['projects', 'project_chunks', 'sync_state', 'project_members'];

export function parseProvisionFlags(argv = process.argv) {
  const isTestMode = argv.includes('--test') || argv.includes('--env=test');
  const applyChanges = argv.includes('--apply');
  const schemaOnly = argv.includes('--schema-only');
  const permissionsOnly = argv.includes('--permissions-only');

  if (schemaOnly && permissionsOnly) {
    throw new Error('INVALID FLAGS: Cannot combine --schema-only and --permissions-only.');
  }

  return { isTestMode, applyChanges, schemaOnly, permissionsOnly };
}

export function assertProvisionTarget({ isTestMode, projectId }) {
  if (isTestMode && (!projectId || projectId === PRODUCTION_PROJECT_ID)) {
    throw new Error('SAFETY ABORT: Test mode requires a non-production VITE_APPWRITE_PROJECT_ID.');
  }
}

function loadIsolatedTestEnv() {
  const testEnvPath = path.join(os.homedir(), '.config', 'akhar', 'appwrite-test.env');
  if (!fs.existsSync(testEnvPath)) {
    console.error(`ERROR: Test environment file not found at ${testEnvPath}`);
    process.exit(1);
  }
  const raw = fs.readFileSync(testEnvPath, 'utf8');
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

  if (!envMap.VITE_APPWRITE_PROJECT_ID || envMap.VITE_APPWRITE_PROJECT_ID === PRODUCTION_PROJECT_ID) {
    console.error('SAFETY ABORT: Test mode requires a non-production VITE_APPWRITE_PROJECT_ID in appwrite-test.env.');
    process.exit(1);
  }
  return envMap;
}

function initClientContext(flags) {
  const envSource = flags.isTestMode ? loadIsolatedTestEnv() : process.env;
  const endpoint = envSource.VITE_APPWRITE_ENDPOINT || 'https://sgp.cloud.appwrite.io/v1';
  const projectId = envSource.VITE_APPWRITE_PROJECT_ID || PRODUCTION_PROJECT_ID;
  const databaseId = envSource.AKHAR_DATABASE_ID || (flags.isTestMode ? 'akhar-test' : 'akhar-main');
  assertProvisionTarget({ isTestMode: flags.isTestMode, projectId });

  const apiKey = flags.applyChanges
    ? envSource.APPWRITE_PROVISIONING_API_KEY
    : (envSource.APPWRITE_API_KEY || envSource.APPWRITE_PROVISIONING_API_KEY);

  if (!apiKey) {
    const needed = flags.applyChanges ? 'APPWRITE_PROVISIONING_API_KEY' : 'APPWRITE_API_KEY';
    console.error(`ERROR: ${needed} is required in ${flags.isTestMode ? '~/.config/akhar/appwrite-test.env' : 'environment'} to ${flags.applyChanges ? 'provision' : 'audit'} Appwrite TablesDB.`);
    process.exit(1);
  }

  console.log(`[TARGET] Project ID: ${projectId} | Database ID: ${databaseId} | Mode: ${flags.isTestMode ? 'TEST (isolated appwrite-test.env)' : 'DEFAULT (process.env)'} | Scope: ${flags.schemaOnly ? 'SCHEMA-ONLY' : flags.permissionsOnly ? 'PERMISSIONS-ONLY' : 'FULL'}`);
  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
  return { tables: new TablesDB(client), projectId, databaseId };
}

const SCHEMA_SPEC = {
  projects: {
    name: 'Projects',
    rowSecurity: true,
    permissions: [], // Phase 5.2.3 target: server-side commit-gatekeeper only
    columns: [
      { key: 'ownerId', type: 'varchar', size: 36, required: true, default: null },
      { key: 'title', type: 'varchar', size: 255, required: true, default: null },
      { key: 'description', type: 'text', required: false, default: null },
      { key: 'contentUpdatedAt', type: 'datetime', required: false, default: null },
      { key: 'isArchived', type: 'boolean', required: true, default: null },
      { key: 'cloudRevision', type: 'integer', required: true, default: null },
      { key: 'headChecksum', type: 'varchar', size: 64, required: false, default: null },
      { key: 'totalChunks', type: 'integer', required: false, default: null },
      { key: 'fenceEpoch', type: 'integer', required: false, default: null },
    ],
    indexes: [
      { key: 'owner_lookup', type: 'key', columns: ['ownerId'] },
    ],
  },
  project_chunks: {
    name: 'Project Chunks',
    rowSecurity: true,
    permissions: [], // Phase 5.2.3 target: server-side commit-gatekeeper only
    columns: [
      { key: 'ownerId', type: 'varchar', size: 36, required: true, default: null },
      { key: 'projectId', type: 'varchar', size: 64, required: true, default: null },
      { key: 'cloudRevision', type: 'integer', required: true, default: null },
      { key: 'chunkIndex', type: 'integer', required: true, default: null },
      { key: 'totalChunks', type: 'integer', required: true, default: null },
      { key: 'chunkData', type: 'mediumtext', required: true, default: null },
      { key: 'checksum', type: 'varchar', size: 64, required: true, default: null },
      { key: 'createdAt', type: 'varchar', size: 64, required: true, default: null },
    ],
    indexes: [
      { key: 'chunk_unique_idx', type: 'unique', columns: ['projectId', 'cloudRevision', 'chunkIndex'] },
      { key: 'chunk_owner_idx', type: 'key', columns: ['ownerId'] },
    ],
  },
  sync_state: {
    name: 'Sync State',
    rowSecurity: true,
    permissions: [], // Strictly server-side Function only (no direct client C/R/U/D)
    columns: [
      { key: 'projectId', type: 'varchar', size: 36, required: true, default: null },
      { key: 'userId', type: 'varchar', size: 36, required: true, default: null },
      { key: 'deviceId', type: 'varchar', size: 64, required: true, default: null },
      { key: 'lastSyncedRevision', type: 'integer', required: true, default: null },
      { key: 'lastSyncedAt', type: 'datetime', required: false, default: null },
      { key: 'fenceEpoch', type: 'integer', required: false, default: null },
      { key: 'headChecksum', type: 'varchar', size: 64, required: false, default: null },
      { key: 'totalChunks', type: 'integer', required: false, default: null },
    ],
    indexes: [
      { key: 'user_device_lookup', type: 'key', columns: ['userId', 'deviceId'] },
      { key: 'unique_device_project', type: 'key', columns: ['projectId', 'userId', 'deviceId'] },
    ],
  },
  project_members: {
    name: 'Project Members',
    rowSecurity: true,
    permissions: [],
    columns: [
      { key: 'projectId', type: 'varchar', size: 36, required: true, default: null },
      { key: 'userId', type: 'varchar', size: 36, required: true, default: null },
      { key: 'role', type: 'varchar', size: 30, required: true, default: null },
      { key: 'status', type: 'varchar', size: 20, required: true, default: null },
      { key: 'invitedBy', type: 'varchar', size: 36, required: false, default: null },
    ],
    indexes: [
      { key: 'user_lookup', type: 'key', columns: ['userId'] },
      { key: 'project_lookup', type: 'key', columns: ['projectId'] },
      { key: 'unique_project_member', type: 'unique', columns: ['projectId', 'userId'] },
    ],
  },
};

function isCompatibleColumnType(actualCol, specCol) {
  if (specCol.type === 'varchar') {
    return actualCol.type === 'varchar' || actualCol.type === 'string';
  }
  if (specCol.type === 'mediumtext') {
    return (
      actualCol.type === 'mediumtext' ||
      actualCol.type === 'longtext' ||
      (actualCol.type === 'string' && (actualCol.format === 'mediumtext' || actualCol.format === 'longtext'))
    );
  }
  if (specCol.type === 'text') {
    return actualCol.type === 'text' || actualCol.type === 'mediumtext' || actualCol.type === 'string';
  }
  return actualCol.type === specCol.type;
}

async function auditDatabase(dbId) {
  try {
    const db = await tables.get({ databaseId: dbId });
    return { exists: true, db };
  } catch (err) {
    if (err?.code === 404) return { exists: false };
    throw err;
  }
}

async function auditTable(dbId, tableId, silent = false) {
  try {
    const table = await tables.getTable({ databaseId: dbId, tableId });
    const cols = await tables.listColumns({ databaseId: dbId, tableId });
    const idxs = await tables.listIndexes({ databaseId: dbId, tableId });
    if (!silent) {
      console.log(`\n[TABLE] ${dbId}.${tableId}`);
      console.log(`  rowSecurity: ${table.rowSecurity}`);
      console.log(`  permissions: ${JSON.stringify(table.$permissions)}`);
      console.log(
        `  columns: ${cols.columns
          .map((c) => `${c.key}:${c.type}(size=${c.size ?? 'n/a'},req=${c.required},def=${c.default ?? 'null'})`)
          .join(', ')}`
      );
      console.log(`  indexes: ${idxs.indexes.map((i) => `${i.key}:${i.type}[${i.columns.join(',')}]`).join(', ')}`);
    }
    return { exists: true, table, columns: cols.columns, indexes: idxs.indexes };
  } catch (err) {
    if (err?.code === 404) {
      if (!silent) console.log(`\n[TABLE] ${dbId}.${tableId} -> MISSING (404)`);
      return { exists: false };
    }
    throw err;
  }
}

function validateSchemaAssumptions(report) {
  const errors = [];
  for (const tableId of TARGET_TABLES) {
    const info = report[tableId];
    if (!info?.exists) continue;
    const colMap = new Map(info.columns.map((c) => [c.key, c]));
    for (const specCol of SCHEMA_SPEC[tableId].columns) {
      const actual = colMap.get(specCol.key);
      if (!actual) continue;
      if (!isCompatibleColumnType(actual, specCol)) {
        errors.push(
          `Schema mismatch in ${tableId}.${specCol.key}: expected '${specCol.type}', found '${actual.type}' (format='${actual.format || 'none'}')`
        );
      }
    }
  }
  if (errors.length > 0) {
    throw new Error(`Aborting safely due to incompatible existing schema:\n  - ${errors.join('\n  - ')}`);
  }
}

export function buildPlan(dbExists, report, options = {}) {
  const { schemaOnly = false, permissionsOnly = false, databaseId = 'akhar-test' } = options;
  if (schemaOnly && permissionsOnly) {
    throw new Error('INVALID FLAGS: Cannot combine --schema-only and --permissions-only.');
  }

  const plan = [];
  if (!dbExists && !permissionsOnly) {
    plan.push(`CREATE DATABASE ${databaseId} (name="Akhar Studio Test Database")`);
  }

  for (const tableId of TARGET_TABLES) {
    const spec = SCHEMA_SPEC[tableId];
    const info = report[tableId];

    if (!info?.exists) {
      if (permissionsOnly) {
        plan.push(`SKIP PERMISSIONS on ${databaseId}.${tableId}: table does not exist`);
        continue;
      }
      plan.push(
        `CREATE TABLE ${databaseId}.${tableId} (rowSecurity=${spec.rowSecurity}, permissions=${JSON.stringify(spec.permissions)})`
      );
      for (const c of spec.columns) {
        plan.push(
          `  ADD COLUMN ${tableId}.${c.key} (type=${c.type}${c.size ? `, size=${c.size}` : ''}, required=${c.required}, default=${c.default})`
        );
      }
      for (const idx of spec.indexes) {
        plan.push(`  ADD INDEX ${tableId}.${idx.key} (type=${idx.type}, columns=[${idx.columns.join(', ')}])`);
      }
      continue;
    }

    if (!schemaOnly) {
      const desiredPerms = JSON.stringify(spec.permissions);
      const currentPerms = JSON.stringify(info.table.$permissions || []);
      if (currentPerms !== desiredPerms || info.table.rowSecurity !== spec.rowSecurity) {
        plan.push(
          `UPDATE PERMISSIONS on ${databaseId}.${tableId}: ${currentPerms} (rowSecurity=${info.table.rowSecurity}) -> ${desiredPerms} (rowSecurity=${spec.rowSecurity})`
        );
      }
    }

    if (!permissionsOnly) {
      const existingCols = new Set(info.columns.map((c) => c.key));
      for (const c of spec.columns) {
        if (!existingCols.has(c.key)) {
          plan.push(
            `ADD COLUMN ${tableId}.${c.key} (type=${c.type}${c.size ? `, size=${c.size}` : ''}, required=${c.required}, default=${c.default})`
          );
        }
      }

      const existingIdxs = new Set(info.indexes.map((i) => i.key));
      for (const idx of spec.indexes) {
        if (!existingIdxs.has(idx.key)) {
          plan.push(`ADD INDEX ${tableId}.${idx.key} (type=${idx.type}, columns=[${idx.columns.join(', ')}])`);
        }
      }
    }
  }
  return plan;
}

async function createColumnForSpec(tables, dbId, tableId, col) {
  switch (col.type) {
    case 'varchar':
      return tables.createVarcharColumn({
        databaseId: dbId,
        tableId,
        key: col.key,
        size: col.size,
        required: col.required,
        xdefault: col.default,
      });
    case 'text':
      return tables.createTextColumn({
        databaseId: dbId,
        tableId,
        key: col.key,
        required: col.required,
        xdefault: col.default,
      });
    case 'mediumtext':
      return tables.createMediumtextColumn({
        databaseId: dbId,
        tableId,
        key: col.key,
        required: col.required,
        xdefault: col.default,
      });
    case 'integer':
      return tables.createIntegerColumn({
        databaseId: dbId,
        tableId,
        key: col.key,
        required: col.required,
        xdefault: col.default,
      });
    case 'boolean':
      return tables.createBooleanColumn({
        databaseId: dbId,
        tableId,
        key: col.key,
        required: col.required,
        xdefault: col.default,
      });
    case 'datetime':
      return tables.createDatetimeColumn({
        databaseId: dbId,
        tableId,
        key: col.key,
        required: col.required,
        xdefault: col.default,
      });
    default:
      throw new Error(`Unsupported column type '${col.type}' for ${tableId}.${col.key}`);
  }
}

async function compareWithProductionReference() {
  if (isTestMode || databaseId === 'akhar-main') return;
  console.log('\n[REFERENCE DIFF vs akhar-main (READ-ONLY)]');
  for (const tableId of TARGET_TABLES) {
    const prod = await auditTable('akhar-main', tableId, true);
    if (!prod.exists) {
      console.log(`  - akhar-main.${tableId}: MISSING in production (new in target: ${SCHEMA_SPEC[tableId].columns.map((c) => c.key).join(', ')})`);
      continue;
    }
    const prodCols = new Set(prod.columns.map((c) => c.key));
    const newCols = SCHEMA_SPEC[tableId].columns.filter((c) => !prodCols.has(c.key)).map((c) => c.key);
    const prodPerms = JSON.stringify(prod.table.$permissions || []);
    const targetPerms = JSON.stringify(SCHEMA_SPEC[tableId].permissions);
    console.log(
      `  - akhar-main.${tableId}: perms=${prodPerms} vs target=${targetPerms}; additional target columns=[${newCols.join(', ') || 'none'}]`
    );
  }
}

export async function applyProvisionPlan({
  tables,
  databaseId,
  dbExists,
  report,
  schemaOnly = false,
  permissionsOnly = false,
  log = console.log,
}) {
  if (schemaOnly && permissionsOnly) {
    throw new Error('INVALID FLAGS: Cannot combine --schema-only and --permissions-only.');
  }

  // 1. Create database if missing (never in permissionsOnly)
  if (!dbExists && !permissionsOnly) {
    log(`\nCreating database ${databaseId}...`);
    await tables.create({
      databaseId,
      name: databaseId === 'akhar-test' ? 'Akhar Studio Test Database' : `Akhar Studio (${databaseId})`,
      enabled: true,
    });
  }

  // 2. Idempotently apply requested scope
  for (const tableId of TARGET_TABLES) {
    const spec = SCHEMA_SPEC[tableId];
    let info = report[tableId];

    if (!info?.exists) {
      if (permissionsOnly) {
        continue;
      }
      log(`\nCreating table ${databaseId}.${tableId}...`);
      await tables.createTable({
        databaseId,
        tableId,
        name: spec.name,
        permissions: spec.permissions,
        rowSecurity: spec.rowSecurity,
      });
      info = { exists: true, table: { name: spec.name, $permissions: spec.permissions, rowSecurity: spec.rowSecurity }, columns: [], indexes: [] };
    } else if (!schemaOnly) {
      const desiredPerms = JSON.stringify(spec.permissions);
      const currentPerms = JSON.stringify(info.table.$permissions || []);
      if (currentPerms !== desiredPerms || info.table.rowSecurity !== spec.rowSecurity) {
        await tables.updateTable({
          databaseId,
          tableId,
          name: info.table.name,
          permissions: spec.permissions,
          rowSecurity: spec.rowSecurity,
        });
      }
    }

    if (!permissionsOnly) {
      const existingCols = new Set(info.columns.map((c) => c.key));
      for (const col of spec.columns) {
        if (!existingCols.has(col.key)) {
          await createColumnForSpec(tables, databaseId, tableId, col);
        }
      }

      const existingIdxs = new Set(info.indexes.map((i) => i.key));
      for (const idx of spec.indexes) {
        if (!existingIdxs.has(idx.key)) {
          await tables.createIndex({
            databaseId,
            tableId,
            key: idx.key,
            type: idx.type,
            columns: idx.columns,
          });
        }
      }
    }
  }
}

async function provision() {
  const flags = parseProvisionFlags(process.argv);
  const { tables, databaseId } = initClientContext(flags);

  const auditDatabaseLocal = async (dbId) => {
    try {
      const db = await tables.get({ databaseId: dbId });
      return { exists: true, db };
    } catch (err) {
      if (err?.code === 404) return { exists: false };
      throw err;
    }
  };
  const auditTableLocal = async (dbId, tableId, silent = false) => {
    try {
      const table = await tables.getTable({ databaseId: dbId, tableId });
      const cols = await tables.listColumns({ databaseId: dbId, tableId });
      const idxs = await tables.listIndexes({ databaseId: dbId, tableId });
      if (!silent) {
        console.log(`\n[TABLE] ${dbId}.${tableId}`);
        console.log(`  rowSecurity: ${table.rowSecurity}`);
        console.log(`  permissions: ${JSON.stringify(table.$permissions)}`);
        console.log(
          `  columns: ${cols.columns
            .map((c) => `${c.key}:${c.type}(size=${c.size ?? 'n/a'},req=${c.required},def=${c.default ?? 'null'})`)
            .join(', ')}`
        );
        console.log(`  indexes: ${idxs.indexes.map((i) => `${i.key}:${i.type}[${i.columns.join(',')}]`).join(', ')}`);
      }
      return { exists: true, table, columns: cols.columns, indexes: idxs.indexes };
    } catch (err) {
      if (err?.code === 404) {
        if (!silent) console.log(`\n[TABLE] ${dbId}.${tableId} -> MISSING (404)`);
        return { exists: false };
      }
      throw err;
    }
  };

  const dbCheck = await auditDatabaseLocal(databaseId);
  console.log(`[DATABASE] ${databaseId}: ${dbCheck.exists ? `EXISTS (name="${dbCheck.db.name}")` : 'MISSING (404)'}`);

  const report = {};
  for (const t of TARGET_TABLES) {
    report[t] = dbCheck.exists ? await auditTableLocal(databaseId, t) : { exists: false };
  }

  validateSchemaAssumptions(report);
  if (!flags.isTestMode && databaseId !== 'akhar-main') {
    console.log('\n[REFERENCE DIFF vs akhar-main (READ-ONLY)]');
    for (const tableId of TARGET_TABLES) {
      const prod = await auditTableLocal('akhar-main', tableId, true);
      if (!prod.exists) {
        console.log(`  - akhar-main.${tableId}: MISSING in production`);
        continue;
      }
      const prodCols = new Set(prod.columns.map((c) => c.key));
      const newCols = SCHEMA_SPEC[tableId].columns.filter((c) => !prodCols.has(c.key)).map((c) => c.key);
      console.log(
        `  - akhar-main.${tableId}: perms=${JSON.stringify(prod.table.$permissions || [])} vs target=${JSON.stringify(SCHEMA_SPEC[tableId].permissions)}; additional target columns=[${newCols.join(', ') || 'none'}]`
      );
    }
  }

  const plan = buildPlan(dbCheck.exists, report, {
    schemaOnly: flags.schemaOnly,
    permissionsOnly: flags.permissionsOnly,
    databaseId,
  });
  console.log('\n[PLANNED CHANGES]');
  if (plan.length === 0) {
    console.log('  None — live schema and permissions already match target configuration.');
  } else {
    for (const item of plan) {
      console.log(`  ${item}`);
    }
  }

  if (!flags.applyChanges) {
    console.log('\nRead-only audit complete. No changes were applied. Re-run with --apply to execute planned changes.');
    return;
  }

  if (plan.length === 0) {
    return;
  }

  await applyProvisionPlan({
    tables,
    databaseId,
    dbExists: dbCheck.exists,
    report,
    schemaOnly: flags.schemaOnly,
    permissionsOnly: flags.permissionsOnly,
  });

  // 3. Post-provisioning verification
  console.log('\n[POST-PROVISIONING VERIFICATION]');
  for (const t of TARGET_TABLES) {
    await auditTableLocal(databaseId, t);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  provision().catch((err) => {
    console.error('Provisioning failed:', err?.message || err);
    process.exit(1);
  });
}
