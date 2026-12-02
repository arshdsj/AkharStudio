/**
 * commit-gatekeeper.test.ts - Security & Adversarial Concurrency Tests for Server-Side Appwrite Function
 * Phase 4.3 — Atomic Commit Safety & Concurrent Device Race Testing
 */

import crypto from 'crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  handleCommitGatekeeper,
  commitTokenRowId,
  deviceSyncRowId,
} from '../appwrite/functions/commit-gatekeeper/src/main.js';
import {
  chunkRowId,
  commitTokenRowId as clientCommitTokenRowId,
  deviceSyncRowId as clientDeviceSyncRowId,
} from '../src/main/cloud/AppwriteSyncManager';

function createTransactionalMockTables() {
  const store: Record<string, Map<string, any>> = {
    projects: new Map(),
    sync_state: new Map(),
    project_chunks: new Map(),
  };
  const transactions = new Map<string, { ops: any[]; committed: boolean }>();
  let txCounter = 0;

  // Optional test hook to deterministically pause a caller right before transaction creation
  let beforeCreateTransactionHook: (() => Promise<void>) | null = null;

  return {
    store,
    setBeforeCreateTransactionHook(fn: (() => Promise<void>) | null) {
      beforeCreateTransactionHook = fn;
    },
    async getRow(_db: string, tableId: string, rowId: string) {
      const row = store[tableId]?.get(rowId);
      if (!row) {
        const err: any = new Error(`Row ${rowId} not found in ${tableId}`);
        err.code = 404;
        throw err;
      }
      return { ...row };
    },
    async createRow(_db: string, tableId: string, rowId: string, data: any, permissions?: string[]) {
      if (store[tableId]?.has(rowId)) {
        const err: any = new Error(`Row ${rowId} already exists in ${tableId}`);
        err.code = 409;
        throw err;
      }
      const row = { $id: rowId, $permissions: permissions || [], ...data };
      store[tableId].set(rowId, row);
      return { ...row };
    },
    async updateRow(_db: string, tableId: string, rowId: string, data: any, permissions?: string[]) {
      if (!store[tableId]?.has(rowId)) {
        const err: any = new Error(`Row ${rowId} not found in ${tableId}`);
        err.code = 404;
        throw err;
      }
      const existing = store[tableId].get(rowId);
      const updated = { ...existing, ...data, $permissions: permissions || existing.$permissions };
      store[tableId].set(rowId, updated);
      return { ...updated };
    },
    async listRows(_db: string, tableId: string, queries: string[] = []) {
      let rows = Array.from(store[tableId]?.values() || []);
      let limitVal = 100;
      let cursorAfterId: string | null = null;
      for (const q of queries) {
        try {
          const parsed = JSON.parse(q);
          if (parsed.method === 'equal' && parsed.attribute && Array.isArray(parsed.values)) {
            rows = rows.filter((r) => parsed.values.includes(r[parsed.attribute]));
          } else if (parsed.method === 'limit' && Array.isArray(parsed.values)) {
            limitVal = Math.min(100, Number(parsed.values[0]) || 100);
          } else if (parsed.method === 'cursorAfter' && Array.isArray(parsed.values)) {
            cursorAfterId = String(parsed.values[0] || '');
          }
        } catch {
          // ignore non-json query strings
        }
      }
      rows.sort((a, b) => (a.chunkIndex ?? 0) - (b.chunkIndex ?? 0));
      const total = rows.length;
      if (cursorAfterId) {
        const idx = rows.findIndex((r) => r.$id === cursorAfterId);
        rows = idx >= 0 ? rows.slice(idx + 1) : [];
      }
      rows = rows.slice(0, limitVal);
      return { total, rows };
    },
    async createTransaction() {
      if (beforeCreateTransactionHook) {
        const hook = beforeCreateTransactionHook;
        beforeCreateTransactionHook = null;
        await hook();
      }
      const id = `tx_${++txCounter}`;
      transactions.set(id, { ops: [], committed: false });
      return { $id: id };
    },
    async createOperations({ transactionId, operations }: { transactionId: string; operations: any[] }) {
      const tx = transactions.get(transactionId);
      if (!tx) throw new Error('Transaction not found');
      if (tx.ops.length + operations.length > 100) {
        const err: any = new Error('Transaction operation limit exceeded (max 100)');
        err.code = 400;
        err.type = 'transaction_limit_exceeded';
        throw err;
      }
      tx.ops.push(...operations);
      return { $id: transactionId };
    },
    async updateTransaction({ transactionId, commit, rollback }: { transactionId: string; commit?: boolean; rollback?: boolean }) {
      const tx = transactions.get(transactionId);
      if (!tx) throw new Error('Transaction not found');
      if (rollback) {
        transactions.delete(transactionId);
        return {};
      }
      if (commit) {
        // Validate ALL operations atomically before mutating store (all-or-nothing)
        for (const op of tx.ops) {
          const map = store[op.tableId];
          if (!map) throw new Error(`Unknown table ${op.tableId}`);
          if (op.action === 'create' && map.has(op.rowId)) {
            const err: any = new Error(`Row ${op.rowId} already exists in ${op.tableId}`);
            err.code = 409;
            throw err;
          }
          if (op.action === 'update' && !map.has(op.rowId)) {
            const err: any = new Error(`Row ${op.rowId} not found in ${op.tableId}`);
            err.code = 404;
            throw err;
          }
          if (op.action === 'delete' && !map.has(op.rowId)) {
            const err: any = new Error(`Row ${op.rowId} not found in ${op.tableId}`);
            err.code = 404;
            throw err;
          }
        }
        // Apply all operations atomically
        for (const op of tx.ops) {
          const map = store[op.tableId];
          if (op.action === 'create') {
            // Simulate Appwrite createOperations: permissions are not applied until post-commit updateRow
            map.set(op.rowId, { $id: op.rowId, $permissions: [], ...op.data });
          } else if (op.action === 'update') {
            const existing = map.get(op.rowId);
            map.set(op.rowId, { ...existing, ...op.data });
          } else if (op.action === 'upsert') {
            const existing = map.get(op.rowId) || {};
            map.set(op.rowId, { ...existing, $id: op.rowId, ...op.data, $permissions: [] });
          } else if (op.action === 'delete') {
            map.delete(op.rowId);
          }
        }
        tx.committed = true;
      }
      return { $id: transactionId, status: commit ? 'committed' : rollback ? 'rolled_back' : 'pending' };
    },
  };
}

function makeValidSnapshot(projectId: string, revision: number, title: string) {
  const project = {
    schemaVersion: 1,
    id: projectId,
    title,
    revision,
    activeDraftId: 'main',
    settings: {},
    metadata: {},
    drafts: [{ id: 'main', name: 'Master Draft', isMain: true, blocks: [{ id: 'b1', type: 'action', text: 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ' }] }],
  };
  const checksum = crypto.createHash('sha256').update(JSON.stringify(project), 'utf8').digest('hex');
  const snapshot = {
    schemaVersion: 1,
    projectId,
    title,
    revision,
    project,
    checksum,
    byteSize: Buffer.byteLength(JSON.stringify(project), 'utf8'),
    exportedAt: new Date().toISOString(),
  };
  return { snapshot, checksum, chunkData: JSON.stringify(snapshot) };
}

function makeRes() {
  let statusCode = 200;
  let body: any = null;
  return {
    json(data: any, code = 200) {
      statusCode = code;
      body = data;
      return { statusCode, body };
    },
    get status() {
      return statusCode;
    },
    get data() {
      return body;
    },
  };
}

describe('Appwrite Server-Side Commit Gatekeeper Security & Concurrency', () => {
  let tables: ReturnType<typeof createTransactionalMockTables>;

  beforeEach(() => {
    tables = createTransactionalMockTables();
  });

  // --- Security & Validation Tests ---

  it('rejects unauthenticated requests without x-appwrite-user-id', async () => {
    const res = makeRes();
    await handleCommitGatekeeper({
      req: { headers: {}, body: JSON.stringify({ syncProtocolVersion: 1, action: 'acquire_lease', projectId: 'p1', deviceId: 'd1', targetRevision: 1 }) },
      res,
      tables,
    });
    expect(res.status).toBe(401);
    expect(res.data.code).toBe('unauthorized');
  });

  it('rejects forged userId or ownerId in payload', async () => {
    const res = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'attacker_user' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'd1',
          userId: 'victim_user',
          expectedBaseRevision: 0,
          targetRevision: 1,
        }),
      },
      res,
      tables,
    });
    expect(res.status).toBe(403);
    expect(res.data.code).toBe('identity_mismatch');
  });

  it('rejects cross-user access even if client claims ownership', async () => {
    tables.store.projects.set('p1', { $id: 'p1', ownerId: 'user_a', cloudRevision: 1 });
    const res = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_b' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'd_b',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      },
      res,
      tables,
    });
    expect(res.status).toBe(403);
    expect(res.data.code).toBe('forbidden');
  });

  it('rejects publication without an active lease (missing_lease)', async () => {
    tables.store.projects.set('p1', { $id: 'p1', ownerId: 'user_a', cloudRevision: 1 });
    const res = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 1,
          headChecksum: 'd'.repeat(64),
          totalChunks: 1,
        }),
      },
      res,
      tables,
    });
    expect(res.status).toBe(409);
    expect(res.data.code).toBe('missing_lease');
  });

  it('rejects checksum-mismatched snapshot chunks before publishing', async () => {
    tables.store.projects.set('p1', { $id: 'p1', ownerId: 'user_a', cloudRevision: 1 });
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      },
      res: makeRes(),
      tables,
    });

    await tables.createRow('akhar-main', 'project_chunks', 'p1_r2_c0', {
      ownerId: 'user_a',
      projectId: 'p1',
      cloudRevision: 2,
      chunkIndex: 0,
      totalChunks: 1,
      chunkData: 'tampered',
      checksum: 'f'.repeat(64),
    });

    const pubRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 1,
          headChecksum: 'a'.repeat(64),
          totalChunks: 1,
        }),
      },
      res: pubRes,
      tables,
    });
    expect(pubRes.status).toBe(409);
    expect(pubRes.data.code).toBe('corrupt_or_mismatched_chunks');
  });

  it('keeps sync_state row permissions empty (server-only, no client read/update/delete)', async () => {
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
        }),
      },
      res: makeRes(),
      tables,
    });

    const tokenRow = tables.store.sync_state.get(commitTokenRowId('p1', 1, 1));
    expect(tokenRow.$permissions).toEqual([]);
  });

  // --- Phase 4.3 Adversarial Concurrency Scenarios (A–E) ---

  it('Scenario A: simultaneous lease acquisition allows exactly one winner and rejects the other', async () => {
    tables.store.projects.set('p1', { $id: 'p1', ownerId: 'user_a', cloudRevision: 1 });
    const resA = makeRes();
    const resB = makeRes();

    await Promise.all([
      handleCommitGatekeeper({
        req: {
          headers: { 'x-appwrite-user-id': 'user_a' },
          body: JSON.stringify({ syncProtocolVersion: 1,
            action: 'acquire_lease',
            projectId: 'p1',
            deviceId: 'device_a',
            expectedBaseRevision: 1,
            targetRevision: 2,
          }),
        },
        res: resA,
        tables,
      }),
      handleCommitGatekeeper({
        req: {
          headers: { 'x-appwrite-user-id': 'user_a' },
          body: JSON.stringify({ syncProtocolVersion: 1,
            action: 'acquire_lease',
            projectId: 'p1',
            deviceId: 'device_b',
            expectedBaseRevision: 1,
            targetRevision: 2,
          }),
        },
        res: resB,
        tables,
      }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);
    const winner = resA.status === 200 ? resA : resB;
    const loser = resA.status === 409 ? resA : resB;
    expect(winner.data.fenceEpoch).toBe(1);
    expect(loser.data.code).toBe('lease_held_by_other_device');
  });

  it('Scenario B: simultaneous takeover allows only one winner with strictly higher epoch and no duplicate epochs', async () => {
    tables.store.projects.set('p1', { $id: 'p1', ownerId: 'user_a', cloudRevision: 1 });

    // Device A acquires epoch 1 and disappears
    const resA = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      },
      res: resA,
      tables,
    });
    expect(resA.data.fenceEpoch).toBe(1);

    // Device B and Device C simultaneously attempt takeover
    const resB = makeRes();
    const resC = makeRes();
    await Promise.all([
      handleCommitGatekeeper({
        req: {
          headers: { 'x-appwrite-user-id': 'user_a' },
          body: JSON.stringify({ syncProtocolVersion: 1,
            action: 'acquire_lease',
            projectId: 'p1',
            deviceId: 'device_b',
            expectedBaseRevision: 1,
            targetRevision: 2,
            takeover: true,
          expectedEpoch: 1,
          }),
        },
        res: resB,
        tables,
      }),
      handleCommitGatekeeper({
        req: {
          headers: { 'x-appwrite-user-id': 'user_a' },
          body: JSON.stringify({ syncProtocolVersion: 1,
            action: 'acquire_lease',
            projectId: 'p1',
            deviceId: 'device_c',
            expectedBaseRevision: 1,
            targetRevision: 2,
            takeover: true,
          expectedEpoch: 1,
          }),
        },
        res: resC,
        tables,
      }),
    ]);

    expect([resB.status, resC.status].sort()).toEqual([200, 409]);
    const winner = resB.status === 200 ? resB : resC;
    const loser = resB.status === 409 ? resB : resC;
    expect(winner.data.fenceEpoch).toBe(2);
    expect(loser.data.code).toBe('takeover_race_lost');
    expect(tables.store.sync_state.get(commitTokenRowId('p1', 2, 2)).fenceEpoch).toBe(2);
  });

  it('Scenario C: interleaved publication vs takeover — paused Device A is atomically rejected after Device B takes over and publishes', async () => {
    tables.store.projects.set('p1', { $id: 'p1', ownerId: 'user_a', cloudRevision: 1, title: 'Original R1' });

    // 1. Device A acquires lease (epoch 1) and uploads chunk
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      },
      res: makeRes(),
      tables,
    });

    const snapA = makeValidSnapshot('p1', 2, 'Stale Device A');
    const checksumA = snapA.checksum;
    await tables.createRow('akhar-main', 'project_chunks', 'p1_r2_c0', {
      ownerId: 'user_a',
      projectId: 'p1',
      cloudRevision: 2,
      chunkIndex: 0,
      totalChunks: 1,
      chunkData: snapA.chunkData,
      checksum: checksumA,
    });

    // 2. Pause Device A right after its Stage 2 chunk validation, BEFORE its Stage 3 seal transaction commits.
    //    During this pause, Device B takes over (epoch 3, superseding A's Stage 1 lock _e2) and publishes!
    let txCall = 0;
    const origCreateTxC = tables.createTransaction.bind(tables);
    tables.createTransaction = async () => {
      txCall++;
      if (txCall === 2) {
        tables.createTransaction = origCreateTxC;
        const resBLease = makeRes();
        await handleCommitGatekeeper({
          req: {
            headers: { 'x-appwrite-user-id': 'user_a' },
            body: JSON.stringify({ syncProtocolVersion: 1,
              action: 'acquire_lease',
              projectId: 'p1',
              deviceId: 'device_b',
              expectedBaseRevision: 1,
              targetRevision: 2,
              takeover: true,
              expectedEpoch: 2,
            }),
          },
          res: resBLease,
          tables,
        });
        expect(resBLease.status).toBe(200);
        expect(resBLease.data.fenceEpoch).toBe(3);

        const snapB = makeValidSnapshot('p1', 2, 'Winner Device B');
        const checksumB = snapB.checksum;
        await tables.updateRow('akhar-main', 'project_chunks', 'p1_r2_c0', {
          ownerId: 'user_a',
          projectId: 'p1',
          cloudRevision: 2,
          chunkIndex: 0,
          totalChunks: 1,
          chunkData: snapB.chunkData,
          checksum: checksumB,
        });

        const resBPub = makeRes();
        await handleCommitGatekeeper({
          req: {
            headers: { 'x-appwrite-user-id': 'user_a' },
            body: JSON.stringify({ syncProtocolVersion: 1,
              action: 'publish',
              projectId: 'p1',
              deviceId: 'device_b',
              expectedBaseRevision: 1,
              targetRevision: 2,
              fenceEpoch: 3,
              headChecksum: checksumB,
              totalChunks: 1,
              title: 'Winner Device B',
            }),
          },
          res: resBPub,
          tables,
        });
        expect(resBPub.status).toBe(200);
      }
      return origCreateTxC();
    };

    // 3. Device A runs publish(epoch=1): passes Stage 1 & Stage 2, pauses before Stage 3,
    //    Device B takes over & publishes, then Device A resumes -> Device A's Stage 3 MUST fail atomically!
    const resAPub = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 1,
          headChecksum: checksumA,
          totalChunks: 1,
          title: 'Stale Device A',
        }),
      },
      res: resAPub,
      tables,
    });

    expect(resAPub.status).toBe(409);
    expect(resAPub.data.code).toBe('stale_fence_epoch');
    // Device B's published revision MUST remain intact
    expect(tables.store.projects.get('p1').cloudRevision).toBe(2);
    expect(tables.store.projects.get('p1').title).toBe('Winner Device B');
    expect(tables.store.projects.get('p1').fenceEpoch).toBe(5);
  });

  it('Scenario D: two simultaneous publications against the same base revision allow only one winner', async () => {
    tables.store.projects.set('p1', { $id: 'p1', ownerId: 'user_a', cloudRevision: 1, title: 'R1' });

    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      },
      res: makeRes(),
      tables,
    });

    const snap = makeValidSnapshot('p1', 2, 'R2');
    const checksum = snap.checksum;
    await tables.createRow('akhar-main', 'project_chunks', 'p1_r2_c0', {
      ownerId: 'user_a',
      projectId: 'p1',
      cloudRevision: 2,
      chunkIndex: 0,
      totalChunks: 1,
      chunkData: snap.chunkData,
      checksum,
    });

    const pub1 = makeRes();
    const pub2 = makeRes();
    await Promise.all([
      handleCommitGatekeeper({
        req: {
          headers: { 'x-appwrite-user-id': 'user_a' },
          body: JSON.stringify({ syncProtocolVersion: 1,
            action: 'publish',
            projectId: 'p1',
            deviceId: 'device_a',
            expectedBaseRevision: 1,
            targetRevision: 2,
            fenceEpoch: 1,
            headChecksum: checksum,
            totalChunks: 1,
            title: 'R2 First',
          }),
        },
        res: pub1,
        tables,
      }),
      handleCommitGatekeeper({
        req: {
          headers: { 'x-appwrite-user-id': 'user_a' },
          body: JSON.stringify({ syncProtocolVersion: 1,
            action: 'publish',
            projectId: 'p1',
            deviceId: 'device_a',
            expectedBaseRevision: 1,
            targetRevision: 2,
            fenceEpoch: 1,
            headChecksum: checksum,
            totalChunks: 1,
            title: 'R2 Duplicate',
          }),
        },
        res: pub2,
        tables,
      }),
    ]);

    expect([pub1.status, pub2.status].sort()).toEqual([200, 409]);
    expect(tables.store.projects.get('p1').cloudRevision).toBe(2);
  });

  it('Scenario E: crash after partial/complete chunk upload leaves cloud head at r1 until safe recovery', async () => {
    tables.store.projects.set('p1', { $id: 'p1', ownerId: 'user_a', cloudRevision: 1, title: 'Valid R1' });

    // Device A acquires lease and uploads only 1 of 2 chunks, then crashes
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      },
      res: makeRes(),
      tables,
    });

    const checksum = 'c'.repeat(64);
    await tables.createRow('akhar-main', 'project_chunks', 'p1_r2_c0', {
      ownerId: 'user_a',
      projectId: 'p1',
      cloudRevision: 2,
      chunkIndex: 0,
      totalChunks: 2,
      chunkData: 'part0',
      checksum,
    });

    // Incomplete snapshot cannot be published
    const incRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 1,
          headChecksum: checksum,
          totalChunks: 2,
          title: 'Incomplete R2',
        }),
      },
      res: incRes,
      tables,
    });
    expect(incRes.status).toBe(409);
    expect(incRes.data.code).toBe('incomplete_chunks');
    expect(tables.store.projects.get('p1').cloudRevision).toBe(1);

    // Device B safely takes over from Device A's Stage 1 lock (_e2) -> epoch 3, uploads complete chunks, and publishes r2
    const takeRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'device_b',
          expectedBaseRevision: 1,
          targetRevision: 2,
          takeover: true,
          expectedEpoch: 2,
        }),
      },
      res: takeRes,
      tables,
    });
    expect(takeRes.status).toBe(200);
    expect(takeRes.data.fenceEpoch).toBe(3);

    const snapB = makeValidSnapshot('p1', 2, 'Recovered R2');
    const checksumB = snapB.checksum;
    await tables.updateRow('akhar-main', 'project_chunks', 'p1_r2_c0', {
      ownerId: 'user_a',
      projectId: 'p1',
      cloudRevision: 2,
      chunkIndex: 0,
      totalChunks: 1,
      chunkData: snapB.chunkData,
      checksum: checksumB,
    });

    const pubB = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p1',
          deviceId: 'device_b',
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 3,
          headChecksum: checksumB,
          totalChunks: 1,
          title: 'Recovered R2',
        }),
      },
      res: pubB,
      tables,
    });
    expect(pubB.status).toBe(200);
    expect(tables.store.projects.get('p1').cloudRevision).toBe(2);
    expect(tables.store.projects.get('p1').title).toBe('Recovered R2');
  });

  it('Scenario F & G: rolls back cleanly on transaction failure/expiry and rejects duplicate retry without corrupting head', async () => {
    tables.store.projects.set('p1', { $id: 'p1', ownerId: 'user_a', cloudRevision: 1, title: 'R1' });
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      },
      res: makeRes(),
      tables,
    });

    const snap = makeValidSnapshot('p1', 2, 'R2');
    const checksum = snap.checksum;
    await tables.createRow('akhar-main', 'project_chunks', 'p1_r2_c0', {
      ownerId: 'user_a',
      projectId: 'p1',
      cloudRevision: 2,
      chunkIndex: 0,
      totalChunks: 1,
      chunkData: snap.chunkData,
      checksum,
    });

    // Simulate expired transaction on commit (Stage 1 succeeds, Stage 3 expires)
    const origUpdateTx = tables.updateTransaction.bind(tables);
    let txCommitCount = 0;
    tables.updateTransaction = async (args: any) => {
      if (args.commit) {
        txCommitCount++;
        if (txCommitCount === 2) {
          const err: any = new Error('Transaction expired');
          err.type = 'transaction_expired';
          throw err;
        }
      }
      return origUpdateTx(args);
    };

    const failRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 1,
          headChecksum: checksum,
          totalChunks: 1,
          title: 'R2',
        }),
      },
      res: failRes,
      tables,
    });
    expect(failRes.status).toBe(409);
    expect(tables.store.projects.get('p1').cloudRevision).toBe(1);
    expect(tables.store.sync_state.has(commitTokenRowId('p1', 2, 3))).toBe(false);

    // Recover from crashed Stage 1 lock (_e2) via acquire_lease -> epoch 3, then publish -> epoch 5
    const recLease = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      },
      res: recLease,
      tables,
    });
    expect(recLease.status).toBe(200);
    expect(recLease.data.fenceEpoch).toBe(3);

    const retryRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 3,
          headChecksum: checksum,
          totalChunks: 1,
          title: 'R2',
        }),
      },
      res: retryRes,
      tables,
    });
    expect(retryRes.status).toBe(200);
    expect(tables.store.projects.get('p1').cloudRevision).toBe(2);

    const dupRetry = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p1',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 1,
          headChecksum: checksum,
          totalChunks: 1,
          title: 'R2',
        }),
      },
      res: dupRetry,
      tables,
    });
    expect(dupRetry.status).toBe(409);
    expect(dupRetry.data.code).toBe('stale_base_revision');
  });

  it('generates deterministic <=36-char SHA-256 row IDs matching between client and Function', () => {
    const longProjectId = 'proj_live_very_long_uuid_1234567890_abcdef';
    const longDeviceId = 'device_macbook_pro_1234567890_abcdef';

    const ck1 = chunkRowId(longProjectId, 12, 3);
    const ck2 = chunkRowId(longProjectId, 12, 3);
    const ckOther = chunkRowId(longProjectId, 12, 4);
    expect(ck1).toBe(ck2);
    expect(ck1).not.toBe(ckOther);
    expect(ck1.startsWith('ck_')).toBe(true);
    expect(ck1.length).toBeLessThanOrEqual(36);

    const cmClient = clientCommitTokenRowId(longProjectId, 12, 2);
    const cmFunc = commitTokenRowId(longProjectId, 12, 2);
    const cmOther = commitTokenRowId(longProjectId, 12, 3);
    expect(cmClient).toBe(cmFunc);
    expect(cmFunc).not.toBe(cmOther);
    expect(cmFunc.startsWith('cm_')).toBe(true);
    expect(cmFunc.length).toBeLessThanOrEqual(36);

    const dsClient = clientDeviceSyncRowId(longDeviceId, longProjectId);
    const dsFunc = deviceSyncRowId(longDeviceId, longProjectId);
    const dsOther = deviceSyncRowId('other_device', longProjectId);
    expect(dsClient).toBe(dsFunc);
    expect(dsFunc).not.toBe(dsOther);
    expect(dsFunc.startsWith('ds_')).toBe(true);
    expect(dsFunc.length).toBeLessThanOrEqual(36);
  });

  it('applies ownerPerms to projects after confirmed commit and fails if tx not committed or permission update fails', async () => {
    // 1. Acquire lease & upload chunk for new project p_perm
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p_perm',
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
        }),
      },
      res: makeRes(),
      tables,
    });
    const snapPerm1 = makeValidSnapshot('p_perm', 1, 'Perm Test');
    const checksum = snapPerm1.checksum;
    await tables.createRow('akhar-main', 'project_chunks', chunkRowId('p_perm', 1, 0), {
      ownerId: 'user_a',
      projectId: 'p_perm',
      cloudRevision: 1,
      chunkIndex: 0,
      totalChunks: 1,
      chunkData: snapPerm1.chunkData,
      checksum,
    });

    // 2. Successful publish applies owner-read permissions to projects and keeps sync_state permissions []
    const okRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p_perm',
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          fenceEpoch: 1,
          headChecksum: checksum,
          totalChunks: 1,
          title: 'Perm Test',
        }),
      },
      res: okRes,
      tables,
    });
    expect(okRes.status).toBe(200);
    expect(tables.store.projects.get('p_perm').$permissions).toEqual([
      'read("user:user_a")',
    ]);
    expect(tables.store.sync_state.get(commitTokenRowId('p_perm', 1, 3)).$permissions).toEqual([]);
    expect(tables.store.sync_state.get(deviceSyncRowId('device_a', 'p_perm')).$permissions).toEqual([]);

    // 3. Non-committed transaction status must fail publish
    tables.store.projects.set('p_uncomm', { $id: 'p_uncomm', ownerId: 'user_a', cloudRevision: 0 });
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p_uncomm',
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
        }),
      },
      res: makeRes(),
      tables,
    });
    const snapUncomm = makeValidSnapshot('p_uncomm', 1, 'Uncomm');
    await tables.createRow('akhar-main', 'project_chunks', chunkRowId('p_uncomm', 1, 0), {
      ownerId: 'user_a',
      projectId: 'p_uncomm',
      cloudRevision: 1,
      chunkIndex: 0,
      totalChunks: 1,
      chunkData: snapUncomm.chunkData,
      checksum: snapUncomm.checksum,
    });
    const origUpdateTx = tables.updateTransaction.bind(tables);
    tables.updateTransaction = async (args: any) => {
      const r = await origUpdateTx(args);
      return args.commit ? { $id: args.transactionId, status: 'pending' } : r;
    };
    const nonCommRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p_uncomm',
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          fenceEpoch: 1,
          headChecksum: snapUncomm.checksum,
          totalChunks: 1,
        }),
      },
      res: nonCommRes,
      tables,
    });
    expect(nonCommRes.status).toBe(500);
    expect(nonCommRes.data.code).toBe('transaction_not_committed');
    tables.updateTransaction = origUpdateTx;

    // 4. Failure applying project permissions must fail publish
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p_perm',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      },
      res: makeRes(),
      tables,
    });
    const snapPerm2 = makeValidSnapshot('p_perm', 2, 'Perm Test 2');
    await tables.createRow('akhar-main', 'project_chunks', chunkRowId('p_perm', 2, 0), {
      ownerId: 'user_a',
      projectId: 'p_perm',
      cloudRevision: 2,
      chunkIndex: 0,
      totalChunks: 1,
      chunkData: snapPerm2.chunkData,
      checksum: snapPerm2.checksum,
    });
    tables.updateRow = async () => {
      throw new Error('Permission update error');
    };
    const permFailRes2 = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'publish',
          projectId: 'p_perm',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 1,
          headChecksum: snapPerm2.checksum,
          totalChunks: 1,
        }),
      },
      res: permFailRes2,
      tables,
    });
    expect(permFailRes2.status).toBe(500);
    expect(permFailRes2.data.code).toBe('permission_update_failed');
  });

  it('rejects missing/invalid/stale expectedEpoch on takeover including staggered arrival', async () => {
    tables.store.projects.set('p_tk', { $id: 'p_tk', ownerId: 'user_a', cloudRevision: 1 });
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p_tk',
          deviceId: 'device_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      },
      res: makeRes(),
      tables,
    });

    // Missing expectedEpoch -> 400
    const missingRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p_tk',
          deviceId: 'device_b',
          expectedBaseRevision: 1,
          targetRevision: 2,
          takeover: true,
        }),
      },
      res: missingRes,
      tables,
    });
    expect(missingRes.status).toBe(400);
    expect(missingRes.data.code).toBe('invalid_expected_epoch');

    // Invalid expectedEpoch (0 / non-integer) -> 400
    const invalidRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p_tk',
          deviceId: 'device_b',
          expectedBaseRevision: 1,
          targetRevision: 2,
          takeover: true,
          expectedEpoch: 0,
        }),
      },
      res: invalidRes,
      tables,
    });
    expect(invalidRes.status).toBe(400);
    expect(invalidRes.data.code).toBe('invalid_expected_epoch');

    // Device B wins takeover (expectedEpoch: 1 -> 2)
    const winRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p_tk',
          deviceId: 'device_b',
          expectedBaseRevision: 1,
          targetRevision: 2,
          takeover: true,
          expectedEpoch: 1,
        }),
      },
      res: winRes,
      tables,
    });
    expect(winRes.status).toBe(200);
    expect(winRes.data.fenceEpoch).toBe(2);

    // Delayed Device C arrives later still targeting expectedEpoch: 1 -> 409 takeover_race_lost
    const delayedRes = makeRes();
    await handleCommitGatekeeper({
      req: {
        headers: { 'x-appwrite-user-id': 'user_a' },
        body: JSON.stringify({ syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'p_tk',
          deviceId: 'device_c',
          expectedBaseRevision: 1,
          targetRevision: 2,
          takeover: true,
          expectedEpoch: 1,
        }),
      },
      res: delayedRes,
      tables,
    });
    expect(delayedRes.status).toBe(409);
    expect(delayedRes.data.code).toBe('takeover_race_lost');
  });

  describe('Phase 5.2.1: upload_chunks, 3-Stage Publication Lock, Recovery & delete_project', () => {
    function callGatekeeper(userId: string | null, body: Record<string, any>) {
      const res = makeRes();
      return handleCommitGatekeeper({
        req: {
          headers: userId ? { 'x-appwrite-user-id': userId } : {},
          body: JSON.stringify({ syncProtocolVersion: 1, ...body }),
        },
        res,
        tables,
      }).then(() => res);
    }

    it('rejects forged userId/ownerId in upload_chunks and delete_project', async () => {
      const r1 = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        userId: 'user_b',
        projectId: 'p1',
        deviceId: 'd1',
        expectedBaseRevision: 0,
        targetRevision: 1,
      });
      expect(r1.status).toBe(403);
      expect(r1.data.code).toBe('identity_mismatch');

      const r2 = await callGatekeeper('user_a', {
        action: 'delete_project',
        ownerId: 'user_b',
        projectId: 'p1',
        deviceId: 'd1',
        expectedBaseRevision: 0,
      });
      expect(r2.status).toBe(403);
      expect(r2.data.code).toBe('identity_mismatch');
    });

    it('rejects upload_chunks with missing or superseded lease', async () => {
      const snap = makeValidSnapshot('p_up', 1, 'Upload Test');
      // Missing lease
      const missingRes = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_up',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap.chunkData, checksum: snap.checksum, totalChunks: 1 }],
      });
      expect(missingRes.status).toBe(409);
      expect(missingRes.data.code).toBe('missing_lease');

      // Acquire lease e1, then takeover e2 -> e1 is superseded
      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_up',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
      });
      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_up',
        deviceId: 'device_b',
        expectedBaseRevision: 0,
        targetRevision: 1,
        takeover: true,
        expectedEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
      });

      const supRes = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_up',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap.chunkData, checksum: snap.checksum, totalChunks: 1 }],
      });
      expect(supRes.status).toBe(409);
      expect(['missing_lease', 'stale_fence_epoch']).toContain(supRes.data.code);
    });

    it('validates manifest on acquire_lease and rejects manifest mismatch on lease resume or upload_chunks', async () => {
      const snap = makeValidSnapshot('p_man', 1, 'Manifest');
      const badChk = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_man',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: 'bad',
        totalChunks: 1,
      });
      expect(badChk.status).toBe(400);
      expect(badChk.data.code).toBe('invalid_manifest');

      const badTotal = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_man',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: 0,
      });
      expect(badTotal.status).toBe(400);
      expect(badTotal.data.code).toBe('invalid_manifest');

      const okLease = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_man',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: 2,
      });
      expect(okLease.status).toBe(200);

      // Changing manifest under same lease is rejected
      const resumeMismatch = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_man',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: 'f'.repeat(64),
        totalChunks: 2,
      });
      expect(resumeMismatch.status).toBe(409);
      expect(resumeMismatch.data.code).toBe('manifest_mismatch');

      const upMismatch = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_man',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap.chunkData, checksum: snap.checksum, totalChunks: 1 }],
      });
      expect(upMismatch.status).toBe(409);
      expect(upMismatch.data.code).toBe('manifest_mismatch');
    });

    it('rejects invalid chunk indexes and supports idempotent duplicate batch retry', async () => {
      const snap = makeValidSnapshot('p_idx', 1, 'Chunk Indexes');
      const half = Math.ceil(snap.chunkData.length / 2);
      const c0 = snap.chunkData.slice(0, half);
      const c1 = snap.chunkData.slice(half);

      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_idx',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: 2,
      });

      const outOfBounds = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_idx',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 2,
        chunks: [{ chunkIndex: 2, chunkData: c0, checksum: snap.checksum, totalChunks: 2 }],
      });
      expect(outOfBounds.status).toBe(400);
      expect(outOfBounds.data.code).toBe('invalid_chunk_index');

      // Upload batch 1, retry batch 1 (idempotent), then upload batch 2 and publish
      const b1 = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_idx',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 2,
        chunks: [{ chunkIndex: 0, chunkData: c0, checksum: snap.checksum, totalChunks: 2 }],
      });
      expect(b1.status).toBe(200);

      const b1Retry = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_idx',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 2,
        chunks: [{ chunkIndex: 0, chunkData: c0, checksum: snap.checksum, totalChunks: 2 }],
      });
      expect(b1Retry.status).toBe(200);

      // Publish before final batch -> 409 incomplete_chunks (creates lock _e2, then recovers -> _e3)
      // First test publish before final batch on a separate project or recover after
      const b2 = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_idx',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 2,
        chunks: [{ chunkIndex: 1, chunkData: c1, checksum: snap.checksum, totalChunks: 2 }],
      });
      expect(b2.status).toBe(200);

      const chunkRow = tables.store.project_chunks.get(chunkRowId('p_idx', 1, 0));
      expect(chunkRow.ownerId).toBe('user_a');
      expect(chunkRow.$permissions).toEqual(['read("user:user_a")']);

      const pub = await callGatekeeper('user_a', {
        action: 'publish',
        projectId: 'p_idx',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 2,
        title: 'Chunk Indexes',
      });
      expect(pub.status).toBe(200);
      expect(pub.data.fenceEpoch).toBe(3); // uploading e1 -> publishing e2 -> sealed e3
    });

    it('rolls back upload_chunks transaction cleanly on failure and rejects upload_chunks racing with publication lock', async () => {
      const snap = makeValidSnapshot('p_race', 1, 'Lock Race');
      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_race',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
      });

      // 1. Upload transaction rollback
      const origUpdateTx = tables.updateTransaction.bind(tables);
      tables.updateTransaction = async (args: any) => {
        if (args.commit) {
          throw new Error('Transient DB error');
        }
        return origUpdateTx(args);
      };
      const txFail = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_race',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap.chunkData, checksum: snap.checksum, totalChunks: 1 }],
      });
      tables.updateTransaction = origUpdateTx;
      expect(txFail.status).toBe(500);
      expect(txFail.data.code).toBe('transaction_failed');
      expect(tables.store.project_chunks.size).toBe(0);

      // 2. Upload vs publication-lock race: upload_chunks pauses before createTransaction while publish acquires Stage 1 lock (deletes _e1)
      tables.setBeforeCreateTransactionHook(async () => {
        const pubRes = await callGatekeeper('user_a', {
          action: 'publish',
          projectId: 'p_race',
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          fenceEpoch: 1,
          headChecksum: snap.checksum,
          totalChunks: 1,
        });
        // Stage 1 lock succeeded, Stage 2 failed with incomplete_chunks because chunk wasn't uploaded yet
        expect(pubRes.status).toBe(409);
        expect(pubRes.data.code).toBe('incomplete_chunks');
      });

      const racingUpload = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_race',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap.chunkData, checksum: snap.checksum, totalChunks: 1 }],
      });
      expect(racingUpload.status).toBe(409);
      expect(racingUpload.data.code).toBe('stale_fence_epoch');
      expect(tables.store.project_chunks.size).toBe(0);
    });

    it('verifies exact server-side SHA-256 of JSON.stringify(parsed.project) and rejects corrupted chunks', async () => {
      const snap = makeValidSnapshot('p_sha', 1, 'SHA Test');
      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_sha',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
      });

      // Tamper the inner project title while keeping the outer chunk.checksum attribute equal to snap.checksum
      const tamperedSnapshot = {
        ...snap.snapshot,
        project: { ...snap.snapshot.project, title: 'TAMPERED' },
      };
      await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_sha',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: JSON.stringify(tamperedSnapshot), checksum: snap.checksum, totalChunks: 1 }],
      });

      const pubRes = await callGatekeeper('user_a', {
        action: 'publish',
        projectId: 'p_sha',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
      });
      expect(pubRes.status).toBe(409);
      expect(pubRes.data.code).toBe('corrupt_or_mismatched_chunks');
      expect(tables.store.projects.has('p_sha')).toBe(false);
    });

    it('recovers crashed publication lock by same device and by another device with e3 -> e4 -> e5 progression', async () => {
      const snap = makeValidSnapshot('p_rec', 1, 'Recovery');
      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_rec',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
      });

      // Publish without chunks -> commits Stage 1 lock at _e2 (__PUBLISHING__:device_a) and aborts Stage 2
      const failPub = await callGatekeeper('user_a', {
        action: 'publish',
        projectId: 'p_rec',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
      });
      expect(failPub.status).toBe(409);
      expect(tables.store.sync_state.get(commitTokenRowId('p_rec', 1, 2)).deviceId).toBe('__PUBLISHING__:device_a');

      // 1. Same-device recovery advances to uploading _e3
      const sameRec = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_rec',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
      });
      expect(sameRec.status).toBe(200);
      expect(sameRec.data.fenceEpoch).toBe(3);
      expect(sameRec.data.recoveredFromPublishing).toBe(true);

      // Upload + publish from _e3 -> publishing _e4 -> sealed _e5
      await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_rec',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 3,
        headChecksum: snap.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap.chunkData, checksum: snap.checksum, totalChunks: 1 }],
      });
      const okPub = await callGatekeeper('user_a', {
        action: 'publish',
        projectId: 'p_rec',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 3,
        headChecksum: snap.checksum,
        totalChunks: 1,
      });
      expect(okPub.status).toBe(200);
      expect(okPub.data.fenceEpoch).toBe(5);
      expect(tables.store.sync_state.get(commitTokenRowId('p_rec', 1, 5)).deviceId).toBe('__SEALED__');

      // 2. Another-device takeover from crashed _e2 on r2
      const snap2 = makeValidSnapshot('p_rec', 2, 'Recovery B');
      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_rec',
        deviceId: 'device_a',
        expectedBaseRevision: 1,
        targetRevision: 2,
        headChecksum: snap2.checksum,
        totalChunks: 1,
      });
      await callGatekeeper('user_a', {
        action: 'publish',
        projectId: 'p_rec',
        deviceId: 'device_a',
        expectedBaseRevision: 1,
        targetRevision: 2,
        fenceEpoch: 1,
        headChecksum: snap2.checksum,
        totalChunks: 1,
      });
      const takeB = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_rec',
        deviceId: 'device_b',
        expectedBaseRevision: 1,
        targetRevision: 2,
        takeover: true,
        expectedEpoch: 2,
        headChecksum: snap2.checksum,
        totalChunks: 1,
      });
      expect(takeB.status).toBe(200);
      expect(takeB.data.fenceEpoch).toBe(3);
    });

    it('handles delete_project: idempotent, stale-base rejection, and publish vs delete race', async () => {
      tables.store.projects.set('p_del', { $id: 'p_del', ownerId: 'user_a', cloudRevision: 2, title: 'R2', isArchived: false, description: '' });

      // 1. Stale-base deletion rejected
      const staleDel = await callGatekeeper('user_a', {
        action: 'delete_project',
        projectId: 'p_del',
        deviceId: 'device_b',
        expectedBaseRevision: 1,
      });
      expect(staleDel.status).toBe(409);
      expect(staleDel.data.code).toBe('stale_base_revision');

      // 2. Publish vs delete race on r3: Device A acquires e1 and uploads chunk, pauses before Stage 3 seal tx
      const snap3 = makeValidSnapshot('p_del', 3, 'R3');
      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_del',
        deviceId: 'device_a',
        expectedBaseRevision: 2,
        targetRevision: 3,
        headChecksum: snap3.checksum,
        totalChunks: 1,
      });
      await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_del',
        deviceId: 'device_a',
        expectedBaseRevision: 2,
        targetRevision: 3,
        fenceEpoch: 1,
        headChecksum: snap3.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap3.chunkData, checksum: snap3.checksum, totalChunks: 1 }],
      });

      // Pause Stage 3 seal tx (second createTransaction in publish) while Device B runs delete_project
      let txCount = 0;
      const origCreateTx = tables.createTransaction.bind(tables);
      tables.createTransaction = async () => {
        txCount++;
        if (txCount === 2) {
          tables.createTransaction = origCreateTx;
          const delRes = await callGatekeeper('user_a', {
            action: 'delete_project',
            projectId: 'p_del',
            deviceId: 'device_b',
            expectedBaseRevision: 2,
          });
          expect(delRes.status).toBe(200);
          expect(delRes.data.fenceEpoch).toBe(3); // superseded _e2 (__PUBLISHING__) -> sealed _e3
        }
        return origCreateTx();
      };

      const pubRace = await callGatekeeper('user_a', {
        action: 'publish',
        projectId: 'p_del',
        deviceId: 'device_a',
        expectedBaseRevision: 2,
        targetRevision: 3,
        fenceEpoch: 1,
        headChecksum: snap3.checksum,
        totalChunks: 1,
      });
      expect(pubRace.status).toBe(409);
      expect(pubRace.data.code).toBe('stale_fence_epoch');
      expect(tables.store.projects.get('p_del').isArchived).toBe(true);
      expect(tables.store.projects.get('p_del').description).toBe('[DELETED]');
      expect(tables.store.projects.get('p_del').$permissions).toEqual(['read("user:user_a")']);

      // 3. Repeated deletion is idempotent even with stale expectedBaseRevision
      const repeatDel = await callGatekeeper('user_a', {
        action: 'delete_project',
        projectId: 'p_del',
        deviceId: 'device_b',
        expectedBaseRevision: 2,
      });
      expect(repeatDel.status).toBe(200);
      expect(repeatDel.data.alreadyDeleted).toBe(true);
    });
  });

  describe('Phase 5.2.1.1: Targeted Security & Bounds Corrections', () => {
    function callGatekeeper(userId: string | null, body: Record<string, any>) {
      const res = makeRes();
      return handleCommitGatekeeper({
        req: {
          headers: userId ? { 'x-appwrite-user-id': userId } : {},
          body: JSON.stringify({ syncProtocolVersion: 1, ...body }),
        },
        res,
        tables,
      }).then(() => res);
    }

    it('applies owner-read-only permissions post-commit on project_chunks, surfaces update failures, and retries safely', async () => {
      const snap = makeValidSnapshot('p_chkperm', 1, 'Chunk Perms');
      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_chkperm',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
      });

      // Inject post-commit permission update failure on project_chunks
      const origUpdateRow = tables.updateRow.bind(tables);
      tables.updateRow = async () => {
        throw new Error('Chunk permission update failed');
      };

      const failRes = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_chkperm',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap.chunkData, checksum: snap.checksum, totalChunks: 1 }],
      });
      expect(failRes.status).toBe(500);
      expect(failRes.data.code).toBe('permission_update_failed');

      // Retry after transient permission failure -> succeeds with owner-read-only permissions and intact data
      tables.updateRow = origUpdateRow;
      const retryRes = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_chkperm',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap.chunkData, checksum: snap.checksum, totalChunks: 1 }],
      });
      expect(retryRes.status).toBe(200);

      const chunkRow = tables.store.project_chunks.get(chunkRowId('p_chkperm', 1, 0));
      expect(chunkRow.$permissions).toEqual(['read("user:user_a")']);
      expect(chunkRow.chunkData).toBe(snap.chunkData);
      expect(chunkRow.ownerId).toBe('user_a');
    });

    it('rejects same-device takeover when supplied manifest differs from existing lease manifest', async () => {
      const checksumA = 'a'.repeat(64);
      const checksumB = 'b'.repeat(64);

      const leaseRes = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_tk_man',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: checksumA,
        totalChunks: 2,
      });
      expect(leaseRes.status).toBe(200);

      const tkMismatch = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_tk_man',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        takeover: true,
        expectedEpoch: 1,
        headChecksum: checksumB,
        totalChunks: 3,
      });
      expect(tkMismatch.status).toBe(409);
      expect(tkMismatch.data.code).toBe('manifest_mismatch');

      // Original lease must remain unchanged
      const leaseRow = tables.store.sync_state.get(commitTokenRowId('p_tk_man', 1, 1));
      expect(leaseRow.headChecksum).toBe(checksumA);
      expect(leaseRow.totalChunks).toBe(2);
      expect(leaseRow.deviceId).toBe('device_a');
    });

    it('rejects unbound lease in upload_chunks and enforces batch bounds and chunk validation before any transaction', async () => {
      // 1. Unbound legacy lease rejected by upload_chunks
      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_unbound',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
      });
      const unboundRes = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_unbound',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: 'a'.repeat(64),
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: '{}', checksum: 'a'.repeat(64), totalChunks: 1 }],
      });
      expect(unboundRes.status).toBe(409);
      expect(unboundRes.data.code).toBe('unbound_manifest');

      // 2. Bound lease for batch bounds & validation
      const snap = makeValidSnapshot('p_bounds', 1, 'Bounds');
      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_bounds',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: 30,
      });

      let txStarted = 0;
      const origCreateTx = tables.createTransaction.bind(tables);
      tables.createTransaction = async () => {
        txStarted++;
        return origCreateTx();
      };

      // Empty batch
      const emptyRes = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_bounds',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 30,
        chunks: [],
      });
      expect(emptyRes.status).toBe(400);

      // Batch > 25 (MAX_CHUNKS_PER_BATCH)
      const oversizedBatch = Array.from({ length: 26 }, (_, i) => ({
        chunkIndex: i,
        chunkData: 'x',
        checksum: snap.checksum,
        totalChunks: 30,
      }));
      const overRes = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_bounds',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap.checksum,
        totalChunks: 30,
        chunks: oversizedBatch,
      });
      expect(overRes.status).toBe(400);
      expect(overRes.data.code).toBe('batch_too_large');

      // Non-string chunkData, empty chunkData, duplicate index, negative, fractional, out-of-range
      const badPayloads = [
        [{ chunkIndex: 0, chunkData: 123 }],
        [{ chunkIndex: 0, chunkData: '' }],
        [{ chunkIndex: 0, chunkData: 'a' }, { chunkIndex: 0, chunkData: 'b' }],
        [{ chunkIndex: -1, chunkData: 'a' }],
        [{ chunkIndex: 1.5, chunkData: 'a' }],
        [{ chunkIndex: 30, chunkData: 'a' }],
      ];
      for (const badChunks of badPayloads) {
        const res = await callGatekeeper('user_a', {
          action: 'upload_chunks',
          projectId: 'p_bounds',
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          fenceEpoch: 1,
          headChecksum: snap.checksum,
          totalChunks: 30,
          chunks: badChunks,
        });
        expect(res.status).toBe(400);
      }

      // Zero transactions and zero chunk writes occurred
      expect(txStarted).toBe(0);
      expect(tables.store.project_chunks.size).toBe(0);
    });

  describe('Phase 5.2.2C.1: Same-Device Manifest Supersession & Fencing', () => {
    it('supersedes an abandoned same-device lease, clears stale chunks, fences old epoch, and blocks other devices', async () => {
      const proj1 = { id: 'p_sup', title: 'Old Snapshot', revision: 1, drafts: [], characters: [], metadata: {} };
      const snap1Json = JSON.stringify(proj1);
      const snap1Checksum = crypto.createHash('sha256').update(snap1Json, 'utf8').digest('hex');
      const snap1Payload = JSON.stringify({ projectId: 'p_sup', revision: 1, checksum: snap1Checksum, project: proj1 });
      const mid = Math.floor(snap1Payload.length / 2);

      // 1. Device A acquires lease e1 for Snapshot 1 (2 chunks) and uploads both chunks
      const l1 = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_sup',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap1Checksum,
        totalChunks: 2,
      });
      expect(l1.status).toBe(200);
      expect(l1.data.fenceEpoch).toBe(1);

      const u1 = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_sup',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap1Checksum,
        totalChunks: 2,
        chunks: [
          { chunkIndex: 0, chunkData: snap1Payload.slice(0, mid), checksum: snap1Checksum, totalChunks: 2 },
          { chunkIndex: 1, chunkData: snap1Payload.slice(mid), checksum: snap1Checksum, totalChunks: 2 },
        ],
      });
      expect(u1.status).toBe(200);
      expect(tables.store.project_chunks.size).toBe(2);

      // 2. Snapshot 2 (1 chunk) hits 409 manifest_mismatch with fenceEpoch=1
      const proj2 = { id: 'p_sup', title: 'New Snapshot', revision: 1, drafts: [], characters: [], metadata: {} };
      const snap2Json = JSON.stringify(proj2);
      const snap2Checksum = crypto.createHash('sha256').update(snap2Json, 'utf8').digest('hex');
      const snap2Payload = JSON.stringify({ projectId: 'p_sup', revision: 1, checksum: snap2Checksum, project: proj2 });

      const mismatch = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_sup',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap2Checksum,
        totalChunks: 1,
      });
      expect(mismatch.status).toBe(409);
      expect(mismatch.data.code).toBe('manifest_mismatch');
      expect(mismatch.data.fenceEpoch).toBe(1);

      // 3. Different device CANNOT use supersedeManifest
      const otherDev = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_sup',
        deviceId: 'device_b',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap2Checksum,
        totalChunks: 1,
        supersedeManifest: true,
        expectedEpoch: 1,
      });
      expect(otherDev.status).toBe(403);

      // 4. Stale expectedEpoch is rejected
      const staleSup = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_sup',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap2Checksum,
        totalChunks: 1,
        supersedeManifest: true,
        expectedEpoch: 99,
      });
      expect(staleSup.status).toBe(409);
      expect(staleSup.data.code).toBe('supersede_race_lost');

      // 5. Same device supersedes cleanly -> epoch 3 (1 -> 2 __CLEANING__ -> 3), stale chunks cleared
      const sup = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: 'p_sup',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap2Checksum,
        totalChunks: 1,
        supersedeManifest: true,
        expectedEpoch: 1,
      });
      expect(sup.status).toBe(200);
      expect(sup.data.fenceEpoch).toBe(3);
      expect(tables.store.project_chunks.size).toBe(0);

      // 6. Old epoch 1 cannot upload or publish
      const oldUpload = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_sup',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap1Checksum,
        totalChunks: 2,
        chunks: [{ chunkIndex: 0, chunkData: snap1Payload.slice(0, mid), checksum: snap1Checksum, totalChunks: 2 }],
      });
      expect(oldUpload.status).toBe(409);
      expect(['missing_lease', 'stale_fence_epoch']).toContain(oldUpload.data.code);

      const oldPub = await callGatekeeper('user_a', {
        action: 'publish',
        projectId: 'p_sup',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: snap1Checksum,
        totalChunks: 2,
      });
      expect(oldPub.status).toBe(409);
      expect(['missing_lease', 'stale_fence_epoch']).toContain(oldPub.data.code);

      // 7. New epoch 3 uploads Snapshot 2 and publishes cleanly
      const u2 = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: 'p_sup',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 3,
        headChecksum: snap2Checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap2Payload, checksum: snap2Checksum, totalChunks: 1 }],
      });
      expect(u2.status).toBe(200);

      const pub2 = await callGatekeeper('user_a', {
        action: 'publish',
        projectId: 'p_sup',
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 3,
        headChecksum: snap2Checksum,
        totalChunks: 1,
        title: 'New Snapshot',
      });
      expect(pub2.status).toBe(200);
      expect(tables.store.projects.get('p_sup')?.headChecksum).toBe(snap2Checksum);
      expect(tables.store.projects.get('p_sup')?.totalChunks).toBe(1);
    });

    it('handles 98, 99, 100, and 105 stale chunks via 2-stage bounded cleanup and paginates >100-chunk publish', async () => {
      for (const staleCount of [98, 99, 100, 105]) {
        const projId = `p_bulk_${staleCount}`;
        const oldProj = { id: projId, title: `Old ${staleCount}`, revision: 1, drafts: [], characters: [], metadata: {} };
        const oldChecksum = crypto.createHash('sha256').update(JSON.stringify(oldProj), 'utf8').digest('hex');

        const l1 = await callGatekeeper('user_a', {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          headChecksum: oldChecksum,
          totalChunks: staleCount,
        });
        expect(l1.status).toBe(200);

        for (let offset = 0; offset < staleCount; offset += 25) {
          const batch = Array.from({ length: Math.min(25, staleCount - offset) }, (_, k) => ({
            chunkIndex: offset + k,
            chunkData: `chunk_${offset + k}`,
            checksum: oldChecksum,
            totalChunks: staleCount,
          }));
          const up = await callGatekeeper('user_a', {
            action: 'upload_chunks',
            projectId: projId,
            deviceId: 'device_a',
            expectedBaseRevision: 0,
            targetRevision: 1,
            fenceEpoch: 1,
            headChecksum: oldChecksum,
            totalChunks: staleCount,
            chunks: batch,
          });
          expect(up.status).toBe(200);
        }

        // Supersede with a 102-chunk new snapshot to also exercise >100-chunk publish pagination
        const newCount = staleCount === 105 ? 105 : 2;
        const newProj = { id: projId, title: `New ${staleCount}`, revision: 1, drafts: [], characters: [], metadata: {} };
        const newChecksum = crypto.createHash('sha256').update(JSON.stringify(newProj), 'utf8').digest('hex');
        const newPayload = JSON.stringify({ projectId: projId, revision: 1, checksum: newChecksum, project: newProj });
        const padLen = Math.max(0, newCount - 1);

        const sup = await callGatekeeper('user_a', {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          headChecksum: newChecksum,
          totalChunks: newCount,
          supersedeManifest: true,
          expectedEpoch: 1,
        });
        expect(sup.status).toBe(200);
        expect(sup.data.fenceEpoch).toBe(3);

        // Build exact newCount chunks whose concatenation equals newPayload
        const chunksNew = Array.from({ length: newCount }, (_, idx) => {
          if (idx < padLen) {
            return { chunkIndex: idx, chunkData: ' ', checksum: newChecksum, totalChunks: newCount };
          }
          return { chunkIndex: idx, chunkData: newPayload, checksum: newChecksum, totalChunks: newCount };
        });

        for (let offset = 0; offset < newCount; offset += 25) {
          const upNew = await callGatekeeper('user_a', {
            action: 'upload_chunks',
            projectId: projId,
            deviceId: 'device_a',
            expectedBaseRevision: 0,
            targetRevision: 1,
            fenceEpoch: 3,
            headChecksum: newChecksum,
            totalChunks: newCount,
            chunks: chunksNew.slice(offset, offset + 25),
          });
          expect(upNew.status).toBe(200);
        }

        const pub = await callGatekeeper('user_a', {
          action: 'publish',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          fenceEpoch: 3,
          headChecksum: newChecksum,
          totalChunks: newCount,
          title: `New ${staleCount}`,
        });
        expect(pub.status).toBe(200);
        expect(tables.store.projects.get(projId)?.totalChunks).toBe(newCount);
        expect(tables.store.projects.get(projId)?.headChecksum).toBe(newChecksum);
      }
    });

    it('blocks upload/publish/takeover during interrupted __CLEANING__ state, resumes cleanup on retry, and handles concurrent supersession', async () => {
      const projId = 'p_clean_resume';
      const oldProj = { id: projId, title: 'Old', revision: 1, drafts: [], characters: [], metadata: {} };
      const oldChecksum = crypto.createHash('sha256').update(JSON.stringify(oldProj), 'utf8').digest('hex');

      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: oldChecksum,
        totalChunks: 30,
      });
      for (const [start, len] of [[0, 25], [25, 5]]) {
        await callGatekeeper('user_a', {
          action: 'upload_chunks',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          fenceEpoch: 1,
          headChecksum: oldChecksum,
          totalChunks: 30,
          chunks: Array.from({ length: len }, (_, k) => ({
            chunkIndex: start + k,
            chunkData: 'x',
            checksum: oldChecksum,
            totalChunks: 30,
          })),
        });
      }

      const newProj = { id: projId, title: 'New', revision: 1, drafts: [], characters: [], metadata: {} };
      const newChecksum = crypto.createHash('sha256').update(JSON.stringify(newProj), 'utf8').digest('hex');
      const newPayload = JSON.stringify({ projectId: projId, revision: 1, checksum: newChecksum, project: newProj });

      // Simulate crash after Stage A (2-op lease switch) + 1st cleanup batch (25 chunks deleted, 5 remaining)
      let txCount = 0;
      const origCreateTx = tables.createTransaction.bind(tables);
      tables.createTransaction = async () => {
        txCount++;
        if (txCount === 3) {
          throw new Error('Simulated crash during second cleanup batch');
        }
        return origCreateTx();
      };

      await expect(
        callGatekeeper('user_a', {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          headChecksum: newChecksum,
          totalChunks: 1,
          supersedeManifest: true,
          expectedEpoch: 1,
        })
      ).rejects.toThrow('Simulated crash during second cleanup batch');
      tables.createTransaction = origCreateTx;

      // Lease is now at epoch 2 in __CLEANING__:device_a state, with 5 stale chunks left
      const e2Row = tables.store.sync_state.get(commitTokenRowId(projId, 1, 2));
      expect(e2Row.deviceId).toBe('__CLEANING__:device_a');
      expect(tables.store.project_chunks.size).toBe(5);

      // upload_chunks, publish, and cross-device takeover MUST all be rejected with 409 cleanup_in_progress
      const upDuringClean = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 2,
        headChecksum: newChecksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: newPayload, checksum: newChecksum, totalChunks: 1 }],
      });
      expect(upDuringClean.status).toBe(409);
      expect(upDuringClean.data.code).toBe('cleanup_in_progress');

      const pubDuringClean = await callGatekeeper('user_a', {
        action: 'publish',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 2,
        headChecksum: newChecksum,
        totalChunks: 1,
      });
      expect(pubDuringClean.status).toBe(409);
      expect(pubDuringClean.data.code).toBe('cleanup_in_progress');

      const tkDuringClean = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_b',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: newChecksum,
        totalChunks: 1,
        takeover: true,
        expectedEpoch: 2,
      });
      expect(tkDuringClean.status).toBe(409);
      expect(tkDuringClean.data.code).toBe('cleanup_in_progress');

      // Retry acquire_lease from device_a resumes cleanup, clears remaining 5 chunks, and atomically transitions epoch 2 -> 3
      const resumed = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: newChecksum,
        totalChunks: 1,
      });
      expect(resumed.status).toBe(200);
      expect(resumed.data.fenceEpoch).toBe(3);
      expect(resumed.data.resumedCleanup).toBe(true);
      expect(tables.store.project_chunks.size).toBe(0);
      expect(tables.store.sync_state.get(commitTokenRowId(projId, 1, 2))).toBeUndefined();
      expect(tables.store.sync_state.get(commitTokenRowId(projId, 1, 3)).deviceId).toBe('device_a');

      // Upload new chunk, then simulate lost supersession response: retry acquire_lease MUST resume without deleting new chunk
      const upAfter = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 3,
        headChecksum: newChecksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: newPayload, checksum: newChecksum, totalChunks: 1 }],
      });
      expect(upAfter.status).toBe(200);

      const lostRetry = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: newChecksum,
        totalChunks: 1,
      });
      expect(lostRetry.status).toBe(200);
      expect(lostRetry.data.resumed).toBe(true);
      expect(lostRetry.data.fenceEpoch).toBe(3);
      expect(tables.store.project_chunks.size).toBe(1);

      // Concurrent supersession race: two requests with expectedEpoch=3 -> exactly one wins
      const [supA, supB] = await Promise.all([
        callGatekeeper('user_a', {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          headChecksum: 'c'.repeat(64),
          totalChunks: 1,
          supersedeManifest: true,
          expectedEpoch: 3,
        }),
        callGatekeeper('user_a', {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          headChecksum: 'd'.repeat(64),
          totalChunks: 1,
          supersedeManifest: true,
          expectedEpoch: 3,
        }),
      ]);
      const statuses = [supA.status, supB.status].sort();
      expect(statuses).toEqual([200, 409]);
    });
  });

  describe('Phase 5.2.2C.3: Adversarial Cleanup Fencing & Epoch-Safe Finalisation', () => {
    it('A. rejects stale cleanup delTx after finalisation and preserves newly uploaded chunk at same deterministic row ID', async () => {
      const projId = 'p_race_ck';
      const oldChecksum = '1'.repeat(64);
      const newChecksum = '2'.repeat(64);

      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: oldChecksum,
        totalChunks: 1,
      });
      await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: oldChecksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: 'OLD_DATA', checksum: oldChecksum, totalChunks: 1 }],
      });

      // Place _e2 in __CLEANING__:device_a state manually (simulating Stage A committed)
      tables.store.sync_state.delete(commitTokenRowId(projId, 1, 1));
      tables.store.sync_state.set(commitTokenRowId(projId, 1, 2), {
        $id: commitTokenRowId(projId, 1, 2),
        deviceId: '__CLEANING__:device_a',
        userId: 'user_a',
        projectId: projId,
        lastSyncedRevision: 1,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 2,
        headChecksum: newChecksum,
        totalChunks: 1,
      });

      // Request A queries ck_0 and pauses right before delTx.createTransaction()
      let releaseRequestA!: () => void;
      const pausePromise = new Promise<void>((resolve) => {
        releaseRequestA = resolve;
      });
      let reqATriggered = false;
      const origCreateTx = tables.createTransaction.bind(tables);
      tables.createTransaction = async () => {
        if (!reqATriggered) {
          reqATriggered = true;
          // Restore createTransaction for Request B
          tables.createTransaction = origCreateTx;
          await pausePromise;
        }
        return origCreateTx();
      };

      const reqAPromise = callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: newChecksum,
        totalChunks: 1,
      });

      // Wait a tick so Request A has queried ck_0 and is paused before delTx
      await new Promise((r) => setTimeout(r, 10));

      // Request B runs to completion: deletes old ck_0, finalises _e2 -> _e3 (device_a)
      const reqBRes = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: newChecksum,
        totalChunks: 1,
      });
      expect(reqBRes.status).toBe(200);
      expect(reqBRes.data.fenceEpoch).toBe(3);

      // New upload writes NEW_DATA at the EXACT SAME deterministic row ID ck_0
      const upNew = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 3,
        headChecksum: newChecksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: 'NEW_DATA', checksum: newChecksum, totalChunks: 1 }],
      });
      expect(upNew.status).toBe(200);

      // Resume Request A: its delTx fence MUST fail atomically (404 on _e2) and preserve NEW_DATA!
      releaseRequestA();
      const reqARes = await reqAPromise;
      expect(reqARes.status).toBe(200);
      expect(reqARes.data.fenceEpoch).toBe(3);
      expect(reqARes.data.alreadyFinalized).toBe(true);

      const ck0 = tables.store.project_chunks.get(chunkRowId(projId, 1, 0));
      expect(ck0).toBeDefined();
      expect(ck0.chunkData).toBe('NEW_DATA');
      expect(ck0.checksum).toBe(newChecksum);
    });

    it('B & C. recovers from concurrent overlapping cleanup batches and concurrent finalisation', async () => {
      const projId = 'p_overlap';
      const oldChecksum = '3'.repeat(64);
      const newChecksum = '4'.repeat(64);

      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: oldChecksum,
        totalChunks: 30,
      });
      for (const [start, len] of [[0, 25], [25, 5]]) {
        await callGatekeeper('user_a', {
          action: 'upload_chunks',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          fenceEpoch: 1,
          headChecksum: oldChecksum,
          totalChunks: 30,
          chunks: Array.from({ length: len }, (_, k) => ({
            chunkIndex: start + k,
            chunkData: 'x',
            checksum: oldChecksum,
            totalChunks: 30,
          })),
        });
      }

      // Move to __CLEANING__:device_a at epoch 2
      tables.store.sync_state.delete(commitTokenRowId(projId, 1, 1));
      tables.store.sync_state.set(commitTokenRowId(projId, 1, 2), {
        $id: commitTokenRowId(projId, 1, 2),
        deviceId: '__CLEANING__:device_a',
        userId: 'user_a',
        projectId: projId,
        lastSyncedRevision: 1,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 2,
        headChecksum: newChecksum,
        totalChunks: 1,
      });

      // Concurrent overlapping cleanup + concurrent finalisation
      const [resA, resB] = await Promise.all([
        callGatekeeper('user_a', {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          headChecksum: newChecksum,
          totalChunks: 1,
        }),
        callGatekeeper('user_a', {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          headChecksum: newChecksum,
          totalChunks: 1,
        }),
      ]);

      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);
      expect(resA.data.fenceEpoch).toBe(3);
      expect(resB.data.fenceEpoch).toBe(3);
      expect(tables.store.project_chunks.size).toBe(0);
      expect(tables.store.sync_state.get(commitTokenRowId(projId, 1, 3)).deviceId).toBe('device_a');
      expect(tables.store.sync_state.get(commitTokenRowId(projId, 1, 4))).toBeUndefined();
    });

    it('D & E. preserves __CLEANING__ on batch tx failure, retries safely, and rejects stale finaliser when newer epoch exists', async () => {
      const projId = 'p_stale_fin';
      const oldChecksum = '5'.repeat(64);
      const newChecksum = '6'.repeat(64);

      await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: oldChecksum,
        totalChunks: 1,
      });
      await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: oldChecksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: 'stale', checksum: oldChecksum, totalChunks: 1 }],
      });

      tables.store.sync_state.delete(commitTokenRowId(projId, 1, 1));
      tables.store.sync_state.set(commitTokenRowId(projId, 1, 2), {
        $id: commitTokenRowId(projId, 1, 2),
        deviceId: '__CLEANING__:device_a',
        userId: 'user_a',
        projectId: projId,
        lastSyncedRevision: 1,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 2,
        headChecksum: newChecksum,
        totalChunks: 1,
      });

      // D. Simulate transient failure on batch delTx -> __CLEANING__ remains valid, retry succeeds
      const origUpdateTx = tables.updateTransaction.bind(tables);
      tables.updateTransaction = async (arg: any) => {
        if (arg.commit) {
          tables.updateTransaction = origUpdateTx;
          throw new Error('Transient DB error');
        }
        return origUpdateTx(arg);
      };
      await expect(
        callGatekeeper('user_a', {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'device_a',
          expectedBaseRevision: 0,
          targetRevision: 1,
          headChecksum: newChecksum,
          totalChunks: 1,
        })
      ).rejects.toThrow('Transient DB error');
      expect(tables.store.sync_state.get(commitTokenRowId(projId, 1, 2)).deviceId).toBe('__CLEANING__:device_a');

      // E. Stale finaliser: pause Request A right before Stage C finTx, replace _e2 with _e4 (newer manifest/device)
      let releaseFinA!: () => void;
      const pauseFin = new Promise<void>((r) => {
        releaseFinA = r;
      });
      let pausedOnFin = false;
      tables.updateTransaction = async (arg: any) => {
        const res = await origUpdateTx(arg);
        if (arg.commit && !pausedOnFin && tables.store.project_chunks.size === 0) {
          pausedOnFin = true;
          tables.updateTransaction = origUpdateTx;
          await pauseFin;
        }
        return res;
      };

      const staleFinPromise = callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: newChecksum,
        totalChunks: 1,
      });

      await new Promise((r) => setTimeout(r, 10));

      // Newer epoch 4 supersedes _e2 while Request A is paused before finTx
      tables.store.sync_state.delete(commitTokenRowId(projId, 1, 2));
      tables.store.sync_state.set(commitTokenRowId(projId, 1, 4), {
        $id: commitTokenRowId(projId, 1, 4),
        deviceId: 'device_b',
        userId: 'user_a',
        projectId: projId,
        lastSyncedRevision: 1,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 4,
        headChecksum: '7'.repeat(64),
        totalChunks: 1,
      });

      releaseFinA();
      const staleFinRes = await staleFinPromise;
      expect(staleFinRes.status).toBe(409);
      expect(staleFinRes.data.code).toBe('supersede_race_lost');
      // Newer epoch 4 is untouched
      expect(tables.store.sync_state.get(commitTokenRowId(projId, 1, 4)).deviceId).toBe('device_b');
    });

    it('F. fails closed on empty-suffix __CLEANING__:, wrong-device marker, and malformed marker', async () => {
      const projId = 'p_bad_marker';
      const checksum = '8'.repeat(64);

      // 1. Empty suffix __CLEANING__:
      tables.store.sync_state.set(commitTokenRowId(projId, 1, 1), {
        $id: commitTokenRowId(projId, 1, 1),
        deviceId: '__CLEANING__:',
        userId: 'user_a',
        projectId: projId,
        lastSyncedRevision: 1,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 1,
        headChecksum: checksum,
        totalChunks: 1,
      });

      const emptyRes = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: checksum,
        totalChunks: 1,
      });
      expect(emptyRes.status).toBe(409);
      expect(emptyRes.data.code).toBe('malformed_cleanup_marker');

      // 2. Wrong-device marker __CLEANING__:device_b
      tables.store.sync_state.set(commitTokenRowId(projId, 1, 1), {
        $id: commitTokenRowId(projId, 1, 1),
        deviceId: '__CLEANING__:device_b',
        userId: 'user_a',
        projectId: projId,
        lastSyncedRevision: 1,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 1,
        headChecksum: checksum,
        totalChunks: 1,
      });

      const wrongDevSup = await callGatekeeper('user_a', {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: checksum,
        totalChunks: 1,
        supersedeManifest: true,
        expectedEpoch: 1,
      });
      expect(wrongDevSup.status).toBe(403);

      const wrongDevUpload = await callGatekeeper('user_a', {
        action: 'upload_chunks',
        projectId: projId,
        deviceId: 'device_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: 1,
        headChecksum: checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: '{}', checksum, totalChunks: 1 }],
      });
      expect(wrongDevUpload.status).toBe(409);
      expect(wrongDevUpload.data.code).toBe('cleanup_in_progress');
    });
  });
});
});
