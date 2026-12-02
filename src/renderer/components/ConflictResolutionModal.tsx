/**
 * ConflictResolutionModal.tsx - Non-Destructive Screenplay Conflict Resolution Dialog
 * Baseline: Phase 4 Single-User Cloud Synchronisation
 *
 * Guarantees zero data loss: allows the user to choose between keeping local edits,
 * accepting the remote cloud revision, or saving a distinct duplicate copy.
 */

import React, { useState } from 'react';
import { X, AlertTriangle, Cloud, Laptop, Loader2 } from 'lucide-react';
import { useCloudSync } from '../context/CloudSyncContext';
import { ConflictResolutionChoice } from '../../types/sync';
import { ProjectSnapshot } from '../../main/cloud/ProjectSnapshotManager';

export const ConflictResolutionModal: React.FC = () => {
  const { isConflictModalOpen, activeConflict, resolveConflict, closeConflictModal } = useCloudSync();
  const [isResolving, setIsResolving] = useState(false);
  const [selectedChoice, setSelectedChoice] = useState<ConflictResolutionChoice>('save_duplicate');
  const [error, setError] = useState<string | null>(null);

  if (!isConflictModalOpen || !activeConflict) {
    return null;
  }

  let localSnapshot: ProjectSnapshot | null = null;
  let remoteSnapshot: ProjectSnapshot | null = null;

  try {
    localSnapshot = JSON.parse(activeConflict.localSnapshotJson);
  } catch {
    // ignore
  }

  try {
    remoteSnapshot = JSON.parse(activeConflict.remoteSnapshotJson);
  } catch {
    // ignore
  }

  const handleResolve = async () => {
    setIsResolving(true);
    setError(null);
    try {
      const success = await resolveConflict(activeConflict.id, selectedChoice);
      if (!success) {
        setError('Failed to resolve conflict. Please try again.');
      }
    } catch (err: any) {
      setError(err?.message || 'Conflict resolution failed.');
    } finally {
      setIsResolving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs select-none"
      onClick={closeConflictModal}
    >
      <div
        className="w-full max-w-xl rounded-xl border flex flex-col overflow-hidden shadow-2xl"
        style={{
          background: 'var(--surface-chrome)',
          borderColor: 'var(--line-separator)',
          color: 'var(--text-primary)',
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
              style={{ background: 'rgba(234, 88, 12, 0.15)', color: '#f97316' }}
            >
              <AlertTriangle size={18} />
            </div>
            <div>
              <h3 className="font-semibold text-base leading-tight">Screenplay Conflict Detected</h3>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Changes were saved on another device. Both versions have been safely preserved.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeConflictModal}
            className="ds-icon-btn text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            title="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 flex flex-col gap-4">
          {error && (
            <div
              className="p-3 rounded text-xs text-[var(--text-danger)] flex items-center gap-2"
              style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.2)' }}
            >
              <AlertTriangle size={14} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Version Cards Comparison */}
          <div className="grid grid-cols-2 gap-3 text-xs">
            {/* Local Version */}
            <div
              className="p-3.5 rounded-lg border flex flex-col gap-2"
              style={{ background: 'var(--surface-sunken)', borderColor: 'var(--line-separator)' }}
            >
              <div className="flex items-center justify-between font-semibold">
                <span className="flex items-center gap-1.5" style={{ color: 'var(--text-accent)' }}>
                  <Laptop size={14} />
                  <span>This Device</span>
                </span>
                <span className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-[var(--surface-control)]">
                  r{activeConflict.localRevision}
                </span>
              </div>
              <div className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                <span className="truncate font-medium text-[var(--text-primary)]">
                  {localSnapshot?.title || 'Screenplay'}
                </span>
                <span>Drafts: {localSnapshot?.project?.drafts?.length || 1}</span>
                <span>Active Draft: {localSnapshot?.project?.activeDraftId || 'Master'}</span>
              </div>
            </div>

            {/* Remote Cloud Version */}
            <div
              className="p-3.5 rounded-lg border flex flex-col gap-2"
              style={{ background: 'var(--surface-sunken)', borderColor: 'var(--line-separator)' }}
            >
              <div className="flex items-center justify-between font-semibold">
                <span className="flex items-center gap-1.5" style={{ color: 'var(--green-800)' }}>
                  <Cloud size={14} />
                  <span>Cloud Version</span>
                </span>
                <span className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-[var(--surface-control)]">
                  r{activeConflict.remoteRevision}
                </span>
              </div>
              <div className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                <span className="truncate font-medium text-[var(--text-primary)]">
                  {remoteSnapshot?.title || 'Screenplay'}
                </span>
                <span>Drafts: {remoteSnapshot?.project?.drafts?.length || 1}</span>
                <span>Active Draft: {remoteSnapshot?.project?.activeDraftId || 'Master'}</span>
              </div>
            </div>
          </div>

          {/* Decision Choices */}
          <div className="flex flex-col gap-2 mt-1">
            <span className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wider">
              Select Resolution:
            </span>

            {/* Option 1: Save Duplicate Copy (Recommended) */}
            <label
              className={`p-3 rounded-lg border flex items-start gap-3 cursor-pointer transition-colors ${
                selectedChoice === 'save_duplicate' ? 'border-[var(--text-accent)] bg-[var(--surface-control)]' : 'border-[var(--line-separator)] bg-transparent hover:bg-[var(--surface-sunken)]'
              }`}
            >
              <input
                type="radio"
                name="conflict-choice"
                checked={selectedChoice === 'save_duplicate'}
                onChange={() => setSelectedChoice('save_duplicate')}
                className="mt-0.5"
              />
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center gap-1.5 font-medium text-sm">
                  <span>Save Separate Duplicate Copy</span>
                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-[var(--green-800)] text-black font-semibold">
                    Recommended
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  Forks this device's edits into a new screenplay copy (<code>(Conflict Copy)</code>) so nothing is lost, and updates this project to the latest cloud version.
                </p>
              </div>
            </label>

            {/* Option 2: Keep This Device's Version */}
            <label
              className={`p-3 rounded-lg border flex items-start gap-3 cursor-pointer transition-colors ${
                selectedChoice === 'keep_local' ? 'border-[var(--text-accent)] bg-[var(--surface-control)]' : 'border-[var(--line-separator)] bg-transparent hover:bg-[var(--surface-sunken)]'
              }`}
            >
              <input
                type="radio"
                name="conflict-choice"
                checked={selectedChoice === 'keep_local'}
                onChange={() => setSelectedChoice('keep_local')}
                className="mt-0.5"
              />
              <div className="flex flex-col gap-0.5">
                <span className="font-medium text-sm">Keep This Device's Version</span>
                <p className="text-xs text-[var(--text-secondary)]">
                  Advances the cloud revision to a newer version with this device's changes.
                </p>
              </div>
            </label>

            {/* Option 3: Use Cloud Version */}
            <label
              className={`p-3 rounded-lg border flex items-start gap-3 cursor-pointer transition-colors ${
                selectedChoice === 'keep_remote' ? 'border-[var(--text-accent)] bg-[var(--surface-control)]' : 'border-[var(--line-separator)] bg-transparent hover:bg-[var(--surface-sunken)]'
              }`}
            >
              <input
                type="radio"
                name="conflict-choice"
                checked={selectedChoice === 'keep_remote'}
                onChange={() => setSelectedChoice('keep_remote')}
                className="mt-0.5"
              />
              <div className="flex flex-col gap-0.5">
                <span className="font-medium text-sm">Use Cloud Version</span>
                <p className="text-xs text-[var(--text-secondary)]">
                  Replaces this device's local project with the version saved in the cloud.
                </p>
              </div>
            </label>
          </div>
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3.5 flex items-center justify-between border-t bg-[var(--surface-chrome)]"
          style={{ borderColor: 'var(--line-separator)' }}
        >
          <button
            type="button"
            onClick={closeConflictModal}
            disabled={isResolving}
            className="ds-btn ds-btn--quiet cursor-pointer text-xs"
          >
            Decide Later
          </button>

          <button
            type="button"
            onClick={handleResolve}
            disabled={isResolving}
            className="ds-btn ds-btn--primary flex items-center gap-1.5 cursor-pointer text-xs font-semibold px-4 py-2"
          >
            {isResolving ? (
              <>
                <Loader2 size={13} className="animate-spin" />
                <span>Applying Decision...</span>
              </>
            ) : (
              <span>Confirm & Resolve</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
