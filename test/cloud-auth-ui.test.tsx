/**
 * @vitest-environment jsdom
 * cloud-auth-ui.test.tsx - Comprehensive Unit & Component Tests for Phase 3A Authentication UI
 * Tests registration, sign-in, email verification OTP, session restoration,
 * account management, logout, and local-first non-blocking regression guarantees.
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
import { AccountEntryButton } from '../src/renderer/components/AccountEntryButton';
import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import { App } from '../src/renderer/App';
import { ScriptDraft } from '../src/types/screenplay';

// Test consumer harness for testing hooks directly
const AuthTestConsumer: React.FC = () => {
  const {
    authState,
    user,
    error,
    statusMessage,
    resendCooldown,
    accountModalView,
    login,
    register,
    verifyOTP,
    resendVerificationOTP,
    logout,
    retryConnection,
    openAccountModal,
  } = useCloudAuth();

  return (
    <div>
      <span data-testid="auth-state">{authState}</span>
      <span data-testid="user-email">{user?.email || 'none'}</span>
      <span data-testid="user-verified">{user?.emailVerification ? 'yes' : 'no'}</span>
      <span data-testid="auth-error">{error || 'none'}</span>
      <span data-testid="auth-status">{statusMessage || 'none'}</span>
      <span data-testid="resend-cooldown">{resendCooldown}</span>
      <span data-testid="modal-view">{accountModalView}</span>
      <button data-testid="btn-login" onClick={() => login({ email: 'test@example.com', password: 'Password123!' })}>
        Login
      </button>
      <button
        data-testid="btn-register"
        onClick={() =>
          register({
            name: 'Waris Shah',
            email: 'waris@example.com',
            password: 'Password123!',
            confirmPassword: 'Password123!',
          })
        }
      >
        Register
      </button>
      <button data-testid="btn-verify" onClick={() => verifyOTP('123456')}>
        Verify OTP
      </button>
      <button data-testid="btn-resend" onClick={() => resendVerificationOTP()}>
        Resend OTP
      </button>
      <button data-testid="btn-logout" onClick={() => logout()}>
        Logout
      </button>
      <button data-testid="btn-retry" onClick={() => retryConnection()}>
        Retry
      </button>
      <button data-testid="btn-open-modal" onClick={() => openAccountModal()}>
        Open Modal
      </button>
    </div>
  );
};

describe('Phase 3A: User-Facing Authentication UI & State Machine', () => {
  let mockElectronAPI: any;

  beforeEach(() => {
    mockElectronAPI = {
      setWindowTitle: vi.fn(),
      getRecentProjects: vi.fn().mockResolvedValue([]),
      checkRecovery: vi.fn().mockResolvedValue(null),
      checkInterruptedSession: vi.fn().mockResolvedValue(null),
      clearSessionCheckpoint: vi.fn().mockResolvedValue(true),
      saveSessionCheckpoint: vi.fn().mockResolvedValue(true),
      onMenuAction: vi.fn().mockReturnValue(() => {}),
      onRequestClose: vi.fn().mockReturnValue(() => {}),
      onFileOpened: vi.fn().mockReturnValue(() => {}),
      getCustomDictionaryEntries: vi.fn().mockResolvedValue([]),
      cloudPing: vi.fn().mockResolvedValue({ success: true, message: 'Pong!', durationMs: 12 }),
      cloudRegister: vi.fn(),
      cloudLogin: vi.fn(),
      cloudLogout: vi.fn().mockResolvedValue({ success: true }),
      cloudRestoreSession: vi.fn().mockResolvedValue({ success: true, user: null, state: 'signed_out' }),
      cloudGetSessionStatus: vi.fn().mockResolvedValue({
        isAuthenticated: false,
        user: null,
        isEncryptionAvailable: true,
        state: 'signed_out',
      }),
      cloudGetAccount: vi.fn().mockResolvedValue(null),
      cloudCreateEmailVerificationOTP: vi.fn().mockResolvedValue({ success: true, message: 'OTP sent' }),
      cloudVerifyEmailOTP: vi.fn(),
    };

    (window as any).electronAPI = mockElectronAPI;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe('Error Message Sanitization & User-Friendly Normalization', () => {
    it('normalizes network and offline errors cleanly', () => {
      const err = formatUserFriendlyAuthError('TypeError: fetch failed (ENOTFOUND sgp.cloud.appwrite.io)');
      expect(err).toContain('Cloud service is currently unreachable');
      expect(err).not.toContain('ENOTFOUND');
    });

    it('normalizes duplicate email errors', () => {
      const err = formatUserFriendlyAuthError('A user with the same email already exists in your project (user_already_exists)');
      expect(err).toContain('account with this email address already exists');
    });

    it('normalizes invalid credential errors without technical jargon', () => {
      const err = formatUserFriendlyAuthError('Invalid credentials. Please check the email and password.');
      expect(err).toContain('Incorrect email or password');
    });

    it('normalizes password length errors', () => {
      const err = formatUserFriendlyAuthError('Password must be at least 8 characters long');
      expect(err).toContain('at least 8 characters long');
    });

    it('normalizes expired or invalid OTP errors', () => {
      const err = formatUserFriendlyAuthError('Invalid token or verification code has expired');
      expect(err).toContain('verification code entered is invalid or has expired');
    });

    it('redacts any sensitive tokens, session cookies or filesystem paths in fallback messages', () => {
      const raw = 'Failed to load /Users/alice/.config/app/session.enc: a_session_6b07=secret_cookie_data';
      const sanitized = formatUserFriendlyAuthError(raw);
      expect(sanitized).not.toContain('secret_cookie_data');
      expect(sanitized).toContain('[REDACTED_SESSION]');
    });
  });

  describe('1. Registration Workflow', () => {
    it('validates client-side input requirements before transmission', async () => {
      let authCtx: any;
      const TestComp = () => {
        authCtx = useCloudAuth();
        return null;
      };

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <TestComp />
        </CloudAuthProvider>
      );

      // Empty email
      const res1 = await act(async () => authCtx.register({ email: '', password: 'Password123!' }));
      expect(res1.success).toBe(false);
      expect(res1.error).toContain('Email address is required');

      // Invalid email
      const res2 = await act(async () => authCtx.register({ email: 'not-an-email', password: 'Password123!' }));
      expect(res2.success).toBe(false);
      expect(res2.error).toContain('valid email address');

      // Short password
      const res3 = await act(async () => authCtx.register({ email: 'valid@example.com', password: 'short' }));
      expect(res3.success).toBe(false);
      expect(res3.error).toContain('at least 8 characters');

      // Passwords mismatch
      const res4 = await act(async () =>
        authCtx.register({
          email: 'valid@example.com',
          password: 'Password123!',
          confirmPassword: 'MismatchPassword!',
        })
      );
      expect(res4.success).toBe(false);
      expect(res4.error).toContain('Passwords do not match');

      // IPC must never be invoked for validation failures
      expect(mockElectronAPI.cloudRegister).not.toHaveBeenCalled();
    });

    it('handles successful registration, triggers OTP dispatch and moves to verify_otp view', async () => {
      mockElectronAPI.cloudRegister.mockResolvedValueOnce({
        success: true,
        user: { id: 'user_new_1', email: 'waris@example.com', name: 'Waris Shah', emailVerification: false },
      });

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <AuthTestConsumer />
          <AccountModal />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('btn-register'));

      await waitFor(() => {
        expect(mockElectronAPI.cloudRegister).toHaveBeenCalledWith({
          name: 'Waris Shah',
          email: 'waris@example.com',
          password: 'Password123!',
        });
        expect(screen.getByTestId('modal-view').textContent).toBe('verify_otp');
        expect(screen.getByTestId('auth-state').textContent).toBe('auth_unverified');
        expect(screen.getByTestId('auth-status').textContent).toContain('verification code has been dispatched');
      });
    });

    it('handles duplicate account error gracefully without crashing', async () => {
      mockElectronAPI.cloudRegister.mockResolvedValueOnce({
        success: false,
        error: 'A user with the same email already exists (user_already_exists)',
      });

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('btn-register'));

      await waitFor(() => {
        expect(screen.getByTestId('auth-error').textContent).toContain('account with this email address already exists');
      });
    });
  });

  describe('2. Sign-In Workflow', () => {
    it('successfully signs in verified user and transitions to authenticated state', async () => {
      mockElectronAPI.cloudLogin.mockResolvedValueOnce({
        success: true,
        user: { id: 'user_v1', email: 'test@example.com', name: 'Test User', emailVerification: true },
      });

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('btn-login'));

      await waitFor(() => {
        expect(mockElectronAPI.cloudLogin).toHaveBeenCalledWith({
          email: 'test@example.com',
          password: 'Password123!',
        });
        expect(screen.getByTestId('auth-state').textContent).toBe('authenticated');
        expect(screen.getByTestId('user-email').textContent).toBe('test@example.com');
        expect(screen.getByTestId('user-verified').textContent).toBe('yes');
        expect(screen.getByTestId('modal-view').textContent).toBe('account_details');
      });
    });

    it('directs unverified account to email OTP verification upon login', async () => {
      mockElectronAPI.cloudLogin.mockResolvedValueOnce({
        success: true,
        user: { id: 'user_unverified', email: 'test@example.com', name: 'Unverified User', emailVerification: false },
      });

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('btn-login'));

      await waitFor(() => {
        expect(screen.getByTestId('auth-state').textContent).toBe('auth_unverified');
        expect(screen.getByTestId('modal-view').textContent).toBe('verify_otp');
        expect(mockElectronAPI.cloudCreateEmailVerificationOTP).toHaveBeenCalled();
      });
    });

    it('displays clear error on incorrect credentials without leaking details', async () => {
      mockElectronAPI.cloudLogin.mockResolvedValueOnce({
        success: false,
        error: 'Invalid credentials. Please check the email and password.',
      });

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('btn-login'));

      await waitFor(() => {
        expect(screen.getByTestId('auth-error').textContent).toContain('Incorrect email or password');
      });
    });

    it('handles network failure during sign-in without breaking local state', async () => {
      mockElectronAPI.cloudLogin.mockRejectedValueOnce(new Error('TypeError: fetch failed (ENOTFOUND)'));

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('btn-login'));

      await waitFor(() => {
        expect(screen.getByTestId('auth-error').textContent).toContain('Cloud service is currently unreachable');
        expect(screen.getByTestId('auth-state').textContent).toBe('signed_out');
      });
    });
  });

  describe('3. Email Verification OTP Workflow', () => {
    it('verifies valid 6-digit OTP and transitions to authenticated state', async () => {
      mockElectronAPI.cloudVerifyEmailOTP.mockResolvedValueOnce({
        success: true,
        user: { id: 'user_verified_now', email: 'verified@example.com', name: 'Verified User', emailVerification: true },
      });

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="auth_unverified">
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('btn-verify'));

      await waitFor(() => {
        expect(mockElectronAPI.cloudVerifyEmailOTP).toHaveBeenCalledWith({
          userId: undefined,
          otp: '123456',
        });
        expect(screen.getByTestId('auth-state').textContent).toBe('authenticated');
        expect(screen.getByTestId('user-verified').textContent).toBe('yes');
        expect(screen.getByTestId('auth-status').textContent).toContain('Email verified successfully');
      });
    });

    it('displays error on invalid or expired OTP while preserving session', async () => {
      mockElectronAPI.cloudVerifyEmailOTP.mockResolvedValueOnce({
        success: false,
        error: 'The verification code entered is invalid or has expired.',
      });

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="auth_unverified">
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('btn-verify'));

      await waitFor(() => {
        expect(screen.getByTestId('auth-error').textContent).toContain('verification code entered is invalid or has expired');
        expect(screen.getByTestId('auth-state').textContent).toBe('auth_unverified');
      });
    });

    it('resends verification OTP and initiates 60-second cooldown', async () => {
      mockElectronAPI.cloudCreateEmailVerificationOTP.mockResolvedValueOnce({
        success: true,
        message: 'New OTP dispatched',
      });

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="auth_unverified">
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('btn-resend'));

      await waitFor(() => {
        expect(mockElectronAPI.cloudCreateEmailVerificationOTP).toHaveBeenCalled();
        expect(screen.getByTestId('auth-status').textContent).toContain('new verification code has been sent');
        expect(Number(screen.getByTestId('resend-cooldown').textContent)).toBeGreaterThan(0);
      });
    });
  });

  describe('4. Startup Authentication Restoration & Non-Blocking Resilience', () => {
    it('restores valid saved session during startup without blocking', async () => {
      mockElectronAPI.cloudRestoreSession.mockResolvedValueOnce({
        success: true,
        user: { id: 'user_saved_1', email: 'saved@akharstudio.local', name: 'Saved User', emailVerification: true },
        state: 'authenticated',
      });

      render(
        <CloudAuthProvider autoRestore={true}>
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      await waitFor(() => {
        expect(mockElectronAPI.cloudRestoreSession).toHaveBeenCalled();
        expect(screen.getByTestId('auth-state').textContent).toBe('authenticated');
        expect(screen.getByTestId('user-email').textContent).toBe('saved@akharstudio.local');
      });
    });

    it('sets offline_unverified when network is unavailable at startup without disturbing user', async () => {
      mockElectronAPI.cloudRestoreSession.mockResolvedValueOnce({
        success: false,
        isOffline: true,
        state: 'offline_unverified',
        error: 'Offline: Unable to verify session with Appwrite Cloud',
      });

      render(
        <CloudAuthProvider autoRestore={true}>
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('auth-state').textContent).toBe('offline_unverified');
      });
    });

    it('sets auth_unverified when scope is ambiguous without wiping saved credentials', async () => {
      mockElectronAPI.cloudRestoreSession.mockResolvedValueOnce({
        success: false,
        isRestricted: true,
        state: 'auth_unverified',
        error: 'Cloud authorization ambiguous or scope restricted',
      });

      render(
        <CloudAuthProvider autoRestore={true}>
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('auth-state').textContent).toBe('auth_unverified');
      });
    });

    it('sets session_invalid when session was revoked remotely', async () => {
      mockElectronAPI.cloudRestoreSession.mockResolvedValueOnce({
        success: false,
        state: 'session_invalid',
        error: 'Session has expired or was revoked. Please log in again.',
      });

      render(
        <CloudAuthProvider autoRestore={true}>
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('auth-state').textContent).toBe('session_invalid');
      });
    });
  });

  describe('5. Account Management & Logout', () => {
    it('logs out user cleanly, clears in-memory credentials and resets state', async () => {
      mockElectronAPI.cloudLogout.mockResolvedValueOnce({ success: true });

      render(
        <CloudAuthProvider
          autoRestore={false}
          initialAuthState="authenticated"
          initialUser={{ id: 'u1', email: 'user@example.com', name: 'User', emailVerification: true }}
        >
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      expect(screen.getByTestId('auth-state').textContent).toBe('authenticated');

      fireEvent.click(screen.getByTestId('btn-logout'));

      await waitFor(() => {
        expect(mockElectronAPI.cloudLogout).toHaveBeenCalled();
        expect(screen.getByTestId('auth-state').textContent).toBe('signed_out');
        expect(screen.getByTestId('user-email').textContent).toBe('none');
      });
    });

    it('reports persistent storage deletion error accurately when disk unlinking fails', async () => {
      mockElectronAPI.cloudLogout.mockResolvedValueOnce({
        success: false,
        error: 'Failed to delete persisted session file from disk: EPERM',
      });

      render(
        <CloudAuthProvider
          autoRestore={false}
          initialAuthState="authenticated"
          initialUser={{ id: 'u1', email: 'user@example.com', name: 'User', emailVerification: true }}
        >
          <AuthTestConsumer />
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByTestId('btn-logout'));

      await waitFor(() => {
        // In-memory state MUST be cleared
        expect(screen.getByTestId('auth-state').textContent).toBe('signed_out');
        expect(screen.getByTestId('user-email').textContent).toBe('none');
        // Error MUST accurately report the disk failure
        expect(screen.getByTestId('auth-error').textContent).toContain('encrypted session file on disk could not be deleted');
      });
    });
  });

  describe('6. Header & Sidebar Account Entry Points UI Rendering', () => {
    it('renders AccountEntryButton with neutral Sign In state when signed out', () => {
      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <AccountEntryButton />
        </CloudAuthProvider>
      );

      expect(screen.getByRole('button', { name: /Sign In/i })).toBeInTheDocument();
    });

    it('renders AccountEntryButton with user display name and verified badge when authenticated', () => {
      render(
        <CloudAuthProvider
          autoRestore={false}
          initialAuthState="authenticated"
          initialUser={{ id: 'u1', email: 'writer@punjabi.local', name: 'Amrita Pritam', emailVerification: true }}
        >
          <AccountEntryButton />
        </CloudAuthProvider>
      );

      expect(screen.getByRole('button', { name: /Amrita Pritam/i })).toBeInTheDocument();
    });

    it('renders AccountEntryButton with Verify Session warning when auth_unverified', () => {
      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="auth_unverified">
          <AccountEntryButton />
        </CloudAuthProvider>
      );

      expect(screen.getByText('Verify Session')).toBeInTheDocument();
    });

    it('renders AccountEntryButton with Offline status when offline_unverified', () => {
      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="offline_unverified">
          <AccountEntryButton />
        </CloudAuthProvider>
      );

      expect(screen.getByText('Offline')).toBeInTheDocument();
    });

    it('renders AccountEntryButton with Session Expired status when session_invalid', () => {
      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="session_invalid">
          <AccountEntryButton />
        </CloudAuthProvider>
      );

      expect(screen.getByText('Session Expired')).toBeInTheDocument();
    });

    it('renders Account & Cloud section in LeftSidebar Settings tab', () => {
      const mockDraft: ScriptDraft = {
        id: 'draft-test',
        name: 'Test Draft',
        isMain: true,
        createdAt: new Date().toISOString(),
        modifiedAt: new Date().toISOString(),
        blocks: [{ id: 'b1', type: 'scene_heading', text: 'INT. OFFICE - DAY' }],
      };

      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <LeftSidebar
            isOpen={true}
            onClose={vi.fn()}
            inputMode="pa"
            onToggleInputMode={vi.fn()}
            paperSize="a4"
            onPaperSizeChange={vi.fn()}
            contdSetting="none"
            onContdSettingChange={vi.fn()}
            onOpenHelp={vi.fn()}
            onOpenDiagnostics={vi.fn()}
            onOpenLibrary={vi.fn()}
            draft={mockDraft}
          />
        </CloudAuthProvider>
      );

      // Switch to Settings tab
      const settingsTabBtn = screen.getByRole('tab', { name: 'Settings' });
      fireEvent.click(settingsTabBtn);

      expect(screen.getByText('Account & cloud')).toBeInTheDocument();
      expect(screen.getByText('Not signed in')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Register' })).toBeInTheDocument();
    });
  });

  describe('7. Local-First Application Regression Guarantee', () => {
    it('allows full App startup and writing workspace mounting without Appwrite connection', async () => {
      // Mock Appwrite as completely unresponsive/offline
      mockElectronAPI.cloudRestoreSession.mockRejectedValueOnce(new Error('Network offline'));
      mockElectronAPI.cloudPing.mockRejectedValueOnce(new Error('Network offline'));

      render(<App />);

      // Verify the screenplay title and editor workspace mounted immediately
      await waitFor(() => {
        expect(screen.getByLabelText('Project Title')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Projects/i })).toBeInTheDocument();
      });
    });
  });
});
