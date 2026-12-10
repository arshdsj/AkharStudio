import React, { useState } from 'react';
import { SettingsHostContext } from '../../types/settings';

interface LibraryBackupsSectionProps {
  hostContext: SettingsHostContext | null;
  highlightedRowId?: string | null;
  onRefreshContext: () => Promise<void>;
  onOpenLibrary?: () => void;
  onOpenExport?: () => void;
  onRefreshLibrary?: () => void;
}

export const LibraryBackupsSection: React.FC<LibraryBackupsSectionProps> = ({
  hostContext,
  highlightedRowId,
  onRefreshContext,
  onOpenLibrary,
  onOpenExport,
  onRefreshLibrary,
}) => {
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreStatus, setRestoreStatus] = useState<string | null>(null);

  const projectCount = hostContext?.projectCount ?? 0;

  const handleOpenLibrary = () => {
    onOpenLibrary?.();
  };

  const handleOpenExport = () => {
    onOpenExport?.();
  };

  const handleBackupNow = async () => {
    if (isBackingUp || !window.electronAPI?.exportDatabaseBackupDialog) return;
    setIsBackingUp(true);
    setBackupStatus(null);
    try {
      const res = await window.electronAPI.exportDatabaseBackupDialog();
      if (res.success && res.filePath) {
        setBackupStatus(`Backup saved to ${res.filePath}`);
        await onRefreshContext();
      } else if (!res.canceled && res.error) {
        setBackupStatus(`Backup failed: ${res.error}`);
      }
    } catch (err) {
      setBackupStatus(err instanceof Error ? err.message : 'Backup failed');
    } finally {
      setIsBackingUp(false);
    }
  };

  const handleRestoreConfirmed = async () => {
    if (isRestoring || !window.electronAPI?.importDatabaseBackupDialog) return;
    setConfirmRestore(false);
    setIsRestoring(true);
    setRestoreStatus(null);
    try {
      const res = await window.electronAPI.importDatabaseBackupDialog();
      if (res.success) {
        setRestoreStatus(
          `Restored ${res.restoredProjectCount ?? 0} screenplay(s) safely. A pre-restore safety backup was created automatically.`
        );
        await onRefreshContext();
        onRefreshLibrary?.();
      } else if (!res.canceled && res.error) {
        setRestoreStatus(`Restore failed: ${res.error}`);
      }
    } catch (err) {
      setRestoreStatus(err instanceof Error ? err.message : 'Restore failed');
    } finally {
      setIsRestoring(false);
    }
  };

  return (
    <div>
      {/* Library */}
      <section className="st-section" aria-labelledby="st-lib-heading">
        <h3 id="st-lib-heading" className="st-section__label">
          Library
        </h3>
        <div
          id="setting-library-open"
          className={`st-row ${highlightedRowId === 'setting-library-open' ? 'st-row--flash' : ''}`}
        >
          <div>
            <div className="st-row__title">Screenplay library</div>
            <div className="st-row__desc">
              {projectCount} {projectCount === 1 ? 'screenplay' : 'screenplays'} stored locally in SQLite
              {hostContext?.lastBackupDate ? ` · last backup ${hostContext.lastBackupDate}` : ''}
            </div>
          </div>
          <button type="button" className="ds-btn ds-btn--primary" onClick={handleOpenLibrary}>
            Open library
          </button>
        </div>
      </section>

      {/* Backups */}
      <section className="st-section" aria-labelledby="st-backups-heading">
        <h3 id="st-backups-heading" className="st-section__label">
          Backups
        </h3>
        <div
          id="setting-library-backup"
          className={`st-row ${highlightedRowId === 'setting-library-backup' ? 'st-row--flash' : ''}`}
        >
          <div>
            <div className="st-row__title">Back up now</div>
            <div className="st-row__desc">
              Creates an independent SQLite online backup (.akharbackup) of your entire screenplay library and custom dictionary. Separate from autosave and cloud sync.
              {backupStatus && (
                <div className="mt-1" style={{ color: backupStatus.includes('failed') ? 'var(--text-danger)' : '#34d399' }}>
                  {backupStatus}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            className="ds-btn"
            disabled={isBackingUp}
            onClick={handleBackupNow}
          >
            {isBackingUp ? 'Backing up…' : 'Back up now'}
          </button>
        </div>
      </section>

      {/* Export & Restore */}
      <section className="st-section" aria-labelledby="st-export-restore-heading">
        <h3 id="st-export-restore-heading" className="st-section__label">
          Export &amp; restore
        </h3>
        <div
          id="setting-library-export"
          className={`st-row ${highlightedRowId === 'setting-library-export' ? 'st-row--flash' : ''}`}
        >
          <div>
            <div className="st-row__title">Export…</div>
            <div className="st-row__desc">
              Export the active screenplay as PDF, Fountain, Plain Text, or a project bundle.
            </div>
          </div>
          <button type="button" className="ds-btn" onClick={handleOpenExport}>
            Export…
          </button>
        </div>

        <div
          id="setting-library-restore"
          className={`st-row ${highlightedRowId === 'setting-library-restore' ? 'st-row--flash' : ''}`}
        >
          <div>
            <div className="st-row__title">Restore from backup…</div>
            <div className="st-row__desc">
              Import screenplays from an .akharbackup file. Current local data is safeguarded before restoration.
              {restoreStatus && (
                <div className="mt-1" style={{ color: restoreStatus.includes('failed') ? 'var(--text-danger)' : '#34d399' }}>
                  {restoreStatus}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            className="ds-btn"
            disabled={isRestoring}
            onClick={() => setConfirmRestore(true)}
          >
            {isRestoring ? 'Restoring…' : 'Restore…'}
          </button>
        </div>

        {confirmRestore && (
          <div
            role="alert"
            className="mt-3 p-3 rounded flex items-center justify-between gap-3"
            style={{ background: 'var(--surface-panel)', border: '1px solid var(--line-edge)' }}
          >
            <span className="text-xs" style={{ color: 'var(--text-primary)' }}>
              Restoring from a backup may update or merge existing library screenplays. Akhar Studio will automatically create a safety backup before importing. Continue?
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button type="button" className="ds-btn" onClick={() => setConfirmRestore(false)}>
                Cancel
              </button>
              <button type="button" className="ds-btn ds-btn--primary" onClick={handleRestoreConfirmed}>
                Choose backup…
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
