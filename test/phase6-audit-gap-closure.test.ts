/**
 * phase6-audit-gap-closure.test.ts - Phase 6 Stage 6 Local Test-Gap Closure
 *
 * Closes test-quality gaps identified during the Phase 6 End-to-End Audit:
 *  1. SQLite WAL mode, foreign_keys=ON, schema_migrations 1..8, and corrupt backup rejection.
 *  2. nextRetryAt gating: premature processSyncQueue() skips future-retry items.
 *  3. CloudSyncStatusReport accurately reflects isOffline, failedCount, and conflictCount.
 *  4. Concurrent deleteProject() during an in-flight upload preserves tombstone and prevents resurrection.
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

describe('Phase 6 — Audit Gap Closure Regression Tests', () => {
  let tempDir: string;
  let userDataDir: string;
  let dbDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-p6-'));
    userDataDir = path.join(tempDir, 'ud');
    dbDir = path.join(tempDir, 'db');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('1. SQLite enables WAL mode, foreign_keys, applies migrations 1..8, and rejects corrupt backups without data loss', async () => {
    const db = new DatabaseManager(dbDir);
    const raw = (db as any).db;

    const journalMode = raw.pragma('journal_mode', { simple: true });
    const foreignKeys = raw.pragma('foreign_keys', { simple: true });
    const versions = raw
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all()
      .map((r: any) => r.version);

    expect(String(journalMode).toLowerCase()).toBe('wal');
    expect(foreignKeys).toBe(1);
    expect(versions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const p = createDefaultProject();
    p.title = 'Intact Project';
    db.createProject(p, 'u1');

    const corruptPath = path.join(tempDir, 'corrupt.akharbackup');
    fs.writeFileSync(corruptPath, 'NOT_A_VALID_SQLITE_FILE', 'utf8');

    await expect(db.importDatabaseBackup(corruptPath, 'replace')).rejects.toThrow();
    expect(db.listProjects('u1')).toHaveLength(1);
    expect(db.getProject(p.id, 'u1')?.title).toBe('Intact Project');

    db.close();
  });

  it('2. nextRetryAt gating skips premature retries while healthy projects still sync', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const projFail = createDefaultProject();
    projFail.title = 'Transient 500';
    db.createProject(projFail, 'u1');
    db.saveProject(projFail, 'u1');

    let failCalls = 0;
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
          if (payload.projectId === projFail.id && payload.action === 'acquire_lease') {
            failCalls++;
            return { statusCode: 500, body: { success: false, error: 'Server error' } };
          }
          if (payload.action === 'acquire_lease') {
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          return { statusCode: 200, body: { success: true, cloudRevision: 1 } };
        }),
      },
    });

    await sync.processSyncQueue();
    expect(failCalls).toBe(1);

    // Add a healthy project and run processSyncQueue() immediately before projFail's nextRetryAt
    const projOk = createDefaultProject();
    projOk.title = 'Healthy';
    db.createProject(projOk, 'u1');
    db.saveProject(projOk, 'u1');

    const pass2 = await sync.processSyncQueue();
    expect(pass2.processed).toBe(1);
    expect(failCalls).toBe(1); // projFail was NOT retried prematurely!
    expect(db.getSyncState(projOk.id)?.syncStatus).toBe('clean');

    sync.dispose();
    db.close();
  });

  it('3. getStatusReport() accurately reflects isOffline, failedCount, and conflictCount', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const pFail = createDefaultProject();
    pFail.title = 'Terminal Fail';
    const pConflict = createDefaultProject();
    pConflict.title = 'Conflict Proj';
    db.createProject(pFail, 'u1');
    db.saveProject(pFail, 'u1');
    db.createProject(pConflict, 'u1');
    db.saveProject(pConflict, 'u1');

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          if (payload.projectId === pFail.id) {
            return { statusCode: 403, body: { success: false, error: 'Forbidden' } };
          }
          if (payload.projectId === pConflict.id && payload.action === 'acquire_lease') {
            return { statusCode: 409, body: { success: false, code: 'stale_base_revision', error: 'Conflict' } };
          }
          return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
        }),
      },
    });

    await sync.processSyncQueue();
    sync.handleConnectivityChange(false);

    const report = sync.getStatusReport();
    expect(report.isOffline).toBe(true);
    expect(report.failedCount).toBe(1);
    expect(report.conflictCount).toBe(1);

    sync.dispose();
    db.close();
  });

  it('4. Concurrent deleteProject() during an in-flight upload preserves tombstone and blocks clean ack', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const proj = createDefaultProject();
    proj.title = 'Delete Race';
    db.createProject(proj, 'u1');
    db.saveProject(proj, 'u1');

    const publishGate = createDeferred<any>();
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          if (payload.action === 'publish') {
            return publishGate.promise;
          }
          if (payload.action === 'acquire_lease') {
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          return { statusCode: 200, body: { success: true, cloudRevision: 1 } };
        }),
      },
    });

    const uploadPromise = sync.processSyncQueue();
    await new Promise((r) => setTimeout(r, 20));

    // User deletes project locally while publish is in flight
    db.deleteProject(proj.id, 'u1');
    expect(db.isTombstoned(proj.id)).toBe(true);

    publishGate.resolve({ statusCode: 200, body: { success: true, cloudRevision: 1 } });
    await uploadPromise;

    // Project must remain deleted and tombstoned locally
    expect(db.getProject(proj.id, 'u1')).toBeNull();
    expect(db.isTombstoned(proj.id)).toBe(true);

    sync.dispose();
    db.close();
  });

  it('5. resolveConflict(keep_local) advances baseRevision to remoteRevision so subsequent upload succeeds without re-conflicting', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const proj = createDefaultProject();
    proj.title = 'Local Edit';
    db.createProject(proj, 'u1');
    db.saveProject(proj, 'u1');

    // Simulate baseRevision=1 while remote is already at cloudRevision=2
    db.setSyncState({
      projectId: proj.id,
      ownerId: 'u1',
      cloudRevision: 1,
      baseRevision: 1,
      lastSyncedAt: new Date().toISOString(),
      syncStatus: 'pending_upload',
      localEditVersion: 1,
    });
    const conflictId = db.recordConflict({
      id: `c_${proj.id}`,
      projectId: proj.id,
      ownerId: 'u1',
      localRevision: 1,
      remoteRevision: 2,
      localSnapshotJson: JSON.stringify({ project: proj }),
      remoteSnapshotJson: JSON.stringify({ project: { ...proj, title: 'Remote R2', revision: 2 } }),
    });

    let capturedExpectedBase: number | null = null;
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockResolvedValue({
          $id: proj.id,
          ownerId: 'u1',
          cloudRevision: 2,
          isArchived: false,
          description: '',
        }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          if (payload.action === 'acquire_lease') {
            capturedExpectedBase = payload.expectedBaseRevision;
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          return { statusCode: 200, body: { success: true, cloudRevision: 3 } };
        }),
      },
    });

    const res = await sync.resolveConflict(conflictId, 'keep_local');
    expect(res.success).toBe(true);
    expect(capturedExpectedBase).toBe(2);
    expect(db.getSyncState(proj.id)?.cloudRevision).toBe(3);
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');

    sync.dispose();
    db.close();
  });
});
