/**
 * AccountModal.tsx - Redesigned Sign in / Create account / Verification / Account Details Dialog
 * Implements Akhar Studio auth-spec.md, captcha-spec.md, and auth-reference.html.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  X,
  Eye,
  EyeOff,
  Shield,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Mail,
  RefreshCw,
  LogOut,
  AlertTriangle,
} from 'lucide-react';
import { useCloudAuth } from '../context/CloudAuthContext';
import { AccountAvatar } from './AccountAvatar';
import { useCloudSync } from '../context/CloudSyncContext';
import { useModalTransition } from '../hooks/useModalTransition';
import { OtpCodeInput } from './OtpCodeInput';
import iconPng from '../../../assets/icon.png';

type LocalAuthView =
  | 'signin'
  | 'signup'
  | 'verify'
  | 'forgot'
  | 'forgot-sent'
  | 'done'
  | 'account_details';

type HumanCheckState = 'idle' | 'verifying' | 'verified' | 'error' | 'challenge';

const MIN_PASSWORD_LENGTH = 8;
const OTP_EXPIRY_MINUTES = 10;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const COMMON_PASSWORDS = new Set([
  'password',
  '12345678',
  '123456789',
  '1234567890',
  'qwertyui',
  'qwerty123',
  'iloveyou',
  '11111111',
  'password1',
  'abc12345',
  'letmein1',
  'welcome1',
  'akharstudio',
]);

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return '';
}

function getPasswordStrength(
  pw: string,
  email: string
): { level: 0 | 1 | 2 | 3 | 4; text: string; common?: boolean } {
  const len = pw.length;
  if (!len) {
    return { level: 0, text: `Use ${MIN_PASSWORD_LENGTH} or more characters. A short phrase works well.` };
  }
  if (len < MIN_PASSWORD_LENGTH) {
    const diff = MIN_PASSWORD_LENGTH - len;
    return {
      level: 0,
      text: `${diff} more character${diff > 1 ? 's' : ''} to go`,
    };
  }
  const lower = pw.toLowerCase();
  const emailLocal = (email || '').split('@')[0].toLowerCase();
  const isCommon =
    COMMON_PASSWORDS.has(lower) ||
    /^(.)\1+$/.test(pw) ||
    (emailLocal.length > 3 && lower.includes(emailLocal));

  if (isCommon) {
    return { level: 1, text: 'Too easy to guess', common: true };
  }
  if (len < 12) {
    return { level: 2, text: 'Okay. Longer is stronger' };
  }
  if (len < 16) {
    return { level: 3, text: 'Good' };
  }
  return { level: 4, text: 'Strong' };
}

const HUMAN_COPY: Record<HumanCheckState, [string, string]> = {
  idle: ['Protected against bots', 'Checks automatically while you fill this in'],
  verifying: ['Checking that you’re human…', 'Takes a few seconds. You can keep typing'],
  verified: ['You’re verified', 'Private check. Nothing is tracked'],
  error: ['We couldn’t verify this device', 'Check your connection and try again'],
  challenge: ['One more step', 'Complete the check below to continue'],
};

export const AccountModal: React.FC = () => {
  const {
    authState,
    user,
    avatar,
    capabilities,
    isEncryptionAvailable,
    error,
    statusMessage,
    unverifiedEmail,
    resendCooldown,
    isAccountModalOpen,
    accountModalView,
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
  } = useCloudAuth();

  const isPasswordless = capabilities?.authMode === 'passwordless_otp';
  const supportsPasswordRecovery = capabilities?.supportsPasswordRecovery ?? !isPasswordless;
  const supportsCloudSync = capabilities?.supportsCloudSync ?? capabilities?.providerId !== 'cloudflare';

  const {
    status: syncStatus,
    conflicts,
    toggleSync,
    triggerSyncNow,
    openInitialSyncModal,
    openConflictModal,
  } = useCloudSync();

  const { mounted, scrimClassName } = useModalTransition(isAccountModalOpen);

  const dialogRef = useRef<HTMLDivElement>(null);
  const scrimDownRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const signupOpenedAtRef = useRef<number>(Date.now());
  const humanRunRef = useRef<number>(0);

  // Map CloudAuthContext view to local 6-view + account_details state
  const [localView, setLocalView] = useState<LocalAuthView>('signin');

  useEffect(() => {
    if (!isAccountModalOpen) {
      setSiPassword('');
      setSuPassword('');
      setSuConfirmPassword('');
      setSiReveal(false);
      setSuReveal(false);
      setSuConfirmReveal(false);
      setSiErrors({});
      setSuErrors({});
      return;
    }
    if (accountModalView === 'sign_in') setLocalView('signin');
    else if (accountModalView === 'register') {
      setLocalView('signup');
      signupOpenedAtRef.current = Date.now();
    } else if (accountModalView === 'verify_otp') setLocalView('verify');
    else if (accountModalView === 'account_details') setLocalView('account_details');
  }, [accountModalView, isAccountModalOpen]);

  // Form states
  const [siEmail, setSiEmail] = useState('');
  const [siPassword, setSiPassword] = useState('');
  const [siReveal, setSiReveal] = useState(false);
  const [siCaps, setSiCaps] = useState(false);
  const [siErrors, setSiErrors] = useState<{ email?: string; password?: string }>({});
  const [siAlert, setSiAlert] = useState<string | null>(null);
  const [siOtpSent, setSiOtpSent] = useState(false);
  const [siOtpCode, setSiOtpCode] = useState('');
  const [siOtpError, setSiOtpError] = useState<string | null>(null);
  const [siOtpAlert, setSiOtpAlert] = useState<string | null>(null);

  const [suName, setSuName] = useState('');
  const [suEmail, setSuEmail] = useState('');
  const [suPassword, setSuPassword] = useState('');
  const [suConfirmPassword, setSuConfirmPassword] = useState('');
  const [suReveal, setSuReveal] = useState(false);
  const [suConfirmReveal, setSuConfirmReveal] = useState(false);
  const [suCaps, setSuCaps] = useState(false);
  const [suHoneypot, setSuHoneypot] = useState('');
  const [suErrors, setSuErrors] = useState<{
    name?: string;
    email?: string;
    password?: string;
    confirmPassword?: string;
  }>({});
  const [suAlert, setSuAlert] = useState<string | null>(null);

  const [vfCode, setVfCode] = useState('');
  const [vfError, setVfError] = useState<string | null>(null);
  const [vfAlert, setVfAlert] = useState<string | null>(null);

  const [fgEmail, setFgEmail] = useState('');
  const [fgError, setFgError] = useState<string | null>(null);
  const [fgAlert, setFgAlert] = useState<string | null>(null);

  const [pendingEmail, setPendingEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isLoggingOutAll, setIsLoggingOutAll] = useState(false);

  // Human check state
  const [humanState, setHumanState] = useState<HumanCheckState>('idle');
  const humanStateRef = useRef<HumanCheckState>('idle');
  const humanTokenRef = useRef<string | null>(null);
  const humanFailuresRef = useRef<number>(0);

  const updateHumanState = useCallback((next: HumanCheckState) => {
    humanStateRef.current = next;
    setHumanState(next);
  }, []);

  // Track opener focus and reset state on close
  useEffect(() => {
    if (isAccountModalOpen) {
      returnFocusRef.current = document.activeElement as HTMLElement | null;
      signupOpenedAtRef.current = Date.now();
    } else {
      humanRunRef.current += 1;
      setVfCode('');
      setVfError(null);
      setVfAlert(null);
      setSiAlert(null);
      setSiOtpSent(false);
      setSiOtpCode('');
      setSiOtpError(null);
      setSiOtpAlert(null);
      setSuAlert(null);
      setFgAlert(null);
      setIsSubmitting(false);
      setSiReveal(false);
      setSuReveal(false);
      if (returnFocusRef.current && typeof returnFocusRef.current.focus === 'function') {
        returnFocusRef.current.focus();
      }
    }
  }, [isAccountModalOpen]);

  // Autofocus on view change
  useEffect(() => {
    if (!isAccountModalOpen || !mounted) return;
    const t = setTimeout(() => {
      const root = dialogRef.current;
      if (!root) return;
      const target = root.querySelector('.au__view:not([hidden]) [data-autofocus]') as HTMLElement | null;
      if (target) target.focus();
    }, 20);
    return () => clearTimeout(t);
  }, [isAccountModalOpen, mounted, localView, siOtpSent]);

  // Keyboard handling: Escape + Tab focus trap
  useEffect(() => {
    if (!isAccountModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeAccountModal();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button, input, a[href], [tabindex]:not([tabindex="-1"])'
          )
        ).filter(
          (el) =>
            !(el as HTMLButtonElement).disabled &&
            !el.closest('[hidden]') &&
            !el.closest('.au-hp')
        );
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isAccountModalOpen, closeAccountModal]);

  // PoW Human Check runner
  const startHumanCheck = useCallback(async () => {
    if (humanStateRef.current === 'verifying' || humanStateRef.current === 'verified') return;
    const runId = ++humanRunRef.current;
    updateHumanState('verifying');
    const startedAt = Date.now();

    try {
      let challenge: {
        challengeId?: string;
        algorithm: 'SHA-256';
        challenge: string;
        salt: string;
        maxnumber: number;
        signature: string;
        expiresAt: number;
      } | null = null;

      if (typeof window !== 'undefined' && window.electronAPI?.cloudHumanChallenge) {
        challenge = getHumanChallenge ? await getHumanChallenge() : null;
        if (!challenge) {
          throw new Error('Failed to fetch remote challenge');
        }
      } else {
        // Fallback for non-Electron unit test environments
        const salt = Math.random().toString(36).slice(2);
        const maxnumber = 500;
        const secret = Math.floor(Math.random() * maxnumber);
        const hash = await sha256Hex(`${salt}${secret}`);
        challenge = {
          algorithm: 'SHA-256',
          challenge: hash,
          salt,
          maxnumber,
          signature: 'local-preview',
          expiresAt: Date.now() + 300_000,
        };
      }

      let foundNumber = -1;
      const batchSize = 250;
      for (let n = 0; n <= challenge.maxnumber; n += batchSize) {
        if (runId !== humanRunRef.current) return;
        const end = Math.min(challenge.maxnumber, n + batchSize - 1);
        const hashes = await Promise.all(
          Array.from({ length: end - n + 1 }, (_, idx) => {
            const candidate = n + idx;
            return sha256Hex(`${challenge!.salt}${candidate}`).then((h) =>
              h === challenge!.challenge ? candidate : -1
            );
          })
        );
        const hit = hashes.find((x) => x > -1);
        if (hit !== undefined) {
          foundNumber = hit;
          break;
        }
        await new Promise((r) => setTimeout(r, 0));
      }

      if (runId !== humanRunRef.current) return;
      if (foundNumber < 0) {
        throw new Error('unsolved');
      }

      // Minimum 900ms display time so the verifying state never flashes
      const waitMs = Math.max(0, 900 - (Date.now() - startedAt));
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      if (runId !== humanRunRef.current) return;

      const payloadObj = {
        challengeId: challenge.challengeId,
        algorithm: challenge.algorithm,
        challenge: challenge.challenge,
        number: foundNumber,
        salt: challenge.salt,
        signature: challenge.signature,
        expiresAt: challenge.expiresAt,
      };
      humanTokenRef.current = btoa(JSON.stringify(payloadObj));
      humanFailuresRef.current = 0;
      updateHumanState('verified');
    } catch {
      if (runId !== humanRunRef.current) return;
      humanFailuresRef.current += 1;
      updateHumanState(humanFailuresRef.current >= 2 ? 'challenge' : 'error');
    }
  }, [getHumanChallenge, updateHumanState]);

  const navigateView = (to: LocalAuthView) => {
    clearError();
    clearStatusMessage();
    setSiAlert(null);
    setSiOtpSent(false);
    setSiOtpCode('');
    setSiOtpError(null);
    setSiOtpAlert(null);
    setSuAlert(null);
    setFgAlert(null);
    setVfAlert(null);
    setSiPassword('');
    setSuPassword('');
    setSuConfirmPassword('');
    setSiReveal(false);
    setSuReveal(false);
    setSuConfirmReveal(false);
    setSiErrors({});
    setSuErrors({});

    // Carry typed email across views
    const currentEmail =
      localView === 'signin'
        ? siEmail
        : localView === 'signup'
        ? suEmail
        : localView === 'forgot'
        ? fgEmail
        : '';
    if (currentEmail) {
      if (to === 'signin' && !siEmail) setSiEmail(currentEmail);
      if (to === 'signup' && !suEmail) setSuEmail(currentEmail);
      if (to === 'forgot' && !fgEmail) setFgEmail(currentEmail);
    }

    if (to === 'signin') setAccountModalView('sign_in');
    else if (to === 'signup') {
      signupOpenedAtRef.current = Date.now();
      setAccountModalView('register');
    } else if (to === 'verify') setAccountModalView('verify_otp');
    else if (to === 'account_details') setAccountModalView('account_details');

    setLocalView(to);
  };

  if (!mounted) return null;

  // Field validators
  const validateEmail = (v: string) => {
    const t = v.trim();
    if (!t) return 'Enter your email address.';
    if (!EMAIL_RE.test(t)) return 'Enter a valid email address, like name@example.com.';
    return '';
  };

  const validateSignIn = () => {
    const emailErr = validateEmail(siEmail);
    const pwErr = isPasswordless ? '' : siPassword ? '' : 'Enter your password.';
    setSiErrors({ email: emailErr || undefined, password: pwErr || undefined });
    if (emailErr) {
      document.getElementById('si-email')?.focus();
      return false;
    }
    if (pwErr) {
      document.getElementById('si-pw')?.focus();
      return false;
    }
    return true;
  };

  const validateSignUp = () => {
    if (isPasswordless) {
      const emailErr = validateEmail(suEmail);
      setSuErrors({ email: emailErr || undefined });
      if (emailErr) {
        document.getElementById('su-email')?.focus();
        return false;
      }
      return true;
    }
    const nameErr = suName.trim() ? '' : 'Enter your name.';
    const emailErr = validateEmail(suEmail);
    let pwErr = '';
    if (!suPassword) {
      pwErr = 'Choose a password.';
    } else if (suPassword.length < MIN_PASSWORD_LENGTH) {
      pwErr = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
    } else {
      const st = getPasswordStrength(suPassword, suEmail);
      if (st.level === 1 && st.common) {
        pwErr = 'That password is too common. Try a short phrase instead.';
      }
    }
    let confirmPwErr = '';
    if (!suConfirmPassword) {
      confirmPwErr = 'Confirm your password.';
    } else if (suConfirmPassword !== suPassword) {
      confirmPwErr = 'Passwords do not match.';
    }
    setSuErrors({
      name: nameErr || undefined,
      email: emailErr || undefined,
      password: pwErr || undefined,
      confirmPassword: confirmPwErr || undefined,
    });
    if (nameErr) {
      document.getElementById('su-name')?.focus();
      return false;
    }
    if (emailErr) {
      document.getElementById('su-email')?.focus();
      return false;
    }
    if (pwErr) {
      document.getElementById('su-pw')?.focus();
      return false;
    }
    if (confirmPwErr) {
      document.getElementById('su-pw-confirm')?.focus();
      return false;
    }
    return true;
  };

  // Submit handlers
  const handleSignInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setSiAlert(null);
    if (!validateSignIn()) return;

    setIsSubmitting(true);
    try {
      if (isPasswordless) {
        const res = await startPasswordlessLogin(siEmail.trim());
        if (res.success) {
          setSiOtpCode('');
          setSiOtpError(null);
          setSiOtpAlert(null);
          setSiOtpSent(true);
        } else {
          setSiAlert(res.error || 'Can’t reach Akhar Studio. Check your connection and try again.');
        }
        return;
      }

      const res = await login({ email: siEmail.trim(), password: siPassword });
      if (res.success) {
        closeAccountModal();
      } else {
        const msg = (res.error || '').toLowerCase();
        if (msg.includes('rate') || msg.includes('too many')) {
          setSiAlert('Too many attempts. Wait a few minutes and try again.');
        } else if (msg.includes('unreachable') || msg.includes('network') || msg.includes('connection')) {
          setSiAlert('Can’t reach Akhar Studio. Check your connection and try again.');
        } else {
          setSiAlert('That email and password don’t match. Check them and try again.');
        }
        setSiPassword('');
        document.getElementById('si-pw')?.focus();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePasswordlessLoginVerify = async (eOrCode?: React.FormEvent | string) => {
    if (eOrCode && typeof eOrCode !== 'string') {
      eOrCode.preventDefault();
    }
    if (isSubmitting) return;
    const candidate = typeof eOrCode === 'string' ? eOrCode : siOtpCode;
    const clean = candidate.replace(/\s/g, '');
    setSiOtpError(null);
    setSiOtpAlert(null);

    if (!/^\d{6}$/.test(clean)) {
      setSiOtpError('Enter the 6-digit code from your email.');
      document.getElementById('si-otp')?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await verifyPasswordlessLogin({ email: siEmail.trim(), otp: clean });
      if (res.success) {
        setSiOtpSent(false);
        setSiOtpCode('');
        closeAccountModal();
      } else {
        const msg = (res.error || '').toLowerCase();
        if (msg.includes('expired')) {
          setSiOtpError('That code has expired. Request a new one.');
        } else if (msg.includes('unreachable') || msg.includes('network') || msg.includes('connection')) {
          setSiOtpError('Can’t reach Akhar Studio. Check your connection and try again.');
        } else if (msg.includes('rate') || msg.includes('too many')) {
          setSiOtpError('Too many attempts. Wait a moment before trying again.');
        } else {
          setSiOtpError('That code isn’t right or has expired. Check it or request a new one.');
        }
        document.getElementById('si-otp')?.focus();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePasswordlessLoginResend = async () => {
    if (isSubmitting || resendCooldown > 0) return;
    setSiOtpError(null);
    setSiOtpAlert(null);
    setIsSubmitting(true);
    try {
      const res = await startPasswordlessLogin(siEmail.trim());
      if (res.success) {
        setSiOtpAlert('New sign-in code sent if this account is eligible.');
        setSiOtpCode('');
        document.getElementById('si-otp')?.focus();
      } else if (res.error) {
        setSiOtpError(res.error);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setSuAlert(null);
    if (!validateSignUp()) return;

    setIsSubmitting(true);
    try {
      if (humanStateRef.current === 'idle') {
        await startHumanCheck();
      } else if (humanStateRef.current === 'verifying') {
        // Wait for ongoing check to settle
        await new Promise<void>((resolve) => {
          const poll = () => {
            if (humanStateRef.current !== 'verifying') return resolve();
            setTimeout(poll, 80);
          };
          poll();
        });
      }

      if (humanStateRef.current !== 'verified' || !humanTokenRef.current) {
        setSuAlert('Please finish the human check, then create your account.');
        return;
      }

      const elapsedMs = Date.now() - signupOpenedAtRef.current;
      const res = await register({
        name: suName.trim() || undefined,
        email: suEmail.trim(),
        password: isPasswordless ? undefined : suPassword,
        humanToken: humanTokenRef.current,
        hp: suHoneypot,
        elapsedMs,
      });

      if (res.success) {
        humanTokenRef.current = null;
        setPendingEmail(suEmail.trim());
        setLocalView('verify');
      } else {
        humanTokenRef.current = null;
        const errText = (res.error || '').toLowerCase();
        if (errText.includes('human_check_required')) {
          updateHumanState('challenge');
          setSuAlert('Please finish the human check, then create your account.');
        } else if (errText.includes('rate') || errText.includes('too many')) {
          updateHumanState('idle');
          setSuAlert('Too many sign-ups from this network. Try again later.');
        } else if (errText.includes('already exists')) {
          // Anti-enumeration: proceed to verify screen with generic copy
          setPendingEmail(suEmail.trim());
          setLocalView('verify');
        } else {
          updateHumanState('idle');
          setSuAlert(res.error || 'Can’t reach Akhar Studio. Check your connection and try again.');
        }
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVerifySubmit = async (eOrCode?: React.FormEvent | string) => {
    if (eOrCode && typeof eOrCode !== 'string') {
      eOrCode.preventDefault();
    }
    if (isSubmitting) return;
    setVfError(null);
    const candidate = typeof eOrCode === 'string' ? eOrCode : vfCode;
    const clean = candidate.replace(/\s/g, '');
    if (!/^\d{6}$/.test(clean)) {
      setVfError('Enter the 6-digit code from your email.');
      document.getElementById('vf-code')?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const targetEmail = (pendingEmail || unverifiedEmail || suEmail || user?.email || '').trim() || undefined;
      const res = await verifyOTP(clean, targetEmail);
      if (res.success) {
        setLocalView('done');
      } else {
        const msg = (res.error || '').toLowerCase();
        if (msg.includes('expired')) {
          setVfError('That code has expired. Request a new one.');
        } else if (msg.includes('unreachable') || msg.includes('network')) {
          setVfError('Can’t reach Akhar Studio. Try again.');
        } else if (msg.includes('rate') || msg.includes('too many')) {
          setVfError('Too many attempts. Wait a moment before trying again.');
        } else {
          setVfError('That code isn’t right. Check it and try again.');
        }
        document.getElementById('vf-code')?.focus();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (isSubmitting || resendCooldown > 0) return;
    setVfError(null);
    setVfAlert(null);
    setIsSubmitting(true);
    try {
      const targetEmail = (pendingEmail || unverifiedEmail || suEmail || user?.email || '').trim() || undefined;
      const res = await resendVerificationOTP(targetEmail);
      if (res.success) {
        setVfAlert('New code sent.');
        setVfCode('');
        document.getElementById('vf-code')?.focus();
      } else if (res.error) {
        setVfError(res.error);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setFgAlert(null);
    const err = validateEmail(fgEmail);
    setFgError(err || null);
    if (err) {
      document.getElementById('fg-email')?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const res = forgotPassword
        ? await forgotPassword(fgEmail.trim())
        : { success: true };
      if (res.success) {
        setPendingEmail(fgEmail.trim());
        setLocalView('forgot-sent');
      } else {
        setFgAlert('Can’t reach Akhar Studio. Check your connection and try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const activeTitleId =
    localView === 'signin'
      ? 'au-t-signin'
      : localView === 'signup'
      ? 'au-t-signup'
      : localView === 'verify'
      ? 'au-t-verify'
      : localView === 'forgot'
      ? 'au-t-forgot'
      : localView === 'forgot-sent'
      ? 'au-t-fs'
      : localView === 'done'
      ? 'au-t-done'
      : 'au-t-details';

  const suStrength = getPasswordStrength(suPassword, suEmail);
  const displayEmail = pendingEmail || unverifiedEmail || suEmail || siEmail;

  return (
    <div
      className={`${scrimClassName} ds-scrim--top`}
      id="auth-scrim"
      onMouseDown={(e) => {
        scrimDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && scrimDownRef.current) {
          closeAccountModal();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="ds-dialog au"
        role="dialog"
        aria-modal="true"
        aria-labelledby={activeTitleId}
      >
        <button
          className="ds-icon-btn au__close"
          type="button"
          aria-label="Close"
          onClick={closeAccountModal}
        >
          <X size={16} strokeWidth={1.5} />
        </button>

        <div className="au__body">
          {/* ============ SIGN IN ============ */}
          {localView === 'signin' && (
            <section className="au__view" data-view="signin">
              {isPasswordless && siOtpSent ? (
                <>
                  <header className="au__head">
                    <div
                      className="au-mark"
                      aria-hidden="true"
                      style={{ background: 'var(--surface-control)', boxShadow: 'none' }}
                    >
                      <Mail size={18} strokeWidth={1.5} style={{ color: 'var(--text-primary)' }} />
                    </div>
                    <h2 className="au__title" id="au-t-signin">
                      Enter sign-in code
                    </h2>
                    <p className="au__sub">
                      If an eligible account exists for <b>{siEmail.trim()}</b>, we sent a 6-digit code. Expires in{' '}
                      {OTP_EXPIRY_MINUTES} minutes.
                    </p>
                  </header>

                  <form className="au__form" onSubmit={handlePasswordlessLoginVerify} noValidate>
                    {siOtpAlert && (
                      <div className="au-alert au-alert--ok" role="status">
                        <CheckCircle2 size={16} strokeWidth={1.5} />
                        <span>{siOtpAlert}</span>
                      </div>
                    )}

                    <div className="au-field">
                      <label className="au-label" id="si-otp-label" htmlFor="si-otp">
                        Sign-in code
                      </label>
                      <OtpCodeInput
                        idPrefix="si-otp"
                        labelId="si-otp-label"
                        value={siOtpCode}
                        disabled={isSubmitting}
                        invalid={Boolean(siOtpError)}
                        describedBy={siOtpError ? 'si-otp-e' : undefined}
                        onChange={(clean) => {
                          setSiOtpCode(clean);
                          if (siOtpError) setSiOtpError(null);
                        }}
                        onComplete={(full) => {
                          void handlePasswordlessLoginVerify(full);
                        }}
                      />
                      {siOtpError && (
                        <p className="au-error" id="si-otp-e" role="alert">
                          <AlertCircle size={14} strokeWidth={1.5} />
                          <span>{siOtpError}</span>
                        </p>
                      )}
                    </div>

                    <button
                      className="ds-btn ds-btn--primary ds-btn--lg au-submit"
                      type="submit"
                      aria-busy={isSubmitting}
                      disabled={isSubmitting}
                    >
                      <Loader2 className="ic-spin" size={14} strokeWidth={1.75} />
                      <span className="au-submit__label">
                        {isSubmitting ? 'Verifying…' : 'Verify & sign in'}
                      </span>
                    </button>

                    <div className="au-resend">
                      <span>Didn’t get it?</span>
                      <button
                        type="button"
                        className="au-link"
                        disabled={resendCooldown > 0 || isSubmitting}
                        onClick={handlePasswordlessLoginResend}
                      >
                        {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}
                      </button>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'center' }}>
                      <button
                        type="button"
                        className="au-link"
                        style={{ fontSize: 'var(--text-sm)' }}
                        disabled={isSubmitting}
                        onClick={() => {
                          setSiOtpSent(false);
                          setSiOtpCode('');
                          setSiOtpError(null);
                          setSiOtpAlert(null);
                        }}
                      >
                        Use a different email
                      </button>
                    </div>
                  </form>
                </>
              ) : (
                <>
                  <header className="au__head">
                    <div className="au-mark" aria-hidden="true" style={{ background: 'transparent', boxShadow: 'none' }}>
                      <img
                        src={iconPng}
                        alt="Akhar Studio"
                        className="w-9 h-9 object-contain pointer-events-none select-none"
                        style={{ borderRadius: '8px' }}
                      />
                    </div>
                    <h2 className="au__title" id="au-t-signin">
                      Sign in to Akhar Studio
                    </h2>
                    <p className="au__sub">
                      {isPasswordless
                        ? 'Your scripts stay on this device. Enter your email for a 6-digit sign-in code.'
                        : 'Your scripts stay on this device. Signing in adds cloud sync.'}
                    </p>
                  </header>

                  <form className="au__form" onSubmit={handleSignInSubmit} noValidate>
                    {(siAlert || error) && (
                      <div className="au-alert" role="alert">
                        <AlertCircle size={16} strokeWidth={1.5} />
                        <span>{siAlert || error}</span>
                      </div>
                    )}

                    <div className="au-field">
                      <label className="au-label" htmlFor="si-email">
                        Email
                      </label>
                      <input
                        className="ds-input ds-input--lg"
                        id="si-email"
                        name="email"
                        type="email"
                        inputMode="email"
                        autoComplete="username"
                        placeholder="name@example.com"
                        spellCheck={false}
                        autoCapitalize="off"
                        value={siEmail}
                        aria-invalid={siErrors.email ? 'true' : undefined}
                        aria-describedby={siErrors.email ? 'si-email-e' : undefined}
                        data-autofocus
                        onChange={(e) => {
                          const val = e.target.value;
                          setSiEmail(val);
                          if (siErrors.email) {
                            setSiErrors((prev) => ({
                              ...prev,
                              email: validateEmail(val) || undefined,
                            }));
                          }
                        }}
                        onBlur={() => {
                          if (siEmail) {
                            setSiErrors((prev) => ({
                              ...prev,
                              email: validateEmail(siEmail) || undefined,
                            }));
                          }
                        }}
                      />
                      {siErrors.email && (
                        <p className="au-error" id="si-email-e">
                          <AlertCircle size={14} strokeWidth={1.5} />
                          <span>{siErrors.email}</span>
                        </p>
                      )}
                    </div>

                    {!isPasswordless && (
                      <div className="au-field">
                        <div className="au-field__top">
                          <label className="au-label" htmlFor="si-pw">
                            Password
                          </label>
                          {supportsPasswordRecovery && (
                            <button
                              type="button"
                              className="au-link au-link--sm"
                              onClick={() => navigateView('forgot')}
                            >
                              Forgot password?
                            </button>
                          )}
                        </div>
                        <div className="au-ctl">
                          <input
                            className="ds-input ds-input--lg"
                            id="si-pw"
                            name="password"
                            type={siReveal ? 'text' : 'password'}
                            autoComplete="current-password"
                            placeholder="Your password"
                            value={siPassword}
                            aria-invalid={siErrors.password ? 'true' : undefined}
                            aria-describedby={siErrors.password ? 'si-pw-e' : undefined}
                            onChange={(e) => {
                              const val = e.target.value;
                              setSiPassword(val);
                              if (siErrors.password) {
                                setSiErrors((prev) => ({
                                  ...prev,
                                  password: val ? undefined : 'Enter your password.',
                                }));
                              }
                            }}
                            onKeyDown={(e) => setSiCaps(e.getModifierState?.('CapsLock') || false)}
                            onKeyUp={(e) => setSiCaps(e.getModifierState?.('CapsLock') || false)}
                            onBlur={() => {
                              setSiCaps(false);
                              if (siPassword) {
                                setSiErrors((prev) => ({ ...prev, password: undefined }));
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="ds-icon-btn au-reveal"
                            aria-label={siReveal ? 'Hide password' : 'Show password'}
                            aria-pressed={siReveal}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setSiReveal((r) => !r);
                              document.getElementById('si-pw')?.focus();
                            }}
                          >
                            {siReveal ? <EyeOff size={16} strokeWidth={1.5} /> : <Eye size={16} strokeWidth={1.5} />}
                          </button>
                        </div>
                        {siCaps && (
                          <p className="au-hint au-caps">
                            <AlertCircle size={14} strokeWidth={1.5} />
                            <span>Caps Lock is on</span>
                          </p>
                        )}
                        {siErrors.password && (
                          <p className="au-error" id="si-pw-e">
                            <AlertCircle size={14} strokeWidth={1.5} />
                            <span>{siErrors.password}</span>
                          </p>
                        )}
                      </div>
                    )}

                    <button
                      className="ds-btn ds-btn--primary ds-btn--lg au-submit"
                      type="submit"
                      aria-busy={isSubmitting}
                      disabled={isSubmitting}
                    >
                      <Loader2 className="ic-spin" size={14} strokeWidth={1.75} />
                      <span className="au-submit__label">
                        {isPasswordless
                          ? isSubmitting
                            ? 'Sending code…'
                            : 'Send sign-in code'
                          : isSubmitting
                          ? 'Signing in…'
                          : 'Sign in'}
                      </span>
                    </button>
                  </form>
                </>
              )}
            </section>
          )}

          {/* ============ CREATE ACCOUNT ============ */}
          {localView === 'signup' && (
            <section className="au__view" data-view="signup">
              <header className="au__head">
                <div className="au-mark" aria-hidden="true" style={{ background: 'transparent', boxShadow: 'none' }}>
                  <img
                    src={iconPng}
                    alt="Akhar Studio"
                    className="w-9 h-9 object-contain pointer-events-none select-none"
                    style={{ borderRadius: '8px' }}
                  />
                </div>
                <h2 className="au__title" id="au-t-signup">
                  Create your account
                </h2>
                <p className="au__sub">
                  Back up scripts and sync across devices. We’ll email a 6-digit code to confirm it’s you.
                </p>
              </header>

              <form
                className="au__form"
                onSubmit={handleSignUpSubmit}
                onFocusCapture={() => {
                  if (humanStateRef.current === 'idle') {
                    void startHumanCheck();
                  }
                }}
                noValidate
              >
                {suAlert && (
                  <div className="au-alert" role="alert">
                    <AlertCircle size={16} strokeWidth={1.5} />
                    <span>{suAlert}</span>
                  </div>
                )}

                <div className="au-field">
                  <label className="au-label" htmlFor="su-name">
                    Name {isPasswordless && <span className="au-opt">(optional)</span>}
                  </label>
                  <input
                    className="ds-input ds-input--lg"
                    id="su-name"
                    name="name"
                    type="text"
                    autoComplete="name"
                    placeholder="e.g. Waris Shah"
                    value={suName}
                    aria-invalid={suErrors.name ? 'true' : undefined}
                    aria-describedby={suErrors.name ? 'su-name-e' : undefined}
                    data-autofocus={!isPasswordless ? true : undefined}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSuName(val);
                      if (!isPasswordless && suErrors.name) {
                        setSuErrors((prev) => ({
                          ...prev,
                          name: val.trim() ? undefined : 'Enter your name.',
                        }));
                      }
                    }}
                    onBlur={() => {
                      if (!isPasswordless && suName) {
                        setSuErrors((prev) => ({
                          ...prev,
                          name: suName.trim() ? undefined : 'Enter your name.',
                        }));
                      }
                    }}
                  />
                  {suErrors.name && (
                    <p className="au-error" id="su-name-e">
                      <AlertCircle size={14} strokeWidth={1.5} />
                      <span>{suErrors.name}</span>
                    </p>
                  )}
                </div>

                <div className="au-field">
                  <label className="au-label" htmlFor="su-email">
                    Email
                  </label>
                  <input
                    className="ds-input ds-input--lg"
                    id="su-email"
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    placeholder="name@example.com"
                    spellCheck={false}
                    autoCapitalize="off"
                    value={suEmail}
                    aria-invalid={suErrors.email ? 'true' : undefined}
                    aria-describedby={suErrors.email ? 'su-email-e' : undefined}
                    data-autofocus={isPasswordless ? true : undefined}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSuEmail(val);
                      if (suErrors.email) {
                        setSuErrors((prev) => ({
                          ...prev,
                          email: validateEmail(val) || undefined,
                        }));
                      }
                    }}
                    onBlur={() => {
                      if (suEmail) {
                        setSuErrors((prev) => ({
                          ...prev,
                          email: validateEmail(suEmail) || undefined,
                        }));
                      }
                    }}
                  />
                  {suErrors.email && (
                    <p className="au-error" id="su-email-e">
                      <AlertCircle size={14} strokeWidth={1.5} />
                      <span>{suErrors.email}</span>
                    </p>
                  )}
                </div>

                {!isPasswordless && (
                  <>
                <div className="au-field">
                  <label className="au-label" htmlFor="su-pw">
                    Password
                  </label>
                  <div className="au-ctl">
                    <input
                      className="ds-input ds-input--lg"
                      id="su-pw"
                      name="password"
                      type={suReveal ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                      value={suPassword}
                      aria-invalid={suErrors.password ? 'true' : undefined}
                      aria-describedby={
                        suErrors.password ? 'su-pw-h su-pw-e' : 'su-pw-h'
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        setSuPassword(val);
                        if (suErrors.password) {
                          const st = getPasswordStrength(val, suEmail);
                          let err = '';
                          if (!val) err = 'Choose a password.';
                          else if (val.length < MIN_PASSWORD_LENGTH)
                            err = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
                          else if (st.level === 1 && st.common)
                            err = 'That password is too common. Try a short phrase instead.';
                          setSuErrors((prev) => ({ ...prev, password: err || undefined }));
                        }
                      }}
                      onKeyDown={(e) => setSuCaps(e.getModifierState?.('CapsLock') || false)}
                      onKeyUp={(e) => setSuCaps(e.getModifierState?.('CapsLock') || false)}
                      onBlur={() => {
                        setSuCaps(false);
                        if (suPassword) {
                          const st = getPasswordStrength(suPassword, suEmail);
                          let err = '';
                          if (suPassword.length < MIN_PASSWORD_LENGTH)
                            err = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
                          else if (st.level === 1 && st.common)
                            err = 'That password is too common. Try a short phrase instead.';
                          setSuErrors((prev) => ({ ...prev, password: err || undefined }));
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="ds-icon-btn au-reveal"
                      aria-label={suReveal ? 'Hide password' : 'Show password'}
                      aria-pressed={suReveal}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setSuReveal((r) => !r);
                        document.getElementById('su-pw')?.focus();
                      }}
                    >
                      {suReveal ? <EyeOff size={16} strokeWidth={1.5} /> : <Eye size={16} strokeWidth={1.5} />}
                    </button>
                  </div>
                  <div className="au-strength" data-level={suStrength.level} aria-hidden="true">
                    <i />
                    <i />
                    <i />
                    <i />
                  </div>
                  <p className="au-hint" id="su-pw-h">
                    <span className="au-strength-text" aria-live="polite">
                      {suStrength.text}
                    </span>
                  </p>
                  {suCaps && (
                    <p className="au-hint au-caps">
                      <AlertCircle size={14} strokeWidth={1.5} />
                      <span>Caps Lock is on</span>
                    </p>
                  )}
                  {suErrors.password && (
                    <p className="au-error" id="su-pw-e">
                      <AlertCircle size={14} strokeWidth={1.5} />
                      <span>{suErrors.password}</span>
                    </p>
                  )}
                </div>

                <div className="au-field">
                  <label className="au-label" htmlFor="su-pw-confirm">
                    Confirm password
                  </label>
                  <div className="au-ctl">
                    <input
                      className="ds-input ds-input--lg"
                      id="su-pw-confirm"
                      name="confirmPassword"
                      type={suConfirmReveal ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="Re-enter your password"
                      value={suConfirmPassword}
                      aria-invalid={suErrors.confirmPassword ? 'true' : undefined}
                      aria-describedby={suErrors.confirmPassword ? 'su-pw-confirm-e' : undefined}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSuConfirmPassword(val);
                        if (suErrors.confirmPassword || (val && val !== suPassword)) {
                          let err = '';
                          if (!val) err = 'Confirm your password.';
                          else if (val !== suPassword) err = 'Passwords do not match.';
                          setSuErrors((prev) => ({
                            ...prev,
                            confirmPassword: err || undefined,
                          }));
                        }
                      }}
                      onBlur={() => {
                        if (suConfirmPassword || suPassword) {
                          let err = '';
                          if (!suConfirmPassword) err = 'Confirm your password.';
                          else if (suConfirmPassword !== suPassword) err = 'Passwords do not match.';
                          setSuErrors((prev) => ({
                            ...prev,
                            confirmPassword: err || undefined,
                          }));
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="ds-icon-btn au-reveal"
                      aria-label={suConfirmReveal ? 'Hide confirm password' : 'Show confirm password'}
                      aria-pressed={suConfirmReveal}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setSuConfirmReveal((r) => !r);
                        document.getElementById('su-pw-confirm')?.focus();
                      }}
                    >
                      {suConfirmReveal ? (
                        <EyeOff size={16} strokeWidth={1.5} />
                      ) : (
                        <Eye size={16} strokeWidth={1.5} />
                      )}
                    </button>
                  </div>
                  {suErrors.confirmPassword && (
                    <p className="au-error" id="su-pw-confirm-e">
                      <AlertCircle size={14} strokeWidth={1.5} />
                      <span>{suErrors.confirmPassword}</span>
                    </p>
                  )}
                </div>
                  </>
                )}

                {/* Honeypot */}
                <div className="au-hp" aria-hidden="true">
                  <label>
                    Website
                    <input
                      type="text"
                      name="website"
                      tabIndex={-1}
                      autoComplete="off"
                      value={suHoneypot}
                      onChange={(e) => setSuHoneypot(e.target.value)}
                    />
                  </label>
                </div>

                {/* Human Check Row */}
                <div
                  className="au-verify"
                  data-state={humanState}
                  role="status"
                  aria-live="polite"
                  aria-busy={humanState === 'verifying'}
                >
                  <span className="au-verify__icon" aria-hidden="true">
                    <Shield className="ic-shield" size={16} strokeWidth={1.5} />
                    <Loader2 className="ic-spin" size={16} strokeWidth={1.5} />
                    <CheckCircle2 className="ic-check" size={16} strokeWidth={1.5} />
                    <AlertCircle className="ic-alert" size={16} strokeWidth={1.5} />
                  </span>
                  <span className="au-verify__text">
                    <span className="au-verify__label">{HUMAN_COPY[humanState][0]}</span>
                    <span className="au-verify__meta">{HUMAN_COPY[humanState][1]}</span>
                  </span>
                  {humanState === 'error' && (
                    <span className="au-verify__action">
                      <button
                        type="button"
                        className="ds-btn ds-btn--quiet"
                        onClick={() => {
                          updateHumanState('idle');
                          void startHumanCheck();
                        }}
                      >
                        Try again
                      </button>
                    </span>
                  )}
                  <div className="au-verify__slot" id="au-challenge-slot">
                    <button
                      type="button"
                      className="ds-btn ds-btn--quiet"
                      onClick={() => {
                        updateHumanState('idle');
                        void startHumanCheck();
                      }}
                    >
                      Verify device proof-of-work
                    </button>
                  </div>
                </div>

                <button
                  className="ds-btn ds-btn--primary ds-btn--lg au-submit"
                  type="submit"
                  aria-busy={isSubmitting}
                  aria-disabled={isSubmitting}
                >
                  <Loader2 className="ic-spin" size={14} strokeWidth={1.75} />
                  <span className="au-submit__label">
                    {isSubmitting ? 'Creating account…' : 'Create account'}
                  </span>
                </button>
                <p className="au__fine">
                  By creating an account you agree to the{' '}
                  <a className="au-link" href="#terms" onClick={(e) => e.preventDefault()}>
                    Terms
                  </a>{' '}
                  and{' '}
                  <a className="au-link" href="#privacy" onClick={(e) => e.preventDefault()}>
                    Privacy Policy
                  </a>
                  .
                </p>
              </form>
            </section>
          )}

          {/* ============ VERIFY EMAIL ============ */}
          {localView === 'verify' && (
            <section className="au__view" data-view="verify">
              <header className="au__head">
                <div
                  className="au-mark"
                  aria-hidden="true"
                  style={{ background: 'var(--surface-control)', boxShadow: 'none' }}
                >
                  <Mail size={18} strokeWidth={1.5} style={{ color: 'var(--text-primary)' }} />
                </div>
                <h2 className="au__title" id="au-t-verify">
                  Check your email
                </h2>
                <p className="au__sub">
                  If this address can receive mail, we sent a 6-digit code to{' '}
                  <b>{displayEmail}</b>. Expires in {OTP_EXPIRY_MINUTES} minutes.
                </p>
              </header>

              <form className="au__form" onSubmit={handleVerifySubmit} noValidate>
                {vfAlert && (
                  <div className="au-alert au-alert--ok" role="status">
                    <CheckCircle2 size={16} strokeWidth={1.5} />
                    <span>{vfAlert}</span>
                  </div>
                )}

                <div className="au-field">
                  <label className="au-label" id="vf-code-label" htmlFor="vf-code">
                    Verification code
                  </label>
                  <OtpCodeInput
                    idPrefix="vf-code"
                    labelId="vf-code-label"
                    value={vfCode}
                    disabled={isSubmitting}
                    invalid={Boolean(vfError)}
                    describedBy={vfError ? 'vf-code-e' : undefined}
                    onChange={(clean) => {
                      setVfCode(clean);
                      if (vfError) setVfError(null);
                    }}
                    onComplete={(full) => {
                      void handleVerifySubmit(full);
                    }}
                  />
                  {vfError && (
                    <p className="au-error" id="vf-code-e" role="alert">
                      <AlertCircle size={14} strokeWidth={1.5} />
                      <span>{vfError}</span>
                    </p>
                  )}
                </div>

                <button
                  className="ds-btn ds-btn--primary ds-btn--lg au-submit"
                  type="submit"
                  aria-busy={isSubmitting}
                  disabled={isSubmitting}
                >
                  <Loader2 className="ic-spin" size={14} strokeWidth={1.75} />
                  <span className="au-submit__label">
                    {isSubmitting ? 'Verifying…' : 'Verify email'}
                  </span>
                </button>

                <div className="au-resend">
                  <span>Didn’t get it?</span>
                  <button
                    type="button"
                    className="au-link"
                    disabled={resendCooldown > 0 || isSubmitting}
                    onClick={handleResend}
                  >
                    {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}
                  </button>
                </div>

                <div style={{ display: 'flex', justifyContent: 'center' }}>
                  <button
                    type="button"
                    className="au-link"
                    style={{ fontSize: 'var(--text-sm)' }}
                    disabled={isSubmitting}
                    onClick={() => navigateView('signup')}
                  >
                    Use a different email
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* ============ FORGOT PASSWORD ============ */}
          {localView === 'forgot' && supportsPasswordRecovery && (
            <section className="au__view" data-view="forgot">
              <header className="au__head">
                <h2 className="au__title" id="au-t-forgot">
                  Reset your password
                </h2>
                <p className="au__sub">
                  Enter your email and we’ll send a link to choose a new password.
                </p>
              </header>

              <form className="au__form" onSubmit={handleForgotSubmit} noValidate>
                {fgAlert && (
                  <div className="au-alert" role="alert">
                    <AlertCircle size={16} strokeWidth={1.5} />
                    <span>{fgAlert}</span>
                  </div>
                )}

                <div className="au-field">
                  <label className="au-label" htmlFor="fg-email">
                    Email
                  </label>
                  <input
                    className="ds-input ds-input--lg"
                    id="fg-email"
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="username"
                    placeholder="name@example.com"
                    value={fgEmail}
                    aria-invalid={fgError ? 'true' : undefined}
                    aria-describedby={fgError ? 'fg-email-e' : undefined}
                    data-autofocus
                    onChange={(e) => {
                      const val = e.target.value;
                      setFgEmail(val);
                      if (fgError) setFgError(validateEmail(val) || null);
                    }}
                  />
                  {fgError && (
                    <p className="au-error" id="fg-email-e">
                      <AlertCircle size={14} strokeWidth={1.5} />
                      <span>{fgError}</span>
                    </p>
                  )}
                </div>

                <button
                  className="ds-btn ds-btn--primary ds-btn--lg au-submit"
                  type="submit"
                  aria-busy={isSubmitting}
                  aria-disabled={isSubmitting}
                >
                  <Loader2 className="ic-spin" size={14} strokeWidth={1.75} />
                  <span className="au-submit__label">
                    {isSubmitting ? 'Sending…' : 'Send reset link'}
                  </span>
                </button>

                <div style={{ display: 'flex', justifyContent: 'center' }}>
                  <button
                    type="button"
                    className="au-link"
                    style={{ fontSize: 'var(--text-sm)' }}
                    onClick={() => navigateView('signin')}
                  >
                    Back to sign in
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* ============ FORGOT SENT ============ */}
          {localView === 'forgot-sent' && supportsPasswordRecovery && (
            <section className="au__view" data-view="forgot-sent">
              <header className="au__head">
                <div className="au-done">
                  <Mail size={20} strokeWidth={1.5} />
                </div>
                <h2 className="au__title" id="au-t-fs">
                  Check your email
                </h2>
                <p className="au__sub">
                  If an account exists for <b>{displayEmail}</b>, a reset link is on its way. It
                  expires in 30 minutes.
                </p>
              </header>
              <button
                className="ds-btn ds-btn--lg au-submit"
                type="button"
                data-autofocus
                onClick={() => navigateView('signin')}
              >
                Back to sign in
              </button>
            </section>
          )}

          {/* ============ DONE ============ */}
          {localView === 'done' && (
            <section className="au__view" data-view="done">
              <header className="au__head">
                <div className="au-done">
                  <CheckCircle2 size={20} strokeWidth={1.5} />
                </div>
                <h2 className="au__title" id="au-t-done">
                  {isPasswordless && authState !== 'authenticated' ? 'Email verified' : 'You’re all set'}
                </h2>
                <p className="au__sub">
                  {isPasswordless && authState !== 'authenticated'
                    ? 'Your email is verified. Sign in with a 6-digit code to enable cloud sync on this device.'
                    : 'Your account is ready. Cloud sync is now on for this device.'}
                </p>
              </header>
              {isPasswordless && authState !== 'authenticated' ? (
                <button
                  className="ds-btn ds-btn--primary ds-btn--lg au-submit"
                  type="button"
                  data-autofocus
                  onClick={() => {
                    if (displayEmail && !siEmail) {
                      setSiEmail(displayEmail);
                    }
                    navigateView('signin');
                  }}
                >
                  Sign in with email code
                </button>
              ) : (
                <button
                  className="ds-btn ds-btn--primary ds-btn--lg au-submit"
                  type="button"
                  data-autofocus
                  onClick={closeAccountModal}
                >
                  Start writing
                </button>
              )}
            </section>
          )}

          {/* ============ ACCOUNT DETAILS (Signed-in state) ============ */}
          {localView === 'account_details' && (
            <section className="au__view" data-view="account_details">
              <header className="au__head">
                <AccountAvatar
                  descriptor={avatar}
                  accountId={user?.id ?? null}
                  size={48}
                  shape="circle"
                  decorative
                  style={{ marginBottom: 'var(--space-2)' }}
                />
                <h2 className="au__title" id="au-t-details">
                  {user?.name || 'Akhar Studio Account'}
                </h2>
                <p className="au__sub">
                  {user?.email || 'Not signed in'}
                  {user && (
                    <>
                      {' · '}
                      <span>{user.emailVerification ? 'Verified' : 'Unverified'}</span>
                    </>
                  )}
                </p>
              </header>

              {(error || statusMessage) && (
                <div
                  className={`au-alert ${statusMessage && !error ? 'au-alert--ok' : ''}`}
                  role={error ? 'alert' : 'status'}
                >
                  {error ? <AlertCircle size={16} strokeWidth={1.5} /> : <CheckCircle2 size={16} strokeWidth={1.5} />}
                  <span>{error || statusMessage}</span>
                </div>
              )}

              {!isEncryptionAvailable && (
                <div className="au-alert" role="alert">
                  <AlertTriangle size={16} strokeWidth={1.5} />
                  <span>Secure OS credential storage is unavailable on this device.</span>
                </div>
              )}

              <div className="au__form">
                {authState === 'auth_unverified' && (
                  <button
                    type="button"
                    className="ds-btn ds-btn--primary ds-btn--lg au-submit"
                    onClick={() => navigateView('verify')}
                  >
                    Verify email address
                  </button>
                )}

                {authState === 'offline_unverified' || authState === 'session_invalid' ? (
                  <button
                    type="button"
                    className="ds-btn ds-btn--primary ds-btn--lg au-submit"
                    disabled={isRetrying}
                    onClick={async () => {
                      setIsRetrying(true);
                      try {
                        await retryConnection();
                      } finally {
                        setIsRetrying(false);
                      }
                    }}
                  >
                    <RefreshCw size={14} strokeWidth={1.5} />
                    <span>{isRetrying ? 'Reconnecting…' : 'Retry connection'}</span>
                  </button>
                ) : null}

                {user?.emailVerification && supportsCloudSync && (
                  <div className="au-verify" data-state="verified">
                    <span className="au-verify__icon">
                      <CheckCircle2 className="ic-check" size={16} strokeWidth={1.5} />
                    </span>
                    <span className="au-verify__text">
                      <span className="au-verify__label">Cloud sync</span>
                      <span className="au-verify__meta">
                        {syncStatus.isSyncing
                          ? 'Syncing scripts…'
                          : syncStatus.isEnabled
                          ? 'Enabled for this device'
                          : 'Paused'}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="ds-btn ds-btn--quiet"
                      onClick={() => void toggleSync(!syncStatus.isEnabled)}
                    >
                      {syncStatus.isEnabled ? 'Pause' : 'Enable'}
                    </button>
                  </div>
                )}

                {user?.emailVerification && !supportsCloudSync && (
                  <div className="au-verify" data-state="idle">
                    <span className="au-verify__icon">
                      <Shield className="ic-shield" size={16} strokeWidth={1.5} />
                    </span>
                    <span className="au-verify__text">
                      <span className="au-verify__label">Cloud sync</span>
                      <span className="au-verify__meta">
                        Not yet available for this account provider
                      </span>
                    </span>
                  </div>
                )}

                {supportsCloudSync && conflicts.length > 0 && (
                  <button
                    type="button"
                    className="ds-btn ds-btn--lg au-submit"
                    onClick={() => {
                      closeAccountModal();
                      openConflictModal();
                    }}
                  >
                    Resolve {conflicts.length} sync conflict{conflicts.length > 1 ? 's' : ''}
                  </button>
                )}

                {supportsCloudSync && syncStatus.isEnabled && user?.emailVerification && (
                  <div className="au-btn-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
                    <button
                      type="button"
                      className="ds-btn ds-btn--lg"
                      onClick={() => void triggerSyncNow()}
                    >
                      Sync now
                    </button>
                    <button
                      type="button"
                      className="ds-btn ds-btn--lg"
                      onClick={() => {
                        closeAccountModal();
                        openInitialSyncModal();
                      }}
                    >
                      Sync setup
                    </button>
                  </div>
                )}

                <div className="au-verify" data-state={isEncryptionAvailable ? 'verified' : 'error'}>
                  <span className="au-verify__icon">
                    <Shield className="ic-shield" size={16} strokeWidth={1.5} />
                    <CheckCircle2 className="ic-check" size={16} strokeWidth={1.5} />
                    <AlertCircle className="ic-alert" size={16} strokeWidth={1.5} />
                  </span>
                  <span className="au-verify__text">
                    <span className="au-verify__label">Session</span>
                    <span className="au-verify__meta">
                      {isPasswordless ? 'Passwordless email code' : 'Password session'} ·{' '}
                      {isEncryptionAvailable ? 'Encrypted on this device' : 'OS encryption unavailable'}
                    </span>
                  </span>
                </div>

                {isPasswordless && authState === 'authenticated' ? (
                  <div className="au-btn-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
                    <button
                      type="button"
                      className="ds-btn ds-btn--lg"
                      disabled={isLoggingOut || isLoggingOutAll}
                      onClick={async () => {
                        setIsLoggingOut(true);
                        try {
                          await logout();
                          closeAccountModal();
                        } finally {
                          setIsLoggingOut(false);
                        }
                      }}
                    >
                      <LogOut size={14} strokeWidth={1.5} />
                      <span>{isLoggingOut ? 'Signing out…' : 'Sign out'}</span>
                    </button>
                    <button
                      type="button"
                      className="ds-btn ds-btn--lg"
                      disabled={isLoggingOut || isLoggingOutAll}
                      onClick={async () => {
                        setIsLoggingOutAll(true);
                        try {
                          await logoutAll();
                          closeAccountModal();
                        } finally {
                          setIsLoggingOutAll(false);
                        }
                      }}
                    >
                      <LogOut size={14} strokeWidth={1.5} />
                      <span>{isLoggingOutAll ? 'Signing out…' : 'Sign out all devices'}</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="ds-btn ds-btn--lg au-submit"
                    disabled={isLoggingOut}
                    onClick={async () => {
                      setIsLoggingOut(true);
                      try {
                        await logout();
                        closeAccountModal();
                      } finally {
                        setIsLoggingOut(false);
                      }
                    }}
                  >
                    <LogOut size={14} strokeWidth={1.5} />
                    <span>{isLoggingOut ? 'Signing out…' : 'Sign out'}</span>
                  </button>
                )}
              </div>
            </section>
          )}
        </div>

        {(localView === 'signin' || localView === 'signup') && (
          <footer className="au__foot">
            {localView === 'signin' ? (
              <span>
                New to Akhar Studio?{' '}
                <button
                  type="button"
                  className="au-link"
                  onClick={() => navigateView('signup')}
                >
                  Create an account
                </button>
              </span>
            ) : (
              <span>
                Already have an account?{' '}
                <button
                  type="button"
                  className="au-link"
                  onClick={() => navigateView('signin')}
                >
                  Sign in
                </button>
              </span>
            )}
          </footer>
        )}
      </div>
    </div>
  );
};
