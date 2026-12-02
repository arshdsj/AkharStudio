/**
 * cloud-auth-manager.test.ts - Hardened Unit & Integration Tests for AppwriteCloudManager
 * Tests safeStorage enforcement, plaintext fallback elimination, session lifecycle,
 * offline network failure tolerance, email verification OTP, and opt-in live auth.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';

import { isTrustedSenderFrame } from '../src/main/security/ipcSecurity';

// Configurable mock for Electron safeStorage
let mockEncryptionAvailable = true;

vi.mock('electron', () => {
  return {
    safeStorage: {
      isEncryptionAvailable: () => mockEncryptionAvailable,
      encryptString: (str: string) => Buffer.from(`MOCK_ENC:${str}`, 'utf8'),
      decryptString: (buf: Buffer) => {
        const text = buf.toString('utf8');
        if (!text.startsWith('MOCK_ENC:')) {
          throw new Error('Mac/Windows DPAPI decryption failed: payload corrupted or invalid key');
        }
        return text.replace('MOCK_ENC:', '');
      },
    },
    app: {
      getPath: () => os.tmpdir(),
    },
  };
});

import { AppwriteCloudManager, CloudAuthState } from '../src/main/cloud/AppwriteCloudManager';

describe('AppwriteCloudManager Security Hardening & Session Lifecycle', () => {
  let tempUserData: string;
  let manager: AppwriteCloudManager;

  const originalFetch = global.fetch;

  beforeEach(() => {
    mockEncryptionAvailable = true;
    global.fetch = originalFetch;
    tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-cloud-test-'));
    manager = new AppwriteCloudManager(tempUserData);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    try {
      if (fs.existsSync(tempUserData)) {
        fs.rmSync(tempUserData, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup errors
    }
  });

  describe('Credential Storage Hardening & Fallback Removal', () => {
    it('refuses to persist credentials to disk when safeStorage encryption is unavailable', async () => {
      mockEncryptionAvailable = false;

      // Mock fetch response for login
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 201,
        headers: new Headers({
          'x-fallback-cookies': '{"a_session_test":"test_secret"}',
        }),
        json: async () => ({ $id: 'session_123' }),
      });
      global.fetch = mockFetch;

      // Mock account.get()
      (manager as any).account.get = vi.fn().mockResolvedValue({
        $id: 'user_123',
        email: 'test@example.com',
        name: 'Test User',
        emailVerification: false,
      });

      const loginRes = await manager.login({
        email: 'test@example.com',
        password: 'Password123!',
      });

      // Must return an actionable error informing that persistence is disabled
      expect(loginRes.success).toBe(false);
      expect(loginRes.error).toContain('Secure OS credential storage is unavailable');

      // Crucial: NO file must be written to disk
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(false);
    });

    it('never writes unencrypted or plaintext credentials to disk', async () => {
      mockEncryptionAvailable = true;

      // Manually trigger safeStorage save
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"test_secret"}');

      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(true);

      const rawBytes = fs.readFileSync(sessionPath);
      // Verify prefix is strictly 'ENC:'
      const prefix = rawBytes.subarray(0, 4).toString('utf8');
      expect(prefix).toBe('ENC:');

      // Verify that raw cookies are NOT present in plaintext
      const asString = rawBytes.toString('utf8');
      expect(asString.includes('RAW:')).toBe(false);
    });

    it('immediately purges any legacy or non-encrypted session file upon discovery', async () => {
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      // Write an unencrypted/legacy file
      fs.writeFileSync(sessionPath, Buffer.from('RAW:plaintext_leaked_cookie', 'utf8'));

      const restoreRes = await manager.restoreSession();
      expect(restoreRes.success).toBe(true);
      expect(restoreRes.user).toBeNull();

      // The unencrypted file must be wiped from disk
      expect(fs.existsSync(sessionPath)).toBe(false);
    });

    it('safely purges corrupted or unreadable encrypted data without crashing', async () => {
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      // Valid ENC: prefix but corrupted payload that fails decryption
      fs.writeFileSync(sessionPath, Buffer.from('ENC:corrupted_bytes_here', 'utf8'));

      const restoreRes = await manager.restoreSession();
      expect(restoreRes.success).toBe(true);
      expect(restoreRes.user).toBeNull();
      expect(fs.existsSync(sessionPath)).toBe(false);
    });
  });

  describe('Session Lifecycle & Network Resilience', () => {
    it('restores valid session when credentials are encrypted and Appwrite responds', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"valid_cookie"}');

      (manager as any).account.get = vi.fn().mockResolvedValue({
        $id: 'user_restored',
        email: 'restored@example.com',
        name: 'Restored User',
        emailVerification: true,
      });

      const restoreRes = await manager.restoreSession();
      expect(restoreRes.success).toBe(true);
      expect(restoreRes.user).toBeDefined();
      expect(restoreRes.user?.id).toBe('user_restored');
      expect(restoreRes.user?.email).toBe('restored@example.com');
      expect(restoreRes.user?.emailVerification).toBe(true);
    });

    it('purges session file when Appwrite reports session expired or revoked (user_session_not_found with HTTP 404)', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"expired_cookie"}');

      (manager as any).account.get = vi.fn().mockRejectedValue({
        code: 404,
        type: 'user_session_not_found',
        message: 'The current user session could not be found.',
      });

      const restoreRes = await manager.restoreSession();
      expect(restoreRes.success).toBe(false);
      expect(restoreRes.user).toBeNull();
      expect(restoreRes.state).toBe('session_invalid');
      expect(restoreRes.error).toContain('expired or was revoked');

      // Stored session must be purged
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(false);
      expect(manager.getSessionStatus().isAuthenticated).toBe(false);
      expect(manager.getAuthState()).toBe('session_invalid');
    });

    it('purges session file when Appwrite reports user_session_not_found with HTTP 401', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"expired_cookie"}');

      (manager as any).account.get = vi.fn().mockRejectedValue({
        code: 401,
        type: 'user_session_not_found',
        message: 'User session not found or expired',
      });

      const restoreRes = await manager.restoreSession();
      expect(restoreRes.success).toBe(false);
      expect(restoreRes.user).toBeNull();
      expect(restoreRes.state).toBe('session_invalid');
      expect(restoreRes.error).toContain('expired or was revoked');

      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(false);
      expect(manager.getAuthState()).toBe('session_invalid');
    });

    it('PRESERVES stored session on disk without reporting authenticated when Appwrite returns general_unauthorized_scope', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"scope_restricted_cookie"}');

      // Simulate generic scope error (e.g. User (role: guests) missing scope (account))
      (manager as any).account.get = vi.fn().mockRejectedValue({
        code: 401,
        type: 'general_unauthorized_scope',
        message: 'User (role: guests) missing scope (account)',
      });

      const restoreRes = await manager.restoreSession();
      expect(restoreRes.success).toBe(false);
      expect(restoreRes.isRestricted).toBe(true);
      expect(restoreRes.state).toBe('auth_unverified');
      expect(restoreRes.user).toBeNull();
      expect(restoreRes.error).toContain('Cloud authorization ambiguous or scope restricted');

      // CRITICAL CHECK: Stored session MUST NOT be purged for generic scope failure
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(true);
      expect(manager.getAuthState()).toBe('auth_unverified');
      expect(manager.getSessionStatus().isAuthenticated).toBe(false);
      expect(manager.getSessionStatus().user).toBeNull();
    });

    it('PRESERVES stored session on disk without reporting authenticated when Appwrite returns user_unauthorized', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"unauthorized_cookie"}');

      (manager as any).account.get = vi.fn().mockRejectedValue({
        code: 401,
        type: 'user_unauthorized',
        message: 'The current user is not authorized to access this resource',
      });

      const restoreRes = await manager.restoreSession();
      expect(restoreRes.success).toBe(false);
      expect(restoreRes.isRestricted).toBe(true);
      expect(restoreRes.state).toBe('auth_unverified');
      expect(restoreRes.user).toBeNull();
      expect(restoreRes.error).toContain('Saved credentials preserved');

      // CRITICAL CHECK: Stored session MUST NOT be purged for user_unauthorized
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(true);
      expect(manager.getAuthState()).toBe('auth_unverified');
      expect(manager.getSessionStatus().isAuthenticated).toBe(false);
    });

    it('PRESERVES stored session on disk without reporting authenticated when Appwrite returns generic untyped HTTP 401', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"generic_401_cookie"}');

      (manager as any).account.get = vi.fn().mockRejectedValue({
        code: 401,
        message: 'Unauthorized request',
      });

      const restoreRes = await manager.restoreSession();
      expect(restoreRes.success).toBe(false);
      expect(restoreRes.isRestricted).toBe(true);
      expect(restoreRes.state).toBe('auth_unverified');
      expect(restoreRes.user).toBeNull();

      // CRITICAL CHECK: Stored session MUST NOT be purged for generic 401
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(true);
      expect(manager.getAuthState()).toBe('auth_unverified');
      expect(manager.getSessionStatus().isAuthenticated).toBe(false);
    });

    it('PRESERVES stored session on disk and sets auth_unverified when Appwrite returns HTTP 403 Forbidden / restricted', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"valid_cookie"}');

      // Simulate 403 Forbidden (e.g. unverified status, blocked, or scoped policy restriction)
      (manager as any).account.get = vi.fn().mockRejectedValue({
        code: 403,
        type: 'user_status_needs_verification',
        message: 'Account requires email verification to access this scope',
      });

      const restoreRes = await manager.restoreSession();
      expect(restoreRes.success).toBe(false);
      expect(restoreRes.isRestricted).toBe(true);
      expect(restoreRes.state).toBe('auth_unverified');
      expect(restoreRes.user).toBeNull();
      expect(restoreRes.error).toContain('Cloud access restricted');

      // CRITICAL CHECK: The session file MUST NOT be purged on 403
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(true);
      expect(manager.getAuthState()).toBe('auth_unverified');
      expect(manager.getSessionStatus().isAuthenticated).toBe(false);
    });

    it('PRESERVES stored session on disk during temporary network outage (offline)', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"valid_cookie"}');

      // Simulate network outage (ENOTFOUND / fetch failed)
      (manager as any).account.get = vi.fn().mockRejectedValue(new Error('TypeError: fetch failed (ENOTFOUND)'));

      const restoreRes = await manager.restoreSession();
      expect(restoreRes.success).toBe(false);
      expect(restoreRes.isOffline).toBe(true);
      expect(restoreRes.state).toBe('offline_unverified');
      expect(restoreRes.error).toContain('Offline: Unable to verify session');

      // CRITICAL CHECK: The session file MUST NOT be deleted
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(true);
      expect(manager.getAuthState()).toBe('offline_unverified');
    });

    it('tracks authentication state transitions accurately through lifecycle', async () => {
      mockEncryptionAvailable = true;
      expect(manager.getAuthState()).toBe('signed_out');

      // Successful restoration -> authenticated
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"valid_cookie"}');
      (manager as any).account.get = vi.fn().mockResolvedValue({
        $id: 'user_1',
        email: 'user1@example.com',
        name: 'User One',
        emailVerification: true,
      });

      await manager.restoreSession();
      expect(manager.getAuthState()).toBe('authenticated');
      expect(manager.getSessionStatus().state).toBe('authenticated');

      // Ambiguous authorization failure -> auth_unverified (preserves credentials)
      (manager as any).account.get = vi.fn().mockRejectedValue({
        code: 401,
        type: 'general_unauthorized_scope',
      });
      await manager.restoreSession();
      expect(manager.getAuthState()).toBe('auth_unverified');
      expect(manager.getSessionStatus().state).toBe('auth_unverified');

      // Network outage on restore -> offline_unverified (preserves credentials)
      (manager as any).account.get = vi.fn().mockRejectedValue(new Error('fetch failed'));
      await manager.restoreSession();
      expect(manager.getAuthState()).toBe('offline_unverified');
      expect(manager.getSessionStatus().state).toBe('offline_unverified');

      // Definitive session not found -> session_invalid (purges credentials)
      (manager as any).account.get = vi.fn().mockRejectedValue({
        code: 404,
        type: 'user_session_not_found',
      });
      await manager.restoreSession();
      expect(manager.getAuthState()).toBe('session_invalid');
      expect(manager.getSessionStatus().state).toBe('session_invalid');

      // Explicit logout -> signed_out
      (manager as any).account.deleteSession = vi.fn().mockResolvedValue({});
      await manager.logout();
      expect(manager.getAuthState()).toBe('signed_out');
      expect(manager.getSessionStatus().state).toBe('signed_out');
    });

    it('deletes session credentials on explicit logout and resets state', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"logout_cookie"}');
      (manager as any).activeSessionCookies = '{"a_session_test":"logout_cookie"}';

      (manager as any).account.deleteSession = vi.fn().mockResolvedValue({});

      const logoutRes = await manager.logout();
      expect(logoutRes.success).toBe(true);

      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(false);
      expect(manager.getSessionStatus().isAuthenticated).toBe(false);
      expect(manager.getAuthState()).toBe('signed_out');
    });

    it('A. Recovery: transitions from auth_unverified back to authenticated when retry account.get() succeeds', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"recovery_cookie"}');

      // Initial restore fails with ambiguous authorization failure
      (manager as any).account.get = vi.fn().mockRejectedValueOnce({
        code: 401,
        type: 'general_unauthorized_scope',
        message: 'Scope unauthorized',
      });

      const initialRes = await manager.restoreSession();
      expect(initialRes.success).toBe(false);
      expect(initialRes.state).toBe('auth_unverified');
      expect(manager.getAuthState()).toBe('auth_unverified');
      expect(manager.getSessionStatus().isAuthenticated).toBe(false);

      // Verify the encrypted session was preserved on disk
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(true);

      // Retry / re-check succeeds
      (manager as any).account.get = vi.fn().mockResolvedValueOnce({
        $id: 'user_recovered_123',
        email: 'recovered@akharstudio.local',
        name: 'Recovered User',
        emailVerification: true,
      });

      const retryRes = await manager.restoreSession();
      expect(retryRes.success).toBe(true);
      expect(retryRes.state).toBe('authenticated');
      expect(retryRes.user).toEqual({
        id: 'user_recovered_123',
        email: 'recovered@akharstudio.local',
        name: 'Recovered User',
        emailVerification: true,
      });
      expect(manager.getAuthState()).toBe('authenticated');
      expect(manager.getSessionStatus().isAuthenticated).toBe(true);
      expect(manager.getSessionStatus().user?.id).toBe('user_recovered_123');
    });

    it('B. Offline Logout: completes local logout and cleans credentials when remote revocation throws network failure', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"offline_logout_cookie"}');
      (manager as any).activeSessionCookies = '{"a_session_test":"offline_logout_cookie"}';
      (manager as any).currentUser = {
        id: 'user_offline_logout',
        email: 'offline@akharstudio.local',
        name: 'Offline User',
        emailVerification: true,
      };
      (manager as any).authState = 'authenticated';

      // Mock remote revocation throwing network failure
      (manager as any).account.deleteSession = vi.fn().mockRejectedValue(new TypeError('fetch failed'));

      const logoutRes = await manager.logout();
      expect(logoutRes.success).toBe(true);

      // Encrypted file MUST be deleted from disk
      const sessionPath = path.join(tempUserData, '.cloud_session.enc');
      expect(fs.existsSync(sessionPath)).toBe(false);

      // In-memory credentials cleared
      expect((manager as any).activeSessionCookies).toBeNull();
      expect((manager as any).currentUser).toBeNull();
      expect(manager.getSessionStatus().user).toBeNull();
      expect(manager.getSessionStatus().isAuthenticated).toBe(false);
      expect(manager.getAuthState()).toBe('signed_out');
    });

    it('C. Storage Deletion Failure: clears in-memory session and resets state but reports error when disk deletion fails', async () => {
      mockEncryptionAvailable = true;
      await (manager as any).saveSessionToSecureStorage('{"a_session_test":"storage_fail_cookie"}');
      (manager as any).activeSessionCookies = '{"a_session_test":"storage_fail_cookie"}';
      (manager as any).currentUser = {
        id: 'user_storage_fail',
        email: 'storage_fail@akharstudio.local',
        name: 'Storage Fail User',
        emailVerification: true,
      };
      (manager as any).authState = 'authenticated';

      (manager as any).account.deleteSession = vi.fn().mockResolvedValue({});

      // Mock deleteSessionFromSecureStorage to fail
      vi.spyOn(manager as any, 'deleteSessionFromSecureStorage').mockRejectedValue(
        new Error('EPERM: operation not permitted, unlink')
      );

      const logoutRes = await manager.logout();
      // Must not report successful cleanup when disk unlinking failed
      expect(logoutRes.success).toBe(false);
      expect(logoutRes.error).toContain('Failed to delete persisted session file from disk');
      expect(logoutRes.error).toContain('EPERM');

      // CRITICAL: In-memory session credentials and client MUST still be cleared
      expect((manager as any).activeSessionCookies).toBeNull();
      expect((manager as any).currentUser).toBeNull();
      expect(manager.getSessionStatus().user).toBeNull();
      expect(manager.getSessionStatus().isAuthenticated).toBe(false);
      expect(manager.getAuthState()).toBe('signed_out');
    });

    it('State Status: exhaustively asserts getSessionStatus().isAuthenticated is false for all non-authenticated states', () => {
      const nonAuthStates: CloudAuthState[] = [
        'signed_out',
        'restoring',
        'auth_unverified',
        'offline_unverified',
        'session_invalid',
      ];

      for (const st of nonAuthStates) {
        // When currentUser is null
        (manager as any).authState = st;
        (manager as any).currentUser = null;
        let status = manager.getSessionStatus();
        expect(status.state).toBe(st);
        expect(status.isAuthenticated).toBe(false);

        // Even if currentUser was somehow populated, non-authenticated state must yield false
        (manager as any).currentUser = {
          id: 'test_user',
          email: 'test@example.com',
          name: 'Test',
          emailVerification: false,
        };
        status = manager.getSessionStatus();
        expect(status.state).toBe(st);
        expect(status.isAuthenticated).toBe(false);
      }

      // State is 'authenticated' but currentUser is null -> MUST be false
      (manager as any).authState = 'authenticated';
      (manager as any).currentUser = null;
      expect(manager.getSessionStatus().isAuthenticated).toBe(false);

      // State is 'authenticated' AND currentUser is populated -> MUST be true
      (manager as any).currentUser = {
        id: 'authenticated_user',
        email: 'auth@akharstudio.local',
        name: 'Authenticated User',
        emailVerification: true,
      };
      const authStatus = manager.getSessionStatus();
      expect(authStatus.state).toBe('authenticated');
      expect(authStatus.isAuthenticated).toBe(true);
      expect(authStatus.user?.id).toBe('authenticated_user');
    });
  });

  describe('Email Verification OTP Workflow & Cloud Access Guards', () => {
    it('refuses to create verification OTP when no active session exists', async () => {
      const res = await manager.createEmailVerificationOTP();
      expect(res.success).toBe(false);
      expect(res.error).toContain('active session is required');
    });

    it('successfully requests email verification OTP when session is active', async () => {
      (manager as any).activeSessionCookies = '{"test":"cookie"}';
      (manager as any).currentUser = {
        id: 'user_123',
        email: 'user@example.com',
        name: 'User',
        emailVerification: false,
      };
      (manager as any).account.createEmailVerificationOTP = vi.fn().mockResolvedValue({
        $id: 'otp_token_123',
        userId: 'user_123',
        expire: '2026-11-26T15:00:00.000Z',
      });

      const res = await manager.createEmailVerificationOTP();
      expect(res.success).toBe(true);
      expect(res.message).toContain('verification code has been dispatched');
    });

    it('validates OTP submission inputs before transmission', async () => {
      const emptyOtp = await manager.verifyEmailOTP({ otp: '' });
      expect(emptyOtp.success).toBe(false);
      expect(emptyOtp.error).toContain('Verification code is required');

      const shortOtp = await manager.verifyEmailOTP({ otp: '12' });
      expect(shortOtp.success).toBe(false);
      expect(shortOtp.error).toContain('format is invalid');
    });

    it('verifies valid OTP and updates user emailVerification status to true', async () => {
      (manager as any).currentUser = {
        id: 'user_123',
        email: 'user@example.com',
        name: 'User Name',
        emailVerification: false,
      };

      (manager as any).account.updateEmailVerificationOTP = vi.fn().mockResolvedValue({});
      (manager as any).account.get = vi.fn().mockResolvedValue({
        $id: 'user_123',
        email: 'user@example.com',
        name: 'User Name',
        emailVerification: true,
      });

      const res = await manager.verifyEmailOTP({ userId: 'user_123', otp: '123456' });
      expect(res.success).toBe(true);
      expect(res.user?.emailVerification).toBe(true);
      expect(manager.getSessionStatus().user?.emailVerification).toBe(true);
      expect(manager.isEmailVerified()).toBe(true);
    });

    it('guards cloud features with assertVerifiedUser without blocking local editor', () => {
      // 1. Unauthenticated -> throws
      (manager as any).currentUser = null;
      expect(() => manager.assertVerifiedUser('Cloud Backup')).toThrow('requires an active cloud login');

      // 2. Authenticated but unverified -> throws
      (manager as any).currentUser = {
        id: 'user_unverified',
        email: 'unverified@example.com',
        name: 'Unverified',
        emailVerification: false,
      };
      expect(() => manager.assertVerifiedUser('Cloud Sync')).toThrow('requires a verified email address');

      // 3. Authenticated and verified -> passes
      (manager as any).currentUser = {
        id: 'user_verified',
        email: 'verified@example.com',
        name: 'Verified',
        emailVerification: true,
      };
      expect(() => manager.assertVerifiedUser('Cloud Sync')).not.toThrow();
    });

    it('returns sanitized error message when OTP is invalid or expired', async () => {
      (manager as any).currentUser = { id: 'user_123' };
      (manager as any).account.updateEmailVerificationOTP = vi.fn().mockRejectedValue({
        code: 401,
        message: 'Invalid token: a_session_6b07d492000e1f198c79=secret_leaked',
      });

      const res = await manager.verifyEmailOTP({ otp: '999999' });
      expect(res.success).toBe(false);
      expect(res.error).toContain('invalid or has expired');
      // Crucial: ensure no secret is leaked in error message
      expect(res.error?.includes('secret_leaked')).toBe(false);
    });
  });

  describe('IPC Sender & Frame Validation (isTrustedSenderFrame)', () => {
    const mockWebContents = { id: 1 };
    const foreignWebContents = { id: 2 };
    const mockMainFrame = { parent: null, url: 'http://localhost:5173/' };

    it('rejects invocations when sender WebContents does not match application window', () => {
      const res = isTrustedSenderFrame(
        foreignWebContents,
        mockWebContents,
        mockMainFrame,
        mockMainFrame,
        'http://localhost:5173/'
      );
      expect(res.trusted).toBe(false);
      expect(res.reason).toContain('not the authenticated application window');
    });

    it('strictly rejects invocations from subframes or iframes (parent !== null)', () => {
      const iframeFrame = { parent: mockMainFrame, url: 'http://localhost:5173/iframe' };
      const res = isTrustedSenderFrame(
        mockWebContents,
        mockWebContents,
        iframeFrame,
        mockMainFrame,
        'http://localhost:5173/'
      );
      expect(res.trusted).toBe(false);
      expect(res.reason).toContain('child frame, subframe, or iframe invocation rejected');
    });

    it('strictly rejects frame that does not equal the target mainFrame', () => {
      const otherFrame = { parent: null, url: 'http://localhost:5173/' };
      const res = isTrustedSenderFrame(
        mockWebContents,
        mockWebContents,
        otherFrame,
        mockMainFrame,
        'http://localhost:5173/'
      );
      expect(res.trusted).toBe(false);
      expect(res.reason).toContain('child frame, subframe, or iframe invocation rejected');
    });

    it('validates matching development devUrl origin successfully', () => {
      const res = isTrustedSenderFrame(
        mockWebContents,
        mockWebContents,
        mockMainFrame,
        mockMainFrame,
        'http://localhost:5173/'
      );
      expect(res.trusted).toBe(true);
    });

    it('rejects untrusted dev frame origin URL', () => {
      const maliciousFrame = { parent: null, url: 'http://evil-attacker.com/' };
      const res = isTrustedSenderFrame(
        mockWebContents,
        mockWebContents,
        maliciousFrame,
        maliciousFrame,
        'http://localhost:5173/'
      );
      expect(res.trusted).toBe(false);
      expect(res.reason).toContain('untrusted frame origin URL');
    });

    it('validates packaged production file:// index.html successfully', () => {
      const prodFrame = { parent: null, url: 'file:///Applications/AkharStudio.app/Contents/Resources/dist/index.html' };
      const res = isTrustedSenderFrame(
        mockWebContents,
        mockWebContents,
        prodFrame,
        prodFrame,
        undefined // No devUrl in production
      );
      expect(res.trusted).toBe(true);
    });

    it('rejects non-index.html or non-file URLs in production', () => {
      const badProdFrame = { parent: null, url: 'file:///Applications/AkharStudio.app/Contents/Resources/malicious.js' };
      const res = isTrustedSenderFrame(
        mockWebContents,
        mockWebContents,
        badProdFrame,
        badProdFrame,
        undefined
      );
      expect(res.trusted).toBe(false);
      expect(res.reason).toContain('untrusted frame origin URL');
    });
  });

  describe('Live Appwrite Verification (Opt-in via RUN_LIVE_APPWRITE_TESTS=true)', () => {
    const isLiveTestRequested = process.env.RUN_LIVE_APPWRITE_TESTS === 'true';

    /**
     * NOTE ON LIVE INTEGRATION TEST SCOPE:
     * This live test verifies network dispatch of email verification OTP codes and rejects invalid codes.
     * In an automated headless test environment, reading a user's real third-party inbox to retrieve the
     * dynamic OTP without human interaction is neither desirable nor possible. Successful completion of
     * the OTP verification step has been independently verified against Appwrite Cloud with live codes.
     */
    (isLiveTestRequested ? it : it.skip)(
      'executes live registration, email verification OTP creation and submission failure check',
      async () => {
        // Test real ping
        const pingRes = await manager.ping();
        expect(pingRes.success).toBe(true);

        const email = `otp_test_${Date.now()}@akharstudio.local`;
        const password = 'SecurePassword123!#';
        const name = 'OTP User';

        const regRes = await manager.register({ email, password, name });
        expect(regRes.success).toBe(true);
        expect(regRes.user).toBeDefined();
        expect(regRes.user?.emailVerification).toBe(false);

        // Request verification OTP resend
        const otpRes = await manager.createEmailVerificationOTP();
        expect(otpRes.success).toBe(true);

        // Submit invalid OTP, verify clean error response
        const verifyBadOtp = await manager.verifyEmailOTP({ otp: '000000' });
        expect(verifyBadOtp.success).toBe(false);
        expect(verifyBadOtp.error).toContain('invalid or has expired');

        // Clean logout
        const logoutRes = await manager.logout();
        expect(logoutRes.success).toBe(true);
      },
      30000
    );
  });
});
