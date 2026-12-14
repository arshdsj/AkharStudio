/**
 * ICloudAuthProvider.ts - Backend-agnostic Main-Process Cloud Authentication Interface
 *
 * Defines application-owned authentication, session, verification, and sync-context
 * contracts without coupling callers to Appwrite-specific SDK classes or cookies.
 */

import type { HumanChallenge } from './HumanVerificationService';

export type CloudProviderId = 'appwrite' | 'cloudflare';

export type CloudAuthMode = 'password' | 'passwordless_otp';

export interface CloudAuthCapabilities {
  readonly providerId: CloudProviderId;
  readonly authMode: CloudAuthMode;
  readonly supportsPasswordRecovery: boolean;
  readonly supportsHumanChallenge: boolean;
  readonly supportsCloudSync: boolean;
}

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

export interface CloudOtpResult {
  success: boolean;
  message?: string;
  error?: string;
}

export interface SyncAuthContextBase {
  readonly authEpoch: number;
  readonly userId: string;
  readonly emailVerification: boolean;
  readonly authState: CloudAuthState;
}

export interface CloudRegisterParams {
  email?: string;
  password?: string;
  name?: string;
  humanToken?: string;
  hp?: string;
  elapsedMs?: number;
  requireHumanVerification?: boolean;
}

export interface CloudLoginParams {
  email?: string;
  password?: string;
  otp?: string;
  deviceId?: string;
  deviceName?: string;
}

export interface ICloudAuthProvider {
  readonly providerId: CloudProviderId;

  getCapabilities(): CloudAuthCapabilities;
  ping(): Promise<CloudPingResult>;

  createHumanChallenge?(): Promise<HumanChallenge>;
  createPasswordRecovery?(email?: string): Promise<{ success: boolean; error?: string }>;

  register(params: CloudRegisterParams): Promise<CloudAuthResult>;
  login(params: CloudLoginParams): Promise<CloudAuthResult>;
  logout(): Promise<{ success: boolean; error?: string }>;
  restoreSession(): Promise<CloudAuthResult>;

  startPasswordlessLogin?(params: { email: string }): Promise<CloudOtpResult>;
  verifyPasswordlessLogin?(params: {
    email: string;
    otp: string;
    deviceId?: string;
    deviceName?: string;
  }): Promise<CloudAuthResult>;

  createEmailVerificationOTP(params?: { email?: string }): Promise<CloudOtpResult>;
  verifyEmailOTP(params: {
    userId?: string;
    email?: string;
    otp?: string;
  }): Promise<CloudAuthResult>;

  getAccount(): Promise<CloudUser | null>;
  getSessionStatus(): CloudSessionStatus;
  getAuthState(): CloudAuthState;
  getCurrentUser(): CloudUser | null;
  getLastVerifiedUserId(): string | null;
  getLocalActorId(): string | null;
  getAuthEpoch(): number;

  onBeforeAuthTransition(hook: (nextEpoch: number) => Promise<void> | void): () => void;
  getSyncAuthContext(): SyncAuthContextBase | null;

  isEmailVerified(): boolean;
  assertVerifiedUser(actionDescription?: string): void;
}

/**
 * Resolves the active main-process authentication provider.
 * - Packaged/production builds default to Cloudflare (`https://api.arshdsj.in`).
 * - Explicit `'appwrite'` selection remains supported as an emergency rollback override.
 * - Development/test builds default to `'appwrite'` unless `'cloudflare'` is requested.
 * - Unknown provider values fail closed with an explicit error.
 */
export function resolveCloudAuthProviderKind(options: {
  isPackaged: boolean;
  nodeEnv?: string;
  requestedProvider?: string;
}): CloudProviderId {
  const raw = (options.requestedProvider ?? '').trim().toLowerCase();
  const isProduction = options.isPackaged || options.nodeEnv === 'production';

  if (raw === '') {
    return isProduction ? 'cloudflare' : 'appwrite';
  }

  if (raw === 'cloudflare') {
    return 'cloudflare';
  }

  if (raw === 'appwrite') {
    return 'appwrite';
  }

  throw new Error(`Unknown cloud authentication provider: "${raw}".`);
}
