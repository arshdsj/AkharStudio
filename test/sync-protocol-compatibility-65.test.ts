/**
 * sync-protocol-compatibility-65.test.ts - Phase 6.5 Sync Protocol Version Enforcement & Compatibility Tests
 *
 * Covers:
 *  - Server-side enforcement across all mutating actions (acquire_lease, upload_chunks, publish, delete_project)
 *  - Unsupported newer, older, missing, malformed, and invalid-type versions
 *  - Zero remote mutations on protocol rejection + existing ownership/fencing/tombstone checks preserved
 *  - Client-side SYNC_PROTOCOL_VERSION transmission, protocol_incompatible classification, no futile retries,
 *    preserved local queue, no auth failure/logout, and recovery on compatible server response
 *  - Simulated 5-row Compatibility Matrix
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (str: string) => Buffer.from(`MOCK_ENC:${str}`, 'utf8'),
    decryptString: (buf: Buffer) => {
      const text = buf.toString('utf8');
      if (!text.startsWith('MOCK_ENC:')) throw new Error('Corrupted');
      return text.replace('MOCK_ENC:', '');
    },
  },
  app: { getPath: () => os.tmpdir() },
}));

import {
  handleCommitGatekeeper,
  CURRENT_SYNC_PROTOCOL_VERSION,
  MIN_SUPPORTED_SYNC_PROTOCOL_VERSION,
  MAX_SUPPORTED_SYNC_PROTOCOL_VERSION,
} from '../appwrite/functions/commit-gatekeeper/src/main.js';
import { classifySyncError } from '../src/main/cloud/syncErrorClassifier';
import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import { AppwriteSyncManager, SYNC_PROTOCOL_VERSION } from '../src/main/cloud/AppwriteSyncManager';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { createProjectSnapshot, chunkSnapshot, DEFAULT_CHUNK_SIZE } from '../src/main/cloud/ProjectSnapshotManager';

function makeTables() {
  const store: Record<string, Map<string, any>> = {
    projects: new Map(),
    sync_state: new Map(),
    project_chunks: new Map(),
  };
  const transactions = new Map<string, { ops: any[]; committed: boolean }>();
  let txCounter = 0;

  return {
    store,
    async getRow(_db: string, tableId: string, rowId: string) {
      const row = store[tableId]?.get(rowId);
      if (!row) {
        const err: any = new Error(`Row ${rowId} not found`);
        err.code = 404;
        throw err;
      }
      return { ...row };
    },
    async createRow(_db: string, tableId: string, rowId: string, data: any, permissions?: string[]) {
      if (store[tableId]?.has(rowId)) {
        const err: any = new Error(`Row ${rowId} already exists`);
        err.code = 409;
        throw err;
      }
      const row = { $id: rowId, $permissions: permissions || [], ...data };
      store[tableId].set(rowId, row);
      return { ...row };
    },
    async updateRow(_db: string, tableId: string, rowId: string, data: any, permissions?: string[]) {
      const existing = store[tableId]?.get(rowId);
      if (!existing) {
        const err: any = new Error(`Row ${rowId} not found`);
        err.code = 404;
        throw err;
      }
      const updated = { ...existing, ...data, $permissions: permissions || existing.$permissions };
      store[tableId].set(rowId, updated);
      return { ...updated };
    },
    async listRows(_db: string, tableId: string, queries: any[] = []) {
      let rows = Array.from(store[tableId]?.values() || []);
      let limitVal = 100;
      for (const q of queries) {
        if (typeof q !== 'string') continue;
        try {
          const parsed = JSON.parse(q);
          if (parsed.method === 'equal' && parsed.attribute && Array.isArray(parsed.values)) {
            rows = rows.filter((r) => parsed.values.includes(r[parsed.attribute]));
          } else if (parsed.method === 'limit' && Array.isArray(parsed.values)) {
            limitVal = Number(parsed.values[0]) || 100;
          }
        } catch {
          // ignore
        }
      }
      return { rows: rows.slice(0, limitVal).map((r) => ({ ...r })) };
    },
    async createTransaction() {
      const id = `tx_${++txCounter}`;
      transactions.set(id, { ops: [], committed: false });
      return { $id: id };
    },
    async createOperations({ transactionId, operations }: any) {
      const tx = transactions.get(transactionId);
      if (!tx) throw new Error('tx not found');
      tx.ops.push(...operations);
    },
    async updateTransaction({ transactionId, commit, rollback }: any) {
      const tx = transactions.get(transactionId);
      if (!tx) throw new Error('tx not found');
      if (rollback) {
        transactions.delete(transactionId);
        return { status: 'rolled_back' };
      }
      if (commit) {
        for (const op of tx.ops) {
          const tbl = store[op.tableId];
          if (op.action === 'create') {
            if (tbl.has(op.rowId)) {
              const err: any = new Error(`Row ${op.rowId} already exists`);
              err.code = 409;
              throw err;
            }
            tbl.set(op.rowId, { $id: op.rowId, $permissions: op.permissions || [], ...op.data });
          } else if (op.action === 'update') {
            if (!tbl.has(op.rowId)) {
              const err: any = new Error(`Row ${op.rowId} not found`);
              err.code = 404;
              throw err;
            }
            const cur = tbl.get(op.rowId);
            tbl.set(op.rowId, { ...cur, ...op.data, $permissions: op.permissions || cur.$permissions });
          } else if (op.action === 'upsert') {
            const cur = tbl.get(op.rowId) || {};
            tbl.set(op.rowId, { ...cur, $id: op.rowId, $permissions: op.permissions || [], ...op.data });
          } else if (op.action === 'delete') {
            if (!tbl.has(op.rowId)) {
              const err: any = new Error(`Row ${op.rowId} not found`);
              err.code = 404;
              throw err;
            }
            tbl.delete(op.rowId);
          }
        }
        tx.committed = true;
        return { status: 'committed' };
      }
      return { status: 'pending' };
    },
  };
}

async function callGK(tables: any, userId: string, body: any) {
  let outStatus = 200;
  let outData: any = null;
  await handleCommitGatekeeper({
    req: { headers: { 'x-appwrite-user-id': userId }, body: JSON.stringify(body) },
    res: {
      json(data: any, status = 200) {
        outStatus = status;
        outData = data;
        return { status, data };
      },
    },
    log: () => {},
    error: () => {},
    tables,
    databaseId: 'akhar-test',
  });
  return { status: outStatus, data: outData };
}

function mockAuthenticatedUser(
  cloud: AppwriteCloudManager,
  user: { id: string; email: string; name: string; emailVerification: boolean }
) {
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: { get: (h: string) => (h.toLowerCase() === 'x-fallback-cookies' ? '{"a_session":"cookie"}' : null) },
    json: async () => ({}),
  }) as any;
  (cloud as any).account.get = vi.fn().mockResolvedValue({
    $id: user.id,
    email: user.email,
    name: user.name,
    emailVerification: user.emailVerification,
  });
  (cloud as any).account.deleteSession = vi.fn().mockResolvedValue({});
}

describe('Phase 6.5 — Sync Protocol Version Enforcement & Compatibility', () => {
  let tempDir: string;
  let userDataDir: string;
  let dbDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-p65-'));
    userDataDir = path.join(tempDir, 'ud');
    dbDir = path.join(tempDir, 'db');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('Server 1-8: Enforces supported, older, newer, missing, malformed, and invalid-type protocol versions across all mutating actions without partial writes', async () => {
    const tables = makeTables();
    const validSha = crypto.createHash('sha256').update('test', 'utf8').digest('hex');

    expect(CURRENT_SYNC_PROTOCOL_VERSION).toBe(1);
    expect(MIN_SUPPORTED_SYNC_PROTOCOL_VERSION).toBe(1);
    expect(MAX_SUPPORTED_SYNC_PROTOCOL_VERSION).toBe(1);

    // 1. Supported version accepted
    const okRes = await callGK(tables, 'u1', {
      syncProtocolVersion: 1,
      action: 'acquire_lease',
      projectId: 'p1',
      deviceId: 'dev1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      headChecksum: validSha,
      totalChunks: 1,
    });
    expect(okRes.status).toBe(200);
    const initialSyncStateCount = tables.store.sync_state.size;

    // 2-6. Reject missing, older (0 -> invalid_sync_protocol_version), newer (2 -> 426), malformed ('1.0'), invalid type ({})
    const badCases: Array<{ val: any; expectedStatus: number; expectedCode: string }> = [
      { val: undefined, expectedStatus: 426, expectedCode: 'sync_protocol_version_required' },
      { val: 2, expectedStatus: 426, expectedCode: 'sync_protocol_unsupported' },
      { val: '1', expectedStatus: 400, expectedCode: 'invalid_sync_protocol_version' },
      { val: 1.5, expectedStatus: 400, expectedCode: 'invalid_sync_protocol_version' },
      { val: 0, expectedStatus: 400, expectedCode: 'invalid_sync_protocol_version' },
      { val: {}, expectedStatus: 400, expectedCode: 'invalid_sync_protocol_version' },
    ];

    for (const action of ['acquire_lease', 'upload_chunks', 'publish', 'delete_project']) {
      for (const tc of badCases) {
        const payload: any = {
          action,
          projectId: 'p1',
          deviceId: 'dev1',
          expectedBaseRevision: 0,
          targetRevision: 1,
          fenceEpoch: 1,
          headChecksum: validSha,
          totalChunks: 1,
        };
        if (tc.val !== undefined) payload.syncProtocolVersion = tc.val;

        const r = await callGK(tables, 'u1', payload);
        expect(r.status).toBe(tc.expectedStatus);
        expect(r.data.code).toBe(tc.expectedCode);
        expect(r.data.minSupportedProtocolVersion).toBe(1);
        expect(r.data.maxSupportedProtocolVersion).toBe(1);
        expect(r.data.currentProtocolVersion).toBe(1);
      }
    }

    // Zero remote state mutation from any rejected call
    expect(tables.store.sync_state.size).toBe(initialSyncStateCount);
    expect(tables.store.projects.size).toBe(0);
    expect(tables.store.project_chunks.size).toBe(0);
  });

  it('Client 1-8: Sends SYNC_PROTOCOL_VERSION, classifies protocol_incompatible without futile retries or auth reset, preserves queue, and recovers on compatible server', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const proj1 = createDefaultProject();
    proj1.title = 'Proto P1';
    const proj2 = createDefaultProject();
    proj2.title = 'Proto P2';
    db.createProject(proj1, 'u1');
    db.saveProject(proj1, 'u1');
    db.createProject(proj2, 'u1');
    db.saveProject(proj2, 'u1');

    const sentVersions: any[] = [];
    let rejectProtocol = true;
    const restoreSpy = vi.spyOn(cloud, 'restoreSession');

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          sentVersions.push(payload.syncProtocolVersion);
          if (rejectProtocol) {
            return {
              statusCode: 426,
              body: {
                success: false,
                code: 'sync_protocol_upgrade_required',
                error: 'Client protocol 1 is no longer supported; minimum is 2.',
                minSupportedProtocolVersion: 2,
              },
            };
          }
          if (payload.action === 'acquire_lease') {
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          return { statusCode: 200, body: { success: true, cloudRevision: 1 } };
        }),
      },
    });

    // Classifier check
    const c = classifySyncError({
      statusCode: 426,
      body: { code: 'sync_protocol_upgrade_required', error: 'Upgrade required' },
    });
    expect(c.category).toBe('protocol_incompatible');
    expect(c.disposition).toBe('protocol_incompatible');

    // Pass 1: protocol rejected -> stops pass after first item, preserves queue & retryCount, no auth recovery
    const p1 = await sync.processSyncQueue();
    expect(p1.processed).toBe(0);
    expect(sentVersions).toEqual([SYNC_PROTOCOL_VERSION]); // Did NOT continue hammering P2!
    expect(restoreSpy).not.toHaveBeenCalled();
    expect(cloud.getAuthState()).toBe('authenticated');

    const status = sync.getStatusReport();
    expect(status.protocolIncompatible).toBe(true);
    expect(status.authRequired).toBe(false);
    expect(status.lastError).toContain('no longer supported');

    const pendingAfter = db.getPendingSyncQueue(10, 'u1');
    expect(pendingAfter).toHaveLength(2);
    expect(pendingAfter.every((q) => q.retryCount === 0 && q.status === 'pending')).toBe(true);

    // Compatible server response restores normal sync cleanly
    rejectProtocol = false;
    const p2 = await sync.processSyncQueue();
    expect(p2.processed).toBe(2);
    expect(sync.getStatusReport().protocolIncompatible).toBe(false);
    expect(db.getPendingSyncQueue(10, 'u1')).toHaveLength(0);

    sync.dispose();
    db.close();
  });

  it('Compatibility Matrix (Simulated): Current, Older, Newer, Missing, and Malformed combinations', async () => {
    const tables = makeTables();
    const p = createDefaultProject();
    p.title = 'Matrix Test';
    const snap = createProjectSnapshot({ ...p, revision: 1 });
    const chunks = chunkSnapshot(snap, DEFAULT_CHUNK_SIZE, 'u1');

    // 1. Current client (v1) + Current server (v1) -> Normal sync
    const l1 = await callGK(tables, 'u1', {
      syncProtocolVersion: 1,
      action: 'acquire_lease',
      projectId: p.id,
      deviceId: 'd1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      headChecksum: snap.checksum,
      totalChunks: chunks.length,
    });
    expect(l1.status).toBe(200);
    const u1 = await callGK(tables, 'u1', {
      syncProtocolVersion: 1,
      action: 'upload_chunks',
      projectId: p.id,
      deviceId: 'd1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      fenceEpoch: l1.data.fenceEpoch,
      headChecksum: snap.checksum,
      totalChunks: chunks.length,
      chunks: chunks.map((c) => ({ chunkIndex: c.chunkIndex, chunkData: c.chunkData, checksum: c.checksum, totalChunks: c.totalChunks })),
    });
    expect(u1.status).toBe(200);
    const pub1 = await callGK(tables, 'u1', {
      syncProtocolVersion: 1,
      action: 'publish',
      projectId: p.id,
      deviceId: 'd1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      fenceEpoch: l1.data.fenceEpoch,
      headChecksum: snap.checksum,
      totalChunks: chunks.length,
    });
    expect(pub1.status).toBe(200);

    // 2. Older client (v0) + Current server (v1) -> Rejected
    const olderRes = await callGK(tables, 'u1', {
      syncProtocolVersion: 0,
      action: 'acquire_lease',
      projectId: 'p_older',
      deviceId: 'd1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      headChecksum: snap.checksum,
      totalChunks: 1,
    });
    expect(olderRes.status).toBe(400);

    // 3. Newer client (v2) + Current server (v1) -> Rejected 426 sync_protocol_unsupported
    const newerRes = await callGK(tables, 'u1', {
      syncProtocolVersion: 2,
      action: 'acquire_lease',
      projectId: 'p_newer',
      deviceId: 'd1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      headChecksum: snap.checksum,
      totalChunks: 1,
    });
    expect(newerRes.status).toBe(426);
    expect(newerRes.data.code).toBe('sync_protocol_unsupported');

    // 4. Client without version + Current server (v1) -> Rejected 426 sync_protocol_version_required
    const missingRes = await callGK(tables, 'u1', {
      action: 'acquire_lease',
      projectId: 'p_missing',
      deviceId: 'd1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      headChecksum: snap.checksum,
      totalChunks: 1,
    });
    expect(missingRes.status).toBe(426);
    expect(missingRes.data.code).toBe('sync_protocol_version_required');

    // 5. Malformed client version + Current server (v1) -> Rejected 400 invalid_sync_protocol_version
    const malformedRes = await callGK(tables, 'u1', {
      syncProtocolVersion: 'v1-bad',
      action: 'acquire_lease',
      projectId: 'p_bad',
      deviceId: 'd1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      headChecksum: snap.checksum,
      totalChunks: 1,
    });
    expect(malformedRes.status).toBe(400);
    expect(malformedRes.data.code).toBe('invalid_sync_protocol_version');
  });

  it('Lifecycle 1-4: Account switch, logout, disposal, and stale in-flight completion cannot leak protocolIncompatible state', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'uA', email: 'a@test.com', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.com', password: 'Password123!' });

    const pA = createDefaultProject();
    pA.title = 'User A';
    db.createProject(pA, 'uA');
    db.saveProject(pA, 'uA');

    let return426 = true;
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          if (return426) {
            return {
              statusCode: 426,
              body: { success: false, code: 'sync_protocol_upgrade_required', error: 'Upgrade required' },
            };
          }
          if (payload.action === 'acquire_lease') {
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          return { statusCode: 200, body: { success: true, cloudRevision: 1 } };
        }),
      },
    });

    // Account A hits protocol incompatibility
    await sync.processSyncQueue();
    expect(sync.getStatusReport().protocolIncompatible).toBe(true);

    // Switch to Account B -> protocolIncompatible resets cleanly and Account B can sync!
    return426 = false;
    await cloud.logout();
    expect(sync.getStatusReport().protocolIncompatible).toBe(false);

    mockAuthenticatedUser(cloud, { id: 'uB', email: 'b@test.com', name: 'B', emailVerification: true });
    await cloud.login({ email: 'b@test.com', password: 'Password123!' });
    expect(sync.getStatusReport().protocolIncompatible).toBe(false);

    const pB = createDefaultProject();
    pB.title = 'User B';
    db.createProject(pB, 'uB');
    db.saveProject(pB, 'uB');
    const resB = await sync.processSyncQueue();
    expect(resB.processed).toBe(1);
    expect(sync.getStatusReport().protocolIncompatible).toBe(false);

    // Stale 426 completion after account switch / disposal cannot restore protocolIncompatible
    let releaseStale!: (v: any) => void;
    const staleGate = new Promise((r) => (releaseStale = r));
    const sync2 = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(() => staleGate),
      },
    });
    const pB2 = createDefaultProject();
    pB2.title = 'Stale Race';
    db.createProject(pB2, 'uB');
    db.saveProject(pB2, 'uB');
    const inFlight = sync2.processSyncQueue();
    await new Promise((r) => setTimeout(r, 15));
    sync2.dispose();
    releaseStale({
      statusCode: 426,
      body: { success: false, code: 'sync_protocol_upgrade_required', error: 'Stale 426' },
    });
    await inFlight;
    expect(sync2.getStatusReport().protocolIncompatible).toBe(false);

    sync.dispose();
    db.close();
  });

  it('Lifecycle 5-6: Successful deletion clears protocolIncompatible while failed deletion preserves it', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const proj = createDefaultProject();
    proj.title = 'Delete Lifecycle';
    db.createProject(proj, 'u1');
    db.saveProject(proj, 'u1');

    let mode: '426' | '500' | '200' = '426';
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      jitterRandomFn: () => 0,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          if (mode === '426') {
            return {
              statusCode: 426,
              body: { success: false, code: 'sync_protocol_upgrade_required', error: 'Upgrade required' },
            };
          }
          if (mode === '500') {
            return { statusCode: 500, body: { success: false, error: 'Server error' } };
          }
          if (payload.action === 'delete_project') {
            return { statusCode: 200, body: { success: true, alreadyDeleted: true } };
          }
          return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
        }),
      },
    });

    // Trigger 426 on upload
    await sync.processSyncQueue();
    expect(sync.getStatusReport().protocolIncompatible).toBe(true);

    // Delete locally, then attempt sync with failed deletion (500) -> protocolIncompatible remains true
    db.deleteProject(proj.id, 'u1');
    mode = '500';
    await sync.processSyncQueue();
    expect(sync.getStatusReport().protocolIncompatible).toBe(true);

    // Force immediate retry with compatible server (200) -> successful deletion clears protocolIncompatible
    const qDel = db.getAllSyncQueueItems().find((q) => q.projectId === proj.id)!;
    db.updateSyncQueueItem(qDel.id, { nextRetryAt: new Date(Date.now() - 1000).toISOString() });
    mode = '200';
    const delRes = await sync.processSyncQueue();
    expect(delRes.processed).toBeGreaterThanOrEqual(1);
    expect(sync.getStatusReport().protocolIncompatible).toBe(false);

    sync.dispose();
    db.close();
  });
});
