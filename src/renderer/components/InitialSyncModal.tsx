/**
 * InitialSyncModal.tsx - Initial Cloud Synchronisation & Migration Dialog
 * Baseline: Phase 4 Single-User Cloud Synchronisation
 *
 * Provides safe first-time synchronization: compares local SQLite projects with
 * Appwrite Cloud projects, preserves existing data, and lets the user choose
 * upload, download, or bidirectional synchronization.
 */

import React, { useState, useEffect } from 'react';
import { X, Cloud, UploadCloud, DownloadCloud, RefreshCw, Check, AlertTriangle, ArrowUpDown, Loader2 } from 'lucide-react';
import { useCloudSync } from '../context/CloudSyncContext';
import { InitialSyncOverview } from '../../types/sync';

export const InitialSyncModal: React.FC = () => {
  const { isInitialSyncModalOpen, closeInitialSyncModal, getInitialComparison, performInitialSync } = useCloudSync();
  const [overview, setOverview] = useState<InitialSyncOverview | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<{ message: string; isError?: boolean } | null>(null);

  const fetchOverview = async () => {
    setIsLoading(true);
    setSyncFeedback(null);
    try {
      const data = await getInitialComparison();
      setOverview(data);
    } catch {
      setSyncFeedback({ message: 'Failed to load cloud comparison. Please check connection.', isError: true });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isInitialSyncModalOpen) {
      fetchOverview();
    }
  }, [isInitialSyncModalOpen]);

  if (!isInitialSyncModalOpen) return null;

  const handleUploadAllLocal = async () => {
    if (!overview) return;
    const localIds = overview.items
      .filter((i) => i.category === 'local_only' || i.category === 'both_local_ahead')
      .map((i) => i.projectId);

    if (localIds.length === 0) {
      setSyncFeedback({ message: 'No local projects to upload.' });
      return;
    }

    setIsSyncing(true);
    setSyncFeedback(null);
    try {
      const res = await performInitialSync({ uploadLocalIds: localIds });
      setSyncFeedback({
        message: `Successfully uploaded ${res.uploaded} project(s).${res.errors.length > 0 ? ` ${res.errors.join('; ')}` : ''}`,
        isError: res.errors.length > 0 && res.uploaded === 0,
      });
      fetchOverview();
    } catch (err: any) {
      setSyncFeedback({ message: err?.message || 'Upload failed.', isError: true });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleDownloadAllCloud = async () => {
    if (!overview) return;
    const cloudIds = overview.items
      .filter((i) => i.category === 'cloud_only' || i.category === 'both_cloud_ahead')
      .map((i) => i.projectId);

    if (cloudIds.length === 0) {
      setSyncFeedback({ message: 'No cloud projects to download.' });
      return;
    }

    setIsSyncing(true);
    setSyncFeedback(null);
    try {
      const res = await performInitialSync({ downloadCloudIds: cloudIds });
      setSyncFeedback({
        message: `Successfully downloaded ${res.downloaded} project(s).${res.errors.length > 0 ? ` ${res.errors.join('; ')}` : ''}`,
        isError: res.errors.length > 0 && res.downloaded === 0,
      });
      fetchOverview();
    } catch (err: any) {
      setSyncFeedback({ message: err?.message || 'Download failed.', isError: true });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSyncBoth = async () => {
    if (!overview) return;
    const localIds = overview.items
      .filter((i) => i.category === 'local_only')
      .map((i) => i.projectId);
    const cloudIds = overview.items
      .filter((i) => i.category === 'cloud_only')
      .map((i) => i.projectId);

    setIsSyncing(true);
    setSyncFeedback(null);
    try {
      const res = await performInitialSync({ uploadLocalIds: localIds, downloadCloudIds: cloudIds });
      setSyncFeedback({
        message: `Synchronised: ${res.uploaded} uploaded, ${res.downloaded} downloaded.`,
        isError: res.errors.length > 0 && res.uploaded === 0 && res.downloaded === 0,
      });
      fetchOverview();
    } catch (err: any) {
      setSyncFeedback({ message: err?.message || 'Sync failed.', isError: true });
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs select-none"
      onClick={closeInitialSyncModal}
    >
      <div
        className="w-full max-w-2xl rounded-xl border flex flex-col overflow-hidden shadow-2xl"
        style={{
          background: 'var(--surface-chrome)',
          borderColor: 'var(--line-separator)',
          color: 'var(--text-primary)',
          maxHeight: '90vh',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-5 py-4 flex items-center justify-between border-b"
          style={{ borderColor: 'var(--line-separator)' }}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
              style={{ background: 'var(--surface-control)', color: 'var(--text-accent)' }}
            >
              <Cloud size={18} />
            </div>
            <div>
              <h3 className="font-semibold text-base leading-tight">Cloud Synchronisation Manager</h3>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Review and synchronise your local SQLite projects with Appwrite Cloud.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeInitialSyncModal}
            className="ds-icon-btn text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            title="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 flex flex-col gap-4 overflow-y-auto">
          {syncFeedback && (
            <div
              className="p-3 rounded text-xs flex items-center gap-2"
              style={{
                background: syncFeedback.isError ? 'rgba(239, 68, 68, 0.1)' : 'rgba(34, 197, 94, 0.1)',
                border: `1px solid ${syncFeedback.isError ? 'rgba(239, 68, 68, 0.2)' : 'rgba(34, 197, 94, 0.2)'}`,
                color: syncFeedback.isError ? 'var(--text-danger)' : 'var(--green-800)',
              }}
            >
              {syncFeedback.isError ? <AlertTriangle size={14} /> : <Check size={14} />}
              <span>{syncFeedback.message}</span>
            </div>
          )}

          {/* Quick Summary Cards */}
          <div className="grid grid-cols-4 gap-2 text-center text-xs">
            <div className="p-2.5 rounded-lg border bg-[var(--surface-sunken)] border-[var(--line-separator)]">
              <span className="block text-[11px] text-[var(--text-secondary)]">Local Only</span>
              <span className="text-lg font-bold text-[var(--text-primary)]">{overview?.localOnlyCount ?? '-'}</span>
            </div>
            <div className="p-2.5 rounded-lg border bg-[var(--surface-sunken)] border-[var(--line-separator)]">
              <span className="block text-[11px] text-[var(--text-secondary)]">Cloud Only</span>
              <span className="text-lg font-bold text-[var(--text-primary)]">{overview?.cloudOnlyCount ?? '-'}</span>
            </div>
            <div className="p-2.5 rounded-lg border bg-[var(--surface-sunken)] border-[var(--line-separator)]">
              <span className="block text-[11px] text-[var(--text-secondary)]">In Sync</span>
              <span className="text-lg font-bold text-[var(--green-800)]">{overview?.inSyncCount ?? '-'}</span>
            </div>
            <div className="p-2.5 rounded-lg border bg-[var(--surface-sunken)] border-[var(--line-separator)]">
              <span className="block text-[11px] text-[var(--text-secondary)]">Conflicts</span>
              <span className="text-lg font-bold text-[#f97316]">{overview?.conflictedCount ?? '-'}</span>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleUploadAllLocal}
              disabled={isSyncing || isLoading || (overview?.localOnlyCount === 0 && overview?.items.every(i => i.category !== 'both_local_ahead'))}
              className="ds-btn ds-btn--primary flex-1 flex items-center justify-center gap-1.5 cursor-pointer text-xs py-2 font-medium"
            >
              <UploadCloud size={14} />
              <span>Upload Local to Cloud</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadAllCloud}
              disabled={isSyncing || isLoading || (overview?.cloudOnlyCount === 0 && overview?.items.every(i => i.category !== 'both_cloud_ahead'))}
              className="ds-btn flex-1 flex items-center justify-center gap-1.5 cursor-pointer text-xs py-2 font-medium bg-[var(--surface-control)] text-[var(--text-primary)] border border-[var(--line-separator)]"
            >
              <DownloadCloud size={14} />
              <span>Download Cloud to Device</span>
            </button>

            <button
              type="button"
              onClick={handleSyncBoth}
              disabled={isSyncing || isLoading}
              className="ds-btn flex items-center justify-center gap-1.5 cursor-pointer text-xs py-2 px-3 bg-[var(--surface-sunken)] text-[var(--text-accent)] border border-[var(--line-separator)]"
              title="Sync both collections safely"
            >
              <ArrowUpDown size={14} />
              <span>Sync Both</span>
            </button>

            <button
              type="button"
              onClick={fetchOverview}
              disabled={isLoading || isSyncing}
              className="ds-icon-btn p-2"
              title="Refresh comparison"
            >
              <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
            </button>
          </div>

          {/* Project List */}
          <div className="flex flex-col gap-1 mt-2">
            <span className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wider">
              Screenplays Comparison
            </span>

            {isLoading ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
                <Loader2 size={16} className="animate-spin" />
                <span>Checking cloud status...</span>
              </div>
            ) : overview?.items.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--text-disabled)]">
                No screenplay projects found locally or in cloud.
              </div>
            ) : (
              <div className="flex flex-col gap-1.5 max-h-[280px] overflow-y-auto pr-1">
                {overview?.items.map((item) => (
                  <div
                    key={item.projectId}
                    className="p-2.5 rounded-lg border flex items-center justify-between text-xs bg-[var(--surface-sunken)] border-[var(--line-separator)]"
                  >
                    <div className="flex flex-col min-w-0 flex-1 mr-2">
                      <span className="font-medium truncate text-[var(--text-primary)]">{item.title}</span>
                      <span className="text-[10px] text-[var(--text-secondary)] truncate">
                        ID: {item.projectId} {item.localRevision ? `• Local r${item.localRevision}` : ''}{' '}
                        {item.cloudRevision ? `• Cloud r${item.cloudRevision}` : ''}
                      </span>
                    </div>

                    <div className="shrink-0">
                      {item.category === 'local_only' && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-[var(--surface-control)] text-[var(--text-accent)]">
                          Local Only
                        </span>
                      )}
                      {item.category === 'cloud_only' && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-[var(--surface-control)] text-[var(--text-secondary)]">
                          Cloud Only
                        </span>
                      )}
                      {item.category === 'both_in_sync' && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-medium text-[var(--green-800)] flex items-center gap-1">
                          <Check size={11} strokeWidth={2.5} />
                          <span>In Sync</span>
                        </span>
                      )}
                      {item.category === 'both_local_ahead' && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-[var(--surface-control)] text-[var(--text-accent)]">
                          Local Ahead
                        </span>
                      )}
                      {item.category === 'both_cloud_ahead' && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-[var(--surface-control)] text-[var(--text-primary)]">
                          Cloud Ahead
                        </span>
                      )}
                      {item.category === 'both_diverged' && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-[rgba(234,88,12,0.2)] text-[#f97316]">
                          Conflict
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3 flex items-center justify-between border-t bg-[var(--surface-chrome)]"
          style={{ borderColor: 'var(--line-separator)' }}
        >
          <span className="text-[11px] text-[var(--text-disabled)]">
            Local SQLite remains primary. Cloud operations run safely in the background.
          </span>
          <button
            type="button"
            onClick={closeInitialSyncModal}
            className="ds-btn ds-btn--quiet cursor-pointer text-xs"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
