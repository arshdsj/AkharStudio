/**
 * ConflictResolutionModal.tsx - Non-Destructive Screenplay Conflict Resolution Dialog
 * Baseline: Phase 4 Single-User Cloud Synchronisation
 *
 * Guarantees zero data loss: allows the user to choose between keeping local edits,
 * accepting the remote cloud revision, or saving a distinct duplicate copy.
 */

import React, { useState, useEffect, useRef, useId, useCallback } from 'react';
import { X } from 'lucide-react';
import { useCloudSync } from '../context/CloudSyncContext';
import { ConflictResolutionChoice } from '../../types/sync';
import { useModalTransition } from '../hooks/useModalTransition';
import { useHidePersistentHints } from '../hooks/useHidePersistentHints';

const CHOICE_ORDER: ConflictResolutionChoice[] = ['save_duplicate', 'keep_local', 'use_cloud' as any].map(
  (c) => (c === 'use_cloud' ? 'keep_remote' : c)
) as ConflictResolutionChoice[];

interface ComparisonRow {
  label: string;
  local: string | number;
  cloud: string | number;
}

export const ConflictResolutionModal: React.FC = () => {
  const { isConflictModalOpen, activeConflict, resolveConflict, closeConflictModal } = useCloudSync();
  const hideHints = useHidePersistentHints();

  const isOpen = isConflictModalOpen && !!activeConflict;
  const { mounted, scrimClassName } = useModalTransition(isOpen);

  const [cachedConflict, setCachedConflict] = useState(activeConflict);
  useEffect(() => {
    if (activeConflict) {
      setCachedConflict(activeConflict);
    }
  }, [activeConflict]);

  const conflict = activeConflict || cachedConflict;

  const [isResolving, setIsResolving] = useState(false);
  const [selectedChoice, setSelectedChoice] = useState<ConflictResolutionChoice>('save_duplicate');
  const [error, setError] = useState<string | null>(null);

  const uid = useId();
  const titleId = `${uid}-title`;
  const subId = `${uid}-sub`;
  const labelId = `${uid}-label`;

  const dialogRef = useRef<HTMLDivElement>(null);
  const compareRef = useRef<HTMLDivElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Record<ConflictResolutionChoice, HTMLDivElement | null>>({
    save_duplicate: null,
    keep_local: null,
    keep_remote: null,
  });
  const lastFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    setError(null);
    setSelectedChoice('save_duplicate');
    setIsResolving(false);
  }, [activeConflict?.id]);

  // Manage focus on open/close
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      lastFocusRef.current = document.activeElement as HTMLElement | null;
      wasOpenRef.current = true;
      requestAnimationFrame(() => {
        dialogRef.current?.removeAttribute('data-kbd');
        optionRefs.current[selectedChoice]?.focus();
      });
    } else if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prev = lastFocusRef.current;
      if (prev && typeof prev.focus === 'function') {
        try {
          prev.focus();
        } catch {
          // ignore
        }
      }
    }
  }, [isOpen]);

  const handleLater = useCallback(() => {
    if (isResolving) return;
    closeConflictModal();
  }, [isResolving, closeConflictModal]);

  // Document-level Esc handler so it works even if focus fell to <body>
  useEffect(() => {
    if (!isOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleLater();
      }
    };
    document.addEventListener('keydown', onEsc, true);
    return () => document.removeEventListener('keydown', onEsc, true);
  }, [isOpen, handleLater]);

  // Set truncation tooltips ONLY when text overflows and hints are not hidden
  const updateTruncationTitles = useCallback(() => {
    const container = compareRef.current;
    if (!container) return;
    const spans = container.querySelectorAll<HTMLSpanElement>('.cf-v > span');
    spans.forEach((span) => {
      if (!hideHints && span.scrollWidth > span.clientWidth) {
        span.title = span.textContent || '';
      } else {
        span.removeAttribute('title');
      }
    });
  }, [hideHints]);

  useEffect(() => {
    if (!mounted) return;
    updateTruncationTitles();
    window.addEventListener('resize', updateTruncationTitles);
    return () => window.removeEventListener('resize', updateTruncationTitles);
  }, [mounted, conflict?.id, hideHints, updateTruncationTitles]);

  if (!mounted || !conflict) {
    return null;
  }

  let localSnapshot: any = null;
  let remoteSnapshot: any = null;

  try {
    localSnapshot = JSON.parse(conflict.localSnapshotJson);
  } catch {
    // ignore
  }

  try {
    remoteSnapshot = JSON.parse(conflict.remoteSnapshotJson);
  } catch {
    // ignore
  }

  const localProject = localSnapshot?.project ?? (Array.isArray(localSnapshot?.drafts) ? localSnapshot : null);
  const localActiveDraft = localProject?.drafts?.find((d: any) => d.id === localProject?.activeDraftId);
  const remoteProject = remoteSnapshot?.project ?? (Array.isArray(remoteSnapshot?.drafts) ? remoteSnapshot : null);
  const remoteActiveDraft = remoteProject?.drafts?.find((d: any) => d.id === remoteProject?.activeDraftId);

  const localName = localProject?.title || localSnapshot?.title || 'Screenplay';
  const remoteName =
    remoteProject?.title ||
    remoteSnapshot?.title ||
    (remoteSnapshot?.note ? 'Deleted / Pre-Deletion State' : 'Screenplay');

  const localDrafts = localProject?.drafts?.length || 1;
  const remoteDrafts = remoteProject
    ? remoteProject.drafts?.length || 1
    : remoteSnapshot?.note
    ? 'Deleted locally / Archived in cloud'
    : 1;

  const localActive = localActiveDraft?.name || localProject?.activeDraftId || 'Master';
  const remoteActive = remoteProject
    ? remoteActiveDraft?.name || remoteProject.activeDraftId || 'Master'
    : '—';

  const rows: ComparisonRow[] = [
    { label: 'Name', local: localName, cloud: remoteName },
    { label: 'Drafts', local: localDrafts, cloud: remoteDrafts },
    { label: 'Active draft', local: localActive, cloud: remoteActive },
  ];

  const handleResolve = async () => {
    if (isResolving) return;
    setIsResolving(true);
    setError(null);
    try {
      const res = await resolveConflict(conflict.id, selectedChoice);
      if (!res.success) {
        setError(res.error || 'Failed to resolve conflict. Please try again.');
        setIsResolving(false);
        requestAnimationFrame(() => confirmBtnRef.current?.focus());
      } else {
        setIsResolving(false);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to resolve conflict. Please try again.');
      setIsResolving(false);
      requestAnimationFrame(() => confirmBtnRef.current?.focus());
    }
  };

  const selectChoice = (choice: ConflictResolutionChoice, focusOption = false) => {
    if (isResolving) return;
    setSelectedChoice(choice);
    if (focusOption) {
      optionRefs.current[choice]?.focus();
    }
  };

  const handleScrimKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    dialogRef.current?.setAttribute('data-kbd', '');

    if (e.key === 'Tab') {
      const dlg = dialogRef.current;
      if (!dlg) return;
      const focusables = Array.from(
        dlg.querySelectorAll<HTMLElement>('button:not([disabled]), [role="radio"][tabindex="0"]')
      ).filter((el) => el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const handleOptionKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, current: ConflictResolutionChoice) => {
    if (isResolving) return;
    const idx = CHOICE_ORDER.indexOf(selectedChoice);
    let next: ConflictResolutionChoice | null = null;

    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      next = CHOICE_ORDER[(idx + 1) % CHOICE_ORDER.length];
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      next = CHOICE_ORDER[(idx + CHOICE_ORDER.length - 1) % CHOICE_ORDER.length];
    } else if (e.key === 'Home') {
      next = CHOICE_ORDER[0];
    } else if (e.key === 'End') {
      next = CHOICE_ORDER[CHOICE_ORDER.length - 1];
    } else if (e.key === ' ') {
      next = current;
    }

    if (next) {
      e.preventDefault();
      selectChoice(next, true);
    }
    // Enter on a radio option intentionally does NOT confirm
  };

  return (
    <div
      className={scrimClassName}
      onPointerDown={() => dialogRef.current?.removeAttribute('data-kbd')}
      onKeyDown={handleScrimKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          handleLater();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="ds-dialog cf"
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subId}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="cf-head">
          <div className="cf-head__txt">
            <h2 className="cf-title" id={titleId}>
              Screenplay Conflict Detected
            </h2>
            <p className="cf-sub" id={subId}>
              Changes were saved on another device. Both versions have been safely preserved.
            </p>
          </div>
          <button
            type="button"
            className="ds-icon-btn"
            onClick={handleLater}
            disabled={isResolving}
            title={hideHints ? undefined : 'Close'}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </header>

        {/* Body */}
        <div className="cf-body">
          {/* Comparison Block */}
          <div className="cf-compare" ref={compareRef}>
            <div className="cf-k" aria-hidden="true" />
            <div className="cf-col">
              <span>This device</span>
              <span className="cf-rev" title={hideHints ? undefined : undefined}>
                r{conflict.localRevision}
              </span>
            </div>
            <div className="cf-col">
              <span>Cloud version</span>
              <span className="cf-rev">r{conflict.remoteRevision}</span>
            </div>

            {rows.map((row) => {
              const isDiff = String(row.local) !== String(row.cloud);
              return (
                <React.Fragment key={row.label}>
                  <div className="cf-k">{row.label}</div>
                  <div className="cf-v" {...(isDiff ? { 'data-diff': '' } : {})}>
                    <span>{row.local}</span>
                  </div>
                  <div className="cf-v" {...(isDiff ? { 'data-diff': '' } : {})}>
                    <span>{row.cloud}</span>
                  </div>
                </React.Fragment>
              );
            })}
          </div>

          {/* Resolution Section */}
          <div className="cf-label" id={labelId}>
            Select resolution
          </div>

          <div className="cf-opts" role="radiogroup" aria-labelledby={labelId}>
            {/* Option 1: Save Separate Duplicate Copy (Recommended) */}
            <div
              ref={(el) => {
                optionRefs.current.save_duplicate = el;
              }}
              className="cf-opt"
              role="radio"
              aria-checked={selectedChoice === 'save_duplicate'}
              aria-disabled={isResolving}
              tabIndex={selectedChoice === 'save_duplicate' ? 0 : -1}
              onClick={() => selectChoice('save_duplicate', true)}
              onKeyDown={(e) => handleOptionKeyDown(e, 'save_duplicate')}
            >
              <span className="cf-radio" aria-hidden="true" />
              <div className="cf-opt__main">
                <div className="cf-opt__title">
                  <span>Save Separate Duplicate Copy</span>
                  <span className="cf-rec">Recommended</span>
                </div>
                <p className="cf-opt__help">
                  Forks this device&rsquo;s edits into a new screenplay copy (<code>Conflict Copy</code>) so nothing is
                  lost, and updates this project to the latest cloud version.
                </p>
              </div>
            </div>

            {/* Option 2: Keep This Device's Version */}
            <div
              ref={(el) => {
                optionRefs.current.keep_local = el;
              }}
              className="cf-opt"
              role="radio"
              aria-checked={selectedChoice === 'keep_local'}
              aria-disabled={isResolving}
              tabIndex={selectedChoice === 'keep_local' ? 0 : -1}
              onClick={() => selectChoice('keep_local', true)}
              onKeyDown={(e) => handleOptionKeyDown(e, 'keep_local')}
            >
              <span className="cf-radio" aria-hidden="true" />
              <div className="cf-opt__main">
                <div className="cf-opt__title">
                  <span>Keep This Device&rsquo;s Version</span>
                </div>
                <p className="cf-opt__help">
                  Advances the cloud revision to a newer version with this device&rsquo;s changes.
                </p>
              </div>
            </div>

            {/* Option 3: Use Cloud Version */}
            <div
              ref={(el) => {
                optionRefs.current.keep_remote = el;
              }}
              className="cf-opt"
              role="radio"
              aria-checked={selectedChoice === 'keep_remote'}
              aria-disabled={isResolving}
              tabIndex={selectedChoice === 'keep_remote' ? 0 : -1}
              onClick={() => selectChoice('keep_remote', true)}
              onKeyDown={(e) => handleOptionKeyDown(e, 'keep_remote')}
            >
              <span className="cf-radio" aria-hidden="true" />
              <div className="cf-opt__main">
                <div className="cf-opt__title">
                  <span>Use Cloud Version</span>
                </div>
                <p className="cf-opt__help">
                  Replaces this device&rsquo;s local project with the version saved in the cloud.
                </p>
              </div>
            </div>
          </div>

          {/* Quiet error line above footer */}
          {error && (
            <p className="cf-error" role="alert" data-state="open">
              {error}
            </p>
          )}
        </div>

        {/* Footer */}
        <footer className="cf-foot">
          <button
            type="button"
            className="ds-btn ds-btn--quiet"
            onClick={handleLater}
            disabled={isResolving}
          >
            Decide Later
          </button>

          <button
            ref={confirmBtnRef}
            type="button"
            className="ds-btn ds-btn--primary"
            onClick={handleResolve}
            disabled={isResolving}
            aria-busy={isResolving}
          >
            {isResolving ? (
              <>
                <span className="cf-spin" aria-hidden="true" />
                Resolving…
              </>
            ) : (
              'Confirm & Resolve'
            )}
          </button>
        </footer>
      </div>
    </div>
  );
};
