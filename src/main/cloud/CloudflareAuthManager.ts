/**
 * CloudflareAuthManager.ts - Main-Process Passwordless Cloudflare Auth Provider
 *
 * Implements ICloudAuthProvider against the Cloudflare Workers passwordless OTP API.
 * Uses Electron safeStorage with an independent `.cloudflare_session.enc` (`CFENC1:`)
 * file and never reads, writes, or modifies Appwrite's `.cloud_session.enc`.
 */

import { safeStorage } from 'electron';
import fs from 'fs';
import path from 'path';
import {
  CLOUDFLARE_PRODUCTION_ENDPOINT,
  CLOUDFLARE_TEST_ENDPOINT,
  resolveCloudflareEndpoint,
} from './cloudflareEndpointConfig';
import type { HumanChallenge } from './HumanVerificationService';
import {
  CloudAuthCapabilities,
  CloudAuthResult,
  CloudAuthState,
  CloudLoginParams,
  CloudOtpResult,
  CloudPingResult,
  CloudRegisterParams,
  CloudSessionStatus,
  CloudUser,
  ICloudAuthProvider,
  SyncAuthContextBase,
} from './ICloudAuthProvider';

export const DEFAULT_CLOUDFLARE_TEST_ENDPOINT = CLOUDFLARE_TEST_ENDPOINT;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const CF_SESSION_PREFIX = 'CFENC1:';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const OTP_RE = /^\d{6}$/;

export interface CloudflareSessionInfo {
  id: string;
  deviceId: string | null;
  deviceName: string | null;
  lastSeenAt: string | null;
  idleExpiresAt: string;
  expiresAt: string;
  createdAt: string;
  current?: boolean;
}

interface StoredCloudflareSessionEnvelope {
  v: 1;
  provider: 'cloudflare';
  token: string;
  userId: string;
  email: string;
  expiresAt: string;
  idleExpiresAt: string;
  issuedAt: string;
}

export interface CloudflareAuthManagerOptions {
  endpoint?: string;
  timeoutMs?: number;
  isPackaged?: boolean;
  nodeEnv?: string;
}

export class CloudflareAuthManager implements ICloudAuthProvider {
  public readonly providerId = 'cloudflare' as const;

  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly userDataPath: string;
  private readonly sessionFilePath: string;

  private activeToken: string | null = null;
  private currentUser: CloudUser | null = null;
  private lastVerifiedUserId: string | null = null;
  private authState: CloudAuthState = 'signed_out';
  private authEpoch: number = 0;
  private transitionTail: Promise<void> = Promise.resolve();
  private preTransitionHooks: Array<(nextEpoch: number) => Promise<void> | void> = [];

  constructor(userDataPath: string, options: CloudflareAuthManagerOptions = {}) {
    this.userDataPath = userDataPath;
    this.sessionFilePath = path.join(this.userDataPath, '.cloudflare_session.enc');
    const isPackaged = options.isPackaged ?? false;
    const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
    const isProduction = isPackaged || nodeEnv === 'production';
    const defaultEndpoint = isProduction
      ? CLOUDFLARE_PRODUCTION_ENDPOINT
      : CLOUDFLARE_TEST_ENDPOINT;
    this.endpoint = CloudflareAuthManager.validateEndpoint(
      options.endpoint ?? defaultEndpoint,
      isPackaged,
      nodeEnv
    );
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  private static validateEndpoint(raw: string, isPackaged: boolean, nodeEnv?: string): string {
    return resolveCloudflareEndpoint({
      isPackaged,
      nodeEnv,
      requestedEndpoint: raw,
      label: 'Cloudflare auth',
    });
  }

  public getCapabilities(): CloudAuthCapabilities {
    return {
      providerId: this.providerId,
      authMode: 'passwordless_otp',
      supportsPasswordRecovery: false,
      supportsHumanChallenge: true,
      supportsCloudSync: true,
    };
  }

  public getAuthState(): CloudAuthState {
    return this.authState;
  }

  public getCurrentUser(): CloudUser | null {
    return this.currentUser;
  }

  public getLastVerifiedUserId(): string | null {
    return this.lastVerifiedUserId;
  }

  public getLocalActorId(): string | null {
    if (this.currentUser?.id) {
      return this.currentUser.id;
    }
    if (this.authState === 'offline_unverified') {
      return this.lastVerifiedUserId;
    }
    return null;
  }

  public getAuthEpoch(): number {
    return this.authEpoch;
  }

  /**
   * Main-process-only bearer token accessor for CloudflareSyncProvider.
   * Never expose this token over IPC or to renderer code.
   */
  public getActiveToken(): string | null {
    return this.activeToken;
  }

  public onBeforeAuthTransition(hook: (nextEpoch: number) => Promise<void> | void): () => void {
    this.preTransitionHooks.push(hook);
    return () => {
      this.preTransitionHooks = this.preTransitionHooks.filter((h) => h !== hook);
    };
  }

  public isEmailVerified(): boolean {
    return Boolean(this.currentUser && this.currentUser.emailVerification);
  }

  public assertVerifiedUser(actionDescription = 'This cloud feature'): void {
    if (!this.currentUser) {
      throw new Error(`${actionDescription} requires an active cloud login.`);
    }
    if (!this.currentUser.emailVerification) {
      throw new Error(
        `${actionDescription} requires a verified email address. Please verify your account before accessing cloud features.`
      );
    }
  }

  public getSyncAuthContext(): SyncAuthContextBase | null {
    const user = this.currentUser;
    if (!user || !user.emailVerification) {
      return null;
    }
    if (
      this.authState === 'offline_unverified' ||
      this.authState === 'signed_out' ||
      this.authState === 'session_invalid' ||
      this.authState === 'restoring'
    ) {
      return null;
    }
    return {
      authEpoch: this.authEpoch,
      userId: user.id,
      emailVerification: true,
      authState: this.authState,
    };
  }

  private async runSerializedAuthTransition<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.transitionTail;
    let release!: () => void;
    this.transitionTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    try {
      this.authEpoch += 1;
      const epoch = this.authEpoch;
      for (const hook of this.preTransitionHooks) {
        try {
          await hook(epoch);
        } catch {
          // Never let a hook failure block auth transition
        }
      }
      return await fn();
    } finally {
      release();
    }
  }

  public async ping(): Promise<CloudPingResult> {
    const start = Date.now();
    try {
      const { status, data } = await this.requestJson('GET', '/health');
      const durationMs = Date.now() - start;
      if (status >= 200 && status < 300 && data?.ok === true) {
        return { success: true, message: 'Healthy', durationMs };
      }
      return {
        success: false,
        error: this.sanitizeError(data?.error || `Health check returned HTTP ${status}`),
        durationMs,
      };
    } catch (err) {
      return {
        success: false,
        error: this.sanitizeError(err),
        durationMs: Date.now() - start,
      };
    }
  }

  public async createHumanChallenge(): Promise<HumanChallenge> {
    const { status, data } = await this.requestJson('GET', '/auth/challenge');
    if (status >= 400 || !data?.success || !data?.challenge || typeof data.challenge !== 'object') {
      throw new Error(this.sanitizeError(data?.error || `Challenge request failed (${status})`));
    }
    return data.challenge as HumanChallenge;
  }

  public async register(params: CloudRegisterParams): Promise<CloudAuthResult> {
    const email = this.normalizeEmail(params.email);
    if (!email) {
      return { success: false, error: 'Please enter a valid email address.', state: this.authState };
    }

    try {
      const { status, data } = await this.requestJson('POST', '/auth/register', {
        body: {
          email,
          name: typeof params.name === 'string' ? params.name.trim().slice(0, 128) : undefined,
          humanToken: params.humanToken,
          hp: params.hp,
          elapsedMs: params.elapsedMs,
        },
      });

      if (status >= 400 || !data?.success) {
        return {
          success: false,
          error: this.sanitizeError(data?.code || data?.error || `Registration failed (${status})`),
          state: this.authState,
        };
      }

      // Registration is passwordless, anti-enumeration (202), and does not create a session.
      return {
        success: true,
        user: null,
        state: this.authState,
      };
    } catch (err) {
      return {
        success: false,
        error: this.sanitizeError(err),
        isOffline: this.isNetworkError(err),
        state: this.authState,
      };
    }
  }

  public async createEmailVerificationOTP(params?: { email?: string }): Promise<CloudOtpResult> {
    const email = this.normalizeEmail(params?.email ?? this.currentUser?.email);
    if (!email) {
      return { success: false, error: 'A valid email address is required.' };
    }

    try {
      const { status, data } = await this.requestJson('POST', '/auth/otp/send', {
        body: { email },
      });
      if (status >= 400 || !data?.success) {
        return {
          success: false,
          error: this.sanitizeError(data?.error || `Unable to send verification code (${status})`),
        };
      }
      return {
        success: true,
        message: 'If an eligible account exists, a verification code has been sent.',
      };
    } catch (err) {
      return { success: false, error: this.sanitizeError(err) };
    }
  }

  public async verifyEmailOTP(params: {
    userId?: string;
    email?: string;
    otp?: string;
  }): Promise<CloudAuthResult> {
    const email = this.normalizeEmail(params.email ?? this.currentUser?.email);
    const otp = typeof params.otp === 'string' ? params.otp.trim() : '';
    if (!email) {
      return { success: false, error: 'A valid email address is required.', state: this.authState };
    }
    if (!OTP_RE.test(otp)) {
      return { success: false, error: 'Verification code must be 6 digits.', state: this.authState };
    }

    try {
      const { status, data } = await this.requestJson('POST', '/auth/otp/verify', {
        body: { email, otp },
      });
      if (status >= 400 || !data?.success || data?.verified !== true) {
        return {
          success: false,
          error: this.sanitizeError(data?.error || 'Invalid or expired verification code.'),
          state: this.authState,
        };
      }

      // Registration OTP verification marks the account verified on the server without issuing a session.
      return {
        success: true,
        user: null,
        state: this.authState,
      };
    } catch (err) {
      return {
        success: false,
        error: this.sanitizeError(err),
        isOffline: this.isNetworkError(err),
        state: this.authState,
      };
    }
  }

  public async startPasswordlessLogin(params: { email: string }): Promise<CloudOtpResult> {
    const email = this.normalizeEmail(params?.email);
    if (!email) {
      return { success: false, error: 'Please enter a valid email address.' };
    }

    try {
      const { status, data } = await this.requestJson('POST', '/auth/login/start', {
        body: { email },
      });
      if (status >= 400 || !data?.success) {
        return {
          success: false,
          error: this.sanitizeError(data?.error || `Unable to start sign-in (${status})`),
        };
      }
      return {
        success: true,
        message: 'If an eligible account exists, a sign-in code has been sent.',
      };
    } catch (err) {
      return { success: false, error: this.sanitizeError(err) };
    }
  }

  public async verifyPasswordlessLogin(params: {
    email: string;
    otp: string;
    deviceId?: string;
    deviceName?: string;
  }): Promise<CloudAuthResult> {
    const email = this.normalizeEmail(params?.email);
    const otp = typeof params?.otp === 'string' ? params.otp.trim() : '';
    if (!email) {
      return { success: false, error: 'Please enter a valid email address.', state: this.authState };
    }
    if (!OTP_RE.test(otp)) {
      return { success: false, error: 'Sign-in code must be 6 digits.', state: this.authState };
    }

    return this.runSerializedAuthTransition(async () => {
      try {
        const { status, data } = await this.requestJson('POST', '/auth/login/verify', {
          body: {
            email,
            otp,
            deviceId: params.deviceId,
            deviceName: params.deviceName,
          },
        });

        if (status >= 400 || !data?.success || typeof data.token !== 'string' || !data.user) {
          this.clearInMemorySession();
          this.lastVerifiedUserId = null;
          this.authState = 'signed_out';
          return {
            success: false,
            error: this.sanitizeError(data?.error || 'Invalid or expired sign-in code.'),
            state: this.authState,
          };
        }

        const parsedUser = this.parseCloudUser(data.user);
        if (!parsedUser || !parsedUser.emailVerification) {
          this.clearInMemorySession();
          this.lastVerifiedUserId = null;
          this.authState = 'auth_unverified';
          return {
            success: false,
            error: 'Account email verification is required.',
            state: this.authState,
          };
        }

        const isEncryptionAvailable =
          typeof safeStorage !== 'undefined' &&
          typeof safeStorage.isEncryptionAvailable === 'function' &&
          safeStorage.isEncryptionAvailable();

        if (!isEncryptionAvailable) {
          this.clearInMemorySession();
          this.lastVerifiedUserId = null;
          this.authState = 'signed_out';
          return {
            success: false,
            state: this.authState,
            error:
              'Secure OS credential storage is unavailable on this device. Cloud session cannot be saved across restarts.',
          };
        }

        const expiresAt = typeof data.expiresAt === 'string' ? data.expiresAt : '';
        const idleExpiresAt = typeof data.idleExpiresAt === 'string' ? data.idleExpiresAt : '';

        await this.saveSessionToSecureStorage({
          v: 1,
          provider: 'cloudflare',
          token: data.token,
          userId: parsedUser.id,
          email: parsedUser.email,
          expiresAt,
          idleExpiresAt,
          issuedAt: new Date().toISOString(),
        });

        this.activeToken = data.token;
        this.currentUser = parsedUser;
        this.lastVerifiedUserId = parsedUser.id;
        this.authState = 'authenticated';

        return {
          success: true,
          user: this.currentUser,
          state: this.authState,
        };
      } catch (err) {
        this.clearInMemorySession();
        this.lastVerifiedUserId = null;
        this.authState = 'signed_out';
        return {
          success: false,
          error: this.sanitizeError(err),
          isOffline: this.isNetworkError(err),
          state: this.authState,
        };
      }
    });
  }

  public async login(params: CloudLoginParams): Promise<CloudAuthResult> {
    if (params.email && params.otp) {
      return this.verifyPasswordlessLogin({
        email: params.email,
        otp: params.otp,
        deviceId: params.deviceId,
        deviceName: params.deviceName,
      });
    }
    return {
      success: false,
      error: 'Passwordless OTP verification is required to sign in.',
      state: this.authState,
    };
  }

  public async restoreSession(): Promise<CloudAuthResult> {
    return this.runSerializedAuthTransition(async () => {
      this.authState = 'restoring';
      try {
        const stored = await this.readSessionFromSecureStorage();
        if (!stored) {
          this.clearInMemorySession();
          this.lastVerifiedUserId = null;
          this.authState = 'signed_out';
          return { success: true, user: null, state: this.authState };
        }

        // Check server-provided absolute and idle expiry timestamps before trusting locally,
        // and still validate against /auth/me when online.
        const nowMs = Date.now();
        const absExp = Date.parse(stored.expiresAt);
        const idleExp = Date.parse(stored.idleExpiresAt);
        if (
          (Number.isFinite(absExp) && nowMs >= absExp) ||
          (Number.isFinite(idleExp) && nowMs >= idleExp)
        ) {
          await this.deleteSessionFromSecureStorage().catch(() => {});
          this.clearInMemorySession();
          this.lastVerifiedUserId = null;
          this.authState = 'session_invalid';
          return {
            success: false,
            user: null,
            state: this.authState,
            error: 'Session has expired. Please sign in again.',
          };
        }

        try {
          const { status, data } = await this.requestJson('GET', '/auth/me', {
            token: stored.token,
          });

          if (status === 401) {
            await this.deleteSessionFromSecureStorage().catch(() => {});
            this.clearInMemorySession();
            this.lastVerifiedUserId = null;
            this.authState = 'session_invalid';
            return {
              success: false,
              user: null,
              state: this.authState,
              error: 'Session has expired or was revoked. Please sign in again.',
            };
          }

          if (status === 403) {
            this.clearInMemorySession();
            this.lastVerifiedUserId = stored.userId;
            this.authState = 'auth_unverified';
            return {
              success: false,
              isRestricted: true,
              user: null,
              state: this.authState,
              error: this.sanitizeError(data?.error || 'Cloud access restricted.'),
            };
          }

          if (status >= 500 || status === 429 || status === 408) {
            this.clearInMemorySession();
            this.lastVerifiedUserId = stored.userId;
            this.authState = 'offline_unverified';
            return {
              success: false,
              isOffline: true,
              user: null,
              state: this.authState,
              error: `Cloudflare auth temporarily unavailable (HTTP ${status}). Saved credentials preserved.`,
            };
          }

          const parsedUser = status === 200 && data?.success ? this.parseCloudUser(data.user) : null;
          if (!parsedUser) {
            this.clearInMemorySession();
            this.lastVerifiedUserId = stored.userId;
            this.authState = 'offline_unverified';
            return {
              success: false,
              isOffline: true,
              user: null,
              state: this.authState,
              error: 'Malformed session validation response. Saved credentials preserved.',
            };
          }

          this.activeToken = stored.token;
          this.currentUser = parsedUser;
          this.lastVerifiedUserId = parsedUser.id;
          this.authState = parsedUser.emailVerification ? 'authenticated' : 'auth_unverified';

          return {
            success: true,
            user: this.currentUser,
            state: this.authState,
          };
        } catch (netErr) {
          // Network outage / timeout: preserve .cloudflare_session.enc and lastVerifiedUserId
          this.clearInMemorySession();
          this.lastVerifiedUserId = stored.userId;
          this.authState = 'offline_unverified';
          return {
            success: false,
            isOffline: true,
            user: null,
            state: this.authState,
            error: `Offline: Unable to verify session (${this.sanitizeError(netErr)}). Saved credentials preserved.`,
          };
        }
      } catch (err) {
        this.clearInMemorySession();
        this.lastVerifiedUserId = null;
        this.authState = 'signed_out';
        return {
          success: false,
          user: null,
          state: this.authState,
          error: this.sanitizeError(err),
        };
      }
    });
  }

  public async listSessions(): Promise<{ success: boolean; sessions?: CloudflareSessionInfo[]; error?: string }> {
    if (!this.activeToken) {
      return { success: false, error: 'Authentication required.' };
    }
    try {
      const { status, data } = await this.requestJson('GET', '/auth/sessions', {
        token: this.activeToken,
      });
      if (status >= 400 || !data?.success || !Array.isArray(data.sessions)) {
        return {
          success: false,
          error: this.sanitizeError(data?.error || `Failed to list sessions (${status})`),
        };
      }
      return { success: true, sessions: data.sessions as CloudflareSessionInfo[] };
    } catch (err) {
      return { success: false, error: this.sanitizeError(err) };
    }
  }

  public async logout(sessionId?: string): Promise<{ success: boolean; error?: string }> {
    return this.runSerializedAuthTransition(async () => {
      let storageError: string | null = null;
      const revokingCurrent = !sessionId;

      if (this.activeToken) {
        try {
          await this.requestJson('POST', '/auth/logout', {
            token: this.activeToken,
            body: sessionId ? { sessionId } : {},
          });
        } catch {
          // Local logout still proceeds if offline or already expired
        }
      }

      if (revokingCurrent) {
        try {
          await this.deleteSessionFromSecureStorage();
        } catch (err) {
          storageError = `Failed to delete persisted session file: ${this.sanitizeError(err)}`;
        }
        this.clearInMemorySession();
        this.lastVerifiedUserId = null;
        this.authState = 'signed_out';
      }

      return storageError ? { success: false, error: storageError } : { success: true };
    });
  }

  public async logoutAll(): Promise<{ success: boolean; revokedCount?: number; error?: string }> {
    return this.runSerializedAuthTransition(async () => {
      let revokedCount = 0;
      let storageError: string | null = null;

      if (this.activeToken) {
        try {
          const { status, data } = await this.requestJson('POST', '/auth/logout-all', {
            token: this.activeToken,
            body: {},
          });
          if (status === 200 && typeof data?.revokedCount === 'number') {
            revokedCount = data.revokedCount;
          }
        } catch {
          // Local cleanup still proceeds
        }
      }

      try {
        await this.deleteSessionFromSecureStorage();
      } catch (err) {
        storageError = `Failed to delete persisted session file: ${this.sanitizeError(err)}`;
      }

      this.clearInMemorySession();
      this.lastVerifiedUserId = null;
      this.authState = 'signed_out';

      return storageError
        ? { success: false, error: storageError }
        : { success: true, revokedCount };
    });
  }

  public async getAccount(): Promise<CloudUser | null> {
    if (this.currentUser) return this.currentUser;
    if (this.activeToken) {
      const res = await this.restoreSession();
      return res.user || null;
    }
    return null;
  }

  public getSessionStatus(): CloudSessionStatus {
    const isEncryptionAvailable =
      typeof safeStorage !== 'undefined' &&
      typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable();

    return {
      isAuthenticated: Boolean(this.currentUser) && this.authState === 'authenticated',
      user: this.currentUser,
      lastVerifiedUserId: this.lastVerifiedUserId,
      isEncryptionAvailable,
      state: this.authState,
    };
  }

  // --- Internal Helpers ---

  private async requestJson(
    method: 'GET' | 'POST',
    routePath: string,
    opts: { token?: string; body?: Record<string, unknown> } = {}
  ): Promise<{ status: number; data: Record<string, unknown> | null }> {
    const url = `${this.endpoint}${routePath}`;
    const headers: Record<string, string> = {};
    if (opts.token) {
      headers.Authorization = `Bearer ${opts.token}`;
    }
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await fetch(url, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });

      let data: Record<string, unknown> | null = null;
      try {
        const text = await res.text();
        if (text.trim().length > 0) {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            data = parsed as Record<string, unknown>;
          }
        }
      } catch {
        data = null;
      }

      return { status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  private parseCloudUser(raw: unknown): CloudUser | null {
    if (!raw || typeof raw !== 'object') return null;
    const u = raw as Record<string, unknown>;
    if (typeof u.id !== 'string' || !u.id || typeof u.email !== 'string' || !u.email) {
      return null;
    }
    return {
      id: u.id,
      email: u.email,
      name: typeof u.name === 'string' ? u.name : '',
      emailVerification: Boolean(u.emailVerification),
    };
  }

  private normalizeEmail(raw?: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed || trimmed.length > 254 || !EMAIL_RE.test(trimmed)) return null;
    return trimmed;
  }

  private clearInMemorySession(): void {
    this.activeToken = null;
    this.currentUser = null;
  }

  private async saveSessionToSecureStorage(envelope: StoredCloudflareSessionEnvelope): Promise<void> {
    const isEncryptionAvailable =
      typeof safeStorage !== 'undefined' &&
      typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable();

    if (!isEncryptionAvailable) {
      throw new Error('Secure credential storage is unavailable.');
    }

    const encrypted = safeStorage.encryptString(JSON.stringify(envelope));
    const bufferToWrite = Buffer.concat([Buffer.from(CF_SESSION_PREFIX, 'utf8'), encrypted]);

    await fs.promises.mkdir(this.userDataPath, { recursive: true });
    await fs.promises.writeFile(this.sessionFilePath, bufferToWrite, { mode: 0o600 });
  }

  private async readSessionFromSecureStorage(): Promise<StoredCloudflareSessionEnvelope | null> {
    try {
      if (!fs.existsSync(this.sessionFilePath)) {
        return null;
      }

      const isEncryptionAvailable =
        typeof safeStorage !== 'undefined' &&
        typeof safeStorage.isEncryptionAvailable === 'function' &&
        safeStorage.isEncryptionAvailable();

      if (!isEncryptionAvailable) {
        return null;
      }

      const data = await fs.promises.readFile(this.sessionFilePath);
      if (data.length <= CF_SESSION_PREFIX.length) {
        await this.deleteSessionFromSecureStorage().catch(() => {});
        return null;
      }

      const prefix = data.subarray(0, CF_SESSION_PREFIX.length).toString('utf8');
      if (prefix !== CF_SESSION_PREFIX) {
        await this.deleteSessionFromSecureStorage().catch(() => {});
        return null;
      }

      const decrypted = safeStorage.decryptString(data.subarray(CF_SESSION_PREFIX.length));
      const parsed = JSON.parse(decrypted) as Partial<StoredCloudflareSessionEnvelope>;
      if (
        !parsed ||
        parsed.v !== 1 ||
        parsed.provider !== 'cloudflare' ||
        typeof parsed.token !== 'string' ||
        !parsed.token.startsWith('ak_sess_') ||
        typeof parsed.userId !== 'string' ||
        parsed.userId.length === 0 ||
        typeof parsed.email !== 'string'
      ) {
        await this.deleteSessionFromSecureStorage().catch(() => {});
        return null;
      }

      return parsed as StoredCloudflareSessionEnvelope;
    } catch {
      await this.deleteSessionFromSecureStorage().catch(() => {});
      return null;
    }
  }

  private async deleteSessionFromSecureStorage(): Promise<void> {
    if (fs.existsSync(this.sessionFilePath)) {
      await fs.promises.unlink(this.sessionFilePath);
    }
  }

  private isNetworkError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const msg = String((err as { message?: unknown }).message || '').toLowerCase();
    const name = String((err as { name?: unknown }).name || '');
    return (
      name === 'AbortError' ||
      msg.includes('fetch failed') ||
      msg.includes('network') ||
      msg.includes('enotfound') ||
      msg.includes('econnrefused') ||
      msg.includes('timed out')
    );
  }

  private sanitizeError(err: unknown): string {
    const raw =
      err instanceof Error
        ? err.message
        : typeof err === 'string'
        ? err
        : 'An unexpected cloud authentication error occurred.';

    return raw
      .replace(/ak_sess_[a-zA-Z0-9_-]+/g, '[REDACTED_TOKEN]')
      .replace(/Bearer\s+[^\s]+/gi, 'Bearer [REDACTED_TOKEN]')
      .replace(/([0-9a-f]{64,})/gi, '[REDACTED_KEY]')
      .replace(/\/[a-zA-Z0-9._\-\/]+\.(enc|db|sqlite)/gi, '[REDACTED_PATH]');
  }
}
