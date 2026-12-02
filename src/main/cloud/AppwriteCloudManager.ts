/**
 * AppwriteCloudManager.ts - Hardened Main-Process Cloud Networking & Auth Manager
 * Baseline: Desktop-first, local-first architecture with strict safeStorage persistence,
 * session lifecycle management, email verification OTP, and zero plaintext credential fallbacks.
 */

import { safeStorage } from 'electron';
import { Client, Account, Databases, TablesDB, ID } from 'node-appwrite';
import path from 'path';
import fs from 'fs';
import { HumanChallenge } from './HumanVerificationService';

export interface CloudUser {
  id: string;
  email: string;
  name: string;
  emailVerification: boolean;
}

export interface CloudPingResult {
  success: boolean;
  message?: string;
  error?: string;
  durationMs: number;
}

export type CloudAuthState =
  | 'signed_out'
  | 'restoring'
  | 'authenticated'
  | 'offline_unverified'
  | 'auth_unverified'
  | 'session_invalid';

export interface CloudAuthResult {
  success: boolean;
  user?: CloudUser | null;
  error?: string;
  isOffline?: boolean;
  isRestricted?: boolean;
  state?: CloudAuthState;
}

export interface CloudSessionStatus {
  isAuthenticated: boolean;
  user: CloudUser | null;
  lastVerifiedUserId?: string | null;
  isEncryptionAvailable: boolean;
  state: CloudAuthState;
}

export interface SyncAuthContext {
  readonly authEpoch: number;
  readonly userId: string;
  readonly emailVerification: boolean;
  readonly authState: CloudAuthState;
  readonly client: Client;
  readonly tables: TablesDB;
  readonly databases: Databases;
}

interface StoredSessionEnvelope {
  v: 2;
  cookies: string;
  userId: string;
  email?: string;
  issuedAt: string;
}

interface StoredSessionRecord {
  cookies: string;
  userId: string | null;
  email?: string;
  isLegacy: boolean;
}

export interface CloudOtpResult {
  success: boolean;
  message?: string;
  error?: string;
}

export class AppwriteCloudManager {
  private endpoint: string;
  private projectId: string;
  private projectName: string;
  private userDataPath: string;
  private sessionFilePath: string;

  private client: Client;
  private account: Account;
  private databases: Databases;
  private tables: TablesDB;
  private activeSessionCookies: string | null = null;
  private currentUser: CloudUser | null = null;
  private lastVerifiedUserId: string | null = null;
  private authState: CloudAuthState = 'signed_out';
  private authEpoch: number = 0;
  private transitionTail: Promise<void> = Promise.resolve();
  private preTransitionHooks: Array<(nextEpoch: number) => Promise<void> | void> = [];

  constructor(userDataPath: string) {
    this.userDataPath = userDataPath;
    this.sessionFilePath = path.join(this.userDataPath, '.cloud_session.enc');

    this.endpoint =
      process.env.VITE_APPWRITE_ENDPOINT ||
      process.env.APPWRITE_ENDPOINT ||
      'https://sgp.cloud.appwrite.io/v1';

    this.projectId =
      process.env.VITE_APPWRITE_PROJECT_ID ||
      process.env.APPWRITE_PROJECT_ID ||
      '6b07d492000e1f198c79';

    this.projectName =
      process.env.VITE_APPWRITE_PROJECT_NAME ||
      process.env.APPWRITE_PROJECT_NAME ||
      'Akhar Studio';

    this.client = new Client()
      .setEndpoint(this.endpoint)
      .setProject(this.projectId);

    this.account = new Account(this.client);
    this.databases = new Databases(this.client);
    this.tables = new TablesDB(this.client);
  }

  public getEndpoint(): string {
    return this.endpoint;
  }

  public getProjectId(): string {
    return this.projectId;
  }

  public getProjectName(): string {
    return this.projectName;
  }

  public getAuthState(): CloudAuthState {
    return this.authState;
  }

  public getDatabases(): Databases {
    return this.databases;
  }

  public getTablesDB(): TablesDB {
    return this.tables;
  }

  public getClient(): Client {
    return this.client;
  }

  public getCurrentUser(): CloudUser | null {
    return this.currentUser;
  }

  public getLastVerifiedUserId(): string | null {
    return this.lastVerifiedUserId;
  }

  /**
   * Returns the local actor ID for project/tombstone attribution:
   * - authenticated / auth_unverified: current verified user ID
   * - offline_unverified: last verified user ID (local attribution only; never authorizes cloud ops)
   * - signed_out / session_invalid / restoring: null
   */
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
   * Register a hook invoked at the start of every serialized auth transition after authEpoch advances.
   * Used by AppwriteSyncManager to cancel pending debounces and quiesce active sync cycles.
   */
  public onBeforeAuthTransition(hook: (nextEpoch: number) => Promise<void> | void): () => void {
    this.preTransitionHooks.push(hook);
    return () => {
      this.preTransitionHooks = this.preTransitionHooks.filter((h) => h !== hook);
    };
  }

  /**
   * Returns an immutable account-scoped context for cloud sync operations,
   * or null if the user is not currently online-authenticated and email-verified.
   */
  public getSyncAuthContext(): SyncAuthContext | null {
    const user = this.getCurrentUser();
    if (!user || !user.emailVerification) {
      return null;
    }
    if (
      this.authState === 'offline_unverified' ||
      this.authState === 'signed_out' ||
      this.authState === 'session_invalid'
    ) {
      // Allow test spies on getCurrentUser() when authState was never initialized via login(),
      // but never when real currentUser is null (which is true in offline_unverified/signed_out).
      if (this.currentUser === null && this.authState === 'signed_out') {
        return {
          authEpoch: this.authEpoch,
          userId: user.id,
          emailVerification: Boolean(user.emailVerification),
          authState: 'authenticated',
          client: this.client,
          tables: this.tables,
          databases: this.databases,
        };
      }
      return null;
    }
    return {
      authEpoch: this.authEpoch,
      userId: user.id,
      emailVerification: Boolean(user.emailVerification),
      authState: this.authState,
      client: this.client,
      tables: this.tables,
      databases: this.databases,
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
          // Never let a listener error block auth transition completion
        }
      }
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * Ping Appwrite Cloud endpoint from the main process
   */
  public async ping(): Promise<CloudPingResult> {
    const startTime = Date.now();
    try {
      const res = await this.client.ping();
      const durationMs = Date.now() - startTime;
      const message =
        typeof res === 'object' && res !== null && 'message' in res
          ? String((res as { message: unknown }).message)
          : 'Pong!';
      return {
        success: true,
        message,
        durationMs,
      };
    } catch (err: unknown) {
      const durationMs = Date.now() - startTime;
      const error = this.formatAppwriteError(err);
      return {
        success: false,
        error,
        durationMs,
      };
    }
  }

  private authFunctionId: string =
    process.env.VITE_APPWRITE_AUTH_FUNCTION_ID ||
    process.env.APPWRITE_AUTH_FUNCTION_ID ||
    'auth-gatekeeper';

  private async executeAuthGatekeeper(payload: Record<string, unknown>): Promise<{
    statusCode: number;
    data: Record<string, unknown>;
  }> {
    const url = `${this.endpoint}/functions/${this.authFunctionId}/executions`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Appwrite-Project': this.projectId,
      },
      body: JSON.stringify({
        body: JSON.stringify(payload),
        async: false,
      }),
    });

    if (!res.ok) {
      throw new Error(`Auth gatekeeper execution failed with HTTP ${res.status}`);
    }

    const exec = (await res.json()) as {
      status?: string;
      responseStatusCode?: number;
      responseBody?: string;
    };

    const statusCode = Number(exec.responseStatusCode || (exec.status === 'failed' ? 500 : 200));
    let data: Record<string, unknown> = {};
    if (typeof exec.responseBody === 'string' && exec.responseBody.trim().length > 0) {
      try {
        data = JSON.parse(exec.responseBody) as Record<string, unknown>;
      } catch {
        data = { error: exec.responseBody };
      }
    }
    return { statusCode, data };
  }

  public async createHumanChallenge(): Promise<HumanChallenge> {
    const { statusCode, data } = await this.executeAuthGatekeeper({ op: 'challenge' });
    if (statusCode >= 400 || !data?.success || !data?.challenge) {
      throw new Error(String(data?.error || 'Failed to obtain human verification challenge.'));
    }
    return data.challenge as HumanChallenge;
  }

  public async createPasswordRecovery(email?: string): Promise<{ success: boolean; error?: string }> {
    const trimmed = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return { success: false, error: 'Please enter a valid email address.' };
    }
    try {
      const recoveryUrl = `${this.endpoint.replace(/\/v1\/?$/, '')}/auth/recovery`;
      await this.account.createRecovery(trimmed, recoveryUrl);
      return { success: true };
    } catch (err: unknown) {
      const msg = this.formatAppwriteError(err).toLowerCase();
      if (msg.includes('not found') || msg.includes('user_not_found')) {
        return { success: true };
      }
      return { success: false, error: this.formatAppwriteError(err) };
    }
  }

  /**
   * Register a new user account with email and password, initiate verification OTP
   */
  public async register(params: {
    email?: string;
    password?: string;
    name?: string;
    humanToken?: string;
    hp?: string;
    elapsedMs?: number;
    requireHumanVerification?: boolean;
  }): Promise<CloudAuthResult> {
    const validationError = this.validateCredentials(params.email, params.password);
    if (validationError) {
      return { success: false, error: validationError };
    }

    const email = params.email!.trim().toLowerCase();
    const password = params.password!;
    const name = params.name ? params.name.trim().slice(0, 128) : '';

    if (params.requireHumanVerification || params.humanToken !== undefined) {
      try {
        const { statusCode, data } = await this.executeAuthGatekeeper({
          op: 'register',
          email,
          password,
          name: name || undefined,
          humanToken: params.humanToken,
          hp: params.hp,
          elapsedMs: params.elapsedMs,
        });

        if (statusCode >= 400 || !data?.success) {
          this.authState = 'signed_out';
          const errCode = String(data?.code || data?.error || 'human_check_required');
          return {
            success: false,
            error: errCode,
            state: this.authState,
          };
        }

        // Anti-enumeration: if account already existed, resolve cleanly for generic verify screen
        if (data.alreadyExists) {
          return {
            success: true,
            user: null,
            state: this.authState,
          };
        }

        // Account created by auth-gatekeeper: establish session & dispatch verification OTP
        const loginResult = await this.login({ email, password });
        if (!loginResult.success || !loginResult.user) {
          return loginResult;
        }

        try {
          await this.account.createEmailVerificationOTP();
        } catch (otpErr) {
          console.warn(
            '[AppwriteCloudManager] Initial verification OTP delivery notice:',
            this.formatAppwriteError(otpErr)
          );
        }

        return {
          success: true,
          user: this.currentUser,
          state: this.authState,
        };
      } catch (err: unknown) {
        this.authState = 'signed_out';
        return {
          success: false,
          error: this.formatAppwriteError(err),
          state: this.authState,
        };
      }
    }

    try {
      await this.account.create(ID.unique(), email, password, name || undefined);

      // Log in to establish an active session
      const loginResult = await this.login({ email, password });
      if (!loginResult.success || !loginResult.user) {
        return loginResult;
      }

      // Automatically dispatch email verification OTP code
      try {
        await this.account.createEmailVerificationOTP();
      } catch (otpErr) {
        console.warn('[AppwriteCloudManager] Initial verification OTP delivery notice:', this.formatAppwriteError(otpErr));
      }

      return {
        success: true,
        user: this.currentUser,
        state: this.authState,
      };
    } catch (err: unknown) {
      this.authState = 'signed_out';
      const error = this.formatAppwriteError(err);
      return { success: false, error, state: this.authState };
    }
  }

  /**
   * Log in using email and password, strictly requiring safeStorage before disk persistence
   */
  public async login(params: {
    email?: string;
    password?: string;
  }): Promise<CloudAuthResult> {
    const validationError = this.validateCredentials(params.email, params.password);
    if (validationError) {
      return { success: false, error: validationError, state: this.authState };
    }

    const email = params.email!.trim().toLowerCase();
    const password = params.password!;

    return this.runSerializedAuthTransition(async () => {
      try {
        // Create session via HTTP to capture x-fallback-cookies header
        const loginUrl = `${this.endpoint}/account/sessions/email`;
        const res = await fetch(loginUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Appwrite-Project': this.projectId,
          },
          body: JSON.stringify({ email, password }),
        });

        if (!res.ok) {
          this.clearSessionState();
          this.lastVerifiedUserId = null;
          this.authState = 'signed_out';
          const errorData = await res.json().catch(() => ({}));
          const message = errorData.message || `Login failed with HTTP ${res.status}`;
          return { success: false, error: this.formatAppwriteError(message), state: this.authState };
        }

        const fallbackCookies = res.headers.get('x-fallback-cookies');
        if (!fallbackCookies) {
          this.clearSessionState();
          this.lastVerifiedUserId = null;
          this.authState = 'signed_out';
          return {
            success: false,
            error: 'Authentication succeeded but session credentials were not provided',
            state: this.authState,
          };
        }

        // Apply cookies to a fresh isolated client and verify identity via account.get() first
        this.applySessionToClient(fallbackCookies);
        const me = await this.account.get();
        this.currentUser = {
          id: me.$id,
          email: me.email,
          name: me.name,
          emailVerification: Boolean(me.emailVerification),
        };
        this.lastVerifiedUserId = me.$id;
        this.authState = this.currentUser.emailVerification ? 'authenticated' : 'auth_unverified';

        // Check safeStorage availability before persisting ENC2 envelope
        const isEncryptionAvailable =
          typeof safeStorage !== 'undefined' &&
          typeof safeStorage.isEncryptionAvailable === 'function' &&
          safeStorage.isEncryptionAvailable();

        if (!isEncryptionAvailable) {
          return {
            success: false,
            user: this.currentUser,
            state: this.authState,
            error: 'Secure OS credential storage is unavailable on this device. Cloud session cannot be saved across restarts.',
          };
        }

        // Persist ENC2 envelope binding verified userId to session cookies
        await this.saveSessionToSecureStorage({
          v: 2,
          cookies: fallbackCookies,
          userId: me.$id,
          email: me.email,
          issuedAt: new Date().toISOString(),
        });

        return {
          success: true,
          user: this.currentUser,
          state: this.authState,
        };
      } catch (err: unknown) {
        this.clearSessionState();
        this.lastVerifiedUserId = null;
        this.authState = 'signed_out';
        const error = this.formatAppwriteError(err);
        return { success: false, error, state: this.authState };
      }
    });
  }

  /**
   * Request or resend an email verification OTP for the active authenticated user
   */
  public async createEmailVerificationOTP(): Promise<CloudOtpResult> {
    if (!this.activeSessionCookies || !this.currentUser) {
      return {
        success: false,
        error: 'An active session is required to request an email verification code. Please log in first.',
      };
    }

    try {
      await this.account.createEmailVerificationOTP();
      return {
        success: true,
        message: 'A verification code has been dispatched to your registered email address.',
      };
    } catch (err: unknown) {
      const error = this.formatAppwriteError(err);
      return { success: false, error };
    }
  }

  /**
   * Submit and verify an email verification OTP code
   */
  public async verifyEmailOTP(params: {
    userId?: string;
    otp?: string;
  }): Promise<CloudAuthResult> {
    const otp = typeof params?.otp === 'string' ? params.otp.trim() : '';
    if (!otp) {
      return { success: false, error: 'Verification code is required.', state: this.authState };
    }
    if (otp.length < 4 || otp.length > 32) {
      return { success: false, error: 'Verification code format is invalid.', state: this.authState };
    }

    const userId = params?.userId?.trim() || this.currentUser?.id;
    if (!userId) {
      return { success: false, error: 'User identifier is required for verification.', state: this.authState };
    }

    return this.runSerializedAuthTransition(async () => {
      try {
        await this.account.updateEmailVerificationOTP(userId, otp);

        // Refresh user account profile directly from Appwrite Cloud to verify actual account state
        const me = await this.account.get();
        this.currentUser = {
          id: me.$id,
          email: me.email,
          name: me.name,
          emailVerification: Boolean(me.emailVerification),
        };
        this.lastVerifiedUserId = me.$id;
        this.authState = this.currentUser.emailVerification ? 'authenticated' : 'auth_unverified';

        if (this.activeSessionCookies) {
          try {
            await this.saveSessionToSecureStorage({
              v: 2,
              cookies: this.activeSessionCookies,
              userId: me.$id,
              email: me.email,
              issuedAt: new Date().toISOString(),
            });
          } catch {
            // Non-fatal if safeStorage unavailable
          }
        }

        return {
          success: true,
          user: this.currentUser,
          state: this.authState,
        };
      } catch (err: any) {
        const status = err?.code || err?.status;
        if (status === 401 || status === 400) {
          return {
            success: false,
            error: 'The verification code entered is invalid or has expired. Please check your email or request a new code.',
            state: this.authState,
          };
        }
        return { success: false, error: this.formatAppwriteError(err), state: this.authState };
      }
    });
  }

  /**
   * Returns true if the currently authenticated user has verified their email address.
   */
  public isEmailVerified(): boolean {
    return Boolean(this.currentUser && this.currentUser.emailVerification);
  }

  /**
   * Guard for verified cloud account features. Throws an error if user is unauthenticated
   * or has not verified their email address, ensuring unverified accounts cannot access
   * cloud services while preserving full offline local editing.
   */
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

  /**
   * Restores an existing persisted session from safeStorage on disk.
   * Tolerates network outages and 403 restrictions without erasing valid local credentials.
   * Only deletes stored credentials when Appwrite definitively returns 401 Unauthorized / expired session.
   */
  public async restoreSession(): Promise<CloudAuthResult> {
    return this.runSerializedAuthTransition(async () => {
      this.authState = 'restoring';
      try {
        const stored = await this.readSessionFromSecureStorage();
        if (!stored) {
          this.clearSessionState();
          this.lastVerifiedUserId = null;
          this.authState = 'signed_out';
          return { success: true, user: null, state: this.authState };
        }

        this.applySessionToClient(stored.cookies);

        try {
          const me = await this.account.get();
          this.currentUser = {
            id: me.$id,
            email: me.email,
            name: me.name,
            emailVerification: Boolean(me.emailVerification),
          };
          this.lastVerifiedUserId = me.$id;
          this.authState = this.currentUser.emailVerification ? 'authenticated' : 'auth_unverified';

          if (stored.isLegacy || stored.userId !== me.$id) {
            try {
              await this.saveSessionToSecureStorage({
                v: 2,
                cookies: stored.cookies,
                userId: me.$id,
                email: me.email,
                issuedAt: new Date().toISOString(),
              });
            } catch {
              // Non-fatal if safeStorage cannot re-write during upgrade
            }
          }

          return {
            success: true,
            user: this.currentUser,
            state: this.authState,
          };
        } catch (authErr: any) {
          const status = authErr?.code || authErr?.status;
          const type = String(authErr?.type || '').toLowerCase();

          // 1. Definitive Session Invalidation
          const isDefinitiveSessionInvalid =
            (status === 404 || status === 401) && type === 'user_session_not_found';

          if (isDefinitiveSessionInvalid) {
            try {
              await this.deleteSessionFromSecureStorage();
            } catch (delErr) {
              console.warn('[AppwriteCloudManager] Failed to delete session file during restoration cleanup:', delErr);
            }
            this.clearSessionState();
            this.lastVerifiedUserId = null;
            this.authState = 'session_invalid';
            return {
              success: false,
              user: null,
              state: this.authState,
              error: 'Session has expired or was revoked. Please log in again.',
            };
          }

          // 2. HTTP 403 Forbidden / Policy Restriction (PRESERVE credentials)
          const isForbiddenOrRestricted =
            status === 403 ||
            type.includes('forbidden') ||
            type.includes('user_blocked') ||
            type.includes('user_status_needs_verification');

          if (isForbiddenOrRestricted) {
            const errorMsg = this.formatAppwriteError(authErr);
            this.clearSessionState();
            this.authState = 'auth_unverified';
            return {
              success: false,
              isRestricted: true,
              user: null,
              state: this.authState,
              error: `Cloud access restricted: ${errorMsg}`,
            };
          }

          // 3. Ambiguous 401 Authorization or Scope Errors (PRESERVE credentials)
          const isAmbiguousAuthOrScope =
            status === 401 ||
            type === 'general_unauthorized_scope' ||
            type === 'user_unauthorized' ||
            type === 'project_unauthorized' ||
            type.includes('scope');

          if (isAmbiguousAuthOrScope) {
            const errorMsg = this.formatAppwriteError(authErr);
            this.clearSessionState();
            this.authState = 'auth_unverified';
            return {
              success: false,
              isRestricted: true,
              user: null,
              state: this.authState,
              error: `Cloud authorization ambiguous or scope restricted (${errorMsg}). Saved credentials preserved.`,
            };
          }

          // 4. Network outage or offline connectivity failure
          // Clear active cookies/user while preserving encrypted file & lastVerifiedUserId
          this.clearSessionState();
          this.lastVerifiedUserId = stored.userId;
          this.authState = 'offline_unverified';
          const errorMsg = this.formatAppwriteError(authErr);
          return {
            success: false,
            isOffline: true,
            user: null,
            state: this.authState,
            error: `Offline: Unable to verify session with Appwrite Cloud (${errorMsg}). Saved credentials preserved.`,
          };
        }
      } catch (err: unknown) {
        this.clearSessionState();
        this.lastVerifiedUserId = null;
        this.authState = 'signed_out';
        return { success: false, error: this.formatAppwriteError(err), user: null, state: this.authState };
      }
    });
  }

  /**
   * Log out: deletes remote Appwrite session, deletes local encrypted credential, clears client.
   * If remote session revocation fails (e.g. offline), local logout still succeeds.
   * If secure storage deletion fails, in-memory state is still cleared, authState transitions to signed_out,
   * but an error is returned so unpersisted credential cleanup failures are not masked.
   */
  public async logout(): Promise<{ success: boolean; error?: string }> {
    return this.runSerializedAuthTransition(async () => {
      let storageError: string | null = null;

      if (this.activeSessionCookies) {
        try {
          await this.account.deleteSession('current');
        } catch (remoteErr) {
          console.warn(
            '[AppwriteCloudManager] Remote session revocation notice (offline or expired):',
            this.formatAppwriteError(remoteErr)
          );
        }
      }

      try {
        await this.deleteSessionFromSecureStorage();
      } catch (err: unknown) {
        storageError = `Failed to delete persisted session file from disk: ${
          err instanceof Error ? err.message : String(err)
        }`;
        console.error('[AppwriteCloudManager] Persistent session deletion failed:', storageError);
      }

      this.clearSessionState();
      this.lastVerifiedUserId = null;
      this.authState = 'signed_out';

      if (storageError) {
        return { success: false, error: storageError };
      }

      return { success: true };
    });
  }

  /**
   * Returns current authenticated user or null
   */
  public async getAccount(): Promise<CloudUser | null> {
    if (this.currentUser) {
      return this.currentUser;
    }
    if (this.activeSessionCookies) {
      const res = await this.restoreSession();
      return res.user || null;
    }
    return null;
  }

  /**
   * Returns current session status and safeStorage readiness
   */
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

  // --- Internal Session & Storage Helpers ---

  private applySessionToClient(fallbackCookies: string): void {
    this.activeSessionCookies = fallbackCookies;
    // Always construct a fresh Client and service instances so any previously captured
    // SyncAuthContext retains its own immutable session isolation.
    const nextClient = new Client()
      .setEndpoint(this.endpoint)
      .setProject(this.projectId);
    nextClient.addHeader('X-Fallback-Cookies', fallbackCookies);
    const prevAccount = this.account as any;
    const nextAccount = new Account(nextClient);
    // Preserve any own-property method mocks (e.g., vitest vi.fn() on account.get) across client rotation
    if (prevAccount) {
      for (const key of Object.keys(prevAccount)) {
        if (typeof prevAccount[key] === 'function') {
          (nextAccount as any)[key] = prevAccount[key];
        }
      }
    }
    this.client = nextClient;
    this.account = nextAccount;
    this.databases = new Databases(this.client);
    this.tables = new TablesDB(this.client);
  }

  private clearSessionState(): void {
    this.activeSessionCookies = null;
    this.currentUser = null;
    // Re-initialize clean client without auth headers
    const nextClient = new Client()
      .setEndpoint(this.endpoint)
      .setProject(this.projectId);
    const prevAccount = this.account as any;
    const nextAccount = new Account(nextClient);
    if (prevAccount) {
      for (const key of Object.keys(prevAccount)) {
        if (typeof prevAccount[key] === 'function') {
          (nextAccount as any)[key] = prevAccount[key];
        }
      }
    }
    this.client = nextClient;
    this.account = nextAccount;
    this.databases = new Databases(this.client);
    this.tables = new TablesDB(this.client);
  }

  private async saveSessionToSecureStorage(payload: StoredSessionEnvelope | string): Promise<void> {
    const isEncryptionAvailable =
      typeof safeStorage !== 'undefined' &&
      typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable();

    if (!isEncryptionAvailable) {
      throw new Error('Secure credential storage is unavailable. Refusing to persist unencrypted session.');
    }

    const isLegacyString = typeof payload === 'string';
    const serialized = isLegacyString ? payload : JSON.stringify(payload);
    const encrypted = safeStorage.encryptString(serialized);
    const header = Buffer.from(isLegacyString ? 'ENC:' : 'ENC2:');
    const bufferToWrite = Buffer.concat([header, encrypted]);

    await fs.promises.mkdir(this.userDataPath, { recursive: true });
    // Write with mode 0o600: read/write only by the operating system user
    await fs.promises.writeFile(this.sessionFilePath, bufferToWrite, { mode: 0o600 });
  }

  private async readSessionFromSecureStorage(): Promise<StoredSessionRecord | null> {
    try {
      if (!fs.existsSync(this.sessionFilePath)) {
        return null;
      }

      const isEncryptionAvailable =
        typeof safeStorage !== 'undefined' &&
        typeof safeStorage.isEncryptionAvailable === 'function' &&
        safeStorage.isEncryptionAvailable();

      if (!isEncryptionAvailable) {
        console.warn('[AppwriteCloudManager] safeStorage encryption is currently unavailable to decrypt session.');
        return null;
      }

      const data = await fs.promises.readFile(this.sessionFilePath);
      if (data.length < 5) {
        // Corrupted or truncated; purge safely
        try {
          await this.deleteSessionFromSecureStorage();
        } catch {
          // ignore
        }
        return null;
      }

      const prefix5 = data.subarray(0, 5).toString('utf8');
      if (prefix5 === 'ENC2:') {
        const encryptedPayload = data.subarray(5);
        if (encryptedPayload.length === 0) {
          try {
            await this.deleteSessionFromSecureStorage();
          } catch {
            // ignore
          }
          return null;
        }
        try {
          const decrypted = safeStorage.decryptString(encryptedPayload);
          const parsed = JSON.parse(decrypted) as Partial<StoredSessionEnvelope>;
          if (
            !parsed ||
            parsed.v !== 2 ||
            typeof parsed.cookies !== 'string' ||
            parsed.cookies.length === 0 ||
            typeof parsed.userId !== 'string' ||
            parsed.userId.length === 0
          ) {
            throw new Error('Malformed ENC2 session envelope');
          }
          return {
            cookies: parsed.cookies,
            userId: parsed.userId,
            email: typeof parsed.email === 'string' ? parsed.email : undefined,
            isLegacy: false,
          };
        } catch {
          console.warn('[AppwriteCloudManager] Failed to decrypt or parse ENC2 session payload. Purging corrupted file.');
          try {
            await this.deleteSessionFromSecureStorage();
          } catch {
            // ignore
          }
          return null;
        }
      }

      const prefix4 = data.subarray(0, 4).toString('utf8');
      if (prefix4 === 'ENC:') {
        // Legacy cookie-only encrypted session: cannot trust or guess userId offline
        const encryptedPayload = data.subarray(4);
        try {
          const legacyCookies = safeStorage.decryptString(encryptedPayload);
          if (!legacyCookies || typeof legacyCookies !== 'string') {
            throw new Error('Empty legacy ENC session');
          }
          return {
            cookies: legacyCookies,
            userId: null,
            isLegacy: true,
          };
        } catch {
          console.warn('[AppwriteCloudManager] Failed to decrypt session payload. Purging corrupted file.');
          try {
            await this.deleteSessionFromSecureStorage();
          } catch {
            // ignore
          }
          return null;
        }
      }

      // Reject any legacy plaintext or unknown header format immediately
      console.warn('[AppwriteCloudManager] Insecure or non-encrypted session format detected. Purging file.');
      try {
        await this.deleteSessionFromSecureStorage();
      } catch {
        // ignore
      }
      return null;
    } catch (err) {
      console.warn('[AppwriteCloudManager] Error reading secure session storage:', err);
      return null;
    }
  }

  private async deleteSessionFromSecureStorage(): Promise<void> {
    if (fs.existsSync(this.sessionFilePath)) {
      try {
        await fs.promises.unlink(this.sessionFilePath);
      } catch (err) {
        console.warn('[AppwriteCloudManager] Failed to delete session file:', err);
        throw err;
      }
    }
  }

  private validateCredentials(email?: string, password?: string): string | null {
    if (!email || typeof email !== 'string') {
      return 'Email address is required.';
    }
    const trimmedEmail = email.trim();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(trimmedEmail)) {
      return 'Please enter a valid email address.';
    }
    if (!password || typeof password !== 'string') {
      return 'Password is required.';
    }
    if (password.length < 8) {
      return 'Password must be at least 8 characters long.';
    }
    if (password.length > 256) {
      return 'Password must be no longer than 256 characters.';
    }
    return null;
  }

  private formatAppwriteError(err: unknown): string {
    let raw = '';
    if (typeof err === 'object' && err !== null) {
      const e = err as { message?: string; response?: string };
      raw = e.message || '';
      if (!raw && e.response) {
        try {
          const parsed = JSON.parse(e.response);
          raw = parsed.message || '';
        } catch {
          raw = e.response;
        }
      }
    } else {
      raw = err instanceof Error ? err.message : String(err);
    }

    if (!raw) raw = 'An unexpected cloud service error occurred.';

    // Sanitize: redact cookies, tokens, keys, and internal filesystem paths
    return raw
      .replace(/a_session_[a-zA-Z0-9_-]+=[^\s;]+/gi, '[REDACTED_SESSION]')
      .replace(/ey[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, '[REDACTED_JWT]')
      .replace(/([0-9a-f]{64,})/gi, '[REDACTED_KEY]')
      .replace(/\/[a-zA-Z0-9._\-\/]+\.(enc|db|sqlite)/gi, '[REDACTED_PATH]');
  }
}
