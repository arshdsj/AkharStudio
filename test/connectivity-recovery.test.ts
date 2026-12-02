/**
 * connectivity-recovery.test.ts - Phase 5.5.1 Silent Network Recovery & Connectivity Monitoring Tests
 *
 * Uses deterministic fake timers and controlled promise barriers to verify bounded
 * background connectivity probing, silent recovery without OS online events,
 * probe timeout/overlap protection, and authEpoch/shutdown cancellation.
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

describe('Phase 5.5.1 — Silent Network Recovery & Connectivity Monitoring', () => {
  let tempDir: string;
  let userDataDir: string;
  let dbDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-551-'));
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

  it('1-4. Failed Appwrite ping enters offline mode, schedules probe, and silently recovers & syncs without OS online event', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });

    const proj = createDefaultProject();
    db.createProject(proj, 'user_a');
    db.saveProject(proj, 'user_a');

    let appwriteReachable = false;
    const pingSpy = vi.spyOn(cloud, 'ping').mockImplementation(async () => ({
      success: appwriteReachable,
      durationMs: 1,
      ...(appwriteReachable ? {} : { error: 'ECONNREFUSED' }),
    }));

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      probeInitialMs: 15000,
      probeMaxMs: 60000,
      probeTimeoutMs: 5000,
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true, fenceEpoch: 1 } }) },
    });

    // 1. Initial sync ping fails -> enters offline mode
    const firstRes = await sync.processSyncQueue();
    expect(firstRes.processed).toBe(0);
    expect(sync.getStatusReport().isOffline).toBe(true);
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(1);

    // 2-4. Appwrite silently becomes reachable WITHOUT any OS online event
    appwriteReachable = true;
    await vi.advanceTimersByTimeAsync(15000);

    expect(pingSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(sync.getStatusReport().isOffline).toBe(false);
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(0);

    sync.dispose();
    db.close();
  });

  it('5 & 12 & 14. Repeated failed probes use bounded backoff (15s->30s->60s), preserve uploads/tombstones, and reset interval on recovery', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });

    const projUp = createDefaultProject();
    db.createProject(projUp, 'user_a');
    db.saveProject(projUp, 'user_a');

    const projDel = createDefaultProject();
    db.createProject(projDel, 'user_a');
    db.deleteProject(projDel.id, 'user_a');

    let reachable = false;
    const pingSpy = vi.spyOn(cloud, 'ping').mockImplementation(async () => ({
      success: reachable,
      durationMs: 1,
    }));

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      probeInitialMs: 15000,
      probeMaxMs: 60000,
      probeTimeoutMs: 5000,
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true, fenceEpoch: 1 } }) },
    });

    await sync.processSyncQueue(); // ping #1 fails -> schedules +15s
    expect(pingSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(14999);
    expect(pingSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); // +15s -> ping #2 fails -> schedules +30s
    expect(pingSpy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(29999);
    expect(pingSpy).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); // +30s -> ping #3 fails -> schedules +60s
    expect(pingSpy).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(59999);
    expect(pingSpy).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1); // +60s -> ping #4 fails -> capped at +60s
    expect(pingSpy).toHaveBeenCalledTimes(4);

    // 14. Both pending upload and tombstone survived all failed probes
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(2);
    expect(db.getTombstone(projDel.id)?.syncedToCloud).toBe(false);

    // Recover at +60s -> ping #5 succeeds and syncs
    reachable = true;
    await vi.advanceTimersByTimeAsync(60000);
    expect(sync.getStatusReport().isOffline).toBe(false);
    expect(db.getSyncState(projUp.id)?.syncStatus).toBe('clean');
    expect(db.getTombstone(projDel.id)?.syncedToCloud).toBe(true);

    // 12. Next outage starts back at 15s (reset backoff), not 60s
    reachable = false;
    const callsAtRecovery = pingSpy.mock.calls.length;
    sync.handleConnectivityChange(false);
    await vi.advanceTimersByTimeAsync(15000);
    expect(pingSpy.mock.calls.length).toBe(callsAtRecovery + 1);

    sync.dispose();
    db.close();
  });

  it('6-7. Probe timeout is handled without hanging, and overlapping probes are prevented', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });

    const hungPing = createDeferred<{ success: boolean; durationMs: number }>();
    const pingSpy = vi.spyOn(cloud, 'ping').mockImplementation(() => hungPing.promise);

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      probeInitialMs: 15000,
      probeMaxMs: 60000,
      probeTimeoutMs: 2000,
      customTablesDB: { getRow: async () => ({}), listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true } }) },
    });

    // Trigger offline via OS offline event
    sync.handleConnectivityChange(false);
    await vi.advanceTimersByTimeAsync(15000);
    expect(pingSpy).toHaveBeenCalledTimes(1);

    // Repeated offline events while probe is in-flight must NOT start overlapping probes
    sync.handleConnectivityChange(false);
    expect(pingSpy).toHaveBeenCalledTimes(1);

    // Advance past probeTimeoutMs (2000ms) -> probe times out cleanly and schedules next at +30s
    await vi.advanceTimersByTimeAsync(2000);
    expect(sync.getStatusReport().isOffline).toBe(true);

    hungPing.resolve({ success: true, durationMs: 1 });
    sync.dispose();
    db.close();
  });

  it('8-9. Authentication change or expiry during outstanding probe invalidates it and prevents sync', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });

    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.saveProject(projA, 'user_a');

    const probeBarrier = createDeferred<{ success: boolean; durationMs: number }>();
    vi.spyOn(cloud, 'ping').mockImplementation(() => probeBarrier.promise);

    let remoteExecutions = 0;
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      probeInitialMs: 15000,
      probeTimeoutMs: 5000,
      customTablesDB: { getRow: async () => { remoteExecutions++; throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: { execute: async () => { remoteExecutions++; return { statusCode: 200, body: { success: true } }; } },
    });

    sync.handleConnectivityChange(false);
    await vi.advanceTimersByTimeAsync(15000);

    // User logs out while probe is in-flight
    await cloud.logout();

    // Probe returns success AFTER logout -> must be fenced and must NOT start sync
    probeBarrier.resolve({ success: true, durationMs: 1 });
    await Promise.resolve();
    await Promise.resolve();

    expect(remoteExecutions).toBe(0);
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(1);

    sync.dispose();
    db.close();
  });

  it('10-11. signed_out never starts probes, and offline_unverified never starts cloud sync', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    // 10. signed_out
    const signedOutCloud = new AppwriteCloudManager(userDataDir);
    const pingSignedOut = vi.spyOn(signedOutCloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });
    const sync1 = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: signedOutCloud,
      probeInitialMs: 5000,
      customTablesDB: { getRow: async () => ({}), listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true } }) },
    });
    sync1.handleConnectivityChange(false);
    await vi.advanceTimersByTimeAsync(20000);
    expect(pingSignedOut).not.toHaveBeenCalled();
    sync1.dispose();

    // 11. offline_unverified
    const cloudAuth = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloudAuth, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloudAuth.login({ email: 'a@test.local', password: 'Password123!' });

    const offlineCloud = new AppwriteCloudManager(userDataDir);
    (offlineCloud as any).account.get = vi.fn().mockRejectedValue(new Error('offline'));
    await offlineCloud.restoreSession();
    expect(offlineCloud.getAuthState()).toBe('offline_unverified');

    let cloudOps = 0;
    const sync2 = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: offlineCloud,
      probeInitialMs: 5000,
      reconnectDebounceMs: 500,
      customTablesDB: { getRow: async () => { cloudOps++; return {}; }, listRows: async () => { cloudOps++; return { rows: [] }; } } as any,
      customGatekeeper: { execute: async () => { cloudOps++; return { statusCode: 200, body: { success: true } }; } },
    });
    sync2.handleConnectivityChange(false);
    await vi.advanceTimersByTimeAsync(20000);
    sync2.handleConnectivityChange(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(cloudOps).toBe(0);

    sync2.dispose();
    db.close();
  });

  it('13 & 15-16. Connectivity flapping avoids duplicate syncs; dispose() cancels all timers', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@test.local', password: 'Password123!' });

    const proj = createDefaultProject();
    db.createProject(proj, 'user_a');
    db.saveProject(proj, 'user_a');

    const pingSpy = vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });
    let publishCount = 0;
    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      reconnectDebounceMs: 500,
      probeInitialMs: 15000,
      customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
      customGatekeeper: {
        execute: async (p) => {
          if (p.action === 'publish') publishCount++;
          return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
        },
      },
    });

    // Rapid flap: offline -> online -> offline -> online
    sync.handleConnectivityChange(false);
    sync.handleConnectivityChange(true);
    await vi.advanceTimersByTimeAsync(100);
    sync.handleConnectivityChange(false);
    sync.handleConnectivityChange(true);
    await vi.advanceTimersByTimeAsync(600);

    expect(publishCount).toBe(1);

    // 15. dispose() cancels all pending timers cleanly
    const pingsBeforeDispose = pingSpy.mock.calls.length;
    sync.handleConnectivityChange(false);
    sync.dispose();
    await vi.advanceTimersByTimeAsync(120000);
    expect(pingSpy.mock.calls.length).toBe(pingsBeforeDispose);

    db.close();
  });

  describe('Phase 5.5.2 — Probe Overlap Hardening & offline_unverified Silent Recovery', () => {
    it('1-4. Timed-out unresolved ping blocks overlapping pings, late success/failure cannot alter state or start sync, and next probe runs only after settlement', async () => {
      const db = new DatabaseManager(dbDir);
      db.setCloudSyncEnabled(true);
      const cloud = new AppwriteCloudManager(userDataDir);
      mockAuthenticatedUser(cloud, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
      await cloud.login({ email: 'a@test.local', password: 'Password123!' });

      const proj = createDefaultProject();
      db.createProject(proj, 'user_a');
      db.saveProject(proj, 'user_a');

      const hungPing1 = createDeferred<{ success: boolean; durationMs: number }>();
      let pingCalls = 0;
      let nextPingSuccess = true;
      vi.spyOn(cloud, 'ping').mockImplementation(() => {
        pingCalls++;
        if (pingCalls === 1) return hungPing1.promise;
        return Promise.resolve({ success: nextPingSuccess, durationMs: 1 });
      });

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: cloud,
        probeInitialMs: 10000,
        probeMaxMs: 60000,
        probeTimeoutMs: 2000,
        customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
        customGatekeeper: { execute: async () => ({ statusCode: 200, body: { success: true, fenceEpoch: 1 } }) },
      });

      sync.handleConnectivityChange(false);
      await vi.advanceTimersByTimeAsync(10000); // triggers ping #1 (hung)
      expect(pingCalls).toBe(1);

      await vi.advanceTimersByTimeAsync(2000); // ping #1 times out at +2s -> schedules +20s
      expect(sync.getStatusReport().isOffline).toBe(true);

      // 1. At +20s, ping #1 is STILL unresolved -> must NOT start a second overlapping ping
      await vi.advanceTimersByTimeAsync(20000);
      expect(pingCalls).toBe(1);

      // 3-4. When ping #1 eventually resolves late (even with success: true), it is stale-fenced and does NOT clear offline or start sync
      hungPing1.resolve({ success: true, durationMs: 1 });
      await Promise.resolve();
      await Promise.resolve();
      expect(sync.getStatusReport().isOffline).toBe(true);
      expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(1);

      // 2. Now that ping #1 settled, the next scheduled probe (+40s) CAN proceed and recover cleanly
      await vi.advanceTimersByTimeAsync(40000);
      expect(pingCalls).toBeGreaterThanOrEqual(2);
      expect(sync.getStatusReport().isOffline).toBe(false);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');

      sync.dispose();
      db.close();
    });

    it('5-8 & 11 & 13. Startup in offline_unverified probes silently without OS online event, never syncs on reachability alone, and syncs only after restoreSession() verifies', async () => {
      const db = new DatabaseManager(dbDir);
      db.setCloudSyncEnabled(true);

      // Establish ENC2 session for user_a, then restart offline
      const cloud1 = new AppwriteCloudManager(userDataDir);
      mockAuthenticatedUser(cloud1, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
      await cloud1.login({ email: 'a@test.local', password: 'Password123!' });

      const offlineCloud = new AppwriteCloudManager(userDataDir);
      let onlineAuthAvailable = false;
      (offlineCloud as any).account.get = vi.fn().mockImplementation(async () => {
        if (!onlineAuthAvailable) throw new Error('network unreachable');
        return { $id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true };
      });
      const startRestore = await offlineCloud.restoreSession();
      expect(startRestore.state).toBe('offline_unverified');

      // User creates an offline project & offline tombstone while offline_unverified
      const projUp = createDefaultProject();
      db.createProject(projUp, offlineCloud.getLocalActorId());
      db.saveProject(projUp, offlineCloud.getLocalActorId());

      const projDel = createDefaultProject();
      db.createProject(projDel, offlineCloud.getLocalActorId());
      db.deleteProject(projDel.id, offlineCloud.getLocalActorId());

      let reachable = false;
      const pingSpy = vi.spyOn(offlineCloud, 'ping').mockImplementation(async () => ({
        success: reachable,
        durationMs: 1,
      }));
      const restoreSpy = vi.spyOn(offlineCloud, 'restoreSession');

      let gatekeeperCalls = 0;
      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: offlineCloud,
        probeInitialMs: 10000,
        probeMaxMs: 60000,
        probeTimeoutMs: 2000,
        customTablesDB: { getRow: async () => { throw { code: 404 }; }, listRows: async () => ({ rows: [] }) } as any,
        customGatekeeper: {
          execute: async () => {
            gatekeeperCalls++;
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          },
        },
      });

      await sync.triggerStartupOrAuthSync();
      expect(sync.getStatusReport().isOffline).toBe(true);
      expect(gatekeeperCalls).toBe(0);

      // 6 & 8. Reachability succeeds, but restoreSession() still fails -> MUST NOT authenticate or start sync!
      reachable = true;
      await vi.advanceTimersByTimeAsync(10000);
      expect(restoreSpy).toHaveBeenCalledTimes(1);
      await restoreSpy.mock.results[0].value;
      expect(offlineCloud.getAuthState()).toBe('offline_unverified');
      expect(gatekeeperCalls).toBe(0);
      expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(2);

      // 5 & 7. Next probe (+20s) sees reachability AND restoreSession() succeeds -> fresh SyncAuthContext -> sync runs!
      onlineAuthAvailable = true;
      await vi.advanceTimersByTimeAsync(20000);
      expect(restoreSpy).toHaveBeenCalledTimes(2);
      await restoreSpy.mock.results[1].value;
      await vi.advanceTimersByTimeAsync(50);
      expect(offlineCloud.getAuthState()).toBe('authenticated');
      expect(sync.getStatusReport().isOffline).toBe(false);
      expect(gatekeeperCalls).toBeGreaterThan(0);
      expect(db.getSyncState(projUp.id)?.syncStatus).toBe('clean');
      expect(db.getTombstone(projDel.id)?.syncedToCloud).toBe(true);
      expect(pingSpy).toHaveBeenCalled();

      sync.dispose();
      db.close();
    });

    it('9-10 & 12 & 14. Logout during offline_unverified recovery fences restoration; duplicate triggers do not create concurrent restoreSession calls', async () => {
      const db = new DatabaseManager(dbDir);
      db.setCloudSyncEnabled(true);

      const cloud1 = new AppwriteCloudManager(userDataDir);
      mockAuthenticatedUser(cloud1, { id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
      await cloud1.login({ email: 'a@test.local', password: 'Password123!' });

      const offlineCloud = new AppwriteCloudManager(userDataDir);
      (offlineCloud as any).account.get = vi.fn().mockRejectedValueOnce(new Error('offline'));
      await offlineCloud.restoreSession();
      expect(offlineCloud.getAuthState()).toBe('offline_unverified');

      const restoreBarrier = createDeferred<any>();
      (offlineCloud as any).account.get = vi.fn().mockImplementation(() => restoreBarrier.promise);
      const restoreSpy = vi.spyOn(offlineCloud, 'restoreSession');
      vi.spyOn(offlineCloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

      let gatekeeperCalls = 0;
      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: offlineCloud,
        probeInitialMs: 5000,
        reconnectDebounceMs: 500,
        customTablesDB: { getRow: async () => ({}), listRows: async () => ({ rows: [] }) } as any,
        customGatekeeper: { execute: async () => { gatekeeperCalls++; return { statusCode: 200, body: { success: true } }; } },
      });

      await sync.triggerStartupOrAuthSync();
      await vi.advanceTimersByTimeAsync(5000); // probe triggers restoreSession() (paused at restoreBarrier)
      expect(restoreSpy).toHaveBeenCalledTimes(1);

      // 10. Duplicate OS online trigger while restoreInFlight is true must NOT call restoreSession() again
      sync.handleConnectivityChange(true);
      await vi.advanceTimersByTimeAsync(600);
      expect(restoreSpy).toHaveBeenCalledTimes(1);

      // 9. User logs out while restoreSession() is paused -> resolve barrier -> must remain signed_out and never sync
      const logoutPromise = offlineCloud.logout();
      restoreBarrier.resolve({ $id: 'user_a', email: 'a@test.local', name: 'A', emailVerification: true });
      await logoutPromise;

      expect(offlineCloud.getAuthState()).toBe('signed_out');
      expect(gatekeeperCalls).toBe(0);

      // 12. Dispose cleans up all timers
      sync.dispose();
      await vi.advanceTimersByTimeAsync(60000);
      expect(gatekeeperCalls).toBe(0);
      db.close();
    });
  });
});
