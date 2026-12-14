import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { safeStorageState } = vi.hoisted(() => ({
  safeStorageState: {
    available: true,
    store: new Map<string, string>(),
  },
}));

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => safeStorageState.available,
    encryptString: (plain: string) => {
      const token = `enc_${safeStorageState.store.size + 1}`;
      safeStorageState.store.set(token, plain);
      return Buffer.from(token, 'utf8');
    },
    decryptString: (buf: Buffer) => {
      const key = buf.toString('utf8');
      const val = safeStorageState.store.get(key);
      if (val === undefined) throw new Error('Unable to decrypt');
      return val;
    },
  },
}));

import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import type { ICloudAuthProvider } from '../src/main/cloud/ICloudAuthProvider';

describe('Phase 3C.2: ICloudAuthProvider Extraction & AppwriteCloudManager Parity', () => {
  let tmpDir: string;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-auth-iface-'));
    safeStorageState.available = true;
    safeStorageState.store.clear();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. AppwriteCloudManager satisfies ICloudAuthProvider and exposes Appwrite capabilities', () => {
    const manager = new AppwriteCloudManager(tmpDir);
    const provider: ICloudAuthProvider = manager;

    expect(provider.providerId).toBe('appwrite');
    expect(provider.getCapabilities()).toEqual({
      providerId: 'appwrite',
      authMode: 'password',
      supportsPasswordRecovery: true,
      supportsHumanChallenge: true,
      supportsCloudSync: true,
    });
    expect(typeof provider.ping).toBe('function');
    expect(typeof provider.register).toBe('function');
    expect(typeof provider.login).toBe('function');
    expect(typeof provider.logout).toBe('function');
    expect(typeof provider.restoreSession).toBe('function');
    expect(typeof provider.getAccount).toBe('function');
    expect(typeof provider.getSessionStatus).toBe('function');
    expect(typeof provider.getAuthState).toBe('function');
    expect(typeof provider.getCurrentUser).toBe('function');
    expect(typeof provider.getLastVerifiedUserId).toBe('function');
    expect(typeof provider.getLocalActorId).toBe('function');
    expect(typeof provider.getAuthEpoch).toBe('function');
    expect(typeof provider.onBeforeAuthTransition).toBe('function');
    expect(typeof provider.getSyncAuthContext).toBe('function');
    expect(typeof provider.createEmailVerificationOTP).toBe('function');
    expect(typeof provider.verifyEmailOTP).toBe('function');
    expect(typeof provider.isEmailVerified).toBe('function');
    expect(typeof provider.assertVerifiedUser).toBe('function');
  });

  it('2-8. Preserves login, ENC2 safeStorage, authEpoch, syncContext, actorId, restoreSession, and logout', async () => {
    const manager = new AppwriteCloudManager(tmpDir);
    const provider: ICloudAuthProvider = manager;

    const observedEpochs: number[] = [];
    const unsubscribe = provider.onBeforeAuthTransition((nextEpoch) => {
      observedEpochs.push(nextEpoch);
    });

    // Mock Appwrite email session HTTP response + account.get()
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      headers: new Headers({ 'x-fallback-cookies': 'a_session_test=secret_cookie_val' }),
      json: async () => ({}),
    } as unknown as Response);

    const accountMock = (manager as unknown as { account: { get: () => Promise<any>; deleteSession: (id: string) => Promise<void> } }).account;
    accountMock.get = vi.fn().mockResolvedValue({
      $id: 'user_appwrite_1',
      email: 'writer@example.invalid',
      name: 'Writer',
      emailVerification: true,
    });
    accountMock.deleteSession = vi.fn().mockResolvedValue(undefined);

    const loginRes = await provider.login({
      email: 'writer@example.invalid',
      password: 'valid-password-123',
    });

    expect(loginRes.success).toBe(true);
    expect(loginRes.state).toBe('authenticated');
    expect(provider.getAuthState()).toBe('authenticated');
    expect(provider.getLocalActorId()).toBe('user_appwrite_1');
    expect(provider.getAuthEpoch()).toBe(1);
    expect(observedEpochs).toEqual([1]);

    const syncCtx = provider.getSyncAuthContext();
    expect(syncCtx).not.toBeNull();
    expect(syncCtx?.userId).toBe('user_appwrite_1');
    expect(syncCtx?.emailVerification).toBe(true);

    // Verify .cloud_session.enc uses ENC2: format
    const sessionFile = path.join(tmpDir, '.cloud_session.enc');
    expect(fs.existsSync(sessionFile)).toBe(true);
    const rawBuf = fs.readFileSync(sessionFile);
    expect(rawBuf.subarray(0, 5).toString('utf8')).toBe('ENC2:');

    // Simulate offline restoreSession on a new instance: preserves .cloud_session.enc & lastVerifiedUserId
    const offlineManager = new AppwriteCloudManager(tmpDir);
    (offlineManager as unknown as { account: { get: () => Promise<any> } }).account.get = vi
      .fn()
      .mockRejectedValue(new Error('fetch failed'));

    const offlineRes = await offlineManager.restoreSession();
    expect(offlineRes.success).toBe(false);
    expect(offlineRes.isOffline).toBe(true);
    expect(offlineRes.state).toBe('offline_unverified');
    expect(offlineManager.getLocalActorId()).toBe('user_appwrite_1');
    expect(offlineManager.getSyncAuthContext()).toBeNull();
    expect(fs.existsSync(sessionFile)).toBe(true);

    // Logout clears state and deletes .cloud_session.enc
    const logoutRes = await provider.logout();
    expect(logoutRes.success).toBe(true);
    expect(provider.getAuthState()).toBe('signed_out');
    expect(provider.getLocalActorId()).toBeNull();
    expect(provider.getSyncAuthContext()).toBeNull();
    expect(fs.existsSync(sessionFile)).toBe(false);

    unsubscribe();
  });
});
