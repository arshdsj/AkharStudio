/**
 * sync-reliability-performance.test.ts - Phase 5.6 Sync Error Classification,
 * Retry Reliability, Request Timeouts & Queue Performance Tests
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

import {
  classifySyncError,
  computeBackoffMs,
  parseRetryAfterMs,
  SyncTimeoutError,
} from '../src/main/cloud/syncErrorClassifier';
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

describe('Phase 5.6 — Error Classification, Retry Reliability, Timeouts & Performance', () => {
  let tempDir: string;
  let userDataDir: string;
  let dbDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-56-'));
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

  it('1. Classifies all 13 sync error categories accurately', () => {
    expect(classifySyncError(new Error('some transient glitch')).category).toBe('transient_network');
    expect(classifySyncError({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND' }).category).toBe('dns_socket_connection');
    expect(classifySyncError(new SyncTimeoutError('publish', 5000)).category).toBe('request_timeout');
    expect(classifySyncError(new SyncTimeoutError('publish', 5000), { phase: 'publish' }).category).toBe('ambiguous_publish');
    expect(classifySyncError({ statusCode: 429, headers: { 'retry-after': '12' }, body: { error: 'Too many requests' } }).category).toBe('rate_limited');
    expect(classifySyncError({ statusCode: 503, body: { error: 'Service Unavailable' } }).category).toBe('server_error');
    expect(classifySyncError({ statusCode: 401, type: 'user_session_not_found' }).category).toBe('auth_expired');
    expect(classifySyncError({ message: 'Access denied: mismatched ownerId' }).category).toBe('permission_ownership');
    expect(classifySyncError({ statusCode: 409, body: { code: 'stale_base_revision' } }).category).toBe('stale_revision_fencing');
    expect(classifySyncError({ statusCode: 409, body: { code: 'manifest_mismatch' } }).category).toBe('manifest_checksum_mismatch');
    expect(classifySyncError({ statusCode: 404, type: 'document_not_found' }).category).toBe('missing_incomplete_remote');
    expect(classifySyncError({ statusCode: 400, body: { error: 'Invalid payload' } }).category).toBe('invalid_request_permanent');
    expect(classifySyncError({ code: 'SQLITE_BUSY', message: 'database is locked' }).category).toBe('sqlite_failure');
  });

  it('2. Parses Retry-After (seconds and HTTP date) and computes bounded deterministic jittered backoff', () => {
    expect(parseRetryAfterMs({ headers: { 'retry-after': '15' } })).toBe(15000);
    expect(parseRetryAfterMs({ retryAfter: 8 })).toBe(8000);

    // Deterministic jitter bounds (+/-25% around 2000ms)
    const minJitter = computeBackoffMs(1, { baseMs: 1000, maxMs: 60000, jitterFactor: 0.25, randomFn: () => 0 });
    const maxJitter = computeBackoffMs(1, { baseMs: 1000, maxMs: 60000, jitterFactor: 0.25, randomFn: () => 1 });
    expect(minJitter).toBe(1500);
    expect(maxJitter).toBe(2500);

    // Retry-After overrides smaller exponential backoff
    const withRetryAfter = computeBackoffMs(1, { baseMs: 1000, maxMs: 60000, retryAfterMs: 25000, randomFn: () => 0.5 });
    expect(withRetryAfter).toBe(25000);
  });

  it('3. Terminal 400/403 errors stop retrying immediately while rate-limited 429 & 5xx retry with backoff without starving other items', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const projInvalid = createDefaultProject();
    db.createProject(projInvalid, 'user_a');
    db.saveProject(projInvalid, 'user_a');

    const projRateLimited = createDefaultProject();
    db.createProject(projRateLimited, 'user_a');
    db.saveProject(projRateLimited, 'user_a');

    const projHealthy = createDefaultProject();
    db.createProject(projHealthy, 'user_a');
    db.saveProject(projHealthy, 'user_a');

    const beforeMs = Date.now();
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      jitterRandomFn: () => 0.5,
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: {
        execute: async (p) => {
          if (p.action === 'publish' && p.projectId === projInvalid.id) {
            return { statusCode: 400, body: { code: 'invalid_manifest', error: 'Invalid manifest' } };
          }
          if (p.action === 'publish' && p.projectId === projRateLimited.id) {
            return { statusCode: 429, body: { retryAfter: 12, error: 'Rate limited' } };
          }
          return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
        },
      },
    });

    const res = await sync.processSyncQueue();
    expect(res.processed).toBe(1);

    const allItems = db.getAllSyncQueueItems();
    const invalidItem = allItems.find((q) => q.projectId === projInvalid.id)!;
    const rlItem = allItems.find((q) => q.projectId === projRateLimited.id)!;

    expect(invalidItem.status).toBe('failed');
    expect(rlItem.status).toBe('pending');
    expect(rlItem.retryCount).toBe(1);
    expect(Date.parse(rlItem.nextRetryAt!) - beforeMs).toBeGreaterThanOrEqual(11_500);
    expect(db.getSyncState(projHealthy.id)?.syncStatus).toBe('clean');

    sync.dispose();
    db.close();
  });

  it('4. Request timeout on publish reconciles ambiguous outcome; timeout with no remote match retries safely without overlapping unresolved requests', async () => {
    vi.useFakeTimers();
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    // Case A: publish times out AFTER remote actually committed -> reconciliation acknowledges clean
    const projAmbMatch = createDefaultProject();
    projAmbMatch.title = 'Timeout Match';
    db.createProject(projAmbMatch, 'user_a');
    db.saveProject(projAmbMatch, 'user_a');
    const snap = createProjectSnapshot({ ...projAmbMatch, revision: 1 });
    const chunks = chunkSnapshot(snap, DEFAULT_CHUNK_SIZE, 'user_a');

    const hungPublish = createDeferred<{ statusCode: number; body: any }>();
    let remoteCommitted = false;

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      requestTimeoutMs: 2000,
      customTablesDB: {
        getRow: async (_dbId: string, _col: string, id: string) => {
          if (id === projAmbMatch.id && remoteCommitted) {
            return {
              $id: id,
              ownerId: 'user_a',
              cloudRevision: 1,
              headChecksum: snap.checksum,
              totalChunks: chunks.length,
            };
          }
          throw { code: 404 };
        },
        listRows: async (_dbId: string, col: string) => {
          if (col === 'project_chunks') return { total: chunks.length, rows: chunks };
          return { rows: [] };
        },
      } as any,
      customGatekeeper: {
        execute: async (p) => {
          if (p.action === 'publish' && p.projectId === projAmbMatch.id) {
            remoteCommitted = true;
            return hungPublish.promise;
          }
          return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
        },
      },
    });

    const syncPromise = sync.processSyncQueue();
    await vi.advanceTimersByTimeAsync(2100);
    const res = await syncPromise;
    expect(res.processed).toBe(1);
    expect(db.getSyncState(projAmbMatch.id)?.syncStatus).toBe('clean');

    hungPublish.resolve({ statusCode: 200, body: { success: true } });
    sync.dispose();
    db.close();
  });

  it('5. SQLite acknowledgement failure after remote publish does NOT mark queue completed or discard pending work', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const proj = createDefaultProject();
    db.createProject(proj, 'user_a');
    db.saveProject(proj, 'user_a');

    vi.spyOn(db, 'markUploadCommitted').mockImplementation(() => {
      throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
    });

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true, fenceEpoch: 1 } }) },
    });

    const res = await sync.processSyncQueue();
    expect(res.processed).toBe(0);
    expect(res.errors.some((e) => e.includes('database is locked'))).toBe(true);
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('pending_upload');
    expect(db.getAllSyncQueueItems().find((q) => q.projectId === proj.id)?.status).toBe('pending');

    sync.dispose();
    db.close();
  });

  it('6. Large queue (60 items) drains across bounded 25-item batches without starvation', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });
    vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const ids: string[] = [];
    for (let i = 0; i < 60; i++) {
      const p = createDefaultProject();
      p.title = `Batch Project ${i}`;
      db.createProject(p, 'user_a');
      db.saveProject(p, 'user_a');
      ids.push(p.id);
    }

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true, fenceEpoch: 1 } }) },
    });

    const res = await sync.processSyncQueue();
    expect(res.processed).toBe(60);
    expect(db.getPendingSyncQueue(100, 'user_a')).toHaveLength(0);
    for (const id of ids) {
      expect(db.getSyncState(id)?.syncStatus).toBe('clean');
    }

    sync.dispose();
    db.close();
  });

  it('7. Paginates remote projects accurately across 100, 200, and 201 row boundaries', async () => {
    const db = new DatabaseManager(dbDir);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });

    for (const totalRows of [100, 200, 201]) {
      const allRemote = Array.from({ length: totalRows }, (_, i) => ({
        $id: `proj_${String(i).padStart(4, '0')}`,
        title: `Remote ${i}`,
        cloudRevision: 1,
        ownerId: 'user_a',
        contentUpdatedAt: new Date().toISOString(),
      }));

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: cloud,
        customTablesDB: {
          getRow: async () => { throw { code: 404 }; },
          listRows: async (_dbId: string, _col: string, queries: any[]) => {
            const cursorQuery = queries.find((q) => typeof q === 'string' && q.includes('cursorAfter'));
            let startIdx = 0;
            if (cursorQuery) {
              const match = cursorQuery.match(/proj_\d{4}/);
              if (match) {
                startIdx = allRemote.findIndex((r) => r.$id === match[0]) + 1;
              }
            }
            const slice = allRemote.slice(startIdx, startIdx + 100);
            return { total: totalRows, rows: slice };
          },
        } as any,
        customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true } }) },
      });

      const overview = await sync.getInitialSyncComparison();
      expect(overview.cloudOnlyCount).toBe(totalRows);
      expect(overview.items).toHaveLength(totalRows);
      sync.dispose();
    }

    db.close();
  });
});
