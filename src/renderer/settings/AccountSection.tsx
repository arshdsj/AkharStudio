import React, { useState } from 'react';
import { useCloudAuth } from '../context/CloudAuthContext';
import { useCloudSync } from '../context/CloudSyncContext';

export const AccountSection: React.FC = () => {
  const { authState, user, openAccountModal, retryConnection, logout } = useCloudAuth();
  const { status: syncStatus, triggerSyncNow } = useCloudSync();
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const [syncDoneFlash, setSyncDoneFlash] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  const isSignedIn = authState === 'authenticated' && Boolean(user);
  const initial = (user?.name || user?.email || 'A').charAt(0).toUpperCase();

  const handleSyncNow = async () => {
    if (isSyncingNow) return;
    setIsSyncingNow(true);
    try {
      await triggerSyncNow();
      setSyncDoneFlash(true);
      setTimeout(() => setSyncDoneFlash(false), 1600);
    } finally {
      setIsSyncingNow(false);
    }
  };

  const handleSignOutClick = async () => {
    const hasPending = (syncStatus?.pendingCount ?? 0) > 0;
    if (hasPending && !confirmSignOut) {
      setConfirmSignOut(true);
      return;
    }
    setConfirmSignOut(false);
    await logout();
  };

  const syncSummary = !isSignedIn
    ? 'Sign in to enable cloud synchronisation across devices.'
    : isSyncingNow || syncStatus.isSyncing
    ? 'Syncing…'
    : syncStatus.isOffline
    ? 'Offline · changes saved locally'
    : syncStatus.pendingCount
    ? `${syncStatus.pendingCount} pending change${syncStatus.pendingCount === 1 ? '' : 's'} queued`
    : syncStatus.lastSyncedAt
    ? `Cloud Synced · ${new Date(syncStatus.lastSyncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : 'Cloud Synced';

  return (
    <div>
      <section className="st-section" aria-labelledby="st-acc-identity">
        <div className="st-row" style={{ borderBottom: 'none', paddingTop: 0 }}>
          <div className="flex items-center gap-3.5">
            <div className="st-avatar st-avatar--lg" aria-hidden="true">
              {initial}
            </div>
            <div>
              <div id="st-acc-identity" className="st-row__title" style={{ fontSize: '15px' }}>
                {isSignedIn
                  ? user?.name || user?.email
                  : authState === 'restoring'
                  ? 'Connecting to Cloud…'
                  : authState === 'auth_unverified'
                  ? 'Session unverified'
                  : authState === 'offline_unverified'
                  ? 'Cloud offline'
                  : authState === 'session_invalid'
                  ? 'Session expired'
                  : 'Not signed in'}
              </div>
              <div className="st-row__desc">
                {isSignedIn && user ? (
                  <>
                    <span>{user.email}</span>
                    {' · '}
                    <span style={{ color: user.emailVerification ? '#34d399' : 'var(--text-secondary)' }}>
                      {user.emailVerification ? 'Verified' : 'Unverified'}
                    </span>
                  </>
                ) : (
                  'Sign in to back up scripts and sync them across devices.'
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isSignedIn ? (
              <>
                <button
                  type="button"
                  className="ds-btn ds-btn--primary"
                  onClick={() => openAccountModal('account_details')}
                >
                  Account details
                </button>
                <button
                  type="button"
                  className="ds-btn"
                  onClick={handleSignOutClick}
                >
                  Sign out
                </button>
              </>
            ) : authState === 'auth_unverified' || authState === 'offline_unverified' ? (
              <>
                <button
                  type="button"
                  className="ds-btn ds-btn--primary"
                  onClick={() => retryConnection()}
                >
                  Reconnect
                </button>
                <button
                  type="button"
                  className="ds-btn"
                  onClick={() => openAccountModal('sign_in')}
                >
                  Sign in
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="ds-btn ds-btn--primary"
                  onClick={() => openAccountModal('sign_in')}
                >
                  Sign in
                </button>
                <button
                  type="button"
                  className="ds-btn"
                  onClick={() => openAccountModal('register')}
                >
                  Register
                </button>
              </>
            )}
          </div>
        </div>

        {confirmSignOut && (
          <div
            role="alert"
            className="mt-3 p-3 rounded flex items-center justify-between gap-3"
            style={{ background: 'var(--surface-panel)', border: '1px solid var(--line-edge)' }}
          >
            <span className="text-xs" style={{ color: 'var(--text-primary)' }}>
              You have {syncStatus?.pendingCount} unsynced local change(s). Signing out will keep local screenplays on this device, but pending cloud uploads will pause until you sign back in.
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button type="button" className="ds-btn" onClick={() => setConfirmSignOut(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="ds-btn ds-btn--primary"
                onClick={async () => {
                  setConfirmSignOut(false);
                  await logout();
                }}
              >
                Sign out anyway
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="st-section" aria-labelledby="st-acc-sync">
        <h3 id="st-acc-sync" className="st-section__label">
          Sync
        </h3>
        <div className="st-row">
          <div>
            <div className="st-row__title">Cloud sync</div>
            <div className="st-row__desc" style={{ color: isSignedIn && !syncStatus?.pendingCount ? '#34d399' : undefined }}>
              {syncSummary}
            </div>
          </div>
          {isSignedIn && (
            <button
              type="button"
              className="ds-btn"
              disabled={isSyncingNow}
              onClick={handleSyncNow}
            >
              {isSyncingNow ? 'Syncing…' : syncDoneFlash ? 'Synced' : 'Sync now'}
            </button>
          )}
        </div>
      </section>
    </div>
  );
};
