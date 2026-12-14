import React, { useState, useEffect, useCallback } from 'react';
import { AppSettings } from '../../types/settings';
import {
  BackupFrequency,
  BackupRestorePreview,
  BackupStatusSnapshot,
} from '../../types/backup';
import { useI18n } from '../context/I18nContext';
import { SelectDropdown, SelectDropdownOption } from '../components/SelectDropdown';

interface BackupSectionProps {
  settings: AppSettings;
  highlightedRowId?: string | null;
  onUpdateBackupFrequency: (frequency: BackupFrequency) => void;
  onRefreshContext: () => Promise<void>;
  onRefreshLibrary?: () => void;
}

const FREQUENCY_OPTIONS: { value: BackupFrequency; labelKey: any }[] = [
  { value: 'disabled', labelKey: 'backup.frequency.disabled' },
  { value: 'every_6_hours', labelKey: 'backup.frequency.every_6_hours' },
  { value: 'every_12_hours', labelKey: 'backup.frequency.every_12_hours' },
  { value: 'daily', labelKey: 'backup.frequency.daily' },
  { value: 'every_3_days', labelKey: 'backup.frequency.every_3_days' },
  { value: 'weekly', labelKey: 'backup.frequency.weekly' },
];

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export const BackupSection: React.FC<BackupSectionProps> = ({
  settings,
  highlightedRowId,
  onUpdateBackupFrequency,
  onRefreshContext,
  onRefreshLibrary,
}) => {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<BackupStatusSnapshot | null>(null);
  const [actionMessage, setActionMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [isChangingLocation, setIsChangingLocation] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restorePreview, setRestorePreview] = useState<BackupRestorePreview | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [showPassphraseEditor, setShowPassphraseEditor] = useState(false);
  const [newPassphrase, setNewPassphrase] = useState('');
  const [confirmNewPassphrase, setConfirmNewPassphrase] = useState('');
  const [passphraseError, setPassphraseError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    if (!window.electronAPI?.getBackupStatus) return;
    try {
      const status = await window.electronAPI.getBackupStatus();
      setSnapshot(status);
    } catch {
      // Ignore in non-Electron test environments
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    if (!window.electronAPI?.onBackupStatusChanged) return;
    const unsub = window.electronAPI.onBackupStatusChanged((next) => {
      setSnapshot(next);
    });
    return unsub;
  }, [loadStatus]);

  const frequency = snapshot?.frequency ?? settings.backup?.frequency ?? 'daily';

  const dropdownOptions: SelectDropdownOption[] = FREQUENCY_OPTIONS.map((opt) => ({
    value: opt.value,
    label: t(opt.labelKey),
  }));

  const handleFrequencyChange = async (val: string) => {
    const nextFreq = val as BackupFrequency;
    setActionMessage(null);
    onUpdateBackupFrequency(nextFreq);
    if (window.electronAPI?.setBackupFrequency) {
      try {
        const nextSnap = await window.electronAPI.setBackupFrequency(nextFreq);
        setSnapshot(nextSnap);
      } catch (err) {
        setActionMessage({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to update backup frequency.',
        });
      }
    }
  };

  const handleCreateNow = async () => {
    if (isCreating || !window.electronAPI?.createBackupNow) return;
    setIsCreating(true);
    setActionMessage(null);
    try {
      const res = await window.electronAPI.createBackupNow();
      if (res.success && !res.skipped) {
        setActionMessage({
          kind: 'success',
          text: `Backup created: ${res.filename || res.filePath} (${res.retainedCount ?? 1} of 7 retained).`,
        });
        await loadStatus();
        await onRefreshContext();
      } else if (res.error) {
        setActionMessage({ kind: 'error', text: `Backup failed: ${res.error}` });
      }
    } catch (err) {
      setActionMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Backup failed.',
      });
    } finally {
      setIsCreating(false);
    }
  };

  const handleOpenFolder = async () => {
    if (!window.electronAPI?.openBackupFolder) return;
    setActionMessage(null);
    const res = await window.electronAPI.openBackupFolder();
    if (!res.success && res.error) {
      setActionMessage({ kind: 'error', text: res.error });
    }
  };

  const handleChangeLocation = async () => {
    if (isChangingLocation || !window.electronAPI?.changeBackupLocation) return;
    setIsChangingLocation(true);
    setActionMessage(null);
    try {
      const res = await window.electronAPI.changeBackupLocation();
      if (res.canceled) return;
      if (res.success) {
        setActionMessage({
          kind: 'success',
          text: `Backup location updated to ${res.destinationDir}. Migrated and verified ${res.migratedCount ?? 0} backup(s).`,
        });
        await loadStatus();
      } else {
        setActionMessage({
          kind: 'error',
          text: res.error || 'Failed to change backup location.',
        });
      }
    } catch (err) {
      setActionMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to change backup location.',
      });
    } finally {
      setIsChangingLocation(false);
    }
  };

  const handleChooseRestore = async () => {
    if (isRestoring || !window.electronAPI?.chooseAndPreviewBackupRestore) return;
    setActionMessage(null);
    setRestorePassphrase('');
    try {
      const res = await window.electronAPI.chooseAndPreviewBackupRestore();
      if (res.canceled) return;
      if (res.preview) {
        setRestorePreview(res.preview);
      } else if (res.error) {
        setActionMessage({ kind: 'error', text: res.error });
      }
    } catch (err) {
      setActionMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to inspect backup file.',
      });
    }
  };

  const handleConfirmRestore = async () => {
    if (!restorePreview || isRestoring || !window.electronAPI?.restoreBackupFile) return;
    setIsRestoring(true);
    setActionMessage(null);
    try {
      const res = await window.electronAPI.restoreBackupFile(
        restorePreview.filePath,
        restorePassphrase || undefined
      );
      if (res.success) {
        setRestorePreview(null);
        setRestorePassphrase('');
        setActionMessage({
          kind: 'success',
          text: `Restored ${res.restoredProjectCount ?? 0} screenplay(s) successfully. A pre-restore safety snapshot was saved automatically.`,
        });
        await loadStatus();
        await onRefreshContext();
        onRefreshLibrary?.();
      } else {
        if (res.needsPassphrase) {
          setRestorePreview((prev) => (prev ? { ...prev, needsPassphrase: true } : prev));
        }
        setActionMessage({
          kind: 'error',
          text: res.error || 'Restore failed. Previous local data was preserved.',
        });
      }
    } catch (err) {
      setActionMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Restore failed.',
      });
    } finally {
      setIsRestoring(false);
    }
  };

  const handleSavePassphrase = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassphraseError(null);
    if (newPassphrase.length < 8) {
      setPassphraseError('Passphrase must be at least 8 characters.');
      return;
    }
    if (newPassphrase !== confirmNewPassphrase) {
      setPassphraseError('Passphrases do not match.');
      return;
    }
    if (!window.electronAPI?.setBackupRecoveryPassphrase) return;
    const res = await window.electronAPI.setBackupRecoveryPassphrase(newPassphrase);
    if (res.success) {
      setShowPassphraseEditor(false);
      setNewPassphrase('');
      setConfirmNewPassphrase('');
      setActionMessage({
        kind: 'success',
        text: 'Recovery passphrase saved. Future backups can be restored on other devices using this passphrase.',
      });
      await loadStatus();
    } else {
      setPassphraseError(res.error || 'Failed to save recovery passphrase.');
    }
  };

  const handleClearPassphrase = async () => {
    if (!window.electronAPI?.clearBackupRecoveryPassphrase) return;
    const res = await window.electronAPI.clearBackupRecoveryPassphrase();
    if (res.success) {
      setActionMessage({
        kind: 'success',
        text: 'Recovery passphrase removed. Future backups will only use this device’s OS Keychain.',
      });
      await loadStatus();
    }
  };

  // Status presentation
  const effectiveStatus =
    frequency === 'disabled' && snapshot?.status !== 'running'
      ? 'disabled'
      : snapshot?.status ?? 'idle';

  const statusColor =
    effectiveStatus === 'success' || effectiveStatus === 'idle'
      ? '#34d399'
      : effectiveStatus === 'running' || effectiveStatus === 'disabled'
      ? 'var(--text-secondary)'
      : 'var(--text-danger)';

  const statusText =
    effectiveStatus === 'disabled'
      ? t('backup.status.disabled')
      : effectiveStatus === 'running'
      ? t('backup.status.running')
      : effectiveStatus === 'success'
      ? t('backup.status.success')
      : effectiveStatus === 'failed'
      ? t('backup.status.failed')
      : effectiveStatus === 'unavailable'
      ? t('backup.status.unavailable')
      : t('backup.status.idle');

  const canConfirmRestore =
    Boolean(restorePreview) &&
    Boolean(restorePreview?.valid) &&
    Boolean(restorePreview?.compatible) &&
    !restorePreview?.accountMismatch &&
    (!restorePreview?.needsPassphrase || restorePassphrase.length >= 1);

  return (
    <div>
      {/* Automatic Backup Schedule & Status */}
      <section className="st-section" aria-labelledby="st-backup-schedule-heading">
        <h3 id="st-backup-schedule-heading" className="st-section__label">
          {t('backup.section.schedule')}
        </h3>

        <div
          id="setting-backup-frequency"
          className={`st-row ${highlightedRowId === 'setting-backup-frequency' ? 'st-row--flash' : ''}`}
        >
          <div>
            <div className="st-row__title">{t('backup.frequency.label')}</div>
            <div className="st-row__desc">{t('backup.frequency.desc')}</div>
          </div>
          <div style={{ minWidth: '170px' }}>
            <SelectDropdown
              ariaLabel={t('backup.frequency.label')}
              value={frequency}
              options={dropdownOptions}
              onChange={handleFrequencyChange}
            />
          </div>
        </div>

        {/* Status summary */}
        <div
          id="setting-backup-status"
          className={`st-row ${highlightedRowId === 'setting-backup-status' ? 'st-row--flash' : ''}`}
        >
          <div className="w-full">
            <div className="flex items-center justify-between gap-3">
              <span className="st-row__title">{t('backup.status.label')}</span>
              <span
                data-testid="backup-status-badge"
                className="text-xs font-medium"
                style={{ color: statusColor }}
              >
                {statusText}
              </span>
            </div>

            {snapshot?.lastError && (
              <div
                role="alert"
                className="mt-1.5 text-xs"
                style={{ color: 'var(--text-danger)' }}
              >
                {snapshot.lastError}
              </div>
            )}

            <div className="mt-2 grid grid-cols-1 gap-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <div className="flex items-center justify-between gap-2">
                <span>{t('backup.lastSuccess.label')}</span>
                <span data-testid="backup-last-success" style={{ color: 'var(--text-primary)' }}>
                  {snapshot?.lastSuccessfulBackupAt
                    ? formatDateTime(snapshot.lastSuccessfulBackupAt)
                    : t('backup.lastSuccess.never')}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>{t('backup.nextScheduled.label')}</span>
                <span data-testid="backup-next-scheduled" style={{ color: 'var(--text-primary)' }}>
                  {frequency === 'disabled'
                    ? t('backup.nextScheduled.disabled')
                    : snapshot?.nextScheduledBackupAt
                    ? formatDateTime(snapshot.nextScheduledBackupAt)
                    : 'Scheduled'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>{t('backup.retained.label')}</span>
                <span data-testid="backup-retained-count" style={{ color: 'var(--text-primary)' }}>
                  {t('backup.retained.count', {
                    count: snapshot?.retainedCount ?? 0,
                    max: snapshot?.maxRetained ?? 7,
                  })}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Backup Destination */}
        <div
          id="setting-backup-location"
          className={`st-row ${highlightedRowId === 'setting-backup-location' ? 'st-row--flash' : ''}`}
        >
          <div className="min-w-0 pr-3">
            <div className="st-row__title">{t('backup.destination.label')}</div>
            <div
              data-testid="backup-destination-path"
              className="st-row__desc font-mono break-all"
            >
              {snapshot?.destinationDir || 'Application Support / AkharStudio / Backups'}
              {snapshot?.isDefaultDestination ? ' (Default)' : ' (Custom)'}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button type="button" className="ds-btn" onClick={handleOpenFolder}>
              {t('backup.actions.openFolder')}
            </button>
            <button
              type="button"
              className="ds-btn"
              disabled={isChangingLocation || snapshot?.isBusy}
              onClick={handleChangeLocation}
            >
              {t('backup.actions.changeLocation')}
            </button>
          </div>
        </div>

        {/* Manual Actions */}
        <div
          id="setting-backup-actions"
          className={`st-row ${highlightedRowId === 'setting-backup-actions' ? 'st-row--flash' : ''}`}
        >
          <div>
            <div className="st-row__title">Manual backup &amp; recovery</div>
            <div className="st-row__desc">
              Create an immediate verified snapshot or restore from an existing .akharbackup file.
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              className="ds-btn ds-btn--primary"
              disabled={isCreating || snapshot?.isBusy}
              onClick={handleCreateNow}
            >
              {isCreating ? t('backup.actions.creating') : t('backup.actions.createNow')}
            </button>
            <button
              type="button"
              className="ds-btn"
              disabled={isRestoring || snapshot?.isBusy}
              onClick={handleChooseRestore}
            >
              {isRestoring ? t('backup.actions.restoring') : t('backup.actions.restore')}
            </button>
          </div>
        </div>

        {actionMessage && (
          <div
            role={actionMessage.kind === 'error' ? 'alert' : 'status'}
            className="mt-3 p-2.5 rounded text-xs"
            style={{
              background: 'var(--surface-panel)',
              border: '1px solid var(--line-edge)',
              color: actionMessage.kind === 'error' ? 'var(--text-danger)' : '#34d399',
            }}
          >
            {actionMessage.text}
          </div>
        )}

        {/* Restore Preview & Confirmation Panel */}
        {restorePreview && (
          <div
            role="alert"
            data-testid="backup-restore-preview"
            className="mt-3 p-3 rounded flex flex-col gap-2.5"
            style={{ background: 'var(--surface-panel)', border: '1px solid var(--line-edge)' }}
          >
            <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              Restore Preview: {restorePreview.filename}
            </div>

            {!restorePreview.valid || restorePreview.error ? (
              <div className="text-xs" style={{ color: 'var(--text-danger)' }}>
                {restorePreview.error || 'Backup file failed integrity verification.'}
              </div>
            ) : restorePreview.accountMismatch ? (
              <div className="text-xs" style={{ color: 'var(--text-danger)' }}>
                {restorePreview.accountMismatchReason}
              </div>
            ) : (
              <>
                <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Created: {restorePreview.createdAt ? formatDateTime(restorePreview.createdAt) : 'Legacy backup'}
                  {typeof restorePreview.projectCount === 'number'
                    ? ` · ${restorePreview.projectCount} screenplay(s)`
                    : ''}
                  {restorePreview.encrypted ? ' · Encrypted (AES-256-GCM)' : ' · Unencrypted'}
                </div>
                <div className="text-xs" style={{ color: 'var(--text-primary)' }}>
                  Restoring this backup will replace your current local library and may overwrite newer local work. Akhar Studio will automatically create a pre-restore safety snapshot before making changes.
                </div>

                {restorePreview.needsPassphrase && (
                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                      Recovery Passphrase Required (Cross-Device / Missing Keychain Key)
                    </label>
                    <input
                      type="password"
                      className="ds-input text-xs"
                      placeholder="Enter your recovery passphrase"
                      value={restorePassphrase}
                      onChange={(e) => setRestorePassphrase(e.target.value)}
                    />
                  </div>
                )}
              </>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                className="ds-btn"
                onClick={() => {
                  setRestorePreview(null);
                  setRestorePassphrase('');
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="ds-btn ds-btn--primary"
                disabled={!canConfirmRestore || isRestoring}
                onClick={handleConfirmRestore}
              >
                {isRestoring ? t('backup.actions.restoring') : 'Confirm Restore'}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Encryption & Cross-Device Recovery */}
      <section className="st-section" aria-labelledby="st-backup-security-heading">
        <h3 id="st-backup-security-heading" className="st-section__label">
          {t('backup.security.title')}
        </h3>

        <div className="st-row">
          <div>
            <div className="st-row__title">
              {snapshot?.isEncryptedAccount
                ? t('backup.security.encryptedAccount')
                : t('backup.security.anonymous')}
            </div>
            <div className="st-row__desc">
              {snapshot?.isEncryptedAccount
                ? 'Backups are encrypted with AES-256-GCM, bound to your account ID, and sealed with OS Keychain (safeStorage). Offline same-device recovery works without internet access.'
                : 'Anonymous backups are not encrypted, but are verified with SHA-256 checksums. Sign in to enable account-bound AES-256-GCM encryption.'}
            </div>
          </div>
        </div>

        {snapshot?.isEncryptedAccount && (
          <div className="st-row">
            <div>
              <div className="st-row__title">{t('backup.passphrase.title')}</div>
              <div className="st-row__desc">
                {t('backup.passphrase.desc')} Changing or removing this passphrase only affects future backups; existing backups retain the passphrase that was active when they were created.
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                className="ds-btn"
                onClick={() => {
                  setShowPassphraseEditor((v) => !v);
                  setPassphraseError(null);
                }}
              >
                {snapshot.hasRecoveryPassphrase
                  ? t('backup.passphrase.update')
                  : t('backup.passphrase.set')}
              </button>
              {snapshot.hasRecoveryPassphrase && (
                <button type="button" className="ds-btn" onClick={handleClearPassphrase}>
                  {t('backup.passphrase.clear')}
                </button>
              )}
            </div>
          </div>
        )}

        {showPassphraseEditor && snapshot?.isEncryptedAccount && (
          <form
            onSubmit={handleSavePassphrase}
            className="mt-3 p-3 rounded flex flex-col gap-2"
            style={{ background: 'var(--surface-panel)', border: '1px solid var(--line-edge)' }}
          >
            <input
              type="password"
              className="ds-input text-xs"
              placeholder="New recovery passphrase (min 8 characters)"
              value={newPassphrase}
              onChange={(e) => setNewPassphrase(e.target.value)}
            />
            <input
              type="password"
              className="ds-input text-xs"
              placeholder="Confirm recovery passphrase"
              value={confirmNewPassphrase}
              onChange={(e) => setConfirmNewPassphrase(e.target.value)}
            />
            {passphraseError && (
              <div className="text-xs" style={{ color: 'var(--text-danger)' }}>
                {passphraseError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                className="ds-btn"
                onClick={() => setShowPassphraseEditor(false)}
              >
                Cancel
              </button>
              <button type="submit" className="ds-btn ds-btn--primary">
                Save Passphrase
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
};
