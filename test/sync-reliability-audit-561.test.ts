/**
 * sync-reliability-audit-561.test.ts - Phase 5.6.1 Independent Sync Reliability Audit & Gap Closure Tests
 *
 * Covers Parts A-E:
 *  A. Context-sensitive error classification (404 across delete/reconcile/download/lease/upload_chunks/publish, 409 fencing, 401/403).
 *  B. Timed-out unresolved requests, single-flight non-overlap, unrelated project progress, cross-epoch/account key isolation.
 *  C. Remote publish succeeded + markUploadCommitted failed -> retry verifies & acks without republishing.
 *  D. 401 auth_expired recovery preserves retryCount, triggers serialized restoreSession(), prevents infinite auth loops.
 *  E. Queue fairness: permanent failure + healthy items, 30+ item queue processing.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';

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

import { classifySyncError } from '../src/main/cloud/syncErrorClassifier';
import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import { AppwriteSyncManager } from '../src/main/cloud/AppwriteSyncManager';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { createProjectSnapshot, chunkSnapshot, DEFAULT_CHUNK_SIZE } from '../src/main/cloud/ProjectSnapshotManager';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mockAuthenticatedUser(
  cloud: AppwriteCloudManager,
  user: { id: string; email: string; name: string; emailVerification: boolean },
  cookieVal = '{"a_session":"cookie"}'
) {
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: { get: (h: string) => (h.toLowerCase() === 'x-fallback-cookies' ? cookieVal : null) },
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

describe('Phase 5.6.1 — Sync Reliability Audit & Gap Closure', () => {
  let tempDir: string;
  let userDataDir: string;
  let dbDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-561-'));
    userDataDir = path.join(tempDir, 'ud');
    dbDir = path.join(tempDir, 'db');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.useRealTimers();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('A1. Context-sensitive 404 & 409 classification across delete, reconcile, download, lease, upload_chunks, publish', () => {
    const notFoundErr = { statusCode: 404, body: { code: 'row_not_found', error: 'Document not found' } };

    // Expected absence on delete -> terminal (never retry forever)
    expect(classifySyncError(notFoundErr, { phase: 'delete' }).disposition).toBe('terminal');
    // Remote head missing during ambiguous publish reconciliation -> retryable (publish did not commit)
    expect(classifySyncError(notFoundErr, { phase: 'reconcile' }).disposition).toBe('retryable');
    // Remote project head missing during download -> terminal
    expect(classifySyncError(notFoundErr, { phase: 'download' }).disposition).toBe('terminal');
    // Missing chunks or incomplete metadata during download -> retryable
    expect(
      classifySyncError(new Error('No snapshot chunks found for project p1 r2'), { phase: 'download' }).disposition
    ).toBe('retryable');
    expect(
      classifySyncError(new Error('Remote project metadata invalid: missing or invalid headChecksum'), {
        phase: 'download',
      }).disposition
    ).toBe('retryable');
    // Missing project/lease during upload pipeline -> terminal
    expect(classifySyncError(notFoundErr, { phase: 'lease' }).disposition).toBe('terminal');
    expect(classifySyncError(notFoundErr, { phase: 'upload_chunks' }).disposition).toBe('terminal');
    expect(classifySyncError(notFoundErr, { phase: 'publish' }).disposition).toBe('terminal');

    // 409 fencing codes -> stale_revision_fencing / conflict
    for (const code of [
      'stale_base_revision',
      'lease_fenced',
      'revision_conflict',
      'stale_fence_epoch',
      'already_published',
      'lease_held_by_other_device',
    ]) {
      const c = classifySyncError({ statusCode: 409, body: { code, error: code } }, { phase: 'publish' });
      expect(c.category).toBe('stale_revision_fencing');
      expect(c.disposition).toBe('conflict');
    }

    // 401 -> auth_required, 403 -> terminal
    expect(classifySyncError({ statusCode: 401, message: 'Unauthorized' }, { phase: 'lease' }).disposition).toBe(
      'auth_required'
    );
    expect(classifySyncError({ statusCode: 403, message: 'Forbidden' }, { phase: 'lease' }).disposition).toBe(
      'terminal'
    );
  });

  it('A2. deleteRemoteProject treats remote 404 as already absent and cleans up tombstone & queue item', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const p1 = createDefaultProject();
    p1.title = 'Delete 404';
    db.createProject(p1, 'u1');
    db.saveProject(p1, 'u1');
    db.deleteProject(p1.id, 'u1');

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockResolvedValue({
          statusCode: 404,
          body: { success: false, code: 'row_not_found', error: 'Project not found' },
        }),
      },
    });

    const res = await sync.processSyncQueue();
    expect(res.errors).toEqual([]);
    expect(res.processed).toBeGreaterThanOrEqual(1);
    expect(db.getAllSyncQueueItems()).toHaveLength(0);

    sync.dispose();
    db.close();
  });

  it('B. Timed-out unresolved op keeps same-epoch retry blocked, lets unrelated projects proceed, and isolates keys across accounts/epochs', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'uA', email: 'a@test.com', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.com', password: 'Password123!' });

    const projA = createDefaultProject();
    projA.title = 'Hung A';
    const projB = createDefaultProject();
    projB.title = 'Healthy B';
    db.createProject(projA, 'uA');
    db.saveProject(projA, 'uA');
    db.createProject(projB, 'uA');
    db.saveProject(projB, 'uA');

    const hungLeaseA = createDeferred<any>();
    let leaseACalls = 0;

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      requestTimeoutMs: 25,
      jitterRandomFn: () => 0,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          if (payload.projectId === projA.id && payload.action === 'acquire_lease') {
            leaseACalls++;
            if (leaseACalls === 1) {
              return hungLeaseA.promise;
            }
            return { statusCode: 200, body: { success: true, fenceEpoch: 2 } };
          }
          if (payload.action === 'acquire_lease') {
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          return { statusCode: 200, body: { success: true, cloudRevision: 1 } };
        }),
      },
    });

    // Pass 1: projA times out on acquire_lease, projB still succeeds!
    const pass1 = await sync.processSyncQueue();
    expect(pass1.processed).toBe(1); // projB completed
    expect(leaseACalls).toBe(1);

    // Force projA's nextRetryAt to past while hungLeaseA is STILL unresolved
    const qA = db.getAllSyncQueueItems().find((q) => q.projectId === projA.id)!;
    db.updateSyncQueueItem(qA.id, { nextRetryAt: new Date(Date.now() - 1000).toISOString() });

    // Pass 2: same epoch -> inFlightRemoteOps prevents overlapping network call for projA
    await sync.processSyncQueue();
    expect(leaseACalls).toBe(1);

    // Logout and log back in as uA (new authEpoch): must NOT collide with previous epoch's hung key
    await cloud.logout();
    mockAuthenticatedUser(cloud, { id: 'uA', email: 'a@test.com', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.com', password: 'Password123!' });

    const qA2 = db.getAllSyncQueueItems().find((q) => q.projectId === projA.id)!;
    db.updateSyncQueueItem(qA2.id, { nextRetryAt: new Date(Date.now() - 1000).toISOString() });
    const passNewEpoch = await sync.processSyncQueue();
    expect(passNewEpoch.processed).toBe(1); // New epoch is not blocked by old epoch's hung key!

    // Clean up hung promise
    hungLeaseA.resolve({ statusCode: 500, body: { success: false } });
    await Promise.resolve();

    sync.dispose();
    db.close();
  });

  it('C. Remote publish succeeds + markUploadCommitted fails -> retry verifies & acks without republishing', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const proj = createDefaultProject();
    proj.title = 'Atomicity';
    db.createProject(proj, 'u1');
    db.saveProject(proj, 'u1');

    const targetSnapshot = createProjectSnapshot({ ...proj, revision: 1 });
    const targetChunks = chunkSnapshot(targetSnapshot, DEFAULT_CHUNK_SIZE, 'u1');

    let remoteHead: any = null;
    let publishCalls = 0;
    let leaseCalls = 0;

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      jitterRandomFn: () => 0,
      customTablesDB: {
        listRows: vi.fn().mockImplementation(async (_dbId: string, coll: string) => {
          if (coll === 'project_chunks' && remoteHead) {
            return {
              rows: targetChunks.map((c) => ({
                ...c,
                $id: `chunk_${c.chunkIndex}`,
                ownerId: 'u1',
              })),
            };
          }
          return { rows: [] };
        }),
        getRow: vi.fn().mockImplementation(async () => {
          if (!remoteHead) throw { code: 404 };
          return remoteHead;
        }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          if (payload.action === 'acquire_lease') {
            leaseCalls++;
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          if (payload.action === 'upload_chunks') {
            return { statusCode: 200, body: { success: true } };
          }
          if (payload.action === 'publish') {
            publishCalls++;
            remoteHead = {
              $id: proj.id,
              ownerId: 'u1',
              cloudRevision: 1,
              headChecksum: targetSnapshot.checksum,
              totalChunks: targetChunks.length,
              contentUpdatedAt: new Date().toISOString(),
            };
            return { statusCode: 200, body: { success: true, cloudRevision: 1 } };
          }
          return { statusCode: 400, body: { success: false } };
        }),
      },
    });

    // Simulate SQLite failure on markUploadCommitted during Pass 1
    const origMark = db.markUploadCommitted.bind(db);
    const markSpy = vi.spyOn(db, 'markUploadCommitted').mockImplementationOnce(() => {
      throw new Error('SQLITE_BUSY: database is locked');
    });

    const pass1 = await sync.processSyncQueue();
    expect(pass1.processed).toBe(0);
    expect(publishCalls).toBe(1);
    const queuedAfterPass1 = db.getAllSyncQueueItems().filter((q) => q.projectId === proj.id);
    expect(queuedAfterPass1).toHaveLength(1);
    expect(queuedAfterPass1[0].status).toBe('pending');
    expect(db.getSyncState(proj.id)?.baseRevision).toBe(0);

    // Restore markUploadCommitted and force immediate retry
    markSpy.mockImplementation(origMark);
    db.updateSyncQueueItem(queuedAfterPass1[0].id, { nextRetryAt: new Date(Date.now() - 1000).toISOString() });

    const pass2 = await sync.processSyncQueue();
    expect(pass2.processed).toBe(1);
    expect(leaseCalls).toBe(1); // Did NOT acquire a new lease or republish r2!
    expect(publishCalls).toBe(1);
    expect(db.getPendingSyncQueue(10, 'u1')).toHaveLength(0);
    expect(db.getSyncState(proj.id)?.baseRevision).toBe(1);
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');

    sync.dispose();
    db.close();
  });

  it('D. 401 auth_expired preserves retryCount, triggers serialized restoreSession(), and prevents infinite auth loops', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const proj = createDefaultProject();
    proj.title = 'Auth Recovery';
    db.createProject(proj, 'u1');
    db.saveProject(proj, 'u1');

    let return401 = true;

    const origRestore = cloud.restoreSession.bind(cloud);
    const restoreSpy = vi.spyOn(cloud, 'restoreSession').mockImplementation(async () => {
      return401 = false;
      return origRestore();
    });

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async () => {
          if (return401) {
            return { statusCode: 401, body: { success: false, code: 'user_session_not_found', error: 'Session expired' } };
          }
          return { statusCode: 200, body: { success: true, fenceEpoch: 1, cloudRevision: 1 } };
        }),
      },
    });

    const pass1 = await sync.processSyncQueue();
    expect(pass1.processed).toBe(0);
    // Queue item preserved as pending with retryCount === 0 (never consumed retries!)
    const qAfter401 = db.getPendingSyncQueue(10, 'u1');
    expect(qAfter401).toHaveLength(1);
    expect(qAfter401[0].retryCount).toBe(0);

    // Wait for async triggerAuthRecovery -> restoreSession -> follow-up processSyncQueue
    await vi.waitFor(() => {
      expect(restoreSpy).toHaveBeenCalledTimes(1);
      expect(db.getPendingSyncQueue(10, 'u1')).toHaveLength(0);
    }, { timeout: 1000 });

    // Loop prevention: if 401 persists without advancing authEpoch, restoreSession is NOT called in a tight loop
    return401 = true;
    restoreSpy.mockImplementation(async () => {
      return { user: { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true }, state: 'authenticated' } as any;
    });
    const proj2 = createDefaultProject();
    proj2.title = 'Loop Guard';
    db.createProject(proj2, 'u1');
    db.saveProject(proj2, 'u1');
    await sync.processSyncQueue();
    await new Promise((r) => setTimeout(r, 40));
    expect(restoreSpy).toHaveBeenCalledTimes(2); // Once for epoch 1, once for epoch 2
    // Second 401 on the same epoch must NOT trigger another restoreSession
    await sync.processSyncQueue();
    await new Promise((r) => setTimeout(r, 40));
    expect(restoreSpy).toHaveBeenCalledTimes(2);

    sync.dispose();
    db.close();
  });

  it('E. Queue fairness: permanent 403 failure does not starve healthy items, and 30+ item queue drains cleanly', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const badProj = createDefaultProject();
    badProj.title = 'Forbidden';
    db.createProject(badProj, 'u1');
    db.saveProject(badProj, 'u1');

    for (let i = 0; i < 30; i++) {
      const p = createDefaultProject();
      p.title = `Healthy ${i}`;
      db.createProject(p, 'u1');
      db.saveProject(p, 'u1');
    }

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          if (payload.projectId === badProj.id) {
            return { statusCode: 403, body: { success: false, error: 'Forbidden' } };
          }
          return { statusCode: 200, body: { success: true, fenceEpoch: 1, cloudRevision: 1 } };
        }),
      },
    });

    const res = await sync.processSyncQueue();
    expect(res.processed).toBe(30);
    expect(db.getPendingSyncQueue(100, 'u1')).toHaveLength(0);

    const badRow = (db as any).db
      .prepare('SELECT status FROM cloud_sync_queue WHERE project_id = ?')
      .get(badProj.id);
    expect(badRow.status).toBe('failed');

    sync.dispose();
    db.close();
  });
});
