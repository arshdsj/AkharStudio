/**
 * phase6-1-ipc-security.test.ts - Phase 6.1 Stages 3 & 6 Regression Tests
 *
 * Covers:
 *  - Stage 3: offline_unverified explicit restore-session + reachability probe + single-flight + logout race.
 *  - Stage 6: IPC trust boundary (isTrustedSenderFrame) for trusted main frame, unexpected WebContents,
 *             subframes/iframes, unexpected origins, and external URLs.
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

import { isTrustedSenderFrame } from '../src/main/security/ipcSecurity';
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

describe('Phase 6.1 — Stage 3 (Auth Restore) & Stage 6 (IPC Trust Boundary)', () => {
  let tempDir: string;
  let userDataDir: string;
  let dbDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-61-ipc-'));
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

  it('Stage 6: isTrustedSenderFrame enforces main WebContents, top-level frame, and app origin', () => {
    const mainWebContents = { id: 1 };
    const otherWebContents = { id: 2 };
    const mainFrameDev = { parent: null, url: 'http://localhost:5173/index.html' };
    const mainFrameProd = { parent: null, url: 'file:///Applications/AkharStudio/dist/index.html' };

    // 1. Trusted main application renderer (dev & prod)
    expect(
      isTrustedSenderFrame(mainWebContents, mainWebContents, mainFrameDev, mainFrameDev, 'http://localhost:5173').trusted
    ).toBe(true);
    expect(
      isTrustedSenderFrame(mainWebContents, mainWebContents, mainFrameProd, mainFrameProd).trusted
    ).toBe(true);

    // 2. Unexpected WebContents
    expect(
      isTrustedSenderFrame(otherWebContents, mainWebContents, mainFrameDev, mainFrameDev, 'http://localhost:5173').trusted
    ).toBe(false);

    // 3. Unexpected child frame / iframe
    const childFrame = { parent: mainFrameDev, url: 'http://localhost:5173/frame.html' };
    expect(
      isTrustedSenderFrame(mainWebContents, mainWebContents, childFrame, mainFrameDev, 'http://localhost:5173').trusted
    ).toBe(false);

    // 4. Unexpected origin in dev mode
    const badOriginFrame = { parent: null, url: 'https://evil.example.com/index.html' };
    expect(
      isTrustedSenderFrame(mainWebContents, mainWebContents, badOriginFrame, badOriginFrame, 'http://localhost:5173').trusted
    ).toBe(false);

    // 5. External navigation / remote origin in production mode
    const externalProdFrame = { parent: null, url: 'https://evil.example.com/dist/index.html' };
    expect(
      isTrustedSenderFrame(mainWebContents, mainWebContents, externalProdFrame, externalProdFrame).trusted
    ).toBe(false);
  });

  it('Stage 3: offline_unverified explicit restore triggers probe, blocks cloud ops until authenticated, and runs single sync on recovery', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);

    // Login online first to persist ENC2 session
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (h: string) => (h.toLowerCase() === 'x-fallback-cookies' ? '{"a_session":"cookie"}' : null) },
      json: async () => ({}),
    }) as any;
    (cloud as any).account.get = vi.fn().mockResolvedValue({
      $id: 'u1',
      email: 'u1@test.com',
      name: 'U1',
      emailVerification: true,
    });
    (cloud as any).account.deleteSession = vi.fn().mockResolvedValue({});
    await cloud.login({ email: 'u1@test.com', password: 'Password123!' });

    const proj = createDefaultProject();
    proj.title = 'Offline Restore';
    db.createProject(proj, 'u1');
    db.saveProject(proj, 'u1');

    // Simulate network failure during restoreSession -> offline_unverified
    (cloud as any).account.get = vi.fn().mockRejectedValue({ message: 'fetch failed', code: 'ECONNREFUSED' });
    const restoreOffline = await cloud.restoreSession();
    expect(restoreOffline.state).toBe('offline_unverified');

    let gatekeeperCalls = 0;
    let pingSuccess = false;
    vi.spyOn(cloud, 'ping').mockImplementation(async () => ({
      success: pingSuccess,
      durationMs: 1,
    }));

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      probeInitialMs: 50,
      probeMaxMs: 200,
      customTablesDB: {
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
        getRow: vi.fn().mockRejectedValue({ code: 404 }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          gatekeeperCalls++;
          if (payload.action === 'acquire_lease') {
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          return { statusCode: 200, body: { success: true, cloudRevision: 1 } };
        }),
      },
    });

    // Explicit restore while offline_unverified -> schedules reachability probe, zero cloud ops!
    await sync.triggerStartupOrAuthSync();
    expect(gatekeeperCalls).toBe(0);

    // Ping succeeds, but restoreSession fails (e.g. still unreachable account.get) -> still zero cloud ops
    pingSuccess = true;
    await vi.waitFor(() => {
      expect(cloud.getAuthState()).toBe('offline_unverified');
    }, { timeout: 1000 });
    expect(gatekeeperCalls).toBe(0);

    // Next probe: account.get succeeds -> transitions to authenticated and runs sync once
    (cloud as any).account.get = vi.fn().mockResolvedValue({
      $id: 'u1',
      email: 'u1@test.com',
      name: 'U1',
      emailVerification: true,
    });
    await vi.waitFor(() => {
      expect(cloud.getAuthState()).toBe('authenticated');
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');
    }, { timeout: 1000 });
    expect(gatekeeperCalls).toBe(3); // acquire_lease + upload_chunks + publish (exactly 1 sync pass)

    // Logout during in-flight restoration fences completion (serialized behind transition lock)
    const restoreGate = createDeferred<any>();
    (cloud as any).account.get = vi.fn().mockImplementation(() => restoreGate.promise);
    const pendingRestore = cloud.restoreSession();
    const pendingLogout = cloud.logout();
    restoreGate.resolve({ $id: 'u1', email: 'u1@test.com', name: 'U1', emailVerification: true });
    await pendingRestore;
    await pendingLogout;
    expect(cloud.getAuthState()).toBe('signed_out');

    sync.dispose();
    db.close();
  });
});
