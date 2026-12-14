/**
 * AccountEntryButton.tsx - Topmost Header Account Entry Point (UI-01, Phase 3A)
 * Provides a minimal, glanceable authentication status indicator in HeaderRow1.
 * Seamlessly transitions between signed_out, restoring, authenticated,
 * auth_unverified, offline_unverified, and session_invalid states.
 */

import React from 'react';
import { User, Loader2, AlertTriangle, CloudOff, AlertCircle } from 'lucide-react';
import { useCloudAuth } from '../context/CloudAuthContext';
import { AccountAvatar } from './AccountAvatar';

export interface AccountEntryButtonProps {
  className?: string;
  onOpen?: () => void;
}

export const AccountEntryButton: React.FC<AccountEntryButtonProps> = ({ className = '', onOpen }) => {
  const { authState, user, avatar, openAccountModal } = useCloudAuth();

  const handleClick = () => {
    if (onOpen) {
      onOpen();
    } else {
      openAccountModal();
    }
  };

  if (authState === 'restoring') {
    return (
      <button
        type="button"
        onClick={handleClick}
        className={`ds-btn ds-btn--quiet flex items-center gap-1.5 no-drag cursor-pointer ${className}`}
        style={{
          height: 'var(--h-md)',
          padding: '0 var(--space-2)',
          fontSize: 'var(--text-xs)',
          color: 'var(--text-secondary)',
        }}
        title="Restoring Cloud session..."
        aria-label="Cloud account: Restoring session"
      >
        <Loader2 size={13} className="animate-spin" style={{ color: 'var(--text-accent)' }} />
        <span className="truncate max-w-[90px]">Connecting...</span>
      </button>
    );
  }

  if (authState === 'authenticated') {
    const displayName = user?.name?.trim() || user?.email?.split('@')[0] || 'Account';
    return (
      <button
        type="button"
        onClick={handleClick}
        className={`ds-btn ds-btn--quiet flex items-center gap-1.5 no-drag cursor-pointer ${className}`}
        style={{
          height: 'var(--h-md)',
          padding: '0 var(--space-2)',
          fontSize: 'var(--text-xs)',
          color: 'var(--text-primary)',
        }}
        title={`Signed in as ${user?.email || displayName} (${user?.emailVerification ? 'Verified' : 'Unverified'})`}
        aria-label={`Signed in as ${displayName}`}
      >
        <div className="relative flex items-center">
          <AccountAvatar
            descriptor={avatar}
            accountId={user?.id ?? null}
            size={20}
            shape="circle"
            decorative
          />
          <span
            className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full"
            style={{
              backgroundColor: user?.emailVerification ? 'var(--green-800)' : 'var(--text-accent)',
            }}
          />
        </div>
        <span className="truncate max-w-[110px] font-medium">{displayName}</span>
      </button>
    );
  }

  if (authState === 'auth_unverified') {
    return (
      <button
        type="button"
        onClick={handleClick}
        className={`ds-btn ds-btn--quiet flex items-center gap-1.5 no-drag cursor-pointer ${className}`}
        style={{
          height: 'var(--h-md)',
          padding: '0 var(--space-2)',
          fontSize: 'var(--text-xs)',
          color: 'var(--text-accent)',
        }}
        title="Saved cloud session could not currently be verified. Click to reconnect or verify."
        aria-label="Cloud account: Session unverified"
      >
        <AlertTriangle size={13} style={{ color: 'var(--text-accent)' }} />
        <span className="truncate max-w-[100px]">Verify Session</span>
      </button>
    );
  }

  if (authState === 'offline_unverified') {
    return (
      <button
        type="button"
        onClick={handleClick}
        className={`ds-btn ds-btn--quiet flex items-center gap-1.5 no-drag cursor-pointer ${className}`}
        style={{
          height: 'var(--h-md)',
          padding: '0 var(--space-2)',
          fontSize: 'var(--text-xs)',
          color: 'var(--text-secondary)',
        }}
        title="Cloud is offline. Local writing workspace is fully operational. Saved credentials preserved."
        aria-label="Cloud account: Offline"
      >
        <CloudOff size={13} style={{ color: 'var(--text-disabled)' }} />
        <span className="truncate max-w-[90px]">Offline</span>
      </button>
    );
  }

  if (authState === 'session_invalid') {
    return (
      <button
        type="button"
        onClick={handleClick}
        className={`ds-btn ds-btn--quiet flex items-center gap-1.5 no-drag cursor-pointer ${className}`}
        style={{
          height: 'var(--h-md)',
          padding: '0 var(--space-2)',
          fontSize: 'var(--text-xs)',
          color: 'var(--text-danger)',
        }}
        title="Previous cloud session has expired or was revoked. Click to sign in again."
        aria-label="Cloud account: Session expired"
      >
        <AlertCircle size={13} style={{ color: 'var(--text-danger)' }} />
        <span className="truncate max-w-[100px]">Session Expired</span>
      </button>
    );
  }

  // Signed out (default)
  return (
    <button
      type="button"
      onClick={handleClick}
      className={`ds-btn ds-btn--quiet flex items-center gap-1.5 no-drag cursor-pointer ${className}`}
      style={{
        height: 'var(--h-md)',
        padding: '0 var(--space-2)',
        fontSize: 'var(--text-xs)',
        color: 'var(--text-secondary)',
      }}
      title="Akhar Studio Cloud Account (Sign In or Register)"
      aria-label="Cloud account: Sign In or Register"
    >
      <User size={14} style={{ color: 'var(--text-secondary)' }} />
      <span>Sign In</span>
    </button>
  );
};
