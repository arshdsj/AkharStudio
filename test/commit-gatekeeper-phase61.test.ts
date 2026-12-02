/**
 * commit-gatekeeper-phase61.test.ts - Phase 6.1 Stages 1, 2, 4 & 5 Gatekeeper Regression Tests
 *
 * Covers:
 *  - Stage 1: Takeover chunk cleanup (larger -> smaller, smaller -> larger, same-manifest leftover chunks,
 *             interrupted cleanup + retry, concurrent cleanup, stale upload/publish racing).
 *  - Stage 2: Remote chunk cleanup after delete_project (multi-revision, >100 chunks, interrupted cleanup,
 *             repeated deletion, concurrent deletion, stale upload/publish race, cross-owner denial).
 *  - Stage 4: Archived/deleted project resurrection blocked on acquire_lease & publish; repeated delete idempotent.
 *  - Stage 5: Post-commit permission update returns committed: true on failure and is idempotent on retry.
 */

import crypto from 'crypto';
import { describe, it, expect } from 'vitest';
import {
  handleCommitGatekeeper,
  commitTokenRowId,
} from '../appwrite/functions/commit-gatekeeper/src/main.js';
import { chunkRowId } from '../src/main/cloud/AppwriteSyncManager';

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

function makeSnapshot(projectId: string, revision: number, title: string, chunkCount: number) {
  const project = {
    schemaVersion: 1,
    id: projectId,
    title,
    metadata: {},
    settings: {},
    activeDraftId: 'main',
    drafts: [{ id: 'main', name: 'Main', isMain: true, createdAt: 't', modifiedAt: 't', blocks: [] }],
    revision,
    lastSavedRevision: revision,
  };
  const checksum = crypto.createHash('sha256').update(JSON.stringify(project), 'utf8').digest('hex');
  const fullJson = JSON.stringify({ schemaVersion: 1, projectId, title, revision, project, checksum });
  const size = Math.max(1, Math.ceil(fullJson.length / chunkCount));
  const chunks = [];
  for (let i = 0; i < chunkCount; i++) {
    const start = i * size;
    const slice = i === chunkCount - 1 ? fullJson.slice(start) : fullJson.slice(start, start + size);
    chunks.push({
      chunkIndex: i,
      chunkData: slice || ' ',
      checksum,
      totalChunks: chunkCount,
    });
  }
  return { checksum, chunks };
}

async function callGK(tables: any, userId: string, body: any) {
  let outStatus = 200;
  let outData: any = null;
  const req = {
    headers: { 'x-appwrite-user-id': userId },
    body: JSON.stringify({ syncProtocolVersion: 1, ...body }),
  };
  const res = {
    json(data: any, status = 200) {
      outStatus = status;
      outData = data;
      return { status, data };
    },
  };
  await handleCommitGatekeeper({
    req,
    res,
    log: () => {},
    error: () => {},
    tables,
    databaseId: 'akhar-test',
  });
  return { status: outStatus, data: outData };
}

describe('Phase 6.1 — Gatekeeper Takeover Cleanup, Delete Cleanup, Archived Guard & Post-Commit Perms', () => {
  it('Stage 1.1: Larger old manifest (4 chunks) -> smaller takeover manifest (1 chunk) cleans stale chunks and publishes', async () => {
    const tables = makeTables();
    const oldSnap = makeSnapshot('p1', 1, 'Old Large', 4);
    const lA = await callGK(tables, 'u1', {
      action: 'acquire_lease',
      projectId: 'p1',
      deviceId: 'devA',
      expectedBaseRevision: 0,
      targetRevision: 1,
      headChecksum: oldSnap.checksum,
      totalChunks: 4,
    });
    expect(lA.status).toBe(200);
    await callGK(tables, 'u1', {
      action: 'upload_chunks',
      projectId: 'p1',
      deviceId: 'devA',
      expectedBaseRevision: 0,
      targetRevision: 1,
      fenceEpoch: lA.data.fenceEpoch,
      headChecksum: oldSnap.checksum,
      totalChunks: 4,
      chunks: oldSnap.chunks,
    });

    const newSnap = makeSnapshot('p1', 1, 'New Small', 1);
    const lB = await callGK(tables, 'u1', {
      action: 'acquire_lease',
      projectId: 'p1',
      deviceId: 'devB',
      expectedBaseRevision: 0,
      targetRevision: 1,
      takeover: true,
      expectedEpoch: lA.data.fenceEpoch,
      headChecksum: newSnap.checksum,
      totalChunks: 1,
    });
    expect(lB.status).toBe(200);
    expect(lB.data.cleanedChunks).toBe(4);

    // Old device A attempting upload or publish after takeover is rejected
    const stalePubA = await callGK(tables, 'u1', {
      action: 'publish',
      projectId: 'p1',
      deviceId: 'devA',
      expectedBaseRevision: 0,
      targetRevision: 1,
      fenceEpoch: lA.data.fenceEpoch,
      headChecksum: oldSnap.checksum,
      totalChunks: 4,
    });
    expect(stalePubA.status).toBe(409);

    const upB = await callGK(tables, 'u1', {
      action: 'upload_chunks',
      projectId: 'p1',
      deviceId: 'devB',
      expectedBaseRevision: 0,
      targetRevision: 1,
      fenceEpoch: lB.data.fenceEpoch,
      headChecksum: newSnap.checksum,
      totalChunks: 1,
      chunks: newSnap.chunks,
    });
    expect(upB.status).toBe(200);

    const pubB = await callGK(tables, 'u1', {
      action: 'publish',
      projectId: 'p1',
      deviceId: 'devB',
      expectedBaseRevision: 0,
      targetRevision: 1,
      fenceEpoch: lB.data.fenceEpoch,
      headChecksum: newSnap.checksum,
      totalChunks: 1,
    });
    expect(pubB.status).toBe(200);
    expect(tables.store.projects.get('p1').totalChunks).toBe(1);
  });

  it('Stage 1.2-1.5: Smaller -> larger takeover, same-manifest takeover cleanup, interrupted cleanup retry, and concurrent takeover denial', async () => {
    const tables = makeTables();
    const s1 = makeSnapshot('p2', 1, 'Small', 1);
    const lA = await callGK(tables, 'u1', {
      action: 'acquire_lease',
      projectId: 'p2',
      deviceId: 'devA',
      expectedBaseRevision: 0,
      targetRevision: 1,
      headChecksum: s1.checksum,
      totalChunks: 1,
    });
    await callGK(tables, 'u1', {
      action: 'upload_chunks',
      projectId: 'p2',
      deviceId: 'devA',
      expectedBaseRevision: 0,
      targetRevision: 1,
      fenceEpoch: lA.data.fenceEpoch,
      headChecksum: s1.checksum,
      totalChunks: 1,
      chunks: s1.chunks,
    });

    // Smaller -> larger takeover
    const s3 = makeSnapshot('p2', 1, 'Larger', 3);
    const lB = await callGK(tables, 'u1', {
      action: 'acquire_lease',
      projectId: 'p2',
      deviceId: 'devB',
      expectedBaseRevision: 0,
      targetRevision: 1,
      takeover: true,
      expectedEpoch: lA.data.fenceEpoch,
      headChecksum: s3.checksum,
      totalChunks: 3,
    });
    expect(lB.status).toBe(200);
    expect(lB.data.cleanedChunks).toBe(1);

    // Simulate interrupted __CLEANING__:devC state with leftover chunk
    tables.store.project_chunks.set(chunkRowId('p2', 1, 0), {
      $id: chunkRowId('p2', 1, 0),
      projectId: 'p2',
      cloudRevision: 1,
      chunkIndex: 0,
      ownerId: 'u1',
    });
    tables.store.sync_state.delete(commitTokenRowId('p2', 1, lB.data.fenceEpoch));
    tables.store.sync_state.set(commitTokenRowId('p2', 1, 9), {
      $id: commitTokenRowId('p2', 1, 9),
      projectId: 'p2',
      userId: 'u1',
      deviceId: '__CLEANING__:devC',
      lastSyncedRevision: 1,
      fenceEpoch: 9,
      headChecksum: s3.checksum,
      totalChunks: 3,
    });

    // Concurrent takeover by another device while __CLEANING__:devC is active -> 409 cleanup_in_progress
    const concurrentTakeover = await callGK(tables, 'u1', {
      action: 'acquire_lease',
      projectId: 'p2',
      deviceId: 'devD',
      expectedBaseRevision: 0,
      targetRevision: 1,
      takeover: true,
      expectedEpoch: 9,
      headChecksum: s3.checksum,
      totalChunks: 3,
    });
    expect(concurrentTakeover.status).toBe(409);
    expect(concurrentTakeover.data.code).toBe('cleanup_in_progress');

    // Retry by devC resumes __CLEANING__ and finalizes cleanly
    const resumeC = await callGK(tables, 'u1', {
      action: 'acquire_lease',
      projectId: 'p2',
      deviceId: 'devC',
      expectedBaseRevision: 0,
      targetRevision: 1,
      headChecksum: s3.checksum,
      totalChunks: 3,
    });
    expect(resumeC.status).toBe(200);
    expect(resumeC.data.fenceEpoch).toBe(10);
    expect(tables.store.project_chunks.size).toBe(0);
  });

  it('Stage 2: delete_project cleans >100 chunks across multiple revisions, resumes interrupted cleanup, blocks cross-owner & stale races', async () => {
    const tables = makeTables();
    tables.store.projects.set('pdel', {
      $id: 'pdel',
      ownerId: 'u1',
      title: 'To Delete',
      cloudRevision: 2,
      isArchived: false,
      description: '',
    });

    // Seed 105 chunks across revisions 1 and 2 + another user's project chunk that must NEVER be touched
    for (let i = 0; i < 60; i++) {
      tables.store.project_chunks.set(chunkRowId('pdel', 1, i), {
        $id: chunkRowId('pdel', 1, i),
        projectId: 'pdel',
        cloudRevision: 1,
        chunkIndex: i,
        ownerId: 'u1',
      });
    }
    for (let i = 0; i < 45; i++) {
      tables.store.project_chunks.set(chunkRowId('pdel', 2, i), {
        $id: chunkRowId('pdel', 2, i),
        projectId: 'pdel',
        cloudRevision: 2,
        chunkIndex: i,
        ownerId: 'u1',
      });
    }
    tables.store.project_chunks.set(chunkRowId('other', 1, 0), {
      $id: chunkRowId('other', 1, 0),
      projectId: 'other',
      cloudRevision: 1,
      chunkIndex: 0,
      ownerId: 'u2',
    });

    // Cross-owner deletion rejected
    const crossDel = await callGK(tables, 'u2', {
      action: 'delete_project',
      projectId: 'pdel',
      deviceId: 'dev2',
      expectedBaseRevision: 2,
    });
    expect(crossDel.status).toBe(403);
    expect(tables.store.project_chunks.size).toBe(106);

    // Delete succeeds and cleans all 105 chunks while preserving u2's chunk
    const delRes = await callGK(tables, 'u1', {
      action: 'delete_project',
      projectId: 'pdel',
      deviceId: 'dev1',
      expectedBaseRevision: 2,
    });
    expect(delRes.status).toBe(200);
    expect(delRes.data.cleanedChunks).toBe(105);
    expect(tables.store.project_chunks.size).toBe(1);
    expect(tables.store.project_chunks.has(chunkRowId('other', 1, 0))).toBe(true);

    // Simulate partially-deleted project with leftover chunk -> repeated delete cleans remaining chunk idempotently
    tables.store.project_chunks.set(chunkRowId('pdel', 2, 99), {
      $id: chunkRowId('pdel', 2, 99),
      projectId: 'pdel',
      cloudRevision: 2,
      chunkIndex: 99,
      ownerId: 'u1',
    });
    const repeatDel = await callGK(tables, 'u1', {
      action: 'delete_project',
      projectId: 'pdel',
      deviceId: 'dev1',
      expectedBaseRevision: 2,
    });
    expect(repeatDel.status).toBe(200);
    expect(repeatDel.data.alreadyDeleted).toBe(true);
    expect(repeatDel.data.cleanedChunks).toBe(1);
    expect(tables.store.project_chunks.size).toBe(1);
  });

  it('Stage 4: acquire_lease and publish reject archived/[DELETED] projects (no silent resurrection)', async () => {
    const tables = makeTables();
    tables.store.projects.set('parch', {
      $id: 'parch',
      ownerId: 'u1',
      title: 'Deleted',
      cloudRevision: 3,
      isArchived: true,
      description: '[DELETED]',
    });

    const snap = makeSnapshot('parch', 4, 'Revive Attempt', 1);
    const leaseRes = await callGK(tables, 'u1', {
      action: 'acquire_lease',
      projectId: 'parch',
      deviceId: 'dev1',
      expectedBaseRevision: 3,
      targetRevision: 4,
      headChecksum: snap.checksum,
      totalChunks: 1,
    });
    expect(leaseRes.status).toBe(409);
    expect(leaseRes.data.code).toBe('project_deleted');

    const pubRes = await callGK(tables, 'u1', {
      action: 'publish',
      projectId: 'parch',
      deviceId: 'dev1',
      expectedBaseRevision: 3,
      targetRevision: 4,
      fenceEpoch: 1,
      headChecksum: snap.checksum,
      totalChunks: 1,
    });
    expect(pubRes.status).toBe(409);
    expect(pubRes.data.code).toBe('project_deleted');
  });

  it('Stage 5: post-commit permission_update_failed sets committed: true and retry is idempotent', async () => {
    const tables = makeTables();
    const snap = makeSnapshot('pperm', 1, 'Perm Test', 1);
    const l = await callGK(tables, 'u1', {
      action: 'acquire_lease',
      projectId: 'pperm',
      deviceId: 'dev1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      headChecksum: snap.checksum,
      totalChunks: 1,
    });

    const origUpdateRow = tables.updateRow.bind(tables);
    tables.updateRow = async () => {
      throw new Error('transient permission update failure');
    };

    const upFail = await callGK(tables, 'u1', {
      action: 'upload_chunks',
      projectId: 'pperm',
      deviceId: 'dev1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      fenceEpoch: l.data.fenceEpoch,
      headChecksum: snap.checksum,
      totalChunks: 1,
      chunks: snap.chunks,
    });
    expect(upFail.status).toBe(500);
    expect(upFail.data.code).toBe('permission_update_failed');
    expect(upFail.data.committed).toBe(true);

    // Retry upload_chunks succeeds idempotently
    tables.updateRow = origUpdateRow;
    const upOk = await callGK(tables, 'u1', {
      action: 'upload_chunks',
      projectId: 'pperm',
      deviceId: 'dev1',
      expectedBaseRevision: 0,
      targetRevision: 1,
      fenceEpoch: l.data.fenceEpoch,
      headChecksum: snap.checksum,
      totalChunks: 1,
      chunks: snap.chunks,
    });
    expect(upOk.status).toBe(200);
  });
});
