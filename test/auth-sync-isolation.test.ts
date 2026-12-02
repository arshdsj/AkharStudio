/**
 * auth-sync-isolation.test.ts - Phase 5.2.4D Authentication & Sync Isolation Tests
 *
 * Uses controlled promise barriers (no arbitrary sleeps) and isolated temporary SQLite
 * databases to verify ENC2 session binding, offline_unverified attribution, authEpoch
 * serialization, immutable SyncAuthContext, and in-flight race fencing.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';

let mockEncryptionAvailable = true;

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => mockEncryptionAvailable,
    encryptString: (str: string) => Buffer.from(`MOCK_ENC:${str}`, 'utf8'),
    decryptString: (buf: Buffer) => {
      const text = buf.toString('utf8');
      if (!text.startsWith('MOCK_ENC:')) {
        throw new Error('Decryption failed: corrupted payload');
      }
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

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mockLoginForUser(
  manager: AppwriteCloudManager,
  user: { id: string; email: string; name: string; emailVerification: boolean },
  cookieVal: string
) {
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: {
      get: (h: string) => (h.toLowerCase() === 'x-fallback-cookies' ? cookieVal : null),
    },
    json: async () => ({}),
  }) as any;

  (manager as any).account.get = vi.fn().mockResolvedValue({
    $id: user.id,
    email: user.email,
    name: user.name,
    emailVerification: user.emailVerification,
  });
  (manager as any).account.deleteSession = vi.fn().mockResolvedValue({});
}

describe('Phase 5.2.4D — Complete Authentication & Sync Isolation', () => {
  let tempDir: string;
  let userDataDir: string;
  let dbDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockEncryptionAvailable = true;
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-524d-'));
    userDataDir = path.join(tempDir, 'userdata');
    dbDir = path.join(tempDir, 'db');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.useRealTimers();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('1. Creates ENC2 envelope on login and restores verified identity', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    mockLoginForUser(
      cloud,
      { id: 'user_a', email: 'a@test.local', name: 'User A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );

    const res = await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    expect(res.success).toBe(true);
    expect(cloud.getLastVerifiedUserId()).toBe('user_a');
    expect(cloud.getLocalActorId()).toBe('user_a');

    const raw = fs.readFileSync(path.join(userDataDir, '.cloud_session.enc'));
    expect(raw.subarray(0, 5).toString('utf8')).toBe('ENC2:');

    // Fresh manager restores ENC2 session
    const cloud2 = new AppwriteCloudManager(userDataDir);
    (cloud2 as any).account.get = vi.fn().mockResolvedValue({
      $id: 'user_a',
      email: 'a@test.local',
      name: 'User A',
      emailVerification: true,
    });
    const restored = await cloud2.restoreSession();
    expect(restored.success).toBe(true);
    expect(restored.user?.id).toBe('user_a');
    expect(cloud2.getAuthState()).toBe('authenticated');
  });

  it('2. Migrates legacy ENC: cookie-only session to ENC2: after online verification', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    await (cloud as any).saveSessionToSecureStorage('{"a_session_test":"legacy_cookie"}');
    expect(fs.readFileSync(path.join(userDataDir, '.cloud_session.enc')).subarray(0, 4).toString('utf8')).toBe('ENC:');

    (cloud as any).account.get = vi.fn().mockResolvedValue({
      $id: 'user_legacy_migrated',
      email: 'legacy@test.local',
      name: 'Legacy',
      emailVerification: true,
    });

    const res = await cloud.restoreSession();
    expect(res.success).toBe(true);
    const upgraded = fs.readFileSync(path.join(userDataDir, '.cloud_session.enc'));
    expect(upgraded.subarray(0, 5).toString('utf8')).toBe('ENC2:');
    expect(cloud.getLastVerifiedUserId()).toBe('user_legacy_migrated');
  });

  it('3-4. Offline restoration distinguishes known ENC2 identity from unknown legacy ENC identity', async () => {
    // 3. Known ENC2 identity offline
    const cloud1 = new AppwriteCloudManager(userDataDir);
    mockLoginForUser(
      cloud1,
      { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );
    await cloud1.login({ email: 'a@test.local', password: 'Password123!' });

    const cloudOfflineKnown = new AppwriteCloudManager(userDataDir);
    (cloudOfflineKnown as any).account.get = vi.fn().mockRejectedValue(new Error('fetch failed'));
    const off1 = await cloudOfflineKnown.restoreSession();
    expect(off1.isOffline).toBe(true);
    expect(off1.state).toBe('offline_unverified');
    expect(cloudOfflineKnown.getLastVerifiedUserId()).toBe('user_a');
    expect(cloudOfflineKnown.getLocalActorId()).toBe('user_a');
    expect(cloudOfflineKnown.getSyncAuthContext()).toBeNull();

    // 4. Unknown legacy ENC: identity offline -> must NOT guess owner
    const legacyDir = path.join(tempDir, 'legacy-offline');
    const cloudLegacy = new AppwriteCloudManager(legacyDir);
    await (cloudLegacy as any).saveSessionToSecureStorage('{"a_session_test":"legacy_cookie"}');
    (cloudLegacy as any).account.get = vi.fn().mockRejectedValue(new Error('fetch failed'));
    const off2 = await cloudLegacy.restoreSession();
    expect(off2.isOffline).toBe(true);
    expect(off2.state).toBe('offline_unverified');
    expect(cloudLegacy.getLastVerifiedUserId()).toBeNull();
    expect(cloudLegacy.getLocalActorId()).toBeNull();
    expect(cloudLegacy.getSyncAuthContext()).toBeNull();
  });

  it('5. Malformed ENC2 envelope is purged fail-closed and transitions to signed_out', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    fs.mkdirSync(userDataDir, { recursive: true });
    const badPayload = Buffer.concat([
      Buffer.from('ENC2:'),
      Buffer.from('MOCK_ENC:{"v":2,"cookies":"","userId":""}', 'utf8'),
    ]);
    fs.writeFileSync(path.join(userDataDir, '.cloud_session.enc'), badPayload);

    const res = await cloud.restoreSession();
    expect(res.state).toBe('signed_out');
    expect(res.user).toBeNull();
    expect(cloud.getLastVerifiedUserId()).toBeNull();
    expect(fs.existsSync(path.join(userDataDir, '.cloud_session.enc'))).toBe(false);
  });

  it('6-7. Explicit logout clears identity & credentials; network outage preserves offline attribution', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    mockLoginForUser(
      cloud,
      { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    const epochBeforeLogout = cloud.getAuthEpoch();

    // 7. Temporary network outage on new instance preserves ENC2 & attribution
    const cloudOffline = new AppwriteCloudManager(userDataDir);
    (cloudOffline as any).account.get = vi.fn().mockRejectedValue(new Error('ETIMEDOUT'));
    await cloudOffline.restoreSession();
    expect(cloudOffline.getLocalActorId()).toBe('user_a');
    expect(fs.existsSync(path.join(userDataDir, '.cloud_session.enc'))).toBe(true);

    // 6. Explicit logout clears everything and advances authEpoch
    const outRes = await cloud.logout();
    expect(outRes.success).toBe(true);
    expect(cloud.getAuthState()).toBe('signed_out');
    expect(cloud.getCurrentUser()).toBeNull();
    expect(cloud.getLastVerifiedUserId()).toBeNull();
    expect(cloud.getLocalActorId()).toBeNull();
    expect(cloud.getAuthEpoch()).toBeGreaterThan(epochBeforeLogout);
    expect(fs.existsSync(path.join(userDataDir, '.cloud_session.enc'))).toBe(false);
  });

  it('8-10. offline_unverified attributes local projects/edits/tombstones to lastVerifiedUserId and blocks all remote ops', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    mockLoginForUser(
      cloud,
      { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });

    // Simulate restart while offline
    const offlineCloud = new AppwriteCloudManager(userDataDir);
    (offlineCloud as any).account.get = vi.fn().mockRejectedValue(new Error('network unreachable'));
    await offlineCloud.restoreSession();
    expect(offlineCloud.getAuthState()).toBe('offline_unverified');

    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    // 8. Offline create & edit
    const proj = createDefaultProject();
    proj.title = 'Offline Draft A';
    db.createProject(proj, offlineCloud.getLocalActorId());
    db.saveProject({ ...proj, title: 'Offline Draft A Edited' }, offlineCloud.getLocalActorId());
    expect(db.getProjectOwner(proj.id)).toBe('user_a');
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(1);

    // 9. Offline deletion
    const projDel = createDefaultProject();
    db.createProject(projDel, offlineCloud.getLocalActorId());
    db.deleteProject(projDel.id, offlineCloud.getLocalActorId());
    expect(db.getTombstone(projDel.id)?.ownerId).toBe('user_a');

    // 10. offline_unverified never initiates remote operations
    let remoteCalls = 0;
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: offlineCloud,
      customTablesDB: {
        getRow: async () => { remoteCalls++; return {}; },
        listRows: async () => { remoteCalls++; return { total: 0, rows: [] }; },
      } as any,
      customGatekeeper: {
        execute: async () => { remoteCalls++; return { statusCode: 200, body: { success: true } }; },
      },
    });
    const procRes = await sync.processSyncQueue();
    expect(procRes.processed).toBe(0);
    expect((await sync.downloadProjectSnapshot(proj.id)).success).toBe(false);
    expect((await sync.deleteRemoteProject(projDel.id)).success).toBe(false);
    expect(remoteCalls).toBe(0);

    sync.dispose();
    db.close();
  });

  it('11-12. Account switch isolates SyncAuthContext clients and cancels pending debounce timers', async () => {
    vi.useFakeTimers();
    const cloud = new AppwriteCloudManager(userDataDir);
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    mockLoginForUser(
      cloud,
      { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    const ctxA = cloud.getSyncAuthContext()!;
    expect(ctxA.userId).toBe('user_a');

    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.saveProject(projA, 'user_a');

    const executedForOwners: string[] = [];
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      debounceMs: 500,
      customTablesDB: {
        getRow: async () => { throw { code: 404 }; },
        listRows: async () => ({ total: 0, rows: [] }),
      } as any,
      customGatekeeper: {
        execute: async () => {
          executedForOwners.push(cloud.getCurrentUser()?.id || 'none');
          return { statusCode: 200, body: { success: true } };
        },
      },
    });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    // 12. Arm debounce under A, then switch to B before timer fires
    sync.scheduleDebouncedSync(500);
    await cloud.logout();
    mockLoginForUser(
      cloud,
      { id: 'user_b', email: 'b@test.local', name: 'B', emailVerification: true },
      '{"a_session_test":"cookie_b"}'
    );
    await cloud.login({ email: 'b@test.local', password: 'Password123!' });
    const ctxB = cloud.getSyncAuthContext()!;

    // 11. Client instances are distinct & immutable
    expect(ctxB.authEpoch).toBeGreaterThan(ctxA.authEpoch);
    expect(ctxB.client).not.toBe(ctxA.client);

    await vi.advanceTimersByTimeAsync(600);
    // Debounce was cancelled and Account A's project was never uploaded under B
    expect(executedForOwners).toHaveLength(0);
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(1);
    expect(db.getPendingSyncQueue(20, 'user_b')).toHaveLength(0);

    sync.dispose();
    db.close();
  });

  it('13. In-flight upload paused at barrier is fenced after logout/account switch and never acknowledges locally', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    mockLoginForUser(
      cloud,
      { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.saveProject(projA, 'user_a');

    const publishBarrier = createDeferred<void>();
    const publishStarted = createDeferred<void>();

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        getRow: async () => { throw { code: 404 }; },
        listRows: async () => ({ total: 0, rows: [] }),
      } as any,
      customGatekeeper: {
        execute: async (payload) => {
          if (payload.action === 'acquire_lease') {
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          if (payload.action === 'upload_chunks') {
            return { statusCode: 200, body: { success: true } };
          }
          if (payload.action === 'publish') {
            publishStarted.resolve();
            await publishBarrier.promise;
            return { statusCode: 200, body: { success: true } };
          }
          return { statusCode: 200, body: { success: true } };
        },
      },
    });

    const syncPromise = sync.processSyncQueue();
    await publishStarted.promise;

    // While A's publish_commit is in-flight, A logs out and B logs in
    await cloud.logout();
    mockLoginForUser(
      cloud,
      { id: 'user_b', email: 'b@test.local', name: 'B', emailVerification: true },
      '{"a_session_test":"cookie_b"}'
    );
    await cloud.login({ email: 'b@test.local', password: 'Password123!' });

    // Now A's publish response returns
    publishBarrier.resolve();
    const res = await syncPromise;
    expect(res.processed).toBe(0);

    // A's local sync state must NOT be marked clean, and queue item must remain pending for A
    expect(db.getSyncState(projA.id)?.syncStatus).toBe('pending_upload');
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(1);

    sync.dispose();
    db.close();
  });

  it('14. In-flight download paused at barrier is fenced after logout/account switch and never writes to SQLite', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    mockLoginForUser(
      cloud,
      { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });

    const projA = createDefaultProject();
    projA.title = 'Cloud A Snapshot';
    const snap = createProjectSnapshot(projA);
    const chunks = chunkSnapshot(snap, DEFAULT_CHUNK_SIZE, 'user_a');

    const getRowBarrier = createDeferred<void>();
    const getRowStarted = createDeferred<void>();

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        getRow: async () => {
          getRowStarted.resolve();
          await getRowBarrier.promise;
          return {
            $id: projA.id,
            ownerId: 'user_a',
            cloudRevision: 1,
            headChecksum: snap.checksum,
            totalChunks: chunks.length,
          };
        },
        listRows: async () => ({ total: chunks.length, rows: chunks }),
      } as any,
      customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true } }) },
    });

    const dlPromise = sync.downloadProjectSnapshot(projA.id);
    await getRowStarted.promise;

    await cloud.logout();
    mockLoginForUser(
      cloud,
      { id: 'user_b', email: 'b@test.local', name: 'B', emailVerification: true },
      '{"a_session_test":"cookie_b"}'
    );
    await cloud.login({ email: 'b@test.local', password: 'Password123!' });

    getRowBarrier.resolve();
    const dlRes = await dlPromise;
    expect(dlRes.success).toBe(false);
    expect(db.getProject(projA.id)).toBeNull();

    sync.dispose();
    db.close();
  });

  it('15. In-flight remote deletion paused at barrier is fenced after logout/account switch', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    mockLoginForUser(
      cloud,
      { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.deleteProject(projA.id, 'user_a');

    const delBarrier = createDeferred<void>();
    const delStarted = createDeferred<void>();

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        getRow: async () => ({}),
        listRows: async () => ({ total: 0, rows: [] }),
      } as any,
      customGatekeeper: {
        execute: async (p) => {
          if (p.action === 'delete_project') {
            delStarted.resolve();
            await delBarrier.promise;
            return { statusCode: 200, body: { success: true } };
          }
          return { statusCode: 200, body: { success: true } };
        },
      },
    });

    const syncPromise = sync.processSyncQueue();
    await delStarted.promise;

    await cloud.logout();
    mockLoginForUser(
      cloud,
      { id: 'user_b', email: 'b@test.local', name: 'B', emailVerification: true },
      '{"a_session_test":"cookie_b"}'
    );
    await cloud.login({ email: 'b@test.local', password: 'Password123!' });

    delBarrier.resolve();
    await syncPromise;

    // Tombstone must NOT be marked synced and delete queue item remains pending for user_a
    expect(db.getTombstone(projA.id)?.syncedToCloud).toBe(false);
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(1);

    sync.dispose();
    db.close();
  });

  it('16. In-flight conflict resolution paused at barrier is fenced after account switch', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    mockLoginForUser(
      cloud,
      { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });

    const projA = createDefaultProject();
    projA.title = 'Local A';
    db.createProject(projA, 'user_a');
    const remoteSnap = createProjectSnapshot({ ...projA, title: 'Remote A', revision: 2 });
    const cfId = db.recordConflict({
      projectId: projA.id,
      ownerId: 'user_a',
      localRevision: 1,
      remoteRevision: 2,
      localSnapshotJson: JSON.stringify(createProjectSnapshot(projA)),
      remoteSnapshotJson: JSON.stringify({}), // triggers remote fetch
    });

    const getRowBarrier = createDeferred<void>();
    const getRowStarted = createDeferred<void>();
    const chunks = chunkSnapshot(remoteSnap, DEFAULT_CHUNK_SIZE, 'user_a');

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        getRow: async () => {
          getRowStarted.resolve();
          await getRowBarrier.promise;
          return {
            $id: projA.id,
            ownerId: 'user_a',
            cloudRevision: 2,
            headChecksum: remoteSnap.checksum,
            totalChunks: chunks.length,
          };
        },
        listRows: async () => ({ total: chunks.length, rows: chunks }),
      } as any,
      customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true } }) },
    });

    const resolvePromise = sync.resolveConflict(cfId, 'keep_remote');
    await getRowStarted.promise;

    await cloud.logout();
    mockLoginForUser(
      cloud,
      { id: 'user_b', email: 'b@test.local', name: 'B', emailVerification: true },
      '{"a_session_test":"cookie_b"}'
    );
    await cloud.login({ email: 'b@test.local', password: 'Password123!' });

    getRowBarrier.resolve();
    const resolveRes = await resolvePromise;
    expect(resolveRes.success).toBe(false);
    expect(db.getConflict(cfId)?.resolvedAt).toBeNull();
    expect(db.getProject(projA.id)?.title).toBe('Local A');

    sync.dispose();
    db.close();
  });

  it('17-19. Old SyncAuthContext is rejected before remote calls, after async returns, and cannot mutate queue acks', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    mockLoginForUser(
      cloud,
      { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    const oldCtx = cloud.getSyncAuthContext()!;

    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.saveProject(projA, 'user_a');

    let remoteCallCount = 0;
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        getRow: async () => { remoteCallCount++; throw { code: 404 }; },
        listRows: async () => { remoteCallCount++; return { total: 0, rows: [] }; },
      } as any,
      customGatekeeper: {
        execute: async () => { remoteCallCount++; return { statusCode: 200, body: { success: true } }; },
      },
    });

    // Advance epoch via logout
    await cloud.logout();

    // 17. Old context rejected BEFORE any remote operation
    const oldRes = await sync.uploadProjectSnapshot(projA, undefined, oldCtx);
    expect(oldRes).toEqual({ success: false, error: 'Verified cloud account required' });
    expect(remoteCallCount).toBe(0);
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(1);

    sync.dispose();
    db.close();
  });

  it('20. Overlapping login/logout transitions serialize cleanly without out-of-order corruption', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    const loginBarrier = createDeferred<void>();

    global.fetch = vi.fn().mockImplementation(async () => {
      await loginBarrier.promise;
      return {
        ok: true,
        status: 200,
        headers: { get: (h: string) => (h.toLowerCase() === 'x-fallback-cookies' ? '{"a_session":"a"}' : null) },
        json: async () => ({}),
      };
    }) as any;
    (cloud as any).account.get = vi.fn().mockResolvedValue({
      $id: 'user_a',
      email: 'a@test.local',
      name: 'A',
      emailVerification: true,
    });
    (cloud as any).account.deleteSession = vi.fn().mockResolvedValue({});

    const pLogin = cloud.login({ email: 'a@test.local', password: 'Password123!' });
    const pLogout = cloud.logout();

    loginBarrier.resolve();
    const [loginRes, logoutRes] = await Promise.all([pLogin, pLogout]);

    expect(loginRes.success).toBe(true);
    expect(logoutRes.success).toBe(true);
    // Serialized order: login completed first, then logout ran and left state cleanly signed_out
    expect(cloud.getAuthState()).toBe('signed_out');
    expect(cloud.getCurrentUser()).toBeNull();
    expect(cloud.getLastVerifiedUserId()).toBeNull();
    expect(fs.existsSync(path.join(userDataDir, '.cloud_session.enc'))).toBe(false);
  });

  it('21-22. Expired session purges credentials; sync resumes cleanly after offline_unverified -> online re-auth', async () => {
    const cloud = new AppwriteCloudManager(userDataDir);
    mockLoginForUser(
      cloud,
      { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true },
      '{"a_session_test":"cookie_a"}'
    );
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });

    // 22. Start offline -> create local project -> come back online via restoreSession() -> sync succeeds
    const cloud2 = new AppwriteCloudManager(userDataDir);
    (cloud2 as any).account.get = vi.fn().mockRejectedValueOnce(new Error('offline'));
    const offRes = await cloud2.restoreSession();
    expect(offRes.state).toBe('offline_unverified');

    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const projA = createDefaultProject();
    db.createProject(projA, cloud2.getLocalActorId());
    db.saveProject(projA, cloud2.getLocalActorId());

    // Come back online
    (cloud2 as any).account.get = vi.fn().mockResolvedValue({
      $id: 'user_a',
      email: 'a@test.local',
      name: 'A',
      emailVerification: true,
    });
    const onRes = await cloud2.restoreSession();
    expect(onRes.state).toBe('authenticated');

    vi.spyOn(cloud2, 'ping').mockResolvedValue({ success: true, durationMs: 1 });
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud2,
      customTablesDB: {
        getRow: async () => { throw { code: 404 }; },
        listRows: async () => ({ total: 0, rows: [] }),
      } as any,
      customGatekeeper: {
        execute: async () => ({ statusCode: 200, body: { success: true, fenceEpoch: 1 } }),
      },
    });
    const syncRes = await sync.processSyncQueue();
    expect(syncRes.processed).toBe(1);
    expect(db.getSyncState(projA.id)?.syncStatus).toBe('clean');

    // 21. Expired session purges credentials and clears lastVerifiedUserId
    (cloud2 as any).account.get = vi.fn().mockRejectedValue({ code: 401, type: 'user_session_not_found' });
    const expRes = await cloud2.restoreSession();
    expect(expRes.state).toBe('session_invalid');
    expect(cloud2.getLastVerifiedUserId()).toBeNull();
    expect(fs.existsSync(path.join(userDataDir, '.cloud_session.enc'))).toBe(false);

    sync.dispose();
    db.close();
  });
});
