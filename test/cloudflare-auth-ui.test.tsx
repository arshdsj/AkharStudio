/**
 * @vitest-environment jsdom
 * cloudflare-auth-ui.test.tsx - Phase 3C.4 Cloudflare Passwordless Authentication UI Tests
 */

import '@testing-library/jest-dom/vitest';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import {
  CloudAuthProvider,
  useCloudAuth,
  formatUserFriendlyAuthError,
} from '../src/renderer/context/CloudAuthContext';
import { AccountModal } from '../src/renderer/components/AccountModal';
import { OtpCodeInput } from '../src/renderer/components/OtpCodeInput';
import { AccountSection } from '../src/renderer/settings/AccountSection';
import { CloudSyncIndicator } from '../src/renderer/components/CloudSyncIndicator';
import { CloudSyncProvider, useCloudSync } from '../src/renderer/context/CloudSyncContext';
import type { CloudAuthCapabilities } from '../src/main/cloud/ICloudAuthProvider';

const CLOUDFLARE_CAPS: CloudAuthCapabilities = {
  providerId: 'cloudflare',
  authMode: 'passwordless_otp',
  supportsPasswordRecovery: false,
  supportsHumanChallenge: true,
  supportsCloudSync: false,
};

const APPWRITE_CAPS: CloudAuthCapabilities = {
  providerId: 'appwrite',
  authMode: 'password',
  supportsPasswordRecovery: true,
  supportsHumanChallenge: true,
  supportsCloudSync: true,
};

const ModalOpener: React.FC<{ view?: 'sign_in' | 'register' | 'verify_otp' | 'account_details' }> = ({
  view = 'sign_in',
}) => {
  const { openAccountModal, authState, user, capabilities, error } = useCloudAuth();
  return (
    <div>
      <span data-testid="ctx-state">{authState}</span>
      <span data-testid="ctx-provider">{capabilities.providerId}</span>
      <span data-testid="ctx-email">{user?.email || 'none'}</span>
      <span data-testid="ctx-error">{error || 'none'}</span>
      <button data-testid="open-modal" onClick={() => openAccountModal(view)}>
        Open
      </button>
    </div>
  );
};

async function solveLocalChallengeMock() {
  // Use crypto.subtle if available in jsdom, else fallback
  const salt = 'test-salt-';
  const secret = 3;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}${secret}`));
  const challenge = Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return {
    challengeId: 'chal-1',
    algorithm: 'SHA-256' as const,
    challenge,
    salt,
    maxnumber: 10,
    signature: 'sig-1',
    expiresAt: Date.now() + 300_000,
  };
}

describe('Phase 3C.4: Cloudflare Passwordless Authentication UI', () => {
  let mockElectronAPI: any;

  beforeEach(() => {
    mockElectronAPI = {
      cloudGetCapabilities: vi.fn().mockResolvedValue(CLOUDFLARE_CAPS),
      cloudRestoreSession: vi.fn().mockResolvedValue({ success: true, user: null, state: 'signed_out' }),
      cloudGetSessionStatus: vi.fn().mockResolvedValue({
        isAuthenticated: false,
        user: null,
        isEncryptionAvailable: true,
        state: 'signed_out',
      }),
      cloudHumanChallenge: vi.fn().mockImplementation(solveLocalChallengeMock),
      cloudRegister: vi.fn().mockResolvedValue({ success: true, user: null, state: 'signed_out' }),
      cloudCreateEmailVerificationOTP: vi.fn().mockResolvedValue({ success: true }),
      cloudVerifyEmailOTP: vi.fn().mockResolvedValue({ success: true, user: null, state: 'signed_out' }),
      cloudStartPasswordlessLogin: vi.fn().mockResolvedValue({ success: true }),
      cloudVerifyPasswordlessLogin: vi.fn().mockResolvedValue({
        success: true,
        user: {
          id: 'usr-cf-1',
          email: 'writer@akhar.app',
          name: 'Waris Shah',
          emailVerification: true,
        },
        state: 'authenticated',
      }),
      cloudLogout: vi.fn().mockResolvedValue({ success: true }),
      cloudLogoutAll: vi.fn().mockResolvedValue({ success: true, revokedCount: 2 }),
      cloudForgotPassword: vi.fn().mockResolvedValue({ success: true }),
      syncGetStatus: vi.fn().mockResolvedValue({
        isEnabled: false,
        isSyncing: false,
        isOffline: false,
        pendingCount: 0,
        lastSyncedAt: null,
      }),
      syncToggle: vi.fn().mockResolvedValue({
        isEnabled: true,
        isSyncing: false,
        isOffline: false,
        pendingCount: 0,
        lastSyncedAt: null,
      }),
      syncTriggerNow: vi.fn().mockResolvedValue({ processed: 0, errors: [] }),
      syncGetInitialComparison: vi.fn().mockResolvedValue({ items: [], cloudCount: 0, localCount: 0 }),
      syncPerformInitialSync: vi.fn().mockResolvedValue({ uploaded: 0, downloaded: 0, errors: [] }),
      syncResolveConflict: vi.fn().mockResolvedValue({ success: true }),
      syncGetConflicts: vi.fn().mockResolvedValue([]),
      onSyncStatusChanged: vi.fn().mockReturnValue(() => {}),
      onSyncConflictDetected: vi.fn().mockReturnValue(() => {}),
    };
    (window as any).electronAPI = mockElectronAPI;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  describe('OtpCodeInput component', () => {
    it('supports 6 separate digit inputs, numeric filtering, paste, backspace, and keyboard navigation', () => {
      const onChange = vi.fn();
      const onComplete = vi.fn();
      const Wrapper: React.FC = () => {
        const [val, setVal] = React.useState('');
        return (
          <OtpCodeInput
            idPrefix="test-otp"
            value={val}
            onChange={(next) => {
              setVal(next);
              onChange(next);
            }}
            onComplete={onComplete}
          />
        );
      };

      render(<Wrapper />);
      const digits = Array.from({ length: 6 }, (_, i) =>
        screen.getByLabelText(`Digit ${i + 1} of 6`) as HTMLInputElement
      );
      expect(digits).toHaveLength(6);

      // Numeric-only check
      fireEvent.change(digits[0], { target: { value: 'a' } });
      expect(digits[0].value).toBe('');

      // Arrow navigation
      digits[0].focus();
      fireEvent.keyDown(digits[0], { key: 'ArrowRight' });
      expect(document.activeElement).toBe(digits[1]);
      fireEvent.keyDown(digits[1], { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(digits[0]);

      // Paste full 6-digit code with non-digits stripped
      fireEvent.paste(digits[0], {
        clipboardData: { getData: () => '12a3-456' },
      });
      expect(onChange).toHaveBeenLastCalledWith('123456');
      expect(onComplete).toHaveBeenCalledWith('123456');

      // Backspace clears current digit then moves left
      fireEvent.keyDown(digits[5], { key: 'Backspace' });
      expect(onChange).toHaveBeenLastCalledWith('12345');
    });
  });

  describe('Capability-driven provider switching', () => {
    it('shows password & forgot-password for Appwrite, and hides password/recovery for Cloudflare', async () => {
      mockElectronAPI.cloudGetCapabilities.mockResolvedValueOnce(APPWRITE_CAPS);
      const { unmount } = render(
        <CloudAuthProvider autoRestore={false}>
          <ModalOpener view="sign_in" />
          <AccountModal />
        </CloudAuthProvider>
      );

      await waitFor(() => expect(screen.getByTestId('ctx-provider')).toHaveTextContent('appwrite'));
      fireEvent.click(screen.getByTestId('open-modal'));
      expect(screen.getByLabelText('Password')).toBeInTheDocument();
      expect(screen.getByText('Forgot password?')).toBeInTheDocument();

      unmount();

      mockElectronAPI.cloudGetCapabilities.mockResolvedValueOnce(CLOUDFLARE_CAPS);
      render(
        <CloudAuthProvider autoRestore={false}>
          <ModalOpener view="sign_in" />
          <AccountModal />
        </CloudAuthProvider>
      );

      await waitFor(() => expect(screen.getByTestId('ctx-provider')).toHaveTextContent('cloudflare'));
      fireEvent.click(screen.getByTestId('open-modal'));
      expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
      expect(screen.queryByText('Forgot password?')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Send sign-in code/i })).toBeInTheDocument();
    });
  });

  describe('Cloudflare registration & email verification OTP flow', () => {
    it('registers without password, solves human challenge, shows neutral copy, verifies 6-digit OTP, and transitions to sign-in', async () => {
      render(
        <CloudAuthProvider initialAuthState="signed_out" initialCapabilities={CLOUDFLARE_CAPS} autoRestore={false}>
          <ModalOpener view="register" />
          <AccountModal />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('open-modal'));
      expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Confirm password')).not.toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(/^Email/i), { target: { value: 'new@akhar.app' } });
      fireEvent.click(screen.getByRole('button', { name: /Create account/i }));

      await waitFor(() => expect(mockElectronAPI.cloudRegister).toHaveBeenCalledTimes(1));
      expect(mockElectronAPI.cloudRegister.mock.calls[0][0]).toMatchObject({
        email: 'new@akhar.app',
      });
      expect(mockElectronAPI.cloudRegister.mock.calls[0][0].password).toBeUndefined();

      // Neutral anti-enumeration copy + 10-minute expiry
      await waitFor(() => expect(screen.getByText(/Check your email/i)).toBeInTheDocument());
      expect(screen.getByText(/If this address can receive mail/i)).toBeInTheDocument();
      expect(screen.getByText(/Expires in 10 minutes/i)).toBeInTheDocument();

      // Paste 6-digit OTP -> auto-submits once
      const digit1 = screen.getByLabelText('Digit 1 of 6');
      fireEvent.paste(digit1, { clipboardData: { getData: () => '654321' } });

      await waitFor(() =>
        expect(mockElectronAPI.cloudVerifyEmailOTP).toHaveBeenCalledWith({
          userId: undefined,
          email: 'new@akhar.app',
          otp: '654321',
        })
      );

      // Verified screen offers Sign in with email code (no session issued yet)
      await waitFor(() => expect(screen.getByText('Email verified')).toBeInTheDocument());
      expect(screen.getByTestId('ctx-state')).toHaveTextContent('signed_out');
      fireEvent.click(screen.getByRole('button', { name: /Sign in with email code/i }));
      expect(screen.getByRole('button', { name: /Send sign-in code/i })).toBeInTheDocument();
      expect((screen.getByLabelText(/^Email/i) as HTMLInputElement).value).toBe('new@akhar.app');
    });

    it('handles human challenge failure and allows retry', async () => {
      mockElectronAPI.cloudHumanChallenge.mockRejectedValueOnce(new Error('Challenge service down'));

      render(
        <CloudAuthProvider initialAuthState="signed_out" initialCapabilities={CLOUDFLARE_CAPS} autoRestore={false}>
          <ModalOpener view="register" />
          <AccountModal />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('open-modal'));
      fireEvent.change(screen.getByLabelText(/^Email/i), { target: { value: 'retry@akhar.app' } });
      fireEvent.click(screen.getByRole('button', { name: /Create account/i }));

      await waitFor(() => expect(screen.getByText(/We couldn’t verify this device/i)).toBeInTheDocument());
      expect(mockElectronAPI.cloudRegister).not.toHaveBeenCalled();

      // Retry succeeds
      fireEvent.click(screen.getByRole('button', { name: /Try again/i }));
      await waitFor(() => expect(screen.getByText(/You’re verified/i)).toBeInTheDocument());
    });
  });

  describe('Cloudflare passwordless login, resend cooldown, errors, and duplicate prevention', () => {
    it('completes 2-step passwordless login and enforces resend cooldown', async () => {
      render(
        <CloudAuthProvider initialCapabilities={CLOUDFLARE_CAPS} autoRestore={false}>
          <ModalOpener view="sign_in" />
          <AccountModal />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('open-modal'));
      fireEvent.change(screen.getByLabelText(/^Email/i), { target: { value: 'writer@akhar.app' } });
      fireEvent.click(screen.getByRole('button', { name: /Send sign-in code/i }));

      await waitFor(() =>
        expect(mockElectronAPI.cloudStartPasswordlessLogin).toHaveBeenCalledWith({
          email: 'writer@akhar.app',
        })
      );

      // Step 2 shows 6-digit OTP entry and 60s resend cooldown
      await waitFor(() => expect(screen.getByText('Enter sign-in code')).toBeInTheDocument());
      const resendBtn = screen.getByRole('button', { name: /Resend in \d+s/i });
      expect(resendBtn).toBeDisabled();

      // Paste 6-digit sign-in OTP
      const digit1 = screen.getByLabelText('Digit 1 of 6');
      fireEvent.paste(digit1, { clipboardData: { getData: () => '112233' } });

      await waitFor(() =>
        expect(mockElectronAPI.cloudVerifyPasswordlessLogin).toHaveBeenCalledWith({
          email: 'writer@akhar.app',
          otp: '112233',
        })
      );
      await waitFor(() => expect(screen.getByTestId('ctx-state')).toHaveTextContent('authenticated'));
      expect(screen.getByTestId('ctx-email')).toHaveTextContent('writer@akhar.app');
    });

    it('shows invalid/expired OTP feedback and preserves email on network errors', async () => {
      mockElectronAPI.cloudStartPasswordlessLogin.mockRejectedValueOnce(new Error('Network error'));
      mockElectronAPI.cloudStartPasswordlessLogin.mockResolvedValueOnce({ success: true });
      mockElectronAPI.cloudVerifyPasswordlessLogin
        .mockResolvedValueOnce({ success: false, error: 'Verification code has expired.', state: 'signed_out' })
        .mockResolvedValueOnce({ success: false, error: 'Invalid code.', state: 'signed_out' });

      render(
        <CloudAuthProvider initialCapabilities={CLOUDFLARE_CAPS} autoRestore={false}>
          <ModalOpener view="sign_in" />
          <AccountModal />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('open-modal'));
      const emailInput = screen.getByLabelText(/^Email/i) as HTMLInputElement;
      fireEvent.change(emailInput, { target: { value: 'keepme@akhar.app' } });
      fireEvent.click(screen.getByRole('button', { name: /Send sign-in code/i }));

      // Network failure preserves email
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/unreachable/i));
      expect(emailInput.value).toBe('keepme@akhar.app');

      // Retry succeeds -> Step 2
      fireEvent.click(screen.getByRole('button', { name: /Send sign-in code/i }));
      await waitFor(() => expect(screen.getByText('Enter sign-in code')).toBeInTheDocument());

      // Expired OTP
      fireEvent.paste(screen.getByLabelText('Digit 1 of 6'), {
        clipboardData: { getData: () => '999999' },
      });
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/expired/i));

      // Invalid OTP
      fireEvent.paste(screen.getByLabelText('Digit 1 of 6'), {
        clipboardData: { getData: () => '888888' },
      });
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/isn’t right/i));
    });

    it('prevents duplicate submissions while login request is in flight', async () => {
      let resolveStart!: (val: any) => void;
      mockElectronAPI.cloudStartPasswordlessLogin.mockReturnValueOnce(
        new Promise((r) => {
          resolveStart = r;
        })
      );

      render(
        <CloudAuthProvider initialCapabilities={CLOUDFLARE_CAPS} autoRestore={false}>
          <ModalOpener view="sign_in" />
          <AccountModal />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('open-modal'));
      fireEvent.change(screen.getByLabelText(/^Email/i), { target: { value: 'dup@akhar.app' } });
      const submitBtn = screen.getByRole('button', { name: /Send sign-in code/i });
      fireEvent.click(submitBtn);
      fireEvent.click(submitBtn);

      expect(mockElectronAPI.cloudStartPasswordlessLogin).toHaveBeenCalledTimes(1);
      await act(async () => {
        resolveStart({ success: true });
      });
    });
  });

  describe('Account view, logout, logout-all, unverified restrictions, offline & token redaction', () => {
    it('renders account details, verification status, session info, and executes logout-all', async () => {
      render(
        <CloudAuthProvider
          initialCapabilities={CLOUDFLARE_CAPS}
          initialAuthState="authenticated"
          initialUser={{
            id: 'usr-cf-1',
            email: 'writer@akhar.app',
            name: 'Waris Shah',
            emailVerification: true,
          }}
          autoRestore={false}
        >
          <ModalOpener view="account_details" />
          <AccountModal />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('open-modal'));
      expect(screen.getByText('Waris Shah')).toBeInTheDocument();
      expect(screen.getAllByText(/writer@akhar\.app/).length).toBeGreaterThanOrEqual(2);
      expect(screen.getByText('Verified')).toBeInTheDocument();
      expect(screen.getByText(/Passwordless email code/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Sign out all devices/i }));
      await waitFor(() => expect(mockElectronAPI.cloudLogoutAll).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByTestId('ctx-state')).toHaveTextContent('signed_out'));
    });

    it('restricts cloud sync controls for unverified users and supports offline reconnection', async () => {
      const { unmount } = render(
        <CloudAuthProvider
          initialCapabilities={CLOUDFLARE_CAPS}
          initialAuthState="auth_unverified"
          initialUser={{
            id: 'usr-unv',
            email: 'unverified@akhar.app',
            name: 'Test Writer',
            emailVerification: false,
          }}
          autoRestore={false}
        >
          <ModalOpener view="account_details" />
          <AccountModal />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('open-modal'));
      expect(screen.getByText('Unverified')).toBeInTheDocument();
      expect(screen.queryByText('Cloud sync')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Verify email address/i })).toBeInTheDocument();

      unmount();

      mockElectronAPI.cloudRestoreSession.mockResolvedValueOnce({
        success: false,
        isOffline: true,
        user: null,
        state: 'offline_unverified',
      });

      render(
        <CloudAuthProvider initialCapabilities={CLOUDFLARE_CAPS} autoRestore={true}>
          <ModalOpener view="account_details" />
          <AccountModal />
        </CloudAuthProvider>
      );

      await waitFor(() => expect(screen.getByTestId('ctx-state')).toHaveTextContent('offline_unverified'));
      fireEvent.click(screen.getByTestId('open-modal'));
      expect(screen.getByRole('button', { name: /Retry connection/i })).toBeInTheDocument();
    });

    it('redacts Cloudflare bearer tokens from renderer-facing error messages', () => {
      const sanitized = formatUserFriendlyAuthError(
        new Error('Auth failed with Bearer akhar_secret_token_12345 in /Users/test/.cloudflare_session.enc')
      );
      expect(sanitized).not.toContain('akhar_secret_token_12345');
      expect(sanitized).toContain('[REDACTED_TOKEN]');
      expect(sanitized).toContain('[REDACTED_PATH]');
    });
  });

  describe('Phase 3C.4.1: Cloud Sync provider gating', () => {
    const SyncActionProbe: React.FC = () => {
      const { toggleSync, triggerSyncNow, getInitialComparison, performInitialSync } = useCloudSync();
      return (
        <div>
          <button data-testid="probe-toggle" onClick={() => void toggleSync(true)}>
            Probe Toggle
          </button>
          <button data-testid="probe-trigger" onClick={() => void triggerSyncNow()}>
            Probe Trigger
          </button>
          <button data-testid="probe-compare" onClick={() => void getInitialComparison()}>
            Probe Compare
          </button>
          <button data-testid="probe-initial" onClick={() => void performInitialSync({})}>
            Probe Initial
          </button>
        </div>
      );
    };

    it('retains Cloud Sync controls for verified Appwrite users', () => {
      render(
        <CloudAuthProvider
          initialCapabilities={APPWRITE_CAPS}
          initialAuthState="authenticated"
          initialUser={{
            id: 'usr-aw-1',
            email: 'appwrite@akhar.app',
            name: 'Appwrite User',
            emailVerification: true,
          }}
          autoRestore={false}
        >
          <CloudSyncProvider>
            <CloudSyncIndicator />
            <AccountSection />
            <ModalOpener view="account_details" />
            <AccountModal />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      expect(screen.getByRole('button', { name: /Sync now/i })).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('open-modal'));
      expect(screen.getByRole('button', { name: /^Enable$/i })).toBeInTheDocument();
    });

    it('hides unsupported Cloud Sync controls and blocks sync IPC for verified Cloudflare users', async () => {
      render(
        <CloudAuthProvider
          initialCapabilities={CLOUDFLARE_CAPS}
          initialAuthState="authenticated"
          initialUser={{
            id: 'usr-cf-1',
            email: 'cf@akhar.app',
            name: 'Cloudflare User',
            emailVerification: true,
          }}
          autoRestore={false}
        >
          <CloudSyncProvider>
            <CloudSyncIndicator />
            <AccountSection />
            <SyncActionProbe />
            <ModalOpener view="account_details" />
            <AccountModal />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      // CloudSyncIndicator and AccountSection Sync now must not render
      expect(screen.queryByRole('button', { name: /Sync now/i })).not.toBeInTheDocument();
      expect(screen.getByText(/Cloud sync is not yet available for this account provider/i)).toBeInTheDocument();

      // AccountModal must not expose Enable/Pause/Sync now/Sync setup
      fireEvent.click(screen.getByTestId('open-modal'));
      expect(screen.queryByRole('button', { name: /^Enable$/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Pause$/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Sync setup/i })).not.toBeInTheDocument();
      expect(screen.getAllByText(/Not yet available for this account provider/i).length).toBeGreaterThanOrEqual(2);

      // Sync IPC actions must not be invoked
      fireEvent.click(screen.getByTestId('probe-toggle'));
      fireEvent.click(screen.getByTestId('probe-trigger'));
      fireEvent.click(screen.getByTestId('probe-compare'));
      fireEvent.click(screen.getByTestId('probe-initial'));

      expect(mockElectronAPI.syncGetStatus).not.toHaveBeenCalled();
      expect(mockElectronAPI.syncToggle).not.toHaveBeenCalled();
      expect(mockElectronAPI.syncTriggerNow).not.toHaveBeenCalled();
      expect(mockElectronAPI.syncGetInitialComparison).not.toHaveBeenCalled();
      expect(mockElectronAPI.syncPerformInitialSync).not.toHaveBeenCalled();
    });
  });
});
