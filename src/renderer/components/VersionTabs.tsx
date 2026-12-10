import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ScriptDraft } from '../../types/screenplay';

interface VersionTabsProps {
  projectId: string | null;
  projectTitle: string;
  drafts: ScriptDraft[];
  activeDraftId: string;
  onSelectDraft: (draftId: string) => void;
  onCreateDraft: () => void;
  onDeleteDraft?: (draftId: string) => void;
}

const CloseIcon = () => (
  <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M2 2l6 6M8 2l-6 6" />
  </svg>
);

const PlusIcon = () => (
  <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M7 2.5v9M2.5 7h9" />
  </svg>
);

const PenIcon = () => (
  <svg
    className="tb-ico lucide lucide-pencil"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.3"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M10.5 2.5l3 3L5.5 13.5l-3.5.5.5-3.5z" />
  </svg>
);

export const VersionTabs: React.FC<VersionTabsProps> = ({
  projectId,
  projectTitle,
  drafts,
  activeDraftId,
  onSelectDraft,
  onCreateDraft,
  onDeleteDraft,
}) => {
  const listRef = useRef<HTMLDivElement>(null);
  const prevProjectIdRef = useRef<string | null>(projectId);
  const [swapIn, setSwapIn] = useState(false);
  const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null);

  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      setSwapIn(true);
      const timer = setTimeout(() => setSwapIn(false), 180);
      return () => clearTimeout(timer);
    }
  }, [projectId]);

  if (!projectId) {
    return null;
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const chip = (e.target as HTMLElement).closest<HTMLElement>('.tb-chip');
    if (!chip) return;
    const vid = chip.getAttribute('data-vid');
    if (!vid) return;

    const ids = drafts.map((d) => d.id);
    const i = ids.indexOf(vid);
    const n = ids.length;
    if (i < 0 || n === 0) return;

    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (i + 1) % n;
    else if (e.key === 'ArrowLeft') nextIdx = (i - 1 + n) % n;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = n - 1;
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectDraft(vid);
      return;
    } else if (e.key === 'Delete') {
      e.preventDefault();
      const draft = drafts[i];
      if (draft && !draft.isMain && onDeleteDraft) {
        onDeleteDraft(vid);
      }
      return;
    }

    if (nextIdx >= 0) {
      e.preventDefault();
      const nextEl = listRef.current?.querySelector<HTMLElement>(`[data-vid="${CSS.escape(ids[nextIdx])}"]`);
      if (nextEl) {
        listRef.current?.querySelectorAll<HTMLElement>('.tb-chip').forEach((x) => {
          x.tabIndex = -1;
        });
        nextEl.tabIndex = 0;
        nextEl.focus();
      }
    }
  };

  const showTip = (e: React.SyntheticEvent) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]');
    if (!target) return;
    const text = target.getAttribute('data-tip');
    if (!text) return;
    const r = target.getBoundingClientRect();
    setTip({
      text,
      left: Math.max(8, r.left + r.width / 2),
      top: r.bottom + 6,
    });
  };

  const hideTip = () => setTip(null);

  return (
    <div
      className="tb-versions"
      role="group"
      aria-label={`Versions of ${projectTitle}`}
      onPointerOver={showTip}
      onPointerOut={hideTip}
      onFocus={showTip}
      onBlur={hideTip}
    >
      <span className="tb-vlabel" title={`Versions of ${projectTitle}`}>
        Versions:
      </span>

      <div
        ref={listRef}
        className="tb-vlist"
        role="tablist"
        id="tb-versions"
        aria-label={`Versions of ${projectTitle}`}
        aria-labelledby={`tb-p-${projectId}`}
        data-swap={swapIn ? 'in' : undefined}
        onKeyDown={handleKeyDown}
      >
        {drafts.map((draft) => {
          const isActive = draft.id === activeDraftId;
          const isMaster = Boolean(draft.isMain);
          return (
            <div
              key={draft.id}
              className="tb-chip"
              role="tab"
              data-vid={draft.id}
              data-master={isMaster ? '' : undefined}
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              title={draft.name}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest('[data-close]')) {
                  if (!isMaster && onDeleteDraft) {
                    onDeleteDraft(draft.id);
                  }
                  return;
                }
                if (!isActive) {
                  onSelectDraft(draft.id);
                }
              }}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  if (!isMaster && onDeleteDraft) {
                    onDeleteDraft(draft.id);
                  }
                }
              }}
            >
              {isMaster && <PenIcon />}
              <span className="tb-chip__name">{draft.name}</span>
              {!isMaster && (
                <span
                  className="tb-x"
                  role="button"
                  tabIndex={-1}
                  data-close
                  aria-label={`Close ${draft.name}`}
                >
                  <CloseIcon />
                </span>
              )}
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="tb-vnew"
        aria-label="New version"
        data-tip="New version"
        onClick={onCreateDraft}
      >
        <PlusIcon />
      </button>

      {tip &&
        createPortal(
          <div
            className="tb-tip"
            role="tooltip"
            data-on=""
            style={{
              left: `${tip.left}px`,
              top: `${tip.top}px`,
              transform: 'translateX(-50%)',
            }}
          >
            {tip.text}
          </div>,
          document.body
        )}
    </div>
  );
};
