/**
 * CloudAuthContext.tsx - Centralized Cloud Authentication State & Management for Akhar Studio
 * Phase 3A: User-Facing Authentication UI
 *
 * Provides reactive authentication state, startup session restoration, login, registration,
 * email verification OTP workflow, cooldown management, and logout.
 * Fully local-first compliant: all operations fail gracefully offline without blocking the editor.
 */

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  ReactNode,
} from 'react';
import {
  CloudUser,
  CloudAuthState,
  CloudAuthResult,
  CloudOtpResult,
} from '../../types/electron';
import type { CloudAuthCapabilities } from '../../main/cloud/ICloudAuthProvider';
import {
  AvatarDescriptor,
  getDefaultAvatarDescriptor,
  normalizeAvatarDescriptor,
} from '../../core/avatar/avatarDescriptor';

export type AccountModalView = 'sign_in' | 'register' | 'verify_otp' | 'account_details';

export const OTP_EXPIRY_MINUTES = 10;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;

export const DEFAULT_CLOUD_AUTH_CAPABILITIES: CloudAuthCapabilities = {
  providerId: 'appwrite',
  authMode: 'password',
  supportsPasswordRecovery: true,
  supportsHumanChallenge: true,
  supportsCloudSync: true,
};

export interface CloudAuthContextValue {
  authState: CloudAuthState;
  user: CloudUser | null;
  avatar: AvatarDescriptor;
  saveAvatar: (descriptor: AvatarDescriptor) => Promise<AvatarDescriptor>;
  capabilities: CloudAuthCapabilities;
  isRestoring: boolean;
  isEncryptionAvailable: boolean;
  error: string | null;
  statusMessage: string | null;
  unverifiedEmail: string | null;
  resendCooldown: number;
  isAccountModalOpen: boolean;
  accountModalView: AccountModalView;
  openAccountModal: (view?: AccountModalView) => void;
  closeAccountModal: () => void;
  setAccountModalView: (view: AccountModalView) => void;
  login: (params: { email: string; password: string }) => Promise<CloudAuthResult>;
  startPasswordlessLogin: (email: string) => Promise<CloudOtpResult>;
  verifyPasswordlessLogin: (params: { email: string; otp: string }) => Promise<CloudAuthResult>;
  register: (params: {
    name?: string;
    email: string;
    password?: string;
    confirmPassword?: string;
    humanToken?: string;
    hp?: string;
    elapsedMs?: number;
  }) => Promise<CloudAuthResult>;
  forgotPassword?: (email: string) => Promise<{ success: boolean; error?: string }>;
  getHumanChallenge?: () => Promise<{
    challengeId?: string;
    algorithm: 'SHA-256';
    challenge: string;
    salt: string;
    maxnumber: number;
    signature: string;
    expiresAt: number;
  } | null>;
  verifyOTP: (otp: string, email?: string) => Promise<CloudAuthResult>;
  resendVerificationOTP: (email?: string) => Promise<CloudOtpResult>;
  logout: () => Promise<{ success: boolean; error?: string }>;
  logoutAll: () => Promise<{ success: boolean; revokedCount?: number; error?: string }>;
  retryConnection: () => Promise<CloudAuthResult>;
  clearError: () => void;
  clearStatusMessage: () => void;
  setUnverifiedEmail: (email: string | null) => void;
}

/**
 * User-friendly error message normalizer.
 * Sanitizes technical internals, suppresses raw stack traces, and maps
 * Appwrite error codes to clear, actionable guidance.
 */
export function formatUserFriendlyAuthError(err: unknown): string {
  if (!err) return 'An unexpected cloud error occurred. Please try again.';
  const raw =
    typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message: unknown }).message)
      : String(err);

  const lower = raw.toLowerCase();

  if (
    lower.includes('network') ||
    lower.includes('fetch failed') ||
    lower.includes('enotfound') ||
    lower.includes('offline') ||
    lower.includes('connection refused') ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return 'Cloud service is currently unreachable. Please check your internet connection and try again.';
  }
  if (
    lower.includes('rate limit') ||
    lower.includes('too many') ||
    lower.includes('cooldown')
  ) {
    return 'Too many attempts. Please wait a moment before trying again.';
  }
  if (
    lower.includes('user_already_exists') ||
    lower.includes('already exists') ||
    lower.includes('email already in use')
  ) {
    return 'An account with this email address already exists. Please sign in instead.';
  }
  if (
    lower.includes('invalid credentials') ||
    lower.includes('user_invalid_credentials') ||
    lower.includes('password mismatch')
  ) {
    return 'Incorrect email or password. Please verify your credentials and try again.';
  }
  if (lower.includes('password must be at least') || lower.includes('password_too_short')) {
    return 'Password must be at least 8 characters long.';
  }
  if (lower.includes('passwords do not match')) {
    return 'Passwords do not match. Please re-enter your password.';
  }
  if (lower.includes('valid email')) {
    return 'Please enter a valid email address.';
  }
  if (
    lower.includes('user_session_not_found') ||
    lower.includes('session has expired') ||
    lower.includes('session_invalid')
  ) {
    return 'Your previous cloud session has expired or was revoked. Please sign in again.';
  }
  if (
    lower.includes('general_unauthorized_scope') ||
    lower.includes('user_unauthorized') ||
    lower.includes('unauthorized')
  ) {
    return 'Access requires an active cloud session. Please sign in to verify your account.';
  }
  if (
    lower.includes('verification code') ||
    lower.includes('invalid otp') ||
    lower.includes('token_invalid') ||
    lower.includes('user_token_invalid')
  ) {
    return 'The verification code entered is invalid or has expired. Please check your code or request a new one.';
  }
  if (lower.includes('secure credential storage is unavailable') || lower.includes('safestorage')) {
    return 'Secure OS credential storage is unavailable on this device. Cloud session persistence is disabled.';
  }
  if (lower.includes('failed to delete persisted session file') || lower.includes('eperm')) {
    return 'In-memory session was cleared, but the encrypted session file on disk could not be deleted.';
  }

  // Sanitized fallback: redact raw cookies, bearer tokens, or filesystem paths
  return raw
    .replace(/a_session_[a-zA-Z0-9_-]+=[^\s;]+/gi, '[REDACTED_SESSION]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/akhar_[A-Za-z0-9._-]+/gi, '[REDACTED_TOKEN]')
    .replace(/ey[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, '[REDACTED_JWT]')
    .replace(/\/[a-zA-Z0-9._\-\/]+\.(enc|db|sqlite)/gi, '[REDACTED_PATH]');
}

// Default fallback context to ensure 100% backwards compatibility in tests or unmounted trees
const defaultCloudAuthContext: CloudAuthContextValue = {
  authState: 'signed_out',
  user: null,
  avatar: getDefaultAvatarDescriptor(null),
  saveAvatar: async (descriptor: AvatarDescriptor) => normalizeAvatarDescriptor(descriptor, null),
  capabilities: DEFAULT_CLOUD_AUTH_CAPABILITIES,
  isRestoring: false,
  isEncryptionAvailable: true,
  error: null,
  statusMessage: null,
  unverifiedEmail: null,
  resendCooldown: 0,
  isAccountModalOpen: false,
  accountModalView: 'sign_in',
  openAccountModal: () => {},
  closeAccountModal: () => {},
  setAccountModalView: () => {},
  login: async () => ({ success: false, error: 'Auth not initialized', state: 'signed_out' }),
  startPasswordlessLogin: async () => ({ success: false, error: 'Auth not initialized' }),
  verifyPasswordlessLogin: async () => ({ success: false, error: 'Auth not initialized', state: 'signed_out' }),
  register: async () => ({ success: false, error: 'Auth not initialized', state: 'signed_out' }),
  verifyOTP: async () => ({ success: false, error: 'Auth not initialized', state: 'signed_out' }),
  resendVerificationOTP: async () => ({ success: false, error: 'Auth not initialized' }),
  logout: async () => ({ success: true }),
  logoutAll: async () => ({ success: true }),
  retryConnection: async () => ({ success: false, error: 'Auth not initialized', state: 'signed_out' }),
  clearError: () => {},
  clearStatusMessage: () => {},
  setUnverifiedEmail: () => {},
};

const CloudAuthContext = createContext<CloudAuthContextValue>(defaultCloudAuthContext);

export const useCloudAuth = () => useContext(CloudAuthContext);

export interface CloudAuthProviderProps {
  children: ReactNode;
  initialAuthState?: CloudAuthState;
  initialUser?: CloudUser | null;
  initialCapabilities?: CloudAuthCapabilities;
  autoRestore?: boolean;
}

export const CloudAuthProvider: React.FC<CloudAuthProviderProps> = ({
  children,
  initialAuthState,
  initialUser = null,
  initialCapabilities,
  autoRestore = true,
}) => {
  const [authState, setAuthState] = useState<CloudAuthState>(
    initialAuthState || (typeof window !== 'undefined' && window.electronAPI?.cloudRestoreSession ? 'restoring' : 'signed_out')
  );
  const [user, setUser] = useState<CloudUser | null>(initialUser);
  const [capabilities, setCapabilities] = useState<CloudAuthCapabilities>(
    initialCapabilities ?? DEFAULT_CLOUD_AUTH_CAPABILITIES
  );
  const [isEncryptionAvailable, setIsEncryptionAvailable] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState<number>(0);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState<boolean>(false);
  const [accountModalView, setAccountModalView] = useState<AccountModalView>('sign_in');
  const [avatar, setAvatar] = useState<AvatarDescriptor>(() => getDefaultAvatarDescriptor(null));

  const activeAvatarAccountId =
    (authState === 'authenticated' || authState === 'offline_unverified') && user?.id
      ? user.id
      : null;

  const isMountedRef = useRef<boolean>(true);
  const hasRunInitialRestoreRef = useRef<boolean>(false);
  const inFlightRestoreRef = useRef<Promise<CloudAuthResult> | null>(null);
  const cooldownTimerRef = useRef<NodeJS.Timeout | null>(null);

  const clearError = useCallback(() => setError(null), []);
  const clearStatusMessage = useCallback(() => setStatusMessage(null), []);

  // Cooldown countdown management
  useEffect(() => {
    if (resendCooldown > 0) {
      cooldownTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) {
          setResendCooldown((prev) => Math.max(0, prev - 1));
        }
      }, 1000);
    }
    return () => {
      if (cooldownTimerRef.current) {
        clearTimeout(cooldownTimerRef.current);
      }
    };
  }, [resendCooldown]);

  // Modal navigation controls
  const openAccountModal = useCallback(
    (view?: AccountModalView) => {
      clearError();
      clearStatusMessage();
      if (view) {
        setAccountModalView(view);
      } else if (authState === 'authenticated') {
        setAccountModalView('account_details');
      } else if (unverifiedEmail || authState === 'auth_unverified') {
        setAccountModalView('verify_otp');
      } else {
        setAccountModalView('sign_in');
      }
      setIsAccountModalOpen(true);
    },
    [authState, unverifiedEmail, clearError, clearStatusMessage]
  );

  const closeAccountModal = useCallback(() => {
    setIsAccountModalOpen(false);
  }, []);

  /**
   * Session Restoration: non-blocking startup & manual re-check
   */
  const restoreSession = useCallback(
    async (isStartup = false): Promise<CloudAuthResult> => {
      // Prevent duplicate simultaneous restoration requests
      if (inFlightRestoreRef.current) {
        return inFlightRestoreRef.current;
      }

      const api = window.electronAPI;
      if (!api?.cloudRestoreSession) {
        const fallback: CloudAuthResult = { success: true, user: null, state: 'signed_out' };
        if (isMountedRef.current) {
          setAuthState('signed_out');
          setUser(null);
        }
        return fallback;
      }

      if (!isStartup && isMountedRef.current) {
        setAuthState('restoring');
      }

      const restorePromise: Promise<CloudAuthResult> = (async () => {
        try {
          const result = await api.cloudRestoreSession();
          if (!isMountedRef.current) return result;

          if (result.success && result.user) {
            setUser(result.user);
            const isVerified = Boolean(result.user.emailVerification);
            setAuthState(isVerified ? 'authenticated' : 'auth_unverified');
            if (!isVerified) {
              setUnverifiedEmail(result.user.email);
            }
            clearError();
          } else {
            setUser(result.user || null);
            setAuthState(result.state || 'signed_out');
            if (result.state === 'auth_unverified') {
              setError(formatUserFriendlyAuthError(result.error));
            } else if (result.state === 'offline_unverified') {
              // Non-intrusive offline state
              clearError();
            } else if (result.state === 'session_invalid') {
              setError(formatUserFriendlyAuthError(result.error));
            }
          }

          // Check safeStorage availability
          if (api.cloudGetSessionStatus) {
            api
              .cloudGetSessionStatus()
              .then((status) => {
                if (isMountedRef.current && status) {
                  setIsEncryptionAvailable(Boolean(status.isEncryptionAvailable));
                }
              })
              .catch(() => {});
          }

          return result;
        } catch (err: unknown) {
          if (!isMountedRef.current) {
            return { success: false, error: String(err), state: 'offline_unverified' as CloudAuthState };
          }
          const friendly = formatUserFriendlyAuthError(err);
          setError(friendly);
          setAuthState('offline_unverified');
          return { success: false, error: friendly, state: 'offline_unverified' as CloudAuthState };
        } finally {
          inFlightRestoreRef.current = null;
        }
      })();

      inFlightRestoreRef.current = restorePromise;
      return restorePromise;
    },
    [clearError]
  );

  /**
   * Startup session restoration trigger
   * Executes once on mount, strictly non-blocking.
   */
  useEffect(() => {
    isMountedRef.current = true;

    if (!initialCapabilities && typeof window !== 'undefined' && window.electronAPI?.cloudGetCapabilities) {
      window.electronAPI
        .cloudGetCapabilities()
        .then((caps) => {
          if (isMountedRef.current && caps) {
            setCapabilities(caps);
          }
        })
        .catch(() => {});
    }

    if (autoRestore && !hasRunInitialRestoreRef.current) {
      hasRunInitialRestoreRef.current = true;
      restoreSession(true).catch((err) => {
        console.warn('[CloudAuthContext] Background session restoration notice:', err);
      });
    }

    return () => {
      isMountedRef.current = false;
    };
  }, [autoRestore, initialCapabilities, restoreSession]);

  /**
   * User Sign-In
   */
  const login = useCallback(
    async (params: { email: string; password: string }): Promise<CloudAuthResult> => {
      clearError();
      clearStatusMessage();

      const email = typeof params?.email === 'string' ? params.email.trim() : '';
      const password = typeof params?.password === 'string' ? params.password : '';

      if (!email) {
        const err = 'Email address is required.';
        setError(err);
        return { success: false, error: err, state: authState };
      }
      if (!password) {
        const err = 'Password is required.';
        setError(err);
        return { success: false, error: err, state: authState };
      }

      if (typeof window === 'undefined' || !window.electronAPI?.cloudLogin) {
        const err = 'Cloud authentication IPC is unavailable.';
        setError(err);
        return { success: false, error: err, state: authState };
      }

      try {
        const result = await window.electronAPI.cloudLogin({ email, password });
        if (!isMountedRef.current) return result;

        if (result.success && result.user) {
          setUser(result.user);
          if (result.user.emailVerification) {
            setAuthState('authenticated');
            setUnverifiedEmail(null);
            setAccountModalView('account_details');
            setStatusMessage('Signed in successfully.');
          } else {
            // Unverified email: transition to OTP verification screen
            setAuthState('auth_unverified');
            setUnverifiedEmail(email);
            setAccountModalView('verify_otp');
            // Request OTP code dispatch
            if (window.electronAPI.cloudCreateEmailVerificationOTP) {
              window.electronAPI.cloudCreateEmailVerificationOTP().catch(() => {});
              setResendCooldown(OTP_RESEND_COOLDOWN_SECONDS);
            }
          }
          return result;
        } else {
          const friendly = formatUserFriendlyAuthError(result.error);
          setError(friendly);
          return { ...result, error: friendly };
        }
      } catch (err: unknown) {
        const friendly = formatUserFriendlyAuthError(err);
        if (isMountedRef.current) setError(friendly);
        return { success: false, error: friendly, state: authState };
      }
    },
    [authState, clearError, clearStatusMessage]
  );

  /**
   * Passwordless Login Step 1: Request 6-digit login OTP
   */
  const startPasswordlessLogin = useCallback(
    async (rawEmail: string): Promise<CloudOtpResult> => {
      clearError();
      clearStatusMessage();

      const email = typeof rawEmail === 'string' ? rawEmail.trim() : '';
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        const err = 'Please enter a valid email address.';
        setError(err);
        return { success: false, error: err };
      }

      if (typeof window === 'undefined' || !window.electronAPI?.cloudStartPasswordlessLogin) {
        const err = 'Passwordless sign-in IPC is unavailable.';
        setError(err);
        return { success: false, error: err };
      }

      try {
        const result = await window.electronAPI.cloudStartPasswordlessLogin({ email });
        if (!isMountedRef.current) return result;

        if (result.success) {
          setResendCooldown(OTP_RESEND_COOLDOWN_SECONDS);
          setStatusMessage('If an eligible account exists, a 6-digit sign-in code has been sent.');
          return result;
        }
        const friendly = formatUserFriendlyAuthError(result.error);
        setError(friendly);
        return { ...result, error: friendly };
      } catch (err: unknown) {
        const friendly = formatUserFriendlyAuthError(err);
        if (isMountedRef.current) setError(friendly);
        return { success: false, error: friendly };
      }
    },
    [clearError, clearStatusMessage]
  );

  /**
   * Passwordless Login Step 2: Verify 6-digit login OTP & establish session
   */
  const verifyPasswordlessLogin = useCallback(
    async (params: { email: string; otp: string }): Promise<CloudAuthResult> => {
      clearError();
      clearStatusMessage();

      const email = typeof params?.email === 'string' ? params.email.trim() : '';
      const otp = typeof params?.otp === 'string' ? params.otp.trim() : '';

      if (!email) {
        const err = 'Email address is required.';
        setError(err);
        return { success: false, error: err, state: authState };
      }
      if (!/^\d{6}$/.test(otp)) {
        const err = 'Sign-in code must be 6 digits.';
        setError(err);
        return { success: false, error: err, state: authState };
      }

      if (typeof window === 'undefined' || !window.electronAPI?.cloudVerifyPasswordlessLogin) {
        const err = 'Passwordless verification IPC is unavailable.';
        setError(err);
        return { success: false, error: err, state: authState };
      }

      try {
        const result = await window.electronAPI.cloudVerifyPasswordlessLogin({ email, otp });
        if (!isMountedRef.current) return result;

        if (result.success && result.user) {
          setUser(result.user);
          if (result.user.emailVerification) {
            setAuthState('authenticated');
            setUnverifiedEmail(null);
            setAccountModalView('account_details');
            setStatusMessage('Signed in successfully.');
          } else {
            setAuthState('auth_unverified');
            setUnverifiedEmail(result.user.email || email);
            setAccountModalView('verify_otp');
          }
          return result;
        }
        const friendly = formatUserFriendlyAuthError(result.error);
        setError(friendly);
        return { ...result, error: friendly };
      } catch (err: unknown) {
        const friendly = formatUserFriendlyAuthError(err);
        if (isMountedRef.current) setError(friendly);
        return { success: false, error: friendly, state: authState };
      }
    },
    [authState, clearError, clearStatusMessage]
  );

  /**
   * User Registration (supports both password and passwordless_otp modes)
   */
  const register = useCallback(
    async (params: {
      name?: string;
      email: string;
      password?: string;
      confirmPassword?: string;
      humanToken?: string;
      hp?: string;
      elapsedMs?: number;
    }): Promise<CloudAuthResult> => {
      clearError();
      clearStatusMessage();

      const isPasswordless = capabilities.authMode === 'passwordless_otp';
      const name = typeof params?.name === 'string' ? params.name.trim() : '';
      const email = typeof params?.email === 'string' ? params.email.trim() : '';
      const password = typeof params?.password === 'string' ? params.password : '';
      const confirmPassword = typeof params?.confirmPassword === 'string' ? params.confirmPassword : '';

      // Validation
      if (!email) {
        const err = 'Email address is required.';
        setError(err);
        return { success: false, error: err, state: authState };
      }
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        const err = 'Please enter a valid email address.';
        setError(err);
        return { success: false, error: err, state: authState };
      }

      if (!isPasswordless) {
        if (!password) {
          const err = 'Password is required.';
          setError(err);
          return { success: false, error: err, state: authState };
        }
        if (password.length < 8) {
          const err = 'Password must be at least 8 characters long.';
          setError(err);
          return { success: false, error: err, state: authState };
        }
        if (confirmPassword && password !== confirmPassword) {
          const err = 'Passwords do not match. Please re-enter your password.';
          setError(err);
          return { success: false, error: err, state: authState };
        }
      }

      if (typeof window === 'undefined' || !window.electronAPI?.cloudRegister) {
        const err = 'Cloud registration IPC is unavailable.';
        setError(err);
        return { success: false, error: err, state: authState };
      }

      try {
        const payload: {
          name?: string;
          email: string;
          password?: string;
          humanToken?: string;
          hp?: string;
          elapsedMs?: number;
        } = { email };
        if (name) payload.name = name;
        if (!isPasswordless) payload.password = password;
        if (params.humanToken !== undefined) payload.humanToken = params.humanToken;
        if (params.hp !== undefined) payload.hp = params.hp;
        if (params.elapsedMs !== undefined) payload.elapsedMs = params.elapsedMs;

        const result = await window.electronAPI.cloudRegister(payload);
        if (!isMountedRef.current) return result;

        if (result.success) {
          if (result.user) {
            setUser(result.user);
            setAuthState('auth_unverified');
          }
          setUnverifiedEmail(email);
          setAccountModalView('verify_otp');
          setResendCooldown(OTP_RESEND_COOLDOWN_SECONDS);
          setStatusMessage(
            isPasswordless
              ? 'If this address can receive mail, a 6-digit verification code has been sent.'
              : 'Account created! A verification code has been dispatched to your email.'
          );
          return result;
        } else {
          const friendly = formatUserFriendlyAuthError(result.error);
          setError(friendly);
          return { ...result, error: friendly };
        }
      } catch (err: unknown) {
        const friendly = formatUserFriendlyAuthError(err);
        if (isMountedRef.current) setError(friendly);
        return { success: false, error: friendly, state: authState };
      }
    },
    [authState, capabilities.authMode, clearError, clearStatusMessage]
  );

  /**
   * Submit and verify 6-digit email OTP
   */
  const verifyOTP = useCallback(
    async (otp: string, emailOverride?: string): Promise<CloudAuthResult> => {
      clearError();
      clearStatusMessage();

      const cleanedOtp = typeof otp === 'string' ? otp.trim() : '';
      if (!cleanedOtp) {
        const err = 'Please enter the 6-digit verification code.';
        setError(err);
        return { success: false, error: err, state: authState };
      }
      if (cleanedOtp.length < 4 || cleanedOtp.length > 32) {
        const err = 'Verification code must be 6 digits.';
        setError(err);
        return { success: false, error: err, state: authState };
      }

      if (typeof window === 'undefined' || !window.electronAPI?.cloudVerifyEmailOTP) {
        const err = 'Verification IPC is unavailable.';
        setError(err);
        return { success: false, error: err, state: authState };
      }

      try {
        const targetEmail = emailOverride ?? unverifiedEmail ?? user?.email ?? undefined;
        const result = await window.electronAPI.cloudVerifyEmailOTP({
          userId: user?.id,
          email: targetEmail,
          otp: cleanedOtp,
        });
        if (!isMountedRef.current) return result;

        if (result.success && result.user) {
          setUser(result.user);
          setAuthState('authenticated');
          setUnverifiedEmail(null);
          setAccountModalView('account_details');
          setStatusMessage('Email verified successfully! You are now fully authenticated.');
          return result;
        } else if (result.success) {
          // Passwordless registration OTP verification marks account verified without issuing a session.
          setUnverifiedEmail(null);
          setStatusMessage('Email verified! Sign in with a one-time code to continue.');
          return result;
        } else {
          const friendly = formatUserFriendlyAuthError(result.error);
          setError(friendly);
          return { ...result, error: friendly };
        }
      } catch (err: unknown) {
        const friendly = formatUserFriendlyAuthError(err);
        if (isMountedRef.current) setError(friendly);
        return { success: false, error: friendly, state: authState };
      }
    },
    [authState, user, unverifiedEmail, clearError, clearStatusMessage]
  );

  /**
   * Resend Verification OTP
   */
  const resendVerificationOTP = useCallback(
    async (emailOverride?: string): Promise<CloudOtpResult> => {
      clearError();
      clearStatusMessage();

      if (resendCooldown > 0) {
        const err = `Please wait ${resendCooldown}s before requesting a new code.`;
        setError(err);
        return { success: false, error: err };
      }

      if (typeof window === 'undefined' || !window.electronAPI?.cloudCreateEmailVerificationOTP) {
        const err = 'Email verification IPC is unavailable.';
        setError(err);
        return { success: false, error: err };
      }

      try {
        const targetEmail = emailOverride ?? unverifiedEmail ?? user?.email ?? undefined;
        const result = await window.electronAPI.cloudCreateEmailVerificationOTP(
          targetEmail ? { email: targetEmail } : undefined
        );
        if (!isMountedRef.current) return result;

        if (result.success) {
          setResendCooldown(OTP_RESEND_COOLDOWN_SECONDS);
          setStatusMessage('A new verification code has been sent to your email address.');
          return result;
        } else {
          const friendly = formatUserFriendlyAuthError(result.error);
          setError(friendly);
          return { ...result, error: friendly };
        }
      } catch (err: unknown) {
        const friendly = formatUserFriendlyAuthError(err);
        if (isMountedRef.current) setError(friendly);
        return { success: false, error: friendly };
      }
    },
    [resendCooldown, unverifiedEmail, user, clearError, clearStatusMessage]
  );

  /**
   * User Logout
   */
  const logout = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    clearError();
    clearStatusMessage();

    if (typeof window === 'undefined' || !window.electronAPI?.cloudLogout) {
      setUser(null);
      setAuthState('signed_out');
      setAccountModalView('sign_in');
      return { success: true };
    }

    try {
      const result = await window.electronAPI.cloudLogout();
      if (!isMountedRef.current) return result;

      // Always clear in-memory user and mark as signed out locally
      setUser(null);
      setAuthState('signed_out');
      setUnverifiedEmail(null);
      setAccountModalView('sign_in');

      if (result.success) {
        setStatusMessage('Signed out successfully.');
        return { success: true };
      } else {
        // If secure-storage unlinking failed, communicate accurately without blocking local logout
        const friendly = formatUserFriendlyAuthError(result.error);
        setError(friendly);
        return { success: false, error: friendly };
      }
    } catch (err: unknown) {
      if (isMountedRef.current) {
        setUser(null);
        setAuthState('signed_out');
        const friendly = formatUserFriendlyAuthError(err);
        setError(friendly);
      }
      return { success: false, error: String(err) };
    }
  }, [clearError, clearStatusMessage]);

  /**
   * Logout All Sessions
   */
  const logoutAll = useCallback(async (): Promise<{ success: boolean; revokedCount?: number; error?: string }> => {
    clearError();
    clearStatusMessage();

    if (typeof window === 'undefined' || !window.electronAPI?.cloudLogoutAll) {
      return logout();
    }

    try {
      const result = await window.electronAPI.cloudLogoutAll();
      if (!isMountedRef.current) return result;

      setUser(null);
      setAuthState('signed_out');
      setUnverifiedEmail(null);
      setAccountModalView('sign_in');

      if (result.success) {
        setStatusMessage('Signed out of all devices.');
        return result;
      }
      const friendly = formatUserFriendlyAuthError(result.error);
      setError(friendly);
      return { success: false, error: friendly };
    } catch (err: unknown) {
      if (isMountedRef.current) {
        setUser(null);
        setAuthState('signed_out');
        const friendly = formatUserFriendlyAuthError(err);
        setError(friendly);
      }
      return { success: false, error: String(err) };
    }
  }, [clearError, clearStatusMessage, logout]);

  /**
   * Manual Retry / Reconnect
   */
  const retryConnection = useCallback(async (): Promise<CloudAuthResult> => {
    clearError();
    clearStatusMessage();
    return restoreSession(false);
  }, [clearError, clearStatusMessage, restoreSession]);

  const forgotPassword = useCallback(
    async (email: string): Promise<{ success: boolean; error?: string }> => {
      if (typeof window === 'undefined' || !window.electronAPI?.cloudForgotPassword) {
        return { success: true };
      }
      try {
        return await window.electronAPI.cloudForgotPassword({ email });
      } catch (err: unknown) {
        return { success: false, error: formatUserFriendlyAuthError(err) };
      }
    },
    []
  );

  const getHumanChallenge = useCallback(async () => {
    if (typeof window === 'undefined' || !window.electronAPI?.cloudHumanChallenge) {
      return null;
    }
    return await window.electronAPI.cloudHumanChallenge();
  }, []);

  // Load account-scoped avatar whenever active account changes (isolated per account)
  useEffect(() => {
    let cancelled = false;
    const localKey = `akhar_account_avatar:${activeAvatarAccountId || 'local'}`;
    const readFallback = (): AvatarDescriptor => {
      try {
        if (typeof localStorage !== 'undefined') {
          const raw = localStorage.getItem(localKey);
          if (raw) {
            return normalizeAvatarDescriptor(JSON.parse(raw), activeAvatarAccountId);
          }
        }
      } catch {
        // Ignore malformed localStorage entries
      }
      return getDefaultAvatarDescriptor(activeAvatarAccountId);
    };

    // Immediately switch to deterministic default/fallback for the new account scope
    setAvatar(readFallback());

    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (api?.getAccountAvatar) {
      api
        .getAccountAvatar()
        .then((loaded) => {
          if (!cancelled && isMountedRef.current) {
            setAvatar(normalizeAvatarDescriptor(loaded, activeAvatarAccountId));
          }
        })
        .catch(() => {
          // Keep deterministic fallback on IPC failure
        });
    }

    return () => {
      cancelled = true;
    };
  }, [activeAvatarAccountId]);

  const saveAvatar = useCallback(
    async (nextDescriptor: AvatarDescriptor): Promise<AvatarDescriptor> => {
      const normalized = normalizeAvatarDescriptor(nextDescriptor, activeAvatarAccountId);
      const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
      let persisted = normalized;

      if (api?.saveAccountAvatar) {
        persisted = normalizeAvatarDescriptor(
          await api.saveAccountAvatar(normalized),
          activeAvatarAccountId
        );
      } else if (typeof localStorage !== 'undefined') {
        try {
          const localKey = `akhar_account_avatar:${activeAvatarAccountId || 'local'}`;
          localStorage.setItem(localKey, JSON.stringify(normalized));
        } catch {
          // Ignore storage quota errors
        }
      }

      if (isMountedRef.current) {
        setAvatar(persisted);
      }
      return persisted;
    },
    [activeAvatarAccountId]
  );

  const value: CloudAuthContextValue = {
    authState,
    user,
    avatar,
    saveAvatar,
    capabilities,
    isRestoring: authState === 'restoring',
    isEncryptionAvailable,
    error,
    statusMessage,
    unverifiedEmail,
    resendCooldown,
    isAccountModalOpen,
    accountModalView,
    openAccountModal,
    closeAccountModal,
    setAccountModalView,
    login,
    startPasswordlessLogin,
    verifyPasswordlessLogin,
    register,
    verifyOTP,
    resendVerificationOTP,
    logout,
    logoutAll,
    retryConnection,
    forgotPassword,
    getHumanChallenge,
    clearError,
    clearStatusMessage,
    setUnverifiedEmail,
  };

  return <CloudAuthContext.Provider value={value}>{children}</CloudAuthContext.Provider>;
};
