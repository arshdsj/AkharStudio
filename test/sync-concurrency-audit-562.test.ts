/**
 * sync-concurrency-audit-562.test.ts - Phase 5.6.2 Final Operation-Key & Concurrency Audit Tests
 *
 * Verifies:
 *  1. Unresolved lease / upload_chunks / publish for Project A does not block Project B.
 *  2. Same-operation retries for Project A cannot overlap while original request is unresolved.
 *  3. Once Project A's original request settles, Project A resumes and completes.
 *  4. Logout and account switching invalidate stale completions (no cross-account ack).
 *  5. processSyncQueue() finally follow-up logic across authEpoch transitions & account switches.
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

describe('Phase 5.6.2 — Final Operation-Key & Concurrency Audit', () => {
  let tempDir: string;
  let userDataDir: string;
  let dbDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-562-'));
    userDataDir = path.join(tempDir, 'ud');
    dbDir = path.join(tempDir, 'db');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('1. Unresolved lease/upload_chunks/publish on Project A blocks duplicate A calls, lets Project B succeed, and resumes A after settlement', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const projA = createDefaultProject();
    projA.title = 'Project A';
    const projB = createDefaultProject();
    projB.title = 'Project B';
    db.createProject(projA, 'u1');
    db.saveProject(projA, 'u1');
    db.createProject(projB, 'u1');
    db.saveProject(projB, 'u1');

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

    // Pass 1: A's lease times out; B acquires lease, uploads chunks, and publishes cleanly!
    const p1 = await sync.processSyncQueue();
    expect(p1.processed).toBe(1);
    expect(db.getSyncState(projB.id)?.syncStatus).toBe('clean');
    expect(leaseACalls).toBe(1);

    // Pass 2 while A's original lease is STILL unresolved: duplicate lease request for A is blocked
    const qA = db.getAllSyncQueueItems().find((q) => q.projectId === projA.id)!;
    db.updateSyncQueueItem(qA.id, { nextRetryAt: new Date(Date.now() - 1000).toISOString() });
    await sync.processSyncQueue();
    expect(leaseACalls).toBe(1);

    // Settle A's original hung promise (failed) and flush microtasks so inFlightRemoteOps clears
    hungLeaseA.resolve({ statusCode: 500, body: { success: false, error: 'settled' } });
    await new Promise((r) => setTimeout(r, 10));

    // Pass 3: A resumes and completes!
    db.updateSyncQueueItem(qA.id, { nextRetryAt: new Date(Date.now() - 1000).toISOString() });
    const p3 = await sync.processSyncQueue();
    expect(p3.processed).toBe(1);
    expect(leaseACalls).toBe(2);
    expect(db.getSyncState(projA.id)?.syncStatus).toBe('clean');

    sync.dispose();
    db.close();
  });

  it('2. Unresolved upload_chunks and publish on Project A do not block Project B', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const projChunksHung = createDefaultProject();
    projChunksHung.title = 'Hung Chunks';
    const projPublishHung = createDefaultProject();
    projPublishHung.title = 'Hung Publish';
    const projHealthy = createDefaultProject();
    projHealthy.title = 'Healthy C';
    db.createProject(projChunksHung, 'u1');
    db.saveProject(projChunksHung, 'u1');
    db.createProject(projPublishHung, 'u1');
    db.saveProject(projPublishHung, 'u1');
    db.createProject(projHealthy, 'u1');
    db.saveProject(projHealthy, 'u1');

    const hungChunks = createDeferred<any>();
    const hungPublish = createDeferred<any>();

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
          if (payload.projectId === projChunksHung.id && payload.action === 'upload_chunks') {
            return hungChunks.promise;
          }
          if (payload.projectId === projPublishHung.id && payload.action === 'publish') {
            return hungPublish.promise;
          }
          if (payload.action === 'acquire_lease') {
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          return { statusCode: 200, body: { success: true, cloudRevision: 1 } };
        }),
      },
    });

    const res = await sync.processSyncQueue();
    expect(res.processed).toBe(1);
    expect(db.getSyncState(projHealthy.id)?.syncStatus).toBe('clean');
    expect(db.getSyncState(projChunksHung.id)?.syncStatus).not.toBe('clean');
    expect(db.getSyncState(projPublishHung.id)?.syncStatus).not.toBe('clean');

    hungChunks.resolve({ statusCode: 500, body: { success: false } });
    hungPublish.resolve({ statusCode: 500, body: { success: false } });
    await Promise.resolve();
    sync.dispose();
    db.close();
  });

  it('3. Logout and account switching invalidate stale completions and never acknowledge work for another account', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'uA', email: 'a@test.com', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.com', password: 'Password123!' });

    const projA = createDefaultProject();
    projA.title = 'User A Project';
    db.createProject(projA, 'uA');
    db.saveProject(projA, 'uA');

    const publishGateA = createDeferred<any>();
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          if (payload.projectId === projA.id && payload.action === 'publish') {
            return publishGateA.promise;
          }
          if (payload.action === 'acquire_lease') {
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          return { statusCode: 200, body: { success: true, cloudRevision: 1 } };
        }),
      },
    });

    const passAPromise = sync.processSyncQueue();
    await new Promise((r) => setTimeout(r, 20));

    // Switch from Account A to Account B while Account A's publish is in flight
    await cloud.logout();
    mockAuthenticatedUser(cloud, { id: 'uB', email: 'b@test.com', name: 'B', emailVerification: true });
    await cloud.login({ email: 'b@test.com', password: 'Password123!' });

    // Resolve Account A's stale publish AFTER switch
    publishGateA.resolve({ statusCode: 200, body: { success: true, cloudRevision: 1 } });
    await passAPromise;

    // Account A's project must NOT be marked clean or removed from A's queue
    expect(db.getSyncState(projA.id)?.syncStatus).toBe('pending_upload');
    expect(db.getPendingSyncQueue(10, 'uA')).toHaveLength(1);

    // Account B's own project syncs cleanly
    const projB = createDefaultProject();
    projB.title = 'User B Project';
    db.createProject(projB, 'uB');
    db.saveProject(projB, 'uB');
    const passB = await sync.processSyncQueue();
    expect(passB.processed).toBe(1);
    expect(db.getSyncState(projB.id)?.syncStatus).toBe('clean');

    sync.dispose();
    db.close();
  });

  it('4. processSyncQueue() finally follow-up handles authEpoch transitions without dropping valid follow-up or running obsolete context', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'uA', email: 'a@test.com', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.com', password: 'Password123!' });

    const projA = createDefaultProject();
    projA.title = 'Epoch 1';
    db.createProject(projA, 'uA');
    db.saveProject(projA, 'uA');

    const gateA = createDeferred<any>();
    let activeCount = 0;
    let maxConcurrent = 0;

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          activeCount++;
          maxConcurrent = Math.max(maxConcurrent, activeCount);
          try {
            if (payload.projectId === projA.id && payload.action === 'acquire_lease') {
              return await gateA.promise;
            }
            if (payload.action === 'acquire_lease') {
              return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
            }
            return { statusCode: 200, body: { success: true, cloudRevision: 1 } };
          } finally {
            activeCount--;
          }
        }),
      },
    });

    const pass1 = sync.processSyncQueue();
    await new Promise((r) => setTimeout(r, 20));

    // Auth transition while pass1 is still active: switch to uB and request sync while isSyncing === true
    await cloud.logout();
    mockAuthenticatedUser(cloud, { id: 'uB', email: 'b@test.com', name: 'B', emailVerification: true });
    await cloud.login({ email: 'b@test.com', password: 'Password123!' });

    const projB = createDefaultProject();
    projB.title = 'Epoch 2';
    db.createProject(projB, 'uB');
    db.saveProject(projB, 'uB');

    // Triggers resyncRequested under uB's new authEpoch while pass1 is still unwinding
    const concurrentCall = await sync.processSyncQueue();
    expect(concurrentCall.processed).toBe(0);

    // Let pass1 finish -> finally must run follow-up for uB (new epoch) without overlapping passes
    gateA.resolve({ statusCode: 200, body: { success: true, fenceEpoch: 1 } });
    await pass1;

    await vi.waitFor(() => {
      expect(db.getSyncState(projB.id)?.syncStatus).toBe('clean');
    }, { timeout: 1000 });

    expect(maxConcurrent).toBe(1);
    expect(db.getSyncState(projA.id)?.syncStatus).toBe('pending_upload'); // uA never acknowledged

    sync.dispose();
    db.close();
  });
});
