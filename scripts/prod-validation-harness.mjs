#!/usr/bin/env node
/**
 * prod-validation-harness.mjs
 *
 * Production-safe test infrastructure for controlled multi-device sync validation
 * against akhar-main (6b07d492000e1f198c79).
 *
 * Safety invariants:
 * - Default execution mode is strictly read-only.
 * - Mutating mode requires explicit opt-in (RUN_PROD_MUTATING_TESTS=true AND CONFIRM_PROD_TARGET=akhar-main).
 * - Deterministic test project namespace: proj_prodval_<runId>_<caseSlug>.
 * - Persistent run ledger written BEFORE any production write.
 * - Exclusive lockfile prevents concurrent validation runs.
 * - Ownership-checked cleanup uses ONLY explicitly registered row IDs + getRow() verification
 *   (never broad listRows() scans followed by deletion).
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';

export const PROD_PROJECT_ID = '6b07d492000e1f198c79';
export const PROD_DATABASE_ID = 'akhar-main';
export const PROD_TEST_NAMESPACE_PREFIX = 'proj_prodval_';
export const MAX_APPWRITE_ID_LENGTH = 36;
export const DEFAULT_LOCK_PATH = path.join(os.tmpdir(), 'akhar-prod-validation.lock');

/**
 * Resolves the harness execution mode from environment variables.
 * Default is strictly 'read-only'.
 */
export function resolveExecutionMode(env = process.env) {
  const mutatingRequested = env.RUN_PROD_MUTATING_TESTS === 'true';
  const smokeRequested = env.RUN_PROD_SMOKE_TESTS === 'true';

  if (mutatingRequested) {
    if (env.CONFIRM_PROD_TARGET !== PROD_DATABASE_ID) {
      throw new Error(
        `SAFETY ABORT: Mutating production tests require CONFIRM_PROD_TARGET=${PROD_DATABASE_ID}.`
      );
    }
    if (!env.APPWRITE_PROD_CLEANUP_API_KEY) {
      throw new Error(
        'SAFETY ABORT: Mutating production tests require APPWRITE_PROD_CLEANUP_API_KEY.'
      );
    }
    if (
      !env.APPWRITE_PROD_TEST_USER_A_EMAIL ||
      !env.APPWRITE_PROD_TEST_USER_A_PASSWORD ||
      !env.APPWRITE_PROD_TEST_USER_B_EMAIL ||
      !env.APPWRITE_PROD_TEST_USER_B_PASSWORD
    ) {
      throw new Error(
        'SAFETY ABORT: Mutating production tests require APPWRITE_PROD_TEST_USER_A_* and APPWRITE_PROD_TEST_USER_B_* credentials.'
      );
    }
    return 'mutating';
  }

  if (smokeRequested) {
    if (!env.APPWRITE_PROD_TEST_USER_A_EMAIL || !env.APPWRITE_PROD_TEST_USER_A_PASSWORD) {
      throw new Error(
        'SAFETY ABORT: Read-only smoke tests require APPWRITE_PROD_TEST_USER_A_EMAIL and APPWRITE_PROD_TEST_USER_A_PASSWORD.'
      );
    }
    return 'smoke-readonly';
  }

  return 'read-only';
}

/**
 * Generates a deterministic-format run ID: YYYYMMDDTHHMMSS_<4hex>.
 */
export function generateRunId(now = new Date(), randomHex) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    'T',
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
    pad(now.getUTCSeconds()),
  ].join('');
  const suffix = randomHex || crypto.randomBytes(2).toString('hex');
  if (!/^[a-f0-9]{4,}$/i.test(suffix)) {
    throw new Error(`Invalid runId suffix: ${suffix}`);
  }
  return `${stamp}_${suffix.toLowerCase()}`;
}

/**
 * Derives a deterministic 8-hex-char tag from any runId so generated project IDs
 * stay <= 36 characters (Appwrite $id limit) while remaining bound to runId.
 */
export function computeRunTag(runId) {
  if (typeof runId !== 'string' || !/^[a-zA-Z0-9_-]{4,64}$/.test(runId)) {
    throw new Error(`Invalid runId format: ${String(runId)}`);
  }
  return crypto.createHash('sha256').update(runId, 'utf8').digest('hex').slice(0, 8);
}

/**
 * Builds a deterministic test project ID under the proj_prodval_ namespace
 * strictly <= 36 characters: proj_prodval_<8hex>_<slug<=14>.
 */
export function buildTestProjectId(runId, caseSlug) {
  const runTag = computeRunTag(runId);
  const prefix = `${PROD_TEST_NAMESPACE_PREFIX}${runTag}_`; // 22 chars
  const maxSlugLen = MAX_APPWRITE_ID_LENGTH - prefix.length; // 14 chars
  const cleanSlug = String(caseSlug || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxSlugLen)
    .replace(/[_-]+$/g, '');
  if (!cleanSlug) {
    throw new Error('caseSlug must contain at least one alphanumeric character.');
  }
  const projectId = `${prefix}${cleanSlug}`;
  if (projectId.length > MAX_APPWRITE_ID_LENGTH) {
    throw new Error(`Generated projectId exceeds ${MAX_APPWRITE_ID_LENGTH} chars: ${projectId}`);
  }
  return projectId;
}

/**
 * Validates that a projectId belongs to the production validation namespace,
 * obeys Appwrite's 36-character UID rules, and optionally matches expectedRunId.
 */
export function assertTestProjectNamespace(projectId, expectedRunId) {
  if (typeof projectId !== 'string' || !projectId.startsWith(PROD_TEST_NAMESPACE_PREFIX)) {
    throw new Error(
      `SAFETY ABORT: Project ID "${String(projectId)}" is outside the ${PROD_TEST_NAMESPACE_PREFIX} namespace.`
    );
  }
  if (projectId.length > MAX_APPWRITE_ID_LENGTH) {
    throw new Error(
      `SAFETY ABORT: Project ID "${projectId}" exceeds Appwrite max length (${projectId.length} > ${MAX_APPWRITE_ID_LENGTH}).`
    );
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/.test(projectId)) {
    throw new Error(
      `SAFETY ABORT: Project ID "${projectId}" contains invalid Appwrite UID characters.`
    );
  }
  if (expectedRunId) {
    const runTag = computeRunTag(expectedRunId);
    const expectedPrefix = `${PROD_TEST_NAMESPACE_PREFIX}${runTag}_`;
    if (!projectId.startsWith(expectedPrefix) || projectId.length <= expectedPrefix.length) {
      throw new Error(
        `SAFETY ABORT: Project ID "${projectId}" does not match expected runId "${expectedRunId}".`
      );
    }
  }
  return true;
}

/**
 * Acquires an exclusive lockfile using atomic wx creation.
 */
export function acquireRunLock(lockPath = DEFAULT_LOCK_PATH, runId) {
  if (!runId) {
    throw new Error('runId is required to acquire lock.');
  }
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const payload = JSON.stringify({
    pid: process.pid,
    runId,
    acquiredAt: new Date().toISOString(),
  });
  try {
    fs.writeFileSync(lockPath, payload, { flag: 'wx', mode: 0o600 });
    return { lockPath, runId, pid: process.pid };
  } catch (err) {
    if (err?.code === 'EEXIST') {
      let existing = '';
      try {
        existing = fs.readFileSync(lockPath, 'utf8');
      } catch {
        existing = 'unreadable';
      }
      throw new Error(`CONCURRENT RUN REJECTED: Lockfile ${lockPath} already exists (${existing}).`);
    }
    throw err;
  }
}

/**
 * Releases the exclusive lockfile only if owned by the same runId.
 */
export function releaseRunLock(lockPath = DEFAULT_LOCK_PATH, runId) {
  if (!fs.existsSync(lockPath)) {
    return { released: false, reason: 'missing' };
  }
  const raw = fs.readFileSync(lockPath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`SAFETY ABORT: Corrupt lockfile at ${lockPath}; refusing blind unlink.`);
  }
  if (parsed.runId !== runId) {
    throw new Error(
      `SAFETY ABORT: Lockfile ${lockPath} belongs to run "${parsed.runId}", not "${runId}".`
    );
  }
  fs.unlinkSync(lockPath);
  return { released: true };
}

/**
 * Creates and persists a new local run ledger before any production writes occur.
 */
export function createRunLedger({ ledgerDir, runId, databaseId = PROD_DATABASE_ID, allowedOwnerIds = [] }) {
  if (!runId) throw new Error('runId is required');
  if (!Array.isArray(allowedOwnerIds) || allowedOwnerIds.length === 0) {
    throw new Error('allowedOwnerIds must contain at least one test user ID.');
  }
  fs.mkdirSync(ledgerDir, { recursive: true });
  const ledgerPath = path.join(ledgerDir, `prodval-ledger-${runId}.json`);
  const ledger = {
    version: 1,
    runId,
    databaseId,
    allowedOwnerIds: [...new Set(allowedOwnerIds)],
    createdAt: new Date().toISOString(),
    resources: [],
  };
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), { mode: 0o600 });
  return { ledger, ledgerPath };
}

/**
 * Loads an existing run ledger for crash recovery or post-run cleanup.
 */
export function loadRunLedger(ledgerPath) {
  if (!fs.existsSync(ledgerPath)) {
    throw new Error(`Run ledger not found: ${ledgerPath}`);
  }
  const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  if (!parsed || !parsed.runId || !Array.isArray(parsed.resources)) {
    throw new Error(`Invalid run ledger format: ${ledgerPath}`);
  }
  return parsed;
}

/**
 * Persists intended resource identity to the ledger BEFORE any production write.
 * Handles duplicate registration idempotently if metadata matches; throws on conflict.
 */
export function registerResource(ledger, ledgerPath, entry) {
  const { tableId, rowId, projectId, ownerId } = entry || {};
  if (!tableId || !rowId || !projectId || !ownerId) {
    throw new Error('Resource registration requires tableId, rowId, projectId, and ownerId.');
  }
  assertTestProjectNamespace(projectId, ledger.runId);
  if (!ledger.allowedOwnerIds.includes(ownerId)) {
    throw new Error(`SAFETY ABORT: ownerId "${ownerId}" is not in allowedOwnerIds.`);
  }

  const existing = ledger.resources.find((r) => r.tableId === tableId && r.rowId === rowId);
  if (existing) {
    if (existing.projectId !== projectId || existing.ownerId !== ownerId) {
      throw new Error(
        `CONFLICT: Duplicate registration for ${tableId}/${rowId} with mismatched projectId or ownerId.`
      );
    }
    return { ledger, duplicate: true, entry: existing };
  }

  const record = {
    tableId,
    rowId,
    projectId,
    ownerId,
    runId: ledger.runId,
    status: 'registered',
    registeredAt: new Date().toISOString(),
  };
  ledger.resources.push(record);
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), { mode: 0o600 });
  return { ledger, duplicate: false, entry: record };
}

/**
 * Validates that a mutating gatekeeper payload has explicit integer expectedBaseRevision
 * and sequential targetRevision === expectedBaseRevision + 1.
 */
export function validateSequentialRevisionPayload({ expectedBaseRevision, targetRevision }) {
  if (!Number.isInteger(expectedBaseRevision) || expectedBaseRevision < 0) {
    throw new Error(`Invalid or missing expectedBaseRevision: ${String(expectedBaseRevision)}`);
  }
  if (!Number.isInteger(targetRevision) || targetRevision < 1) {
    throw new Error(`Invalid targetRevision: ${String(targetRevision)}`);
  }
  if (targetRevision !== expectedBaseRevision + 1) {
    throw new Error(
      `Non-sequential revision: expected targetRevision ${expectedBaseRevision + 1}, got ${targetRevision}.`
    );
  }
  return true;
}

/**
 * Validates acquire_lease payloads against commit-gatekeeper's contract:
 * - Sequential expectedBaseRevision / targetRevision
 * - Cannot combine takeover:true and supersedeManifest:true
 * - takeover:true requires integer expectedEpoch >= 1
 */
export function validateLeaseRequestPayload(payload) {
  if (!payload || payload.action !== 'acquire_lease') {
    throw new Error('validateLeaseRequestPayload requires action="acquire_lease".');
  }
  validateSequentialRevisionPayload(payload);
  if (Boolean(payload.takeover) && Boolean(payload.supersedeManifest)) {
    throw new Error('Cannot combine takeover:true and supersedeManifest:true in acquire_lease.');
  }
  if (Boolean(payload.takeover)) {
    if (!Number.isInteger(payload.expectedEpoch) || payload.expectedEpoch < 1) {
      throw new Error('Cross-device takeover requires integer expectedEpoch >= 1.');
    }
  }
  return true;
}

/**
 * Builds a commit-gatekeeper-compatible snapshot envelope:
 * { projectId, revision, project, checksum } where checksum = sha256(JSON.stringify(project)).
 */
export function buildSnapshotEnvelope({ projectId, revision, project }) {
  if (!projectId || !Number.isInteger(revision) || revision < 1 || !project || typeof project !== 'object') {
    throw new Error('buildSnapshotEnvelope requires projectId, positive integer revision, and project object.');
  }
  const headChecksum = crypto.createHash('sha256').update(JSON.stringify(project), 'utf8').digest('hex');
  const envelope = {
    projectId,
    revision,
    project,
    checksum: headChecksum,
  };
  return {
    headChecksum,
    envelope,
    chunkData: JSON.stringify(envelope),
  };
}

/**
 * Redacts API keys, passwords, and explicit secret strings from log/report text.
 */
export function redactSecrets(input, extraSecrets = []) {
  let text = typeof input === 'string' ? input : JSON.stringify(input ?? '');
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  text = text.replace(/\bstandard_[a-f0-9]{16,}\b/gi, '[REDACTED]');
  text = text.replace(
    /((?:API_KEY|PASSWORD|SECRET|TOKEN)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
    '$1[REDACTED]'
  );
  return text;
}

/**
 * Ownership- and namespace-verified cleanup using ONLY explicitly registered row IDs
 * and getRow() inspection (never broad listRows() scans).
 */
export async function cleanupRegisteredResources({
  tables,
  databaseId = PROD_DATABASE_ID,
  ledger,
  ledgerPath,
  extraSecrets = [],
}) {
  if (!tables || typeof tables.getRow !== 'function' || typeof tables.deleteRow !== 'function') {
    throw new Error('Valid TablesDB client with getRow and deleteRow is required.');
  }
  if (!ledger || !Array.isArray(ledger.resources)) {
    throw new Error('Valid run ledger is required for cleanup.');
  }

  const orderWeight = { project_chunks: 0, sync_state: 1, projects: 2 };
  const ordered = [...ledger.resources].sort(
    (a, b) => (orderWeight[a.tableId] ?? 9) - (orderWeight[b.tableId] ?? 9)
  );

  const reportEntries = [];
  let deletedCount = 0;
  let already404Count = 0;
  let refusedCount = 0;
  let errorCount = 0;

  for (const entry of ordered) {
    if (entry.status === 'cleaned') {
      reportEntries.push({
        tableId: entry.tableId,
        rowId: entry.rowId,
        projectId: entry.projectId,
        outcome: 'already_cleaned',
      });
      continue;
    }

    // 1. Validate ledger registration metadata (runId, namespace, allowlisted owner)
    try {
      if (entry.runId !== ledger.runId) {
        throw new Error(`runId mismatch (${entry.runId} !== ${ledger.runId})`);
      }
      assertTestProjectNamespace(entry.projectId, ledger.runId);
      if (!ledger.allowedOwnerIds.includes(entry.ownerId)) {
        throw new Error(`ownerId ${entry.ownerId} not in allowedOwnerIds`);
      }
    } catch (metaErr) {
      refusedCount++;
      reportEntries.push({
        tableId: entry.tableId,
        rowId: entry.rowId,
        projectId: entry.projectId,
        outcome: 'refused',
        reason: redactSecrets(metaErr.message, extraSecrets),
      });
      continue;
    }

    // 2. Fetch the exact row via getRow() to verify live ownership before deletion
    let liveRow;
    try {
      liveRow = await tables.getRow({
        databaseId,
        tableId: entry.tableId,
        rowId: entry.rowId,
      });
    } catch (getErr) {
      if (getErr?.code === 404 || getErr?.status === 404) {
        already404Count++;
        entry.status = 'cleaned';
        entry.cleanedAt = new Date().toISOString();
        reportEntries.push({
          tableId: entry.tableId,
          rowId: entry.rowId,
          projectId: entry.projectId,
          outcome: 'already_404',
        });
        continue;
      }
      refusedCount++;
      reportEntries.push({
        tableId: entry.tableId,
        rowId: entry.rowId,
        projectId: entry.projectId,
        outcome: 'refused',
        reason: `getRow_failed: ${redactSecrets(getErr?.message || String(getErr), extraSecrets)}`,
      });
      continue;
    }

    // 3. Verify live row ownership & projectId match registered metadata
    const liveOwner = entry.tableId === 'sync_state' ? liveRow?.userId : liveRow?.ownerId;
    if (!liveOwner || !ledger.allowedOwnerIds.includes(liveOwner) || liveOwner !== entry.ownerId) {
      refusedCount++;
      reportEntries.push({
        tableId: entry.tableId,
        rowId: entry.rowId,
        projectId: entry.projectId,
        outcome: 'refused',
        reason: `ownership_mismatch (live=${String(liveOwner || 'missing')}, expected=${entry.ownerId})`,
      });
      continue;
    }

    const liveProjectId = entry.tableId === 'projects' ? liveRow?.$id : liveRow?.projectId;
    if (liveProjectId !== entry.projectId) {
      refusedCount++;
      reportEntries.push({
        tableId: entry.tableId,
        rowId: entry.rowId,
        projectId: entry.projectId,
        outcome: 'refused',
        reason: `project_mismatch (live=${String(liveProjectId || 'missing')}, expected=${entry.projectId})`,
      });
      continue;
    }

    // 4. Delete verified row
    try {
      await tables.deleteRow({
        databaseId,
        tableId: entry.tableId,
        rowId: entry.rowId,
      });
      deletedCount++;
      entry.status = 'cleaned';
      entry.cleanedAt = new Date().toISOString();
      reportEntries.push({
        tableId: entry.tableId,
        rowId: entry.rowId,
        projectId: entry.projectId,
        outcome: 'deleted',
      });
    } catch (delErr) {
      errorCount++;
      reportEntries.push({
        tableId: entry.tableId,
        rowId: entry.rowId,
        projectId: entry.projectId,
        outcome: 'error',
        reason: redactSecrets(delErr?.message || String(delErr), extraSecrets),
      });
    }
  }

  if (ledgerPath) {
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), { mode: 0o600 });
  }

  return {
    runId: ledger.runId,
    databaseId,
    totalRegistered: ordered.length,
    deletedCount,
    already404Count,
    refusedCount,
    errorCount,
    incomplete: refusedCount > 0 || errorCount > 0,
    generatedAt: new Date().toISOString(),
    entries: reportEntries,
  };
}
