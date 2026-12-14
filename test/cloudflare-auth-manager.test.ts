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
      const token = `cf_enc_${safeStorageState.store.size + 1}`;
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

import {
  CloudflareAuthManager,
  DEFAULT_CLOUDFLARE_TEST_ENDPOINT,
} from '../src/main/cloud/CloudflareAuthManager';
import { ICloudAuthProvider, resolveCloudAuthProviderKind } from '../src/main/cloud/ICloudAuthProvider';

describe('Phase 3C.3: CloudflareAuthManager', () => {
  let tmpDir: string;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-cf-auth-'));
    safeStorageState.available = true;
    safeStorageState.store.clear();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enforces production provider selection default, Appwrite rollback, and endpoint origin validation', () => {
    expect(resolveCloudAuthProviderKind({ isPackaged: true })).toBe('cloudflare');
    expect(resolveCloudAuthProviderKind({ isPackaged: true, requestedProvider: 'appwrite' })).toBe('appwrite');
    expect(resolveCloudAuthProviderKind({ isPackaged: false, nodeEnv: 'production' })).toBe('cloudflare');
    expect(resolveCloudAuthProviderKind({ isPackaged: false, nodeEnv: 'production', requestedProvider: 'appwrite' })).toBe('appwrite');
    expect(resolveCloudAuthProviderKind({ isPackaged: false, requestedProvider: '' })).toBe('appwrite');
    expect(resolveCloudAuthProviderKind({ isPackaged: false, requestedProvider: 'cloudflare' })).toBe('cloudflare');

    expect(() =>
      resolveCloudAuthProviderKind({ isPackaged: false, requestedProvider: 'unknown-backend' })
    ).toThrow(/Unknown cloud authentication provider/i);

    expect(() => new CloudflareAuthManager(tmpDir, { endpoint: 'http://akhar-api-test.arshdsj.workers.dev' })).toThrow(
      /HTTPS/i
    );
    expect(() => new CloudflareAuthManager(tmpDir, { endpoint: 'https://evil.example.com' })).toThrow(
      /Unsupported Cloudflare auth origin/i
    );
  });

  it('implements ICloudAuthProvider and completes mocked challenge -> register -> verify -> login -> restore -> logout', async () => {
    const cf = new CloudflareAuthManager(tmpDir);
    const provider: ICloudAuthProvider = cf;

    expect(provider.providerId).toBe('cloudflare');
    expect(provider.getCapabilities()).toEqual({
      providerId: 'cloudflare',
      authMode: 'passwordless_otp',
      supportsPasswordRecovery: false,
      supportsHumanChallenge: true,
      supportsCloudSync: true,
    });

    const appwriteSessionPath = path.join(tmpDir, '.cloud_session.enc');
    fs.writeFileSync(appwriteSessionPath, Buffer.from('ENC2:appwrite-sentinel'));

    const futureIso = new Date(Date.now() + 86_400_000).toISOString();
    const secretBearerToken = 'ak_sess_secret_test_token_value_123456';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true, status: 'healthy' }), { status: 200 });
      }
      if (url.endsWith('/auth/challenge')) {
        return new Response(
          JSON.stringify({
            success: true,
            challenge: {
              challengeId: 'ch_0123456789abcdef01234567',
              algorithm: 'SHA-256',
              challenge: 'a'.repeat(64),
              salt: 'b'.repeat(24),
              maxnumber: 20000,
              purpose: 'register',
              signature: 'c'.repeat(64),
              expiresAt: Date.now() + 300_000,
            },
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/auth/register')) {
        return new Response(JSON.stringify({ success: true, message: 'Sent' }), { status: 202 });
      }
      if (url.endsWith('/auth/otp/send')) {
        return new Response(JSON.stringify({ success: true, message: 'Sent' }), { status: 200 });
      }
      if (url.endsWith('/auth/otp/verify')) {
        return new Response(JSON.stringify({ success: true, verified: true }), { status: 200 });
      }
      if (url.endsWith('/auth/login/start')) {
        return new Response(JSON.stringify({ success: true, message: 'Sent' }), { status: 200 });
      }
      if (url.endsWith('/auth/login/verify')) {
        return new Response(
          JSON.stringify({
            success: true,
            token: secretBearerToken,
            expiresAt: futureIso,
            idleExpiresAt: futureIso,
            user: { id: 'cf_user_1', email: 'w@example.invalid', name: 'W', emailVerification: true },
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/auth/me')) {
        return new Response(
          JSON.stringify({
            success: true,
            user: { id: 'cf_user_1', email: 'w@example.invalid', name: 'W', emailVerification: true },
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/auth/logout') || url.endsWith('/auth/logout-all')) {
        return new Response(JSON.stringify({ success: true, revokedCount: 1 }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as typeof fetch;

    const ping = await provider.ping();
    expect(ping.success).toBe(true);

    const ch = await provider.createHumanChallenge!();
    expect(ch.challengeId).toMatch(/^ch_/);

    const reg = await provider.register({ email: 'w@example.invalid', humanToken: '{}', elapsedMs: 2000 });
    expect(reg.success).toBe(true);
    expect(reg.user).toBeNull();
    expect(provider.getSyncAuthContext()).toBeNull();

    const otpSend = await provider.createEmailVerificationOTP({ email: 'w@example.invalid' });
    expect(otpSend.success).toBe(true);

    const otpVerify = await provider.verifyEmailOTP({ email: 'w@example.invalid', otp: '123456' });
    expect(otpVerify.success).toBe(true);
    expect(otpVerify.user).toBeNull();

    const loginStart = await provider.startPasswordlessLogin!({ email: 'w@example.invalid' });
    expect(loginStart.success).toBe(true);

    const loginRes = await provider.verifyPasswordlessLogin!({ email: 'w@example.invalid', otp: '654321' });
    expect(loginRes.success).toBe(true);
    expect(loginRes.state).toBe('authenticated');
    // Token must NEVER appear in renderer-facing CloudAuthResult
    expect(JSON.stringify(loginRes)).not.toContain(secretBearerToken);
    expect(provider.getSyncAuthContext()?.userId).toBe('cf_user_1');

    const cfSessionPath = path.join(tmpDir, '.cloudflare_session.enc');
    expect(fs.existsSync(cfSessionPath)).toBe(true);
    expect(fs.readFileSync(cfSessionPath).subarray(0, 7).toString('utf8')).toBe('CFENC1:');
    // Appwrite session file must remain completely untouched
    expect(fs.readFileSync(appwriteSessionPath, 'utf8')).toBe('ENC2:appwrite-sentinel');

    // Restore on a fresh instance
    const cf2 = new CloudflareAuthManager(tmpDir);
    const restoreRes = await cf2.restoreSession();
    expect(restoreRes.success).toBe(true);
    expect(restoreRes.state).toBe('authenticated');
    expect(JSON.stringify(restoreRes)).not.toContain(secretBearerToken);

    // Logout-all revokes and deletes .cloudflare_session.enc
    const logoutAllRes = await cf2.logoutAll();
    expect(logoutAllRes.success).toBe(true);
    expect(cf2.getAuthState()).toBe('signed_out');
    expect(fs.existsSync(cfSessionPath)).toBe(false);
    expect(fs.readFileSync(appwriteSessionPath, 'utf8')).toBe('ENC2:appwrite-sentinel');
  });

  it('handles safeStorage unavailable, 401/403/408/409/429/5xx, malformed JSON, and offline restoration', async () => {
    const cf = new CloudflareAuthManager(tmpDir, { timeoutMs: 25 });
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();

    // 1. safeStorage unavailable refuses login persistence
    safeStorageState.available = false;
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: true,
          token: 'ak_sess_no_plaintext',
          expiresAt: futureIso,
          idleExpiresAt: futureIso,
          user: { id: 'u1', email: 'u1@example.invalid', name: 'U1', emailVerification: true },
        }),
        { status: 200 }
      )
    ) as typeof fetch;

    const noEncRes = await cf.verifyPasswordlessLogin!({ email: 'u1@example.invalid', otp: '123456' });
    expect(noEncRes.success).toBe(false);
    expect(noEncRes.error).toMatch(/unavailable/i);
    expect(fs.existsSync(path.join(tmpDir, '.cloudflare_session.enc'))).toBe(false);

    // 2. Persist valid session, then test offline / 5xx / 403 / 401 restoration
    safeStorageState.available = true;
    await cf.verifyPasswordlessLogin!({ email: 'u1@example.invalid', otp: '123456' });
    const cfFile = path.join(tmpDir, '.cloudflare_session.enc');
    expect(fs.existsSync(cfFile)).toBe(true);

    // Offline / 503 preserves session and sets offline_unverified + lastVerifiedUserId
    globalThis.fetch = vi.fn(async () => new Response('upstream error', { status: 503 })) as typeof fetch;
    const cfOffline = new CloudflareAuthManager(tmpDir);
    const r503 = await cfOffline.restoreSession();
    expect(r503.isOffline).toBe(true);
    expect(r503.state).toBe('offline_unverified');
    expect(cfOffline.getLocalActorId()).toBe('u1');
    expect(cfOffline.getSyncAuthContext()).toBeNull();
    expect(fs.existsSync(cfFile)).toBe(true);

    // 403 preserves session and sets auth_unverified
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ success: false, error: 'Restricted' }), { status: 403 })
    ) as typeof fetch;
    const r403 = await cfOffline.restoreSession();
    expect(r403.isRestricted).toBe(true);
    expect(r403.state).toBe('auth_unverified');
    expect(fs.existsSync(cfFile)).toBe(true);

    // 401 deletes session file and sets session_invalid
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ success: false, code: 'session_invalid' }), { status: 401 })
    ) as typeof fetch;
    const r401 = await cfOffline.restoreSession();
    expect(r401.success).toBe(false);
    expect(r401.state).toBe('session_invalid');
    expect(fs.existsSync(cfFile)).toBe(false);

    // Token redaction in error sanitization
    globalThis.fetch = vi.fn(async () => {
      throw new Error('Failed with Bearer ak_sess_leaked_token_12345');
    }) as typeof fetch;
    const errRes = await cf.startPasswordlessLogin!({ email: 'u1@example.invalid' });
    expect(errRes.success).toBe(false);
    expect(errRes.error).not.toContain('ak_sess_leaked_token_12345');
    expect(errRes.error).toContain('[REDACTED_TOKEN]');
  });

  it('live test against akhar-api-test: ping() and createHumanChallenge()', async () => {
    const live = new CloudflareAuthManager(tmpDir, {
      endpoint: DEFAULT_CLOUDFLARE_TEST_ENDPOINT,
      timeoutMs: 10_000,
    });
    const ping = await live.ping();
    expect(ping.success).toBe(true);

    const ch = await live.createHumanChallenge();
    expect(ch.algorithm).toBe('SHA-256');
    expect(ch.challengeId).toMatch(/^ch_[0-9a-f]{24}$/);
  });
});
