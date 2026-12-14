import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { AppwriteSyncManager } from '../src/main/cloud/AppwriteSyncManager';
import { AppwriteSyncProvider } from '../src/main/cloud/AppwriteSyncProvider';
import {
  CLOUDFLARE_DOWNLOAD_PAGE_SIZE,
  CLOUDFLARE_MAX_CHUNKS_PER_BATCH,
  CloudflareSyncProvider,
} from '../src/main/cloud/CloudflareSyncProvider';
import { ICloudSyncProvider, SyncProviderError } from '../src/main/cloud/ICloudSyncProvider';
import { ICloudAuthProvider, SyncAuthContextBase } from '../src/main/cloud/ICloudAuthProvider';
import { createProjectSnapshot, chunkSnapshot } from '../src/main/cloud/ProjectSnapshotManager';

function makeMockAuthProvider(overrides: Partial<{
  userId: string;
  emailVerification: boolean;
  authEpoch: number;
  token: string | null;
  pingSuccess: boolean;
}> = {}): ICloudAuthProvider & {
  getActiveToken(): string | null;
  triggerTransition(nextEpoch: number): Promise<void>;
} {
  let userId = overrides.userId ?? 'cf_user_1';
  let emailVerification = overrides.emailVerification ?? true;
  let authEpoch = overrides.authEpoch ?? 1;
  let token = overrides.token !== undefined ? overrides.token : 'ak_sess_secret_bearer_token_123';
  let hooks: Array<(nextEpoch: number) => Promise<void> | void> = [];

  return {
    providerId: 'cloudflare',
    getCapabilities: () => ({
      providerId: 'cloudflare',
      authMode: 'passwordless_otp',
      supportsPasswordRecovery: false,
      supportsHumanChallenge: true,
      supportsCloudSync: true,
    }),
    ping: async () => ({
      success: overrides.pingSuccess ?? true,
      durationMs: 5,
      ...(overrides.pingSuccess === false ? { error: 'Offline' } : {}),
    }),
    register: async () => ({ success: true }),
    login: async () => ({ success: true }),
    logout: async () => ({ success: true }),
    restoreSession: async () => ({ success: true }),
    createEmailVerificationOTP: async () => ({ success: true }),
    verifyEmailOTP: async () => ({ success: true }),
    getAccount: async () => ({ id: userId, email: 'cf@example.invalid', name: 'CF', emailVerification }),
    getSessionStatus: () => ({
      isAuthenticated: Boolean(token),
      user: { id: userId, email: 'cf@example.invalid', name: 'CF', emailVerification },
      isEncryptionAvailable: true,
      state: emailVerification ? 'authenticated' : 'auth_unverified',
    }),
    getAuthState: () => (emailVerification ? 'authenticated' : 'auth_unverified'),
    getCurrentUser: () => ({ id: userId, email: 'cf@example.invalid', name: 'CF', emailVerification }),
    getLastVerifiedUserId: () => userId,
    getLocalActorId: () => userId,
    getAuthEpoch: () => authEpoch,
    getActiveToken: () => token,
    onBeforeAuthTransition: (hook) => {
      hooks.push(hook);
      return () => {
        hooks = hooks.filter((h) => h !== hook);
      };
    },
    getSyncAuthContext: (): SyncAuthContextBase | null => {
      if (!emailVerification || !token) return null;
      return { authEpoch, userId, emailVerification: true, authState: 'authenticated' };
    },
    isEmailVerified: () => emailVerification,
    assertVerifiedUser: () => {
      if (!emailVerification) throw new Error('Email not verified');
    },
    async triggerTransition(nextEpoch: number) {
      authEpoch = nextEpoch;
      for (const h of hooks) await h(nextEpoch);
    },
  };
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('Phase 3C.5C: CloudflareSyncProvider & Desktop Sync Integration', () => {
  let tmpDir: string;
  let dbManager: DatabaseManager;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-cf-sync-'));
    dbManager = new DatabaseManager(tmpDir);
  });

  afterEach(() => {
    try {
      dbManager.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('conforms both AppwriteSyncProvider and CloudflareSyncProvider to ICloudSyncProvider', () => {
    const appwriteProvider: ICloudSyncProvider = new AppwriteSyncProvider({
      tables: {
        listRows: async () => ({ total: 0, rows: [] }),
        getRow: async () => null,
        createRow: async () => ({}),
        updateRow: async () => ({}),
        deleteRow: async () => ({}),
      },
      gatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true } }) },
    });
    const cfProvider: ICloudSyncProvider = new CloudflareSyncProvider({
      authManager: { getActiveToken: () => 'ak_sess_test' },
    });

    expect(appwriteProvider.providerId).toBe('appwrite');
    expect(cfProvider.providerId).toBe('cloudflare');
    expect(typeof cfProvider.registerDevice).toBe('function');
    expect(typeof cfProvider.listProjects).toBe('function');
    expect(typeof cfProvider.getProject).toBe('function');
    expect(typeof cfProvider.getSyncState).toBe('function');
    expect(typeof cfProvider.acquireLease).toBe('function');
    expect(typeof cfProvider.uploadChunks).toBe('function');
    expect(typeof cfProvider.publishRevision).toBe('function');
    expect(typeof cfProvider.downloadRevisionChunks).toBe('function');
    expect(typeof cfProvider.deleteProject).toBe('function');
  });

  it('validates HTTPS test origin, sends protocol/bearer headers, and handles 401/403/404/409/413/426/429/5xx/malformed/timeout/abort without leaking tokens', async () => {
    expect(() =>
      new CloudflareSyncProvider({
        authManager: { getActiveToken: () => 'ak_sess_tok' },
        endpoint: 'https://akharstudio.arshdsj.workers.dev',
      })
    ).toThrow(/Unsupported Cloudflare sync origin/);

    const secretToken = 'ak_sess_super_secret_do_not_leak_999';
    let capturedHeaders: Record<string, string> = {};
    let capturedUrl = '';

    const okProvider = new CloudflareSyncProvider({
      authManager: { getActiveToken: () => secretToken },
      fetchFn: async (input, init) => {
        capturedUrl = String(input);
        capturedHeaders = (init?.headers as Record<string, string>) || {};
        return jsonResponse(200, { ok: true, projects: [], tombstones: [], nextCursor: null });
      },
    });

    await okProvider.listProjects({ ownerId: 'u1' });
    expect(capturedUrl).toMatch(/^https:\/\/akhar-api-test\.arshdsj\.workers\.dev\/sync\/projects/);
    expect(capturedHeaders.Authorization).toBe(`Bearer ${secretToken}`);
    expect(capturedHeaders['X-Sync-Protocol-Version']).toBe('1');

    // Error status handling + no token leakage
    for (const [status, body, expectedCode] of [
      [401, { ok: false, code: 'session_invalid', error: `Bearer ${secretToken} rejected` }, 'session_invalid'],
      [403, { ok: false, code: 'email_verification_required', error: 'Verify email' }, 'email_verification_required'],
      [413, { ok: false, code: 'payload_too_large', error: 'Too large' }, 'payload_too_large'],
      [426, { ok: false, code: 'protocol_incompatible', error: 'Upgrade required' }, 'protocol_incompatible'],
      [429, { ok: false, code: 'rate_limited', error: 'Slow down' }, 'rate_limited'],
      [503, { ok: false, error: 'Unavailable' }, 'server_error'],
    ] as Array<[number, any, string]>) {
      const p = new CloudflareSyncProvider({
        authManager: { getActiveToken: () => secretToken },
        fetchFn: async () => jsonResponse(status, body, status === 429 ? { 'Retry-After': '12' } : {}),
      });
      await expect(p.listProjects({ ownerId: 'u1' })).rejects.toMatchObject({
        statusCode: status,
        code: expectedCode,
        ...(status === 429 ? { retryAfterMs: 12000 } : {}),
      });
    }

    // Malformed JSON
    const malformedProvider = new CloudflareSyncProvider({
      authManager: { getActiveToken: () => secretToken },
      fetchFn: async () => new Response('not-json', { status: 200 }),
    });
    await expect(malformedProvider.listProjects({ ownerId: 'u1' })).rejects.toMatchObject({
      code: 'malformed_response',
    });

    // Timeout
    const timeoutProvider = new CloudflareSyncProvider({
      authManager: { getActiveToken: () => secretToken },
      timeoutMs: 20,
      fetchFn: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    });
    await expect(timeoutProvider.listProjects({ ownerId: 'u1' })).rejects.toMatchObject({
      statusCode: 408,
      isTimeout: true,
    });

    // External AbortSignal
    const ac = new AbortController();
    ac.abort();
    await expect(okProvider.listProjects({ ownerId: 'u1', signal: ac.signal })).rejects.toThrow(/aborted/i);

    // 404 on getProject -> { found: false }
    const notFoundProvider = new CloudflareSyncProvider({
      authManager: { getActiveToken: () => secretToken },
      fetchFn: async () => jsonResponse(404, { ok: false, code: 'project_not_found' }),
    });
    expect(await notFoundProvider.getProject({ ownerId: 'u1', projectId: 'p1' })).toEqual({ found: false });

    // Token never leaked in SyncProviderError
    try {
      await new CloudflareSyncProvider({
        authManager: { getActiveToken: () => secretToken },
        fetchFn: async () => {
          throw new Error(`Request failed with Bearer ${secretToken}`);
        },
      }).listProjects({ ownerId: 'u1' });
    } catch (err: any) {
      expect(err).toBeInstanceOf(SyncProviderError);
      expect(err.message).not.toContain(secretToken);
    }
  });

  it('executes full Cloudflare sync lifecycle: registerDevice, first upload, multi-batch chunks, ambiguous publish reconciliation, multi-page download, and delete', async () => {
    const auth = makeMockAuthProvider({ userId: 'u_cf_1' });
    const created = dbManager.createProject(undefined, 'u_cf_1');
    const saved = dbManager.getProject(created.id, 'u_cf_1')!;
    saved.title = 'ਸਕ੍ਰਿਪਟ 1';
    dbManager.saveProject(saved, 'u_cf_1');
    dbManager.enqueueSync(created.id, 'upload', undefined, 'u_cf_1');
    const calls: Array<{ method: string; url: string; body?: any }> = [];

    // Stateful simulated Cloudflare Worker backend
    let remoteProject: any = null;
    const storedChunks = new Map<string, any[]>();
    let registerCount = 0;

    const cfProvider = new CloudflareSyncProvider({
      authManager: auth,
      fetchFn: async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method || 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ method, url: url.pathname + url.search, body });

        if (method === 'POST' && url.pathname === '/sync/devices/register') {
          registerCount++;
          return jsonResponse(200, { ok: true, deviceId: body.deviceId });
        }
        if (method === 'GET' && url.pathname === '/sync/projects') {
          return jsonResponse(200, {
            ok: true,
            projects: remoteProject ? [remoteProject] : [],
            tombstones: [],
            nextCursor: null,
          });
        }
        if (method === 'GET' && url.pathname === `/sync/projects/${created.id}`) {
          if (!remoteProject) return jsonResponse(404, { ok: false, code: 'project_not_found' });
          return jsonResponse(200, { ok: true, project: remoteProject });
        }
        if (method === 'POST' && url.pathname === `/sync/projects/${created.id}/lease`) {
          return jsonResponse(200, {
            ok: true,
            fenceEpoch: 1,
            leaseToken: 'lt_cf_1',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            resumed: false,
          });
        }
        if (method === 'POST' && url.pathname === `/sync/projects/${created.id}/chunks`) {
          const key = `${created.id}:${body.targetRevision}`;
          const prev = storedChunks.get(key) || [];
          storedChunks.set(key, [...prev, ...body.chunks]);
          return jsonResponse(200, { ok: true, storedCount: body.chunks.length });
        }
        if (method === 'POST' && url.pathname === `/sync/projects/${created.id}/publish`) {
          // Simulate Worker committing in D1, then returning 502 (ambiguous response!)
          remoteProject = {
            id: created.id,
            title: body.title,
            description: body.description || '',
            contentUpdatedAt: body.contentUpdatedAt || new Date().toISOString(),
            isArchived: false,
            cloudRevision: body.targetRevision,
            headChecksum: body.headChecksum,
            totalChunks: body.totalChunks,
            fenceEpoch: body.fenceEpoch,
            updatedAt: new Date().toISOString(),
          };
          return jsonResponse(502, { ok: false, error: 'Upstream gateway error' });
        }
        if (method === 'GET' && url.pathname === `/sync/projects/${created.id}/revisions/1/chunks`) {
          const chunksList = storedChunks.get(`${created.id}:1`) || [];
          return jsonResponse(200, {
            ok: true,
            projectId: created.id,
            cloudRevision: 1,
            headChecksum: remoteProject?.headChecksum,
            totalChunks: chunksList.length,
            chunks: chunksList.map((c: any) => ({
              chunkIndex: c.chunkIndex,
              totalChunks: chunksList.length,
              chunkData: c.chunkData,
              checksum: remoteProject?.headChecksum,
            })),
          });
        }
        if (method === 'DELETE' && url.pathname === `/sync/projects/${created.id}`) {
          remoteProject = null;
          return jsonResponse(200, { ok: true, deleted: true, fenceEpoch: 2 });
        }
        return jsonResponse(404, { ok: false, code: 'not_found' });
      },
    });

    const syncManager = new AppwriteSyncManager({
      dbManager,
      cloudManager: auth as any,
      authProvider: auth,
      syncProvider: cfProvider,
    });
    const stableDeviceId = syncManager.getDeviceId();
    expect(stableDeviceId).toBeTruthy();

    syncManager.setEnabled(true);
    const res = await syncManager.processSyncQueue();
    expect(res.errors).toEqual([]);
    expect(registerCount).toBe(1);
    expect(remoteProject?.cloudRevision).toBe(1);

    // Local sync state must be clean after ambiguous publish reconciliation confirmed remote head!
    const ss = dbManager.getSyncState(created.id);
    expect(ss?.syncStatus).toBe('clean');
    expect(ss?.cloudRevision).toBe(1);

    // Verify multi-batch chunk upload (> 25 chunks) & multi-page download (> 50 chunks)
    const bigSnap = createProjectSnapshot({
      ...saved,
      revision: 2,
      drafts: [
        {
          ...saved.drafts[0],
          blocks: [{ id: 'b1', type: 'action', text: 'ਕ'.repeat(120_000) }],
        },
      ],
    });
    const bigChunks = chunkSnapshot(bigSnap, 2500);
    expect(bigChunks.length).toBeGreaterThan(CLOUDFLARE_MAX_CHUNKS_PER_BATCH);
    expect(bigChunks.length).toBeGreaterThan(CLOUDFLARE_DOWNLOAD_PAGE_SIZE);

    let chunkPostCount = 0;
    const pagedProvider = new CloudflareSyncProvider({
      authManager: auth,
      fetchFn: async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method || 'GET';
        if (method === 'POST' && url.pathname.endsWith('/chunks')) {
          const body = JSON.parse(String(init?.body));
          expect(body.chunks.length).toBeLessThanOrEqual(CLOUDFLARE_MAX_CHUNKS_PER_BATCH);
          expect(body.leaseToken).toBe('lt_big');
          chunkPostCount++;
          return jsonResponse(200, { ok: true, storedCount: body.chunks.length });
        }
        if (method === 'GET' && url.pathname.endsWith('/chunks')) {
          const offset = Number(url.searchParams.get('offset') || 0);
          const limit = Number(url.searchParams.get('limit') || 50);
          const slice = bigChunks.slice(offset, offset + limit);
          return jsonResponse(200, {
            ok: true,
            headChecksum: bigSnap.checksum,
            totalChunks: bigChunks.length,
            chunks: slice.map((c) => ({
              chunkIndex: c.chunkIndex,
              totalChunks: c.totalChunks,
              chunkData: c.chunkData,
              checksum: c.checksum,
            })),
          });
        }
        return jsonResponse(404, { ok: false });
      },
    });

    const upRes = await pagedProvider.uploadChunks({
      ownerId: 'u_cf_1',
      projectId: created.id,
      deviceId: stableDeviceId,
      expectedBaseRevision: 1,
      targetRevision: 2,
      fenceEpoch: 2,
      leaseToken: 'lt_big',
      headChecksum: bigSnap.checksum,
      totalChunks: bigChunks.length,
      chunks: bigChunks,
    });
    expect(upRes.ok).toBe(true);
    expect(chunkPostCount).toBe(Math.ceil(bigChunks.length / CLOUDFLARE_MAX_CHUNKS_PER_BATCH));

    const dlRes = await pagedProvider.downloadRevisionChunks({
      ownerId: 'u_cf_1',
      projectId: created.id,
      cloudRevision: 2,
    });
    expect(dlRes.chunks).toHaveLength(bigChunks.length);

    // Local deletion propagates to DELETE /sync/projects/:id
    dbManager.deleteProject(created.id, 'u_cf_1');
    const delPass = await syncManager.processSyncQueue();
    expect(delPass.errors).toEqual([]);
    expect(remoteProject).toBeNull();

    syncManager.dispose();
  });

  it('rejects unverified users, preserves local projects offline, handles lease expiry & conflicts, and aborts on auth epoch transition', async () => {
    // 1. Unverified user cannot sync
    const unverifiedAuth = makeMockAuthProvider({ userId: 'u_unv', emailVerification: false });
    const unvProj = dbManager.createProject(undefined, 'u_unv');
    let remoteCalled = false;
    const unvSync = new AppwriteSyncManager({
      dbManager,
      cloudManager: unverifiedAuth as any,
      authProvider: unverifiedAuth,
      syncProvider: new CloudflareSyncProvider({
        authManager: unverifiedAuth,
        fetchFn: async () => {
          remoteCalled = true;
          return jsonResponse(200, { ok: true });
        },
      }),
    });
    unvSync.setEnabled(true);
    const unvRes = await unvSync.processSyncQueue();
    expect(unvRes.processed).toBe(0);
    expect(remoteCalled).toBe(false);
    expect(dbManager.getProject(unvProj.id, 'u_unv')).toBeTruthy();
    unvSync.dispose();

    // 2. Offline / unreachable remote preserves local screenplay & pending queue
    const offlineAuth = makeMockAuthProvider({ userId: 'u_off', pingSuccess: false });
    const offProj = dbManager.createProject(undefined, 'u_off');
    dbManager.enqueueSync(offProj.id, 'upload', undefined, 'u_off');
    const offTitle = offProj.title;
    const offSync = new AppwriteSyncManager({
      dbManager,
      cloudManager: offlineAuth as any,
      authProvider: offlineAuth,
      syncProvider: new CloudflareSyncProvider({ authManager: offlineAuth }),
    });
    offSync.setEnabled(true);
    const offRes = await offSync.processSyncQueue();
    expect(offRes.processed).toBe(0);
    expect(dbManager.getProject(offProj.id, 'u_off')?.title).toBe(offTitle);
    expect(dbManager.getPendingSyncQueue(20, 'u_off').length).toBeGreaterThan(0);
    offSync.dispose();

    // 3. Lease expiry (409 stale_fence_epoch on chunk upload) & auth epoch invalidation
    const raceAuth = makeMockAuthProvider({ userId: 'u_race' });
    const raceProj = dbManager.createProject(undefined, 'u_race');
    dbManager.enqueueSync(raceProj.id, 'upload', undefined, 'u_race');
    const raceTitle = raceProj.title;
    const raceSync = new AppwriteSyncManager({
      dbManager,
      cloudManager: raceAuth as any,
      authProvider: raceAuth,
      syncProvider: new CloudflareSyncProvider({
        authManager: raceAuth,
        fetchFn: async (input, init) => {
          const url = new URL(String(input));
          const method = init?.method || 'GET';
          if (method === 'POST' && url.pathname === '/sync/devices/register') {
            return jsonResponse(200, { ok: true, deviceId: 'dev' });
          }
          if (method === 'GET' && url.pathname === `/sync/projects/${raceProj.id}`) {
            return jsonResponse(404, { ok: false, code: 'project_not_found' });
          }
          if (method === 'POST' && url.pathname.endsWith('/lease')) {
            // Simulate account switch / auth epoch change mid-sync!
            await raceAuth.triggerTransition(2);
            return jsonResponse(200, { ok: true, fenceEpoch: 1, leaseToken: 'lt_stale' });
          }
          return jsonResponse(409, { ok: false, code: 'stale_fence_epoch', error: 'Lease expired' });
        },
      }),
    });
    raceSync.setEnabled(true);
    await raceSync.processSyncQueue();
    // Must not mark clean when auth epoch changed mid-sync
    expect(dbManager.getSyncState(raceProj.id)?.syncStatus).not.toBe('clean');
    expect(dbManager.getProject(raceProj.id, 'u_race')?.title).toBe(raceTitle);
    raceSync.dispose();
  });

  it('excludes remote tombstones from Initial Sync Comparison while preserving legitimate archived projects', async () => {
    const auth = makeMockAuthProvider({ userId: 'u_cmp' });
    const localDeletedProj = dbManager.createProject(undefined, 'u_cmp');
    dbManager.setSyncState({
      projectId: localDeletedProj.id,
      cloudRevision: 1,
      baseRevision: 1,
      lastSyncedAt: '2026-01-01T00:00:00.000Z',
      syncStatus: 'clean',
    });

    const syncMgr = new AppwriteSyncManager({
      dbManager,
      cloudManager: auth as any,
      authProvider: auth,
      syncProvider: new CloudflareSyncProvider({
        authManager: auth,
        fetchFn: async (input, init) => {
          const url = new URL(String(input));
          const method = init?.method || 'GET';
          if (method === 'GET' && url.pathname === '/sync/projects') {
            return jsonResponse(200, {
              ok: true,
              projects: [
                {
                  id: 'remote_active_1',
                  ownerId: 'u_cmp',
                  title: 'Active Remote Script',
                  description: 'Drama',
                  isArchived: false,
                  cloudRevision: 3,
                  headChecksum: 'chk_1',
                  totalChunks: 1,
                  fenceEpoch: 1,
                  contentUpdatedAt: '2026-01-02T00:00:00.000Z',
                },
                {
                  id: 'remote_archived_1',
                  ownerId: 'u_cmp',
                  title: 'Archived Script',
                  description: 'Old draft',
                  isArchived: true,
                  cloudRevision: 2,
                  headChecksum: 'chk_2',
                  totalChunks: 1,
                  fenceEpoch: 1,
                  contentUpdatedAt: '2026-01-02T00:00:00.000Z',
                },
              ],
              tombstones: [
                {
                  projectId: 'remote_tombstone_only',
                  ownerId: 'u_cmp',
                  baseRevision: 4,
                  deletedAt: '2026-01-03T00:00:00.000Z',
                },
                {
                  projectId: localDeletedProj.id,
                  ownerId: 'u_cmp',
                  baseRevision: 1,
                  deletedAt: '2026-01-03T00:00:00.000Z',
                },
              ],
              nextCursor: null,
            });
          }
          if (method === 'POST' && url.pathname === '/sync/devices/register') {
            return jsonResponse(200, { ok: true, deviceId: 'dev' });
          }
          return jsonResponse(404, { ok: false, code: 'not_found' });
        },
      }),
    });

    const overview = await syncMgr.getInitialSyncComparison();
    const ids = overview.items.map((i) => i.projectId);
    expect(ids).toContain('remote_active_1');
    expect(ids).toContain('remote_archived_1');
    expect(ids).not.toContain('remote_tombstone_only');

    const archivedItem = overview.items.find((i) => i.projectId === 'remote_archived_1');
    expect(archivedItem?.category).toBe('cloud_only');
    expect(archivedItem?.isArchived).toBe(true);

    const localTombItem = overview.items.find((i) => i.projectId === localDeletedProj.id);
    expect(localTombItem?.category).toBe('local_only');
    expect(overview.cloudOnlyCount).toBe(2);

    // Tombstone processing during normal syncRemoteUpdates still deletes localDeletedProj
    const pullRes = await syncMgr.syncRemoteUpdates();
    expect(pullRes.errors.filter((e) => e.includes(localDeletedProj.id))).toEqual([]);
    expect(dbManager.getProject(localDeletedProj.id, 'u_cmp')).toBeNull();
    syncMgr.dispose();
  });

  it('classifies definitive vs ambiguous publish failures accurately via top-level code and body.code fallback', () => {
    const auth = makeMockAuthProvider({ userId: 'u_cls' });
    const syncMgr = new AppwriteSyncManager({
      dbManager,
      cloudManager: auth as any,
      authProvider: auth,
      syncProvider: new CloudflareSyncProvider({ authManager: auth }),
    });
    const classify = (syncMgr as any).isAmbiguousPublishFailure.bind(syncMgr);

    // Definitive HTTP 500 pre-commit rejections on top-level pubRes.code
    expect(classify({ statusCode: 500, code: 'transaction_not_committed' })).toBe(false);
    expect(classify({ statusCode: 500, code: 'missing_lease' })).toBe(false);
    expect(classify({ statusCode: 500, code: 'invalid_manifest' })).toBe(false);
    expect(classify({ statusCode: 500, code: 'invalid_checksum' })).toBe(false);

    // Ambiguous 5xx / 0 / network errors
    expect(classify({ statusCode: 500, code: 'internal_error' })).toBe(true);
    expect(classify({ statusCode: 502 })).toBe(true);
    expect(classify({ statusCode: 503 })).toBe(true);
    expect(classify({ statusCode: 504 })).toBe(true);
    expect(classify({ statusCode: 0 })).toBe(true);
    expect(classify(undefined, new Error('ECONNRESET'))).toBe(true);

    // Definitive 4xx rejections
    expect(classify({ statusCode: 401, code: 'unauthorized' })).toBe(false);
    expect(classify({ statusCode: 403, code: 'forbidden' })).toBe(false);
    expect(classify({ statusCode: 409, code: 'stale_fence_epoch' })).toBe(false);

    // Compatibility fallback when only body.code is populated
    expect(classify({ statusCode: 500, body: { code: 'missing_lease' } })).toBe(false);
    syncMgr.dispose();
  });

  it('handles 409 stale_fence_epoch on chunk upload: reacquires when head unchanged, stops on exhaustion, conflicts on newer revision/competing device, aborts on authEpoch change', async () => {
    // 1. Recoverable lease expiry: remote head unchanged -> reacquire once -> upload & publish succeed
    {
      const auth = makeMockAuthProvider({ userId: 'u_reacq' });
      const proj = dbManager.createProject(undefined, 'u_reacq');
      let leaseCount = 0;
      const chunkTokens: string[] = [];

      const syncMgr = new AppwriteSyncManager({
        dbManager,
        cloudManager: auth as any,
        authProvider: auth,
        syncProvider: new CloudflareSyncProvider({
          authManager: auth,
          fetchFn: async (input, init) => {
            const url = new URL(String(input));
            const method = init?.method || 'GET';
            if (method === 'POST' && url.pathname === '/sync/devices/register') {
              return jsonResponse(200, { ok: true, deviceId: 'dev' });
            }
            if (method === 'GET' && url.pathname === `/sync/projects/${proj.id}`) {
              return jsonResponse(404, { ok: false, code: 'project_not_found' });
            }
            if (method === 'POST' && url.pathname.endsWith('/lease')) {
              leaseCount++;
              return jsonResponse(200, {
                ok: true,
                fenceEpoch: leaseCount,
                leaseToken: `lt_${leaseCount}`,
              });
            }
            if (method === 'POST' && url.pathname.endsWith('/chunks')) {
              const body = JSON.parse(String(init?.body || '{}'));
              chunkTokens.push(body.leaseToken);
              if (body.leaseToken === 'lt_1') {
                return jsonResponse(409, { ok: false, code: 'stale_fence_epoch', error: 'Lease expired' });
              }
              return jsonResponse(200, { ok: true, uploaded: body.chunks.length });
            }
            if (method === 'POST' && url.pathname.endsWith('/publish')) {
              const body = JSON.parse(String(init?.body || '{}'));
              expect(body.leaseToken).toBe('lt_2');
              expect(body.fenceEpoch).toBe(2);
              return jsonResponse(200, { ok: true, cloudRevision: 1, fenceEpoch: 2 });
            }
            return jsonResponse(404, { ok: false });
          },
        }),
      });

      const res = await syncMgr.uploadProjectSnapshot(proj);
      expect(res.success).toBe(true);
      expect(leaseCount).toBe(2);
      expect(chunkTokens).toEqual(['lt_1', 'lt_2']);
      expect(dbManager.getSyncState(proj.id)?.syncStatus).toBe('clean');
      syncMgr.dispose();
    }

    // 2. Exhausted reacquisition: repeated 409 stale_fence_epoch -> fails cleanly without marking clean
    {
      const auth = makeMockAuthProvider({ userId: 'u_exh' });
      const proj = dbManager.createProject(undefined, 'u_exh');
      dbManager.enqueueSync(proj.id, 'upload', undefined, 'u_exh');
      let leaseCount = 0;

      const syncMgr = new AppwriteSyncManager({
        dbManager,
        cloudManager: auth as any,
        authProvider: auth,
        syncProvider: new CloudflareSyncProvider({
          authManager: auth,
          fetchFn: async (input, init) => {
            const url = new URL(String(input));
            const method = init?.method || 'GET';
            if (method === 'POST' && url.pathname === '/sync/devices/register') {
              return jsonResponse(200, { ok: true, deviceId: 'dev' });
            }
            if (method === 'GET' && url.pathname === `/sync/projects/${proj.id}`) {
              return jsonResponse(404, { ok: false, code: 'project_not_found' });
            }
            if (method === 'POST' && url.pathname.endsWith('/lease')) {
              leaseCount++;
              return jsonResponse(200, { ok: true, fenceEpoch: leaseCount, leaseToken: `lt_${leaseCount}` });
            }
            if (method === 'POST' && url.pathname.endsWith('/chunks')) {
              return jsonResponse(409, { ok: false, code: 'stale_fence_epoch', error: 'Lease expired' });
            }
            return jsonResponse(500, { ok: false });
          },
        }),
      });

      const res = await syncMgr.uploadProjectSnapshot(proj);
      expect(res.success).toBe(false);
      expect((res as any).code).toBe('stale_fence_epoch');
      expect(leaseCount).toBe(2);
      expect(dbManager.getSyncState(proj.id)?.syncStatus).not.toBe('clean');
      expect(dbManager.getPendingSyncQueue(20, 'u_exh').length).toBeGreaterThan(0);
      syncMgr.dispose();
    }

    // 3. Competing device acquires lease during reacquisition -> records conflict
    {
      const auth = makeMockAuthProvider({ userId: 'u_comp' });
      const proj = dbManager.createProject(undefined, 'u_comp');
      let leaseCount = 0;

      const syncMgr = new AppwriteSyncManager({
        dbManager,
        cloudManager: auth as any,
        authProvider: auth,
        syncProvider: new CloudflareSyncProvider({
          authManager: auth,
          fetchFn: async (input, init) => {
            const url = new URL(String(input));
            const method = init?.method || 'GET';
            if (method === 'POST' && url.pathname === '/sync/devices/register') {
              return jsonResponse(200, { ok: true, deviceId: 'dev' });
            }
            if (method === 'GET' && url.pathname === `/sync/projects/${proj.id}`) {
              return jsonResponse(404, { ok: false, code: 'project_not_found' });
            }
            if (method === 'POST' && url.pathname.endsWith('/lease')) {
              leaseCount++;
              if (leaseCount === 1) {
                return jsonResponse(200, { ok: true, fenceEpoch: 1, leaseToken: 'lt_1' });
              }
              return jsonResponse(409, {
                ok: false,
                code: 'lease_held_by_other_device',
                error: 'Held by other device',
              });
            }
            if (method === 'POST' && url.pathname.endsWith('/chunks')) {
              return jsonResponse(409, { ok: false, code: 'stale_fence_epoch', error: 'Lease expired' });
            }
            return jsonResponse(404, { ok: false });
          },
        }),
      });

      const res = await syncMgr.uploadProjectSnapshot(proj);
      expect(res.success).toBe(false);
      expect(res.conflict).toBe(true);
      expect(dbManager.getSyncState(proj.id)?.syncStatus).toBe('conflict');
      syncMgr.dispose();
    }

    // 4. Remote head advanced during chunk upload -> records conflict without reacquiring lease
    {
      const auth = makeMockAuthProvider({ userId: 'u_adv' });
      const proj = dbManager.createProject(undefined, 'u_adv');
      let getCount = 0;
      let leaseCount = 0;

      const syncMgr = new AppwriteSyncManager({
        dbManager,
        cloudManager: auth as any,
        authProvider: auth,
        syncProvider: new CloudflareSyncProvider({
          authManager: auth,
          fetchFn: async (input, init) => {
            const url = new URL(String(input));
            const method = init?.method || 'GET';
            if (method === 'POST' && url.pathname === '/sync/devices/register') {
              return jsonResponse(200, { ok: true, deviceId: 'dev' });
            }
            if (method === 'GET' && url.pathname === `/sync/projects/${proj.id}`) {
              getCount++;
              if (getCount === 1) {
                return jsonResponse(404, { ok: false, code: 'project_not_found' });
              }
              return jsonResponse(200, {
                ok: true,
                kind: 'project',
                project: {
                  projectId: proj.id,
                  ownerId: 'u_adv',
                  title: proj.title,
                  description: '',
                  isArchived: false,
                  cloudRevision: 1,
                  headChecksum: 'remote_chk',
                  totalChunks: 1,
                  fenceEpoch: 2,
                  contentUpdatedAt: '2026-01-02T00:00:00.000Z',
                },
              });
            }
            if (method === 'POST' && url.pathname.endsWith('/lease')) {
              leaseCount++;
              return jsonResponse(200, { ok: true, fenceEpoch: 1, leaseToken: 'lt_1' });
            }
            if (method === 'POST' && url.pathname.endsWith('/chunks')) {
              return jsonResponse(409, { ok: false, code: 'stale_fence_epoch', error: 'Lease expired' });
            }
            return jsonResponse(404, { ok: false });
          },
        }),
      });

      const res = await syncMgr.uploadProjectSnapshot(proj);
      expect(res.success).toBe(false);
      expect(res.conflict).toBe(true);
      expect((res as any).code).toBe('stale_base_revision');
      expect(leaseCount).toBe(1);
      expect(dbManager.getSyncState(proj.id)?.syncStatus).toBe('conflict');
      syncMgr.dispose();
    }

    // 5. Auth epoch change during chunk upload 409 -> aborts immediately via StaleAuthContextError
    {
      const auth = makeMockAuthProvider({ userId: 'u_ep' });
      const proj = dbManager.createProject(undefined, 'u_ep');
      let leaseCount = 0;

      const syncMgr = new AppwriteSyncManager({
        dbManager,
        cloudManager: auth as any,
        authProvider: auth,
        syncProvider: new CloudflareSyncProvider({
          authManager: auth,
          fetchFn: async (input, init) => {
            const url = new URL(String(input));
            const method = init?.method || 'GET';
            if (method === 'POST' && url.pathname === '/sync/devices/register') {
              return jsonResponse(200, { ok: true, deviceId: 'dev' });
            }
            if (method === 'GET' && url.pathname === `/sync/projects/${proj.id}`) {
              return jsonResponse(404, { ok: false, code: 'project_not_found' });
            }
            if (method === 'POST' && url.pathname.endsWith('/lease')) {
              leaseCount++;
              return jsonResponse(200, { ok: true, fenceEpoch: 1, leaseToken: 'lt_1' });
            }
            if (method === 'POST' && url.pathname.endsWith('/chunks')) {
              await auth.triggerTransition(2);
              return jsonResponse(409, { ok: false, code: 'stale_fence_epoch', error: 'Lease expired' });
            }
            return jsonResponse(404, { ok: false });
          },
        }),
      });

      await expect(syncMgr.uploadProjectSnapshot(proj)).rejects.toThrow(/Sync aborted/i);
      expect(leaseCount).toBe(1);
      expect(dbManager.getSyncState(proj.id)?.syncStatus).not.toBe('clean');
      syncMgr.dispose();
    }
  });

  it('exercises getSyncState, incremental r2 upload, multi-batch (>25) upload & multi-page (>50) download, and resolveConflict through AppwriteSyncManager', async () => {
    const auth = makeMockAuthProvider({ userId: 'u_e2e' });
    let stateCall = 0;
    const provider = new CloudflareSyncProvider({
      authManager: auth,
      fetchFn: async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method || 'GET';
        if (method === 'GET' && url.pathname === '/sync/state') {
          stateCall++;
          if (stateCall === 1) {
            return jsonResponse(200, {
              ok: true,
              states: [
                {
                  projectId: 'p_state',
                  deviceId: 'dev_1',
                  lastSyncedRevision: 3,
                  lastSyncedAt: '2026-01-03T00:00:00.000Z',
                  headChecksum: 'chk_3',
                  totalChunks: 2,
                },
              ],
            });
          }
          return jsonResponse(401, { ok: false, code: 'unauthorized', error: 'Denied' });
        }
        return jsonResponse(404, { ok: false });
      },
    });

    const foundStates = await provider.getSyncState({ ownerId: 'u_e2e', deviceId: 'dev_1' });
    expect(foundStates).toHaveLength(1);
    expect(foundStates[0].projectId).toBe('p_state');
    expect(foundStates[0].lastSyncedRevision).toBe(3);

    await expect(provider.getSyncState({ ownerId: 'u_e2e', deviceId: 'dev_1' })).rejects.toThrow(SyncProviderError);

    // Full in-memory stateful Cloudflare sync server for orchestrator E2E:
    // r1 upload (>25 chunks, >50 chunks for download pagination), r2 incremental upload, download, and conflict resolution
    const proj = dbManager.createProject(undefined, 'u_e2e');
    const saved = dbManager.getProject(proj.id, 'u_e2e')!;
    // Build ~55 chunks (> CLOUDFLARE_MAX_CHUNKS_PER_BATCH=25 and > CLOUDFLARE_DOWNLOAD_PAGE_SIZE=50)
    // using unique text per block so chunks are incompressible/distinct
    const largeBlocks = Array.from({ length: 1200 }, (_, idx) => ({
      id: `b_${idx}`,
      type: 'action' as const,
      text: `Scene action block ${idx}: ` + 'ਗੁਰਮੁਖੀ_'.repeat(32) + `_${idx}_` + 'x'.repeat(1300),
    }));
    dbManager.saveProject({ ...saved, drafts: [{ ...saved.drafts[0], blocks: largeBlocks }] }, 'u_e2e');

    const remoteHeads = new Map<string, any>();
    const remoteChunks = new Map<string, Array<{ chunkIndex: number; chunkData: string; checksum: string; totalChunks: number }>>();
    const uploadBatchSizes: number[] = [];
    const downloadPages: Array<{ offset: number; limit: number }> = [];

    const e2eSync = new AppwriteSyncManager({
      dbManager,
      cloudManager: auth as any,
      authProvider: auth,
      syncProvider: new CloudflareSyncProvider({
        authManager: auth,
        fetchFn: async (input, init) => {
          const url = new URL(String(input));
          const method = init?.method || 'GET';
          if (method === 'POST' && url.pathname === '/sync/devices/register') {
            return jsonResponse(200, { ok: true, deviceId: 'dev' });
          }
          if (method === 'GET' && url.pathname === `/sync/projects/${proj.id}`) {
            const head = remoteHeads.get(proj.id);
            if (!head) return jsonResponse(404, { ok: false, code: 'project_not_found' });
            return jsonResponse(200, { ok: true, kind: 'project', project: head });
          }
          if (method === 'POST' && url.pathname === `/sync/projects/${proj.id}/lease`) {
            const body = JSON.parse(String(init?.body || '{}'));
            const prevEpoch = remoteHeads.get(proj.id)?.fenceEpoch || 0;
            return jsonResponse(200, { ok: true, fenceEpoch: prevEpoch + 1, leaseToken: `lt_${body.targetRevision}` });
          }
          if (method === 'POST' && url.pathname === `/sync/projects/${proj.id}/chunks`) {
            const body = JSON.parse(String(init?.body || '{}'));
            uploadBatchSizes.push(body.chunks.length);
            const key = `${proj.id}:r${body.targetRevision}`;
            const existing = remoteChunks.get(key) || [];
            existing.push(
              ...body.chunks.map((c: any) => ({
                chunkIndex: c.chunkIndex,
                chunkData: c.chunkData,
                totalChunks: body.totalChunks,
                checksum: body.headChecksum,
              }))
            );
            remoteChunks.set(key, existing);
            return jsonResponse(200, { ok: true, uploaded: body.chunks.length });
          }
          if (method === 'POST' && url.pathname === `/sync/projects/${proj.id}/publish`) {
            const body = JSON.parse(String(init?.body || '{}'));
            remoteHeads.set(proj.id, {
              projectId: proj.id,
              ownerId: 'u_e2e',
              title: body.title,
              description: body.description,
              isArchived: body.isArchived,
              cloudRevision: body.targetRevision,
              headChecksum: body.headChecksum,
              totalChunks: body.totalChunks,
              fenceEpoch: body.fenceEpoch,
              contentUpdatedAt: body.contentUpdatedAt,
            });
            return jsonResponse(200, { ok: true, cloudRevision: body.targetRevision, fenceEpoch: body.fenceEpoch });
          }
          if (method === 'GET' && url.pathname.endsWith('/chunks')) {
            const rev = Number(url.pathname.split('/')[5]);
            const offset = Number(url.searchParams.get('offset') || '0');
            const limit = Number(url.searchParams.get('limit') || '50');
            downloadPages.push({ offset, limit });
            const all = remoteChunks.get(`${proj.id}:r${rev}`) || [];
            const slice = all.slice(offset, offset + limit);
            return jsonResponse(200, {
              ok: true,
              chunks: slice,
              totalChunks: all.length,
              hasMore: offset + slice.length < all.length,
            });
          }
          return jsonResponse(404, { ok: false });
        },
      }),
    });

    // r1 upload (>50 chunks -> >2 upload batches)
    const projForR1 = dbManager.getProject(proj.id, 'u_e2e')!;
    const r1 = await e2eSync.uploadProjectSnapshot(projForR1);
    expect(r1.success).toBe(true);
    expect(uploadBatchSizes.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...uploadBatchSizes)).toBeLessThanOrEqual(CLOUDFLARE_MAX_CHUNKS_PER_BATCH);
    expect(dbManager.getSyncState(proj.id)?.cloudRevision).toBe(1);
    expect(dbManager.getSyncState(proj.id)?.syncStatus).toBe('clean');

    // r2 incremental upload
    const pAfterR1 = dbManager.getProject(proj.id, 'u_e2e')!;
    const pUpdatedR2 = { ...pAfterR1, title: 'Updated R2 Title' };
    dbManager.saveProject(pUpdatedR2, 'u_e2e');
    const r2 = await e2eSync.uploadProjectSnapshot(dbManager.getProject(proj.id, 'u_e2e')!);
    expect(r2.success).toBe(true);
    expect(remoteHeads.get(proj.id).cloudRevision).toBe(2);
    expect(dbManager.getSyncState(proj.id)?.cloudRevision).toBe(2);
    expect(dbManager.getSyncState(proj.id)?.syncStatus).toBe('clean');

    // Multi-page (>50 chunks) download through AppwriteSyncManager.fetchRemoteSnapshot
    const downloaded = await e2eSync.fetchRemoteSnapshot(proj.id, 2);
    expect(downloaded.title).toBe('Updated R2 Title');
    expect(downloadPages.length).toBeGreaterThanOrEqual(2);
    expect(downloadPages[0]).toEqual({ offset: 0, limit: CLOUDFLARE_DOWNLOAD_PAGE_SIZE });
    expect(downloadPages[1]).toEqual({ offset: CLOUDFLARE_DOWNLOAD_PAGE_SIZE, limit: CLOUDFLARE_DOWNLOAD_PAGE_SIZE });

    // resolveConflict('keep_remote') & resolveConflict('keep_local') with CloudflareSyncProvider
    const remoteR2Snap = createProjectSnapshot({ ...dbManager.getProject(proj.id, 'u_e2e')!, revision: 2 });
    const conflictId = dbManager.recordConflict({
      projectId: proj.id,
      localRevision: 2,
      remoteRevision: 2,
      localSnapshotJson: JSON.stringify(remoteR2Snap),
      remoteSnapshotJson: JSON.stringify(remoteR2Snap),
    });
    const useCloudRes = await e2eSync.resolveConflict(conflictId, 'keep_remote');
    expect(useCloudRes.success).toBe(true);
    expect(dbManager.getSyncState(proj.id)?.syncStatus).toBe('clean');

    const conflictId2 = dbManager.recordConflict({
      projectId: proj.id,
      localRevision: 3,
      remoteRevision: 2,
      localSnapshotJson: JSON.stringify(remoteR2Snap),
      remoteSnapshotJson: JSON.stringify(remoteR2Snap),
    });
    const keepLocalRes = await e2eSync.resolveConflict(conflictId2, 'keep_local');
    expect(keepLocalRes.success).toBe(true);
    expect(remoteHeads.get(proj.id).cloudRevision).toBe(3);
    expect(dbManager.getSyncState(proj.id)?.syncStatus).toBe('clean');

    e2eSync.dispose();
  });
});
