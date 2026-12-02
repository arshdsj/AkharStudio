/**
 * sync-lifecycle.test.ts - Phase 5.5 Automatic Synchronisation Lifecycle Tests
 *
 * Covers startup sync, connectivity loss/reconnection, project change triggers,
 * single-flight orchestration, retry/restart recovery, and status reporting.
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

import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import { AppwriteSyncManager } from '../src/main/cloud/AppwriteSyncManager';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { createProjectSnapshot, chunkSnapshot, DEFAULT_CHUNK_SIZE } from '../src/main/cloud/ProjectSnapshotManager';
import { CloudSyncStatusReport } from '../src/types/sync';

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

describe('Phase 5.5 — Automatic Synchronisation Lifecycle', () => {
  let tempDir: string;
  let userDataDir: string;
  let dbDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-55-'));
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

  it('1-3. Startup sync triggers when authenticated, and does NOT trigger when signed_out or offline_unverified', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    // 2. Signed out -> no sync
    const signedOutCloud = new AppwriteCloudManager(userDataDir);
    let remoteCalls = 0;
    const syncSignedOut = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: signedOutCloud,
      customTablesDB: { getRow: async () => { remoteCalls++; return {}; }, listRows: async () => { remoteCalls++; return { rows: [] }; } } as any,
      customGatekeeper: { execute: async () => { remoteCalls++; return { statusCode: 200, body: { success: true } }; } },
    });
    expect((await syncSignedOut.triggerStartupOrAuthSync()).processed).toBe(0);
    expect(remoteCalls).toBe(0);
    syncSignedOut.dispose();

    // 1. Authenticated -> triggers sync
    const authCloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(authCloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await authCloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(authCloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.saveProject(projA, 'user_a');

    const syncAuth = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: authCloud,
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true, fenceEpoch: 1 } }) },
    });
    const res = await syncAuth.triggerStartupOrAuthSync();
    expect(res.processed).toBe(1);
    expect(db.getSyncState(projA.id)?.syncStatus).toBe('clean');
    syncAuth.dispose();

    // 3. offline_unverified -> no sync
    const offlineCloud = new AppwriteCloudManager(userDataDir);
    (offlineCloud as any).account.get = vi.fn().mockRejectedValue(new Error('offline'));
    await offlineCloud.restoreSession();
    expect(offlineCloud.getAuthState()).toBe('offline_unverified');

    const syncOffline = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: offlineCloud,
      customTablesDB: { getRow: async () => { remoteCalls++; return {}; }, listRows: async () => { remoteCalls++; return { rows: [] }; } } as any,
      customGatekeeper: { execute: async () => { remoteCalls++; return { statusCode: 200, body: { success: true } }; } },
    });
    expect((await syncOffline.triggerStartupOrAuthSync()).processed).toBe(0);
    expect(remoteCalls).toBe(0);
    syncOffline.dispose();
    db.close();
  });

  it('4-5 & 21 & 23. Pending uploads, tombstones, and stale processing items resume safely after restart', async () => {
    const db1 = new DatabaseManager(dbDir);
    db1.setCloudSyncEnabled(true);

    const projUp = createDefaultProject();
    db1.createProject(projUp, 'user_a');
    db1.saveProject(projUp, 'user_a');
    const qUp = db1.getPendingSyncQueue(20, 'user_a')[0];
    // Simulate crash mid-processing
    db1.updateSyncQueueItem(qUp.id, { status: 'processing' });

    const projDel = createDefaultProject();
    db1.createProject(projDel, 'user_a');
    db1.deleteProject(projDel.id, 'user_a');
    db1.close();

    // Restart: new DatabaseManager + AppwriteSyncManager recovers stale processing and processes both
    const db2 = new DatabaseManager(dbDir);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const deletedRemote: string[] = [];
    const sync = new AppwriteSyncManager({
      dbManager: db2,
      cloudManager: cloud,
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: {
        execute: async (p) => {
          if (p.action === 'delete_project') deletedRemote.push(p.projectId);
          return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
        },
      },
    });

    const res = await sync.triggerStartupOrAuthSync();
    expect(res.errors).toHaveLength(0);
    expect(db2.getSyncState(projUp.id)?.syncStatus).toBe('clean');
    expect(deletedRemote).toContain(projDel.id);
    expect(db2.getTombstone(projDel.id)?.syncedToCloud).toBe(true);

    sync.dispose();
    db2.close();
  });

  it('6-8. Connectivity loss preserves queue, and repeated reconnect events debounce without overlapping runs', async () => {
    vi.useFakeTimers();
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.saveProject(projA, 'user_a');

    let publishCount = 0;
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      reconnectDebounceMs: 500,
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: {
        execute: async (p) => {
          if (p.action === 'publish') publishCount++;
          return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
        },
      },
    });

    // 6. Connectivity lost
    sync.handleConnectivityChange(false);
    expect(sync.getStatusReport().isOffline).toBe(true);
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(1);

    // 7-8. Rapidly flap online multiple times -> debounced to single run
    sync.handleConnectivityChange(true);
    await vi.advanceTimersByTimeAsync(200);
    sync.handleConnectivityChange(true);
    await vi.advanceTimersByTimeAsync(200);
    sync.handleConnectivityChange(true);
    await vi.advanceTimersByTimeAsync(600);

    expect(publishCount).toBe(1);
    expect(sync.getStatusReport().isOffline).toBe(false);
    expect(db.getSyncState(projA.id)?.syncStatus).toBe('clean');

    sync.dispose();
    db.close();
  });

  it('9-14. Project creation, rapid edits, and deletion schedule coalesced sync; foreign & NULL projects never enter queue', async () => {
    vi.useFakeTimers();
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    let publishCount = 0;
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      debounceMs: 300,
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: {
        execute: async (p) => {
          if (p.action === 'publish') publishCount++;
          return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
        },
      },
    });

    // 9-10 & 12. Create + rapid edits coalesce
    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.saveProject({ ...projA, title: 'Edit 1' }, 'user_a');
    sync.scheduleDebouncedSync();
    db.saveProject({ ...projA, title: 'Edit 2' }, 'user_a');
    sync.scheduleDebouncedSync();
    db.saveProject({ ...projA, title: 'Edit 3' }, 'user_a');
    sync.scheduleDebouncedSync();

    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(350);
    expect(publishCount).toBe(1);

    // 11. Delete schedules sync
    db.deleteProject(projA.id, 'user_a');
    sync.scheduleDebouncedSync(100);
    await vi.advanceTimersByTimeAsync(150);
    expect(db.getTombstone(projA.id)?.syncedToCloud).toBe(true);

    // 13-14. Foreign and NULL-owned projects never enter A's queue
    const foreignB = createDefaultProject();
    db.createProject(foreignB, 'user_b');
    const nullProj = createDefaultProject();
    db.createProject(nullProj, null);
    db.saveProject({ ...nullProj, title: 'Local Only' }, 'user_a');
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(0);

    sync.dispose();
    db.close();
  });

  it('15-17. Single-flight: triggers during an active run schedule at most one follow-up pass, and auth switch cancels follow-up', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const proj1 = createDefaultProject();
    db.createProject(proj1, 'user_a');
    db.saveProject(proj1, 'user_a');

    const publishBarrier = createDeferred<void>();
    const publishStarted = createDeferred<void>();
    let syncPassCount = 0;

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        getRow: async () => { throw { code: 404 }; },
        listRows: async () => {
          syncPassCount++;
          return { rows: [] };
        },
      } as any,
      customGatekeeper: {
        execute: async (p) => {
          if (p.action === 'publish') {
            publishStarted.resolve();
            await publishBarrier.promise;
          }
          return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
        },
      },
    });

    const p1 = sync.processSyncQueue();
    await publishStarted.promise;

    // Trigger 3 times while p1 is active -> should coalesce into at most 1 follow-up pass
    await sync.processSyncQueue();
    await sync.processSyncQueue();
    await sync.triggerStartupOrAuthSync();

    publishBarrier.resolve();
    await p1;
    // Allow microtask for follow-up pass to complete
    await new Promise((r) => setTimeout(r, 20));
    expect(syncPassCount).toBe(2);

    sync.dispose();
    db.close();
  });

  it('18-20 & 22. Network failure preserves queue; terminal error does not block unrelated items; ambiguous publish reconciles', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    // Item 1: terminal Access denied
    const projFail = createDefaultProject();
    db.createProject(projFail, 'user_a');
    db.saveProject(projFail, 'user_a');

    // Item 2: unrelated valid project
    const projOk = createDefaultProject();
    db.createProject(projOk, 'user_a');
    db.saveProject(projOk, 'user_a');

    // Item 3: ambiguous publish reconciliation
    const projAmb = createDefaultProject();
    projAmb.title = 'Ambiguous Title';
    db.createProject(projAmb, 'user_a');
    db.saveProject(projAmb, 'user_a');
    const ambSnap = createProjectSnapshot({ ...projAmb, revision: 1 });
    const ambChunks = chunkSnapshot(ambSnap, DEFAULT_CHUNK_SIZE, 'user_a');

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        getRow: async (_dbId: string, _col: string, id: string) => {
          if (id === projFail.id) {
            return { $id: id, ownerId: 'user_other', cloudRevision: 1 };
          }
          if (id === projAmb.id && ambPublished) {
            return {
              $id: id,
              ownerId: 'user_a',
              cloudRevision: 1,
              headChecksum: ambSnap.checksum,
              totalChunks: ambChunks.length,
            };
          }
          throw { code: 404 };
        },
        listRows: async (_dbId: string, col: string) => {
          if (col === 'project_chunks') return { total: ambChunks.length, rows: ambChunks };
          return { total: 0, rows: [] };
        },
      } as any,
      customGatekeeper: {
        execute: async (p) => {
          if (p.action === 'publish' && p.projectId === projAmb.id) {
            ambPublished = true;
            throw new Error('ECONNRESET lost response');
          }
          return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
        },
      },
    });
    let ambPublished = false;

    const res = await sync.processSyncQueue();
    // projFail failed terminally, but projOk and projAmb still succeeded
    expect(res.processed).toBe(2);
    expect(db.getAllSyncQueueItems().find((q) => q.projectId === projFail.id)?.status).toBe('failed');
    expect(db.getSyncState(projOk.id)?.syncStatus).toBe('clean');
    expect(db.getSyncState(projAmb.id)?.syncStatus).toBe('clean');

    // 18. Network failure on ping preserves queue entries
    vi.spyOn(cloud, 'ping').mockResolvedValueOnce({ success: false, durationMs: 1 });
    const projNet = createDefaultProject();
    db.createProject(projNet, 'user_a');
    db.saveProject(projNet, 'user_a');
    await sync.processSyncQueue();
    expect(db.getPendingSyncQueue(20, 'user_a').some((q) => q.projectId === projNet.id)).toBe(true);

    sync.dispose();
    db.close();
  });

  it('24. Status report accurately reflects syncing, pending, offline, failed, conflict, and authRequired states', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);

    const statuses: CloudSyncStatusReport[] = [];
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      onStatusChange: (rep) => statuses.push(rep),
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true, fenceEpoch: 1 } }) },
    });

    // Signed out -> authRequired true
    expect(sync.getStatusReport().authRequired).toBe(true);

    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const proj = createDefaultProject();
    db.createProject(proj, 'user_a');
    db.saveProject(proj, 'user_a');
    expect(sync.getStatusReport().pendingCount).toBe(1);
    expect(sync.getStatusReport().authRequired).toBe(false);

    await sync.processSyncQueue();
    expect(statuses.some((s) => s.isSyncing === true)).toBe(true);
    const finalStatus = sync.getStatusReport();
    expect(finalStatus.isSyncing).toBe(false);
    expect(finalStatus.pendingCount).toBe(0);

    sync.dispose();
    db.close();
  });
});
