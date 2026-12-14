/**
 * @vitest-environment jsdom
 */

import '@testing-library/jest-dom/vitest';
import React from 'react';
import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { AccountAvatar } from '../src/renderer/components/AccountAvatar';
import { AvatarPickerSection } from '../src/renderer/settings/AvatarPickerSection';
import { SettingsModal } from '../src/renderer/settings/SettingsWindowApp';
import { AccountEntryButton } from '../src/renderer/components/AccountEntryButton';
import { CloudAuthProvider, useCloudAuth } from '../src/renderer/context/CloudAuthContext';
import {
  AVATAR_DESCRIPTOR_VERSION,
  AvatarDescriptor,
  getDefaultAvatarDescriptor,
} from '../src/core/avatar/avatarDescriptor';
import { clearAvatarRenderCache } from '../src/core/avatar/avatarRenderer';

describe('DiceBear Avatar UI & Integration', () => {
  beforeEach(() => {
    clearAvatarRenderCache();
    localStorage.clear();
    delete (window as any).electronAPI;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders AccountAvatar offline with accessible alt text and safe fallback on invalid descriptor', async () => {
    const { container } = render(
      <AccountAvatar
        descriptor={{ version: 1, style: 'invalid-style', seed: 'bad' }}
        accountId="user-fallback-1"
        size={48}
        alt="Writer profile avatar"
      />
    );

    const wrapper = container.querySelector('.akhar-avatar');
    expect(wrapper).toBeInTheDocument();
    expect(wrapper).toHaveAttribute('data-avatar-style');

    await waitFor(() => {
      const img = screen.getByRole('img', { name: 'Writer profile avatar' });
      expect(img).toBeInTheDocument();
      expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    });
  });

  it('supports decorative mode without exposing redundant alt text', async () => {
    const { container } = render(
      <AccountAvatar
        descriptor={{ version: 1, style: 'notionists', seed: 'test-dec' }}
        size={32}
        decorative
      />
    );

    const wrapper = container.querySelector('.akhar-avatar');
    expect(wrapper).toHaveAttribute('aria-hidden', 'true');
  });

  it('allows browsing styles, selecting gallery avatars, randomising, cancelling, and saving in AvatarPickerSection', async () => {
    const initial = getDefaultAvatarDescriptor('user-1');
    const onSaveAvatar = vi.fn(async (next: AvatarDescriptor) => next);

    render(
      <AvatarPickerSection
        savedAvatar={initial}
        accountId="user-1"
        onSaveAvatar={onSaveAvatar}
      />
    );

    // Save button initially disabled when no changes made
    const saveBtn = screen.getByRole('button', { name: 'Save avatar' });
    expect(saveBtn).toBeDisabled();

    // Switch style to Lorelei
    const loreleiRadio = screen.getByRole('radio', { name: 'Lorelei' });
    fireEvent.click(loreleiRadio);
    expect(loreleiRadio).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Unsaved preview')).toBeInTheDocument();
    expect(saveBtn).not.toBeDisabled();

    // Cancel reverts draft without calling onSaveAvatar
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onSaveAvatar).not.toHaveBeenCalled();
    expect(screen.queryByText('Unsaved preview')).not.toBeInTheDocument();
    expect(saveBtn).toBeDisabled();

    // Switch style to Micah and select gallery option 3 via keyboard ArrowRight
    const micahRadio = screen.getByRole('radio', { name: 'Micah' });
    fireEvent.click(micahRadio);
    const option1 = screen.getByRole('radio', { name: 'Micah avatar option 1' });
    fireEvent.keyDown(option1, { key: 'ArrowRight' });
    const option2 = screen.getByRole('radio', { name: 'Micah avatar option 2' });
    expect(option2).toHaveAttribute('aria-checked', 'true');

    // Randomise generates a new stable seed
    fireEvent.click(screen.getByRole('button', { name: 'Randomise avatar' }));
    expect(saveBtn).not.toBeDisabled();

    // Save explicitly persists the selection and shows confirmation
    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(onSaveAvatar).toHaveBeenCalledTimes(1);
      expect(onSaveAvatar.mock.calls[0][0].style).toBe('micah');
      expect(screen.getByRole('status')).toHaveTextContent('Avatar saved');
    });
  });

  it('displays DiceBear avatar in SettingsModal sidebar and AccountSection instead of letter initials', async () => {
    const { container } = render(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        initialCategory="account"
      />
    );

    await waitFor(() => {
      const avatars = container.querySelectorAll('.akhar-avatar');
      // Sidebar account tile + AccountSection header + AvatarPickerSection preview + 12 gallery items
      expect(avatars.length).toBeGreaterThanOrEqual(15);
    });

    expect(screen.getByRole('radiogroup', { name: 'Style' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Choose an avatar' })).toBeInTheDocument();
  });

  it('isolates avatar state across account sign-in, sign-out, and account switching in CloudAuthProvider', async () => {
    const avatarStore = new Map<string | null, AvatarDescriptor>([
      ['user-A', { version: AVATAR_DESCRIPTOR_VERSION, style: 'adventurer', seed: 'seed-user-a' }],
      ['user-B', { version: AVATAR_DESCRIPTOR_VERSION, style: 'bottts', seed: 'seed-user-b' }],
    ]);
    let currentUser: { id: string; email: string; name: string; emailVerification: boolean } | null = {
      id: 'user-A',
      email: 'a@example.com',
      name: 'Writer A',
      emailVerification: true,
    };

    (window as any).electronAPI = {
      cloudGetCapabilities: vi.fn().mockResolvedValue({
        providerId: 'appwrite',
        authMode: 'password',
        supportsPasswordRecovery: true,
        supportsHumanChallenge: false,
        supportsCloudSync: true,
      }),
      cloudRestoreSession: vi.fn().mockImplementation(async () => ({
        success: true,
        user: currentUser,
        state: currentUser ? 'authenticated' : 'signed_out',
      })),
      cloudLogin: vi.fn().mockImplementation(async ({ email }: { email: string }) => {
        currentUser =
          email === 'b@example.com'
            ? { id: 'user-B', email: 'b@example.com', name: 'Writer B', emailVerification: true }
            : { id: 'user-A', email: 'a@example.com', name: 'Writer A', emailVerification: true };
        return { success: true, user: currentUser, state: 'authenticated' };
      }),
      cloudLogout: vi.fn().mockImplementation(async () => {
        currentUser = null;
        return { success: true };
      }),
      getAccountAvatar: vi.fn().mockImplementation(async () => {
        const key = currentUser?.id ?? null;
        return avatarStore.get(key) ?? getDefaultAvatarDescriptor(key);
      }),
      saveAccountAvatar: vi.fn().mockImplementation(async (d: AvatarDescriptor) => {
        const key = currentUser?.id ?? null;
        avatarStore.set(key, d);
        return d;
      }),
    };

    const Harness: React.FC = () => {
      const { avatar, login, logout } = useCloudAuth();
      return (
        <div>
          <AccountEntryButton />
          <div data-testid="active-avatar-style">{avatar.style}</div>
          <div data-testid="active-avatar-seed">{avatar.seed}</div>
          <button type="button" onClick={() => void logout()}>
            Sign out
          </button>
          <button
            type="button"
            onClick={() => void login({ email: 'b@example.com', password: 'Password123!' })}
          >
            Sign in B
          </button>
        </div>
      );
    };

    render(
      <CloudAuthProvider>
        <Harness />
      </CloudAuthProvider>
    );

    // Account A's avatar loads
    await waitFor(() => {
      expect(screen.getByTestId('active-avatar-style')).toHaveTextContent('adventurer');
      expect(screen.getByTestId('active-avatar-seed')).toHaveTextContent('seed-user-a');
    });

    // AccountEntryButton renders the avatar image for authenticated user
    await waitFor(() => {
      const btn = screen.getByRole('button', { name: 'Signed in as Writer A' });
      expect(btn.querySelector('.akhar-avatar')).toBeInTheDocument();
    });

    // Sign out -> switches to local default, never leaking Account A's avatar
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => {
      expect(screen.getByTestId('active-avatar-seed')).not.toHaveTextContent('seed-user-a');
    });

    // Sign in as Account B -> loads Account B's isolated avatar
    fireEvent.click(screen.getByRole('button', { name: 'Sign in B' }));
    await waitFor(() => {
      expect(screen.getByTestId('active-avatar-style')).toHaveTextContent('bottts');
      expect(screen.getByTestId('active-avatar-seed')).toHaveTextContent('seed-user-b');
    });
  });

  it('includes theme tokens and prefers-reduced-motion rules for avatar picker UI', () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/styles/settings-window.css'),
      'utf-8'
    );
    expect(css).toContain('.st-avatar-gallery');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('.st-avatar-style-pill');
    expect(css).toContain('.st-avatar-tile');
  });
});
