/**
 * phase6-12-remediation.test.ts - Phase 6.12 Client & IPC Security Remediation Tests
 *
 * Covers:
 * - F-01: Default gatekeeper client selection in handleManifestMismatch() after post-construction login & account switch
 * - F-03: Static audit of every ipcMain.handle(...) registration in src/main/main.ts
 * - F-04: Timeout & SyncAuthContext propagation in resolveConflict()
 * - F-05: keep_local conflict lifecycle (online, offline, failed upload, restart recovery, queue cleanup)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';

const { functionExecSpy } = vi.hoisted(() => ({
  functionExecSpy: vi.fn(),
}));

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

vi.mock('node-appwrite', async () => {
  const actual = await vi.importActual<typeof import('node-appwrite')>('node-appwrite');
  class MockFunctions {
    private client: any;
    constructor(client: any) {
      this.client = client;
    }
    async createExecution(params: { functionId: string; body: string; async?: boolean }) {
      return functionExecSpy(this.client, params);
    }
  }
  return {
    ...actual,
    Functions: MockFunctions,
  };
});

import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import { AppwriteSyncManager, SYNC_PROTOCOL_VERSION } from '../src/main/cloud/AppwriteSyncManager';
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

function getClientFallbackCookies(client: any): string | undefined {
  if (!client) return undefined;
  return client.headers?.['X-Fallback-Cookies'] || client.headers?.['x-fallback-cookies'];
}

describe('Phase 6.12 — Client & IPC Security Remediation', () => {
  let tempDir: string;
  let dbDir: string;
  let userDataDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = originalFetch;
    functionExecSpy.mockReset();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-612-'));
    dbDir = path.join(tempDir, 'db');
    userDataDir = path.join(tempDir, 'ud');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe('F-01: handleManifestMismatch uses getGatekeeperForContext(ctx)', () => {
    async function loginUser(cloud: AppwriteCloudManager, userId: string, cookieToken: string) {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: {
          get: (h: string) =>
            h.toLowerCase() === 'x-fallback-cookies' ? JSON.stringify({ a_session: cookieToken }) : null,
        },
        json: async () => ({}),
      }) as any;
      (cloud as any).account.get = vi.fn().mockResolvedValue({
        $id: userId,
        email: `${userId}@test.com`,
        name: userId,
        emailVerification: true,
      });
      (cloud as any).account.deleteSession = vi.fn().mockResolvedValue({});
      const res = await cloud.login({ email: `${userId}@test.com`, password: 'Password123!' });
      expect(res.success).toBe(true);
    }

    it('uses authenticated context client (not constructor-time unauthenticated client) for supersedeManifest', async () => {
      const db = new DatabaseManager(dbDir);
      db.setCloudSyncEnabled(true);
      const cloud = new AppwriteCloudManager(userDataDir);

      // 1. Construct AppwriteSyncManager while signed out and WITHOUT customGatekeeper
      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: cloud,
        customTablesDB: {
          getRow: vi.fn().mockRejectedValue({ code: 404 }),
          listRows: vi.fn().mockResolvedValue({ rows: [] }),
        } as any,
      });

      const constructorClient = cloud.getClient();
      expect(getClientFallbackCookies(constructorClient)).toBeUndefined();

      // 2. Authenticate afterward
      await loginUser(cloud, 'user_a', 'cookie_user_a');
      const authClient = cloud.getClient();
      expect(authClient).not.toBe(constructorClient);
      expect(getClientFallbackCookies(authClient)).toContain('cookie_user_a');

      const proj = createDefaultProject();
      proj.title = 'Supersede Auth Client Test';
      db.createProject(proj, 'user_a');
      db.saveProject(proj, 'user_a');

      const observedClients: any[] = [];
      const payloads: any[] = [];
      functionExecSpy.mockImplementation(async (client: any, params: { body: string }) => {
        observedClients.push(client);
        const body = JSON.parse(params.body);
        payloads.push(body);
        if (body.action === 'acquire_lease' && !body.supersedeManifest) {
          return {
            status: 'completed',
            responseStatusCode: 409,
            responseBody: JSON.stringify({ success: false, code: 'manifest_mismatch', fenceEpoch: 1 }),
          };
        }
        if (body.action === 'acquire_lease' && body.supersedeManifest) {
          return {
            status: 'completed',
            responseStatusCode: 200,
            responseBody: JSON.stringify({ success: true, fenceEpoch: 3 }),
          };
        }
        return {
          status: 'completed',
          responseStatusCode: 200,
          responseBody: JSON.stringify({ success: true, uploadedCount: 1, cloudRevision: 1 }),
        };
      });

      const res = await sync.uploadProjectSnapshot(proj);
      expect(res.success).toBe(true);

      // Verify supersedeManifest executed and used authClient, never constructorClient
      const supersedeIdx = payloads.findIndex((p) => p.action === 'acquire_lease' && p.supersedeManifest === true);
      expect(supersedeIdx).toBeGreaterThan(0);
      expect(payloads[supersedeIdx].syncProtocolVersion).toBe(SYNC_PROTOCOL_VERSION);
      expect(payloads[supersedeIdx].expectedEpoch).toBe(1);
      expect(observedClients[supersedeIdx]).toBe(authClient);
      expect(observedClients[supersedeIdx]).not.toBe(constructorClient);
      expect(getClientFallbackCookies(observedClients[supersedeIdx])).toContain('cookie_user_a');

      sync.dispose();
      db.close();
    });

    it('rejects stale supersedeManifest completion on account switch without mutating new account state', async () => {
      const db = new DatabaseManager(dbDir);
      db.setCloudSyncEnabled(true);
      const cloud = new AppwriteCloudManager(userDataDir);

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: cloud,
        customTablesDB: {
          getRow: vi.fn().mockRejectedValue({ code: 404 }),
          listRows: vi.fn().mockResolvedValue({ rows: [] }),
        } as any,
      });

      await loginUser(cloud, 'user_a', 'cookie_a');
      const projA = createDefaultProject();
      projA.title = 'User A Project';
      db.createProject(projA, 'user_a');
      db.saveProject(projA, 'user_a');

      const supersedeGate = createDeferred<any>();
      functionExecSpy.mockImplementation(async (_client: any, params: { body: string }) => {
        const body = JSON.parse(params.body);
        if (body.action === 'acquire_lease' && !body.supersedeManifest) {
          return {
            status: 'completed',
            responseStatusCode: 409,
            responseBody: JSON.stringify({ success: false, code: 'manifest_mismatch', fenceEpoch: 1 }),
          };
        }
        if (body.action === 'acquire_lease' && body.supersedeManifest) {
          return supersedeGate.promise;
        }
        return {
          status: 'completed',
          responseStatusCode: 200,
          responseBody: JSON.stringify({ success: true }),
        };
      });

      const uploadPromise = sync.uploadProjectSnapshot(projA);
      await vi.waitFor(() => expect(functionExecSpy).toHaveBeenCalledTimes(2));

      // Switch account to user_b while user_a's supersedeManifest is in flight
      await loginUser(cloud, 'user_b', 'cookie_b');

      supersedeGate.resolve({
        status: 'completed',
        responseStatusCode: 200,
        responseBody: JSON.stringify({ success: true, fenceEpoch: 3 }),
      });

      await expect(uploadPromise).rejects.toThrow(/authentication context is no longer active/i);
      expect(db.getSyncState(projA.id)?.syncStatus).toBe('pending_upload');

      sync.dispose();
      db.close();
    });

    it('propagates failed supersession statusCode for retry classification and preserves customGatekeeper', async () => {
      const db = new DatabaseManager(dbDir);
      db.setCloudSyncEnabled(true);
      const cloud = new AppwriteCloudManager(userDataDir);
      await loginUser(cloud, 'user_a', 'cookie_a');

      const proj = createDefaultProject();
      proj.title = 'Failed Supersede Retry';
      db.createProject(proj, 'user_a');
      db.saveProject(proj, 'user_a');

      const customExecute = vi.fn().mockImplementation(async (payload: any) => {
        if (payload.action === 'acquire_lease' && !payload.supersedeManifest) {
          return { statusCode: 409, body: { success: false, code: 'manifest_mismatch', fenceEpoch: 1 } };
        }
        if (payload.action === 'acquire_lease' && payload.supersedeManifest) {
          return { statusCode: 503, body: { success: false, code: 'server_busy', error: 'Try again later' } };
        }
        return { statusCode: 200, body: { success: true } };
      });

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: cloud,
        customTablesDB: {
          getRow: vi.fn().mockRejectedValue({ code: 404 }),
          listRows: vi.fn().mockResolvedValue({ rows: [] }),
        } as any,
        customGatekeeper: { execute: customExecute },
      });

      vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });
      const res = await sync.processSyncQueue();
      expect(res.processed).toBe(0);
      expect(customExecute).toHaveBeenCalledTimes(2);
      // Verify item was re-queued for retry rather than dropped
      const queueItems = db.getAllSyncQueueItems();
      expect(queueItems.length).toBe(1);
      expect(queueItems[0].status).toBe('pending');
      expect(queueItems[0].retryCount).toBe(1);

      sync.dispose();
      db.close();
    });
  });

  describe('F-03: Static IPC handler trust-boundary audit in src/main/main.ts', () => {
    function extractIpcHandlers(source: string): Array<{ channel: string; body: string }> {
      const handlers: Array<{ channel: string; body: string }> = [];
      const startRegex = /ipcMain\.handle\(\s*['"`]([^'"`]+)['"`]\s*,/g;
      let match: RegExpExecArray | null;
      while ((match = startRegex.exec(source)) !== null) {
        const channel = match[1];
        let depth = 1; // opened at ipcMain.handle(
        let i = startRegex.lastIndex;
        let inSingle = false;
        let inDouble = false;
        let inTemplate = false;
        let escaped = false;
        for (; i < source.length && depth > 0; i++) {
          const ch = source[i];
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === '\\') {
            escaped = true;
            continue;
          }
          if (inSingle) {
            if (ch === "'") inSingle = false;
          } else if (inDouble) {
            if (ch === '"') inDouble = false;
          } else if (inTemplate) {
            if (ch === '`') inTemplate = false;
          } else {
            if (ch === "'") inSingle = true;
            else if (ch === '"') inDouble = true;
            else if (ch === '`') inTemplate = true;
            else if (ch === '(') depth++;
            else if (ch === ')') depth--;
          }
        }
        handlers.push({
          channel,
          body: source.slice(match.index, i),
        });
      }
      return handlers;
    }

    it('every ipcMain.handle registration in src/main/main.ts enforces assertTrustedSender(event)', () => {
      const mainPath = path.resolve(process.cwd(), 'src/main/main.ts');
      const source = fs.readFileSync(mainPath, 'utf8');
      const handlers = extractIpcHandlers(source);

      expect(handlers.length).toBeGreaterThanOrEqual(30);

      const missingGuard = handlers
        .filter((h) => !/\bassertTrustedSender\s*\(\s*event\s*\)/.test(h.body))
        .map((h) => h.channel);

      expect(missingGuard).toEqual([]);

      // Explicitly verify the 6 previously unguarded handlers are present and guarded
      for (const ch of [
        'dictionary:save-entry',
        'dictionary:delete-entry',
        'dictionary:save-batch',
        'window:set-title',
        'export:pdf',
        'storage:import-bundle-dialog',
      ]) {
        const found = handlers.find((h) => h.channel === ch);
        expect(found).toBeDefined();
        expect(found!.body).toMatch(/\bassertTrustedSender\s*\(\s*event\s*\)/);
      }
    });
  });

  describe('F-04: Conflict-resolution remote timeout and context propagation', () => {
    it('times out hanging getRow during keep_remote and preserves conflict for retry', async () => {
      const db = new DatabaseManager(dbDir);
      db.setCloudSyncEnabled(true);
      const cloud = new AppwriteCloudManager(userDataDir);
      vi.spyOn(cloud, 'getCurrentUser').mockReturnValue({
        id: 'u1',
        email: 'u1@test.com',
        name: 'U1',
        emailVerification: true,
      });

      const proj = createDefaultProject();
      proj.title = 'Conflict Timeout Test';
      db.createProject(proj, 'u1');

      const conflictId = db.recordConflict({
        projectId: proj.id,
        ownerId: 'u1',
        localRevision: 2,
        remoteRevision: 3,
        localSnapshotJson: JSON.stringify(createProjectSnapshot({ ...proj, revision: 2 })),
        // No embedded project -> forces tables.getRow + fetchRemoteSnapshot
        remoteSnapshotJson: JSON.stringify({ remoteRevision: 3 }),
      });

      let getRowCalls = 0;
      const hangDeferred = createDeferred<any>();
      const remoteProj = { ...proj, title: 'Remote Resolved', revision: 3 };
      const remoteSnap = createProjectSnapshot(remoteProj);
      const remoteChunks = chunkSnapshot(remoteSnap, DEFAULT_CHUNK_SIZE, 'u1');

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: cloud,
        requestTimeoutMs: 40,
        customTablesDB: {
          getRow: vi.fn().mockImplementation(() => {
            getRowCalls++;
            if (getRowCalls === 1) {
              return hangDeferred.promise;
            }
            return Promise.resolve({
              $id: proj.id,
              ownerId: 'u1',
              cloudRevision: 3,
              headChecksum: remoteSnap.checksum,
              totalChunks: remoteChunks.length,
            });
          }),
          listRows: vi.fn().mockResolvedValue({
            rows: remoteChunks.map((c, idx) => ({ $id: `ck_${idx}`, ...c })),
          }),
        } as any,
      });

      const failRes = await sync.resolveConflict(conflictId, 'keep_remote');
      expect(failRes.success).toBe(false);
      expect(failRes.error).toMatch(/timed out/i);
      expect(db.getConflicts(proj.id, 'u1').length).toBe(1);

      // Settle hanging promise so opKey is released, then retry succeeds
      hangDeferred.reject(new Error('late failure'));
      await new Promise((r) => setTimeout(r, 10));

      const retryRes = await sync.resolveConflict(conflictId, 'keep_remote');
      expect(retryRes.success).toBe(true);
      expect(db.getConflicts(proj.id, 'u1').length).toBe(0);
      expect(db.getProject(proj.id, 'u1')?.title).toBe('Remote Resolved');

      sync.dispose();
      db.close();
    });

    it('rejects stale resolveConflict on account switch without modifying new account state', async () => {
      const db = new DatabaseManager(dbDir);
      db.setCloudSyncEnabled(true);
      const cloud = new AppwriteCloudManager(userDataDir);

      const loginAs = async (userId: string) => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          headers: {
            get: (h: string) =>
              h.toLowerCase() === 'x-fallback-cookies' ? JSON.stringify({ a_session: `cookie_${userId}` }) : null,
          },
          json: async () => ({}),
        }) as any;
        (cloud as any).account.get = vi.fn().mockResolvedValue({
          $id: userId,
          email: `${userId}@test.com`,
          name: userId,
          emailVerification: true,
        });
        (cloud as any).account.deleteSession = vi.fn().mockResolvedValue({});
        await cloud.login({ email: `${userId}@test.com`, password: 'Password123!' });
      };

      await loginAs('u1');

      const proj = createDefaultProject();
      proj.title = 'Original U1';
      db.createProject(proj, 'u1');

      const conflictId = db.recordConflict({
        projectId: proj.id,
        ownerId: 'u1',
        localRevision: 2,
        remoteRevision: 3,
        localSnapshotJson: JSON.stringify(createProjectSnapshot({ ...proj, revision: 2 })),
        remoteSnapshotJson: JSON.stringify({ remoteRevision: 3 }),
      });

      const getRowGate = createDeferred<any>();
      const getRowSpy = vi.fn().mockImplementation(() => getRowGate.promise);
      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: cloud,
        customTablesDB: {
          getRow: getRowSpy,
          listRows: vi.fn(),
        } as any,
      });

      const resolvePromise = sync.resolveConflict(conflictId, 'keep_remote');
      await vi.waitFor(() => expect(getRowSpy).toHaveBeenCalledTimes(1));

      // Switch to u2 mid-flight
      await loginAs('u2');

      getRowGate.resolve({
        $id: proj.id,
        ownerId: 'u1',
        cloudRevision: 3,
        headChecksum: 'a'.repeat(64),
        totalChunks: 1,
      });

      const res = await resolvePromise;
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/authentication context is no longer active/i);
      expect(db.getProject(proj.id, 'u1')?.title).toBe('Original U1');
      expect(db.getConflicts(proj.id, 'u1').length).toBe(1);

      sync.dispose();
      db.close();
    });
  });

  describe('F-05: keep_local conflict lifecycle', () => {
    it('cleans up pending queue item on immediate keep_local upload success', async () => {
      const db = new DatabaseManager(dbDir);
      db.setCloudSyncEnabled(true);
      const cloud = new AppwriteCloudManager(userDataDir);
      vi.spyOn(cloud, 'getCurrentUser').mockReturnValue({
        id: 'u1',
        email: 'u1@test.com',
        name: 'U1',
        emailVerification: true,
      });

      const proj = createDefaultProject();
      proj.title = 'Keep Local Online';
      proj.revision = 2;
      db.createProject(proj, 'u1');

      const conflictId = db.recordConflict({
        projectId: proj.id,
        ownerId: 'u1',
        localRevision: 2,
        remoteRevision: 3,
        localSnapshotJson: JSON.stringify(createProjectSnapshot(proj)),
        remoteSnapshotJson: JSON.stringify(createProjectSnapshot({ ...proj, title: 'Remote', revision: 3 })),
      });

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: cloud,
        customTablesDB: {
          getRow: vi.fn().mockResolvedValue({ $id: proj.id, ownerId: 'u1', cloudRevision: 3 }),
          listRows: vi.fn().mockResolvedValue({ rows: [] }),
        } as any,
        customGatekeeper: {
          execute: vi.fn().mockImplementation(async (payload: any) => {
            if (payload.action === 'acquire_lease') {
              return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
            }
            return { statusCode: 200, body: { success: true, cloudRevision: 4 } };
          }),
        },
      });

      const res = await sync.resolveConflict(conflictId, 'keep_local');
      expect(res.success).toBe(true);
      expect(res.queuedForUpload).toBeUndefined();
      expect(db.getConflicts(proj.id, 'u1').length).toBe(0);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');
      expect(db.getSyncState(proj.id)?.cloudRevision).toBe(4);
      expect(db.getSyncState(proj.id)?.baseRevision).toBe(4);
      expect(sync.getStatusReport().pendingCount).toBe(0);

      sync.dispose();
      db.close();
    });

    it('preserves local edits, queue item, and baseRevision when keep_local runs offline or fails upload, and succeeds after restart', async () => {
      const db = new DatabaseManager(dbDir);
      db.setCloudSyncEnabled(true);
      const cloud = new AppwriteCloudManager(userDataDir);
      vi.spyOn(cloud, 'getCurrentUser').mockReturnValue({
        id: 'u1',
        email: 'u1@test.com',
        name: 'U1',
        emailVerification: true,
      });

      const proj = createDefaultProject();
      proj.title = 'Keep Local Offline';
      proj.revision = 2;
      db.createProject(proj, 'u1');

      const conflictId = db.recordConflict({
        projectId: proj.id,
        ownerId: 'u1',
        localRevision: 2,
        remoteRevision: 3,
        localSnapshotJson: JSON.stringify(createProjectSnapshot(proj)),
        remoteSnapshotJson: JSON.stringify(createProjectSnapshot({ ...proj, title: 'Remote', revision: 3 })),
      });

      const statusEvents: any[] = [];
      const sync1 = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: cloud,
        onStatusChange: (rep) => statusEvents.push(rep),
        customTablesDB: {
          getRow: vi.fn().mockRejectedValue({ code: 'ECONNREFUSED', message: 'Network offline' }),
          listRows: vi.fn().mockResolvedValue({ rows: [] }),
        } as any,
        customGatekeeper: {
          execute: vi.fn().mockRejectedValue(new Error('Network offline')),
        },
      });

      const res = await sync1.resolveConflict(conflictId, 'keep_local');
      expect(res.success).toBe(true);
      expect(res.queuedForUpload).toBe(true);
      expect(db.getConflicts(proj.id, 'u1').length).toBe(0);

      const stateAfter = db.getSyncState(proj.id);
      expect(stateAfter?.syncStatus).toBe('pending_upload');
      expect(stateAfter?.baseRevision).toBe(3);
      expect(stateAfter?.cloudRevision).toBe(3);

      const report = sync1.getStatusReport();
      expect(report.pendingCount).toBe(1);
      expect(report.conflictCount).toBe(0);
      expect(statusEvents.length).toBeGreaterThan(0);
      expect(statusEvents[statusEvents.length - 1].pendingCount).toBe(1);

      sync1.dispose();
      db.close();

      // Simulate application restart with a fresh DatabaseManager + AppwriteSyncManager
      const db2 = new DatabaseManager(dbDir);
      const cloud2 = new AppwriteCloudManager(userDataDir);
      vi.spyOn(cloud2, 'getCurrentUser').mockReturnValue({
        id: 'u1',
        email: 'u1@test.com',
        name: 'U1',
        emailVerification: true,
      });
      vi.spyOn(cloud2, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

      const sync2 = new AppwriteSyncManager({
        dbManager: db2,
        cloudManager: cloud2,
        customTablesDB: {
          getRow: vi.fn().mockResolvedValue({ $id: proj.id, ownerId: 'u1', cloudRevision: 3 }),
          listRows: vi.fn().mockResolvedValue({ rows: [] }),
        } as any,
        customGatekeeper: {
          execute: vi.fn().mockImplementation(async (payload: any) => {
            if (payload.action === 'acquire_lease') {
              expect(payload.expectedBaseRevision).toBe(3);
              expect(payload.targetRevision).toBe(4);
              return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
            }
            return { statusCode: 200, body: { success: true, cloudRevision: 4 } };
          }),
        },
      });

      const passRes = await sync2.processSyncQueue();
      expect(passRes.processed).toBe(1);
      expect(db2.getSyncState(proj.id)?.syncStatus).toBe('clean');
      expect(db2.getSyncState(proj.id)?.cloudRevision).toBe(4);
      expect(sync2.getStatusReport().pendingCount).toBe(0);

      sync2.dispose();
      db2.close();
    });
  });
});
