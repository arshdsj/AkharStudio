/**
 * CloudSyncIndicator.tsx - Header Row 1 Cloud Sync Status Chip & Trigger
 * Baseline: Phase 4 Single-User Cloud Synchronisation
 */

import React from 'react';
import { Cloud, Check, Loader2, CloudOff, AlertTriangle } from 'lucide-react';
import { useCloudSync } from '../context/CloudSyncContext';
import { useCloudAuth } from '../context/CloudAuthContext';

export const CloudSyncIndicator: React.FC = () => {
  const { authState, capabilities, openAccountModal } = useCloudAuth();
  const { status, conflicts, openConflictModal, openInitialSyncModal } = useCloudSync();
  const supportsCloudSync = capabilities?.supportsCloudSync ?? capabilities?.providerId !== 'cloudflare';

  // If user is not authenticated or provider does not support cloud sync, render nothing
  if (authState !== 'authenticated' || !supportsCloudSync) {
    return null;
  }

  // Priority 1: Unresolved Conflicts
  if (conflicts.length > 0) {
    return (
      <button
        type="button"
        onClick={() => openConflictModal(conflicts[0])}
        className="ds-btn flex items-center gap-1 rounded font-medium cursor-pointer animate-pulse"
        style={{
          height: 'var(--h-sm)',
          padding: '0 var(--space-2)',
          background: 'rgba(234, 88, 12, 0.15)',
          color: '#f97316',
          border: '1px solid rgba(234, 88, 12, 0.4)',
          fontSize: 'var(--text-xs)',
        }}
        title={`${conflicts.length} cloud conflict(s) require resolution. Click to review.`}
      >
        <AlertTriangle size={12} strokeWidth={2.5} />
        <span>Conflict ({conflicts.length})</span>
      </button>
    );
  }

  // Priority 2: Active Synchronization
  if (status.isSyncing) {
    return (
      <div
        className="flex items-center gap-1 rounded font-medium"
        style={{
          height: 'var(--h-sm)',
          padding: '0 var(--space-2)',
          background: 'var(--surface-control)',
          color: 'var(--text-accent)',
          fontSize: 'var(--text-xs)',
        }}
        title="Synchronising with cloud..."
      >
        <Loader2 size={12} className="animate-spin" />
        <span>Syncing...</span>
      </div>
    );
  }

  // Priority 3: Offline
  if (status.isOffline) {
    return (
      <div
        className="flex items-center gap-1 rounded font-medium"
        style={{
          height: 'var(--h-sm)',
          padding: '0 var(--space-2)',
          background: 'var(--surface-sunken)',
          color: 'var(--text-disabled)',
          fontSize: 'var(--text-xs)',
        }}
        title="Cloud sync is offline. All changes are safely saved to local SQLite."
      >
        <CloudOff size={12} />
        <span>Sync Offline</span>
      </div>
    );
  }

  // Priority 4: Sync Disabled
  if (!status.isEnabled) {
    return (
      <button
        type="button"
        onClick={() => openAccountModal('account_details')}
        className="ds-btn ds-btn--quiet flex items-center gap-1 cursor-pointer"
        style={{
          height: 'var(--h-sm)',
          padding: '0 var(--space-2)',
          color: 'var(--text-disabled)',
          fontSize: 'var(--text-xs)',
        }}
        title="Cloud Sync is paused. Click to enable in Account Settings."
      >
        <Cloud size={12} className="opacity-50" />
        <span>Sync Paused</span>
      </button>
    );
  }

  // Priority 4.25: Protocol Version Incompatible
  if (status.protocolIncompatible) {
    const detail = status.lastError
      ? `${status.lastError} Your local work is safely saved; cloud sync is paused until the version mismatch is resolved.`
      : 'Cloud sync is paused due to a sync protocol version mismatch. Your local work is safely saved; please update Akhar Studio.';
    return (
      <button
        type="button"
        onClick={openInitialSyncModal}
        className="ds-btn flex items-center gap-1 rounded font-medium cursor-pointer"
        style={{
          height: 'var(--h-sm)',
          padding: '0 var(--space-2)',
          background: 'rgba(234, 88, 12, 0.15)',
          color: '#f97316',
          border: '1px solid rgba(234, 88, 12, 0.4)',
          fontSize: 'var(--text-xs)',
        }}
        title={detail}
      >
        <AlertTriangle size={12} strokeWidth={2.5} />
        <span>Update Required</span>
      </button>
    );
  }

  // Priority 4.5: Failed / Blocked Operations
  if ((status.failedCount ?? 0) > 0) {
    return (
      <button
        type="button"
        onClick={openInitialSyncModal}
        className="ds-btn flex items-center gap-1 rounded font-medium cursor-pointer"
        style={{
          height: 'var(--h-sm)',
          padding: '0 var(--space-2)',
          background: 'rgba(220, 38, 38, 0.12)',
          color: '#dc2626',
          border: '1px solid rgba(220, 38, 38, 0.35)',
          fontSize: 'var(--text-xs)',
        }}
        title={status.lastError || `${status.failedCount} sync operation(s) failed or blocked.`}
      >
        <AlertTriangle size={12} strokeWidth={2.5} />
        <span>Sync Blocked ({status.failedCount})</span>
      </button>
    );
  }

  // Priority 4.75: Pending Changes Waiting to Sync
  if (status.pendingCount > 0) {
    return (
      <button
        type="button"
        onClick={openInitialSyncModal}
        className="ds-btn ds-btn--quiet flex items-center gap-1 cursor-pointer"
        style={{
          height: 'var(--h-sm)',
          padding: '0 var(--space-2)',
          color: 'var(--text-accent)',
          fontSize: 'var(--text-xs)',
        }}
        title={`${status.pendingCount} local change(s) saved locally and waiting to sync.`}
      >
        <Cloud size={12} />
        <span>Pending ({status.pendingCount})</span>
      </button>
    );
  }

  // Priority 5: In Sync
  return (
    <button
      type="button"
      onClick={openInitialSyncModal}
      className="ds-btn ds-btn--quiet flex items-center gap-1 cursor-pointer"
      style={{
        height: 'var(--h-sm)',
        padding: '0 var(--space-2)',
        color: 'var(--green-800)',
        fontSize: 'var(--text-xs)',
      }}
      title={`Cloud Sync Active. Last synced: ${
        status.lastSyncedAt ? new Date(status.lastSyncedAt).toLocaleTimeString() : 'Recently'
      }. Click for Sync Manager.`}
    >
      <Check size={12} strokeWidth={2.5} />
      <span>Cloud Synced</span>
    </button>
  );
};
