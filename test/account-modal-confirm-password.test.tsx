// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import crypto from 'crypto';

const registerMock = vi.fn().mockResolvedValue({ success: true });
const loginMock = vi.fn().mockResolvedValue({ success: true });

vi.mock('../src/renderer/context/CloudAuthContext', () => ({
  useCloudAuth: () => ({
    authState: 'signed_out',
    user: null,
    isAuthenticated: false,
    isAccountModalOpen: true,
    accountModalView: 'register',
    pendingVerificationEmail: null,
    error: null,
    statusMessage: null,
    openAccountModal: vi.fn(),
    closeAccountModal: vi.fn(),
    setAccountModalView: vi.fn(),
    login: loginMock,
    register: registerMock,
    verifyOtp: vi.fn().mockResolvedValue({ success: true }),
    resendOtp: vi.fn().mockResolvedValue({ success: true }),
    logout: vi.fn().mockResolvedValue(undefined),
    retryVerify: vi.fn().mockResolvedValue(undefined),
    clearError: vi.fn(),
    clearStatusMessage: vi.fn(),
    getHumanChallenge: vi.fn().mockImplementation(async () => {
      const salt = 'test-salt-1234';
      const challenge = crypto.createHash('sha256').update(`${salt}0`).digest('hex');
      return {
        success: true,
        challenge: {
          challengeId: 'ch-test',
          algorithm: 'SHA-256',
          challenge,
          salt,
          maxnumber: 10,
          signature: 'sig',
          expiresAt: Date.now() + 300_000,
        },
      };
    }),
  }),
}));

vi.mock('../src/renderer/context/CloudSyncContext', () => ({
  useCloudSync: () => ({
    syncState: 'disabled',
    isSyncEnabled: false,
    lastSyncAt: null,
    lastError: null,
    conflicts: [],
    toggleSync: vi.fn(),
    triggerSyncNow: vi.fn(),
    openInitialSyncModal: vi.fn(),
    openConflictModal: vi.fn(),
  }),
}));

import { AccountModal } from '../src/renderer/components/AccountModal';

describe('AccountModal Sign-Up Confirm Password', () => {
  beforeEach(() => {
    registerMock.mockClear();
    loginMock.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('blocks mismatched confirm password, supports show/hide toggle, and sends only password on match', async () => {
    render(<AccountModal />);

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Harpreet Singh' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'harpreet@example.com' } });

    const passwordInput = screen.getByLabelText('Password') as HTMLInputElement;
    const confirmInput = screen.getByLabelText('Confirm password') as HTMLInputElement;

    expect(confirmInput.type).toBe('password');
    const toggleConfirmBtn = screen.getByRole('button', { name: 'Show confirm password' });
    fireEvent.click(toggleConfirmBtn);
    expect(confirmInput.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide confirm password' }));
    expect(confirmInput.type).toBe('password');

    // Focus triggers background PoW check
    fireEvent.focus(passwordInput);
    fireEvent.change(passwordInput, { target: { value: 'AkharStudio2026!' } });
    fireEvent.change(confirmInput, { target: { value: 'DifferentPass2026!' } });

    const submitBtn = screen.getByRole('button', { name: /Create account/i });
    fireEvent.click(submitBtn);

    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument();
    expect(registerMock).not.toHaveBeenCalled();

    // Fix confirm password to match
    fireEvent.change(confirmInput, { target: { value: 'AkharStudio2026!' } });
    await waitFor(
      () => {
        expect(screen.getByText('You’re verified')).toBeInTheDocument();
      },
      { timeout: 3000 }
    );

    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(registerMock).toHaveBeenCalledTimes(1);
    });

    const payload = registerMock.mock.calls[0][0];
    expect(payload.password).toBe('AkharStudio2026!');
    expect(payload).not.toHaveProperty('confirmPassword');
  });
});
