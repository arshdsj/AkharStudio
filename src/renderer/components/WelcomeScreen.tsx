/**
 * WelcomeScreen.tsx - Launcher Welcome Screen (v2)
 * Implements Akhar Studio welcome-spec.md and welcome.css.
 */

import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Plus,
  Folder,
  FileText,
  Upload,
  Trash2,
  MoreHorizontal,
  X,
  History,
} from 'lucide-react';
import { Tooltip } from './Tooltip';
import iconSvg from '../../../assets/icon.svg';
import { RecentProject, ProjectLanguage, ScriptProject } from '../../types/screenplay';
import {
  FirstPageThumbnail,
  generateFirstPageThumbnail,
  getCachedThumbnail,
} from '../../core/export/welcomeThumbnail';
import { getTitlePagePreviewMetrics } from '../../core/export/titlePageLayout';
import { IFontMetricsProvider } from '../../core/layout/fontMetrics';
import { DEFAULT_PROJECT_LANGUAGE, normalizeProjectLanguage } from '../../core/model/ProjectModel';
import { APP_VERSION, APP_AUTHOR } from '../../core/version';
import { useModalTransition } from '../hooks/useModalTransition';
import { useI18n } from '../context/I18nContext';

const LAST_BACKUP_STORAGE_KEY = 'akhar_last_backup_at';

export interface WelcomeTemplate {
  id: string;
  name: string;
}

interface WelcomeScreenProps {
  isOpen?: boolean;
  brandingLanguage?: ProjectLanguage;
  logoMode?: 'en' | 'pa' | ProjectLanguage;
  recentProjects: RecentProject[];
  onNewDatabaseProject: () => void;
  onOpenExternalFile: () => void;
  onOpenRecent: (project: RecentProject) => void;
  onRestoreBackup: () => void;
  onExportBackup?: () => void;
  onExportProjectDirectly?: (project: RecentProject, format: 'pdf' | 'fountain' | 'bundle') => void;
  onSaveAsProjectDirectly?: (project: RecentProject) => void;
  onDeleteProjectDirectly?: (project: RecentProject) => void;
  canDismiss?: boolean;
  onDismiss?: () => void;
  lastBackup?: string | Date | null;
  templates?: WelcomeTemplate[];
  onNewFromTemplate?: (templateId: string) => void;
  hasPreviousSession?: boolean;
  previousSessionCount?: number;
  onRestorePreviousSession?: () => void;
  onLoadProjectForPreview?: (project: RecentProject) => Promise<ScriptProject | null>;
  fontMetricsProvider?: IFontMetricsProvider;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function diffDays(isoOrDate: string | Date, now = new Date()): number {
  const date = new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return 0;
  return Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
}

function formatRelDate(iso: string, now = new Date()): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const k = diffDays(date, now);
  if (k <= 0) return 'Today';
  if (k === 1) return 'Yesterday';
  if (k < 7) {
    return date.toLocaleDateString('en-GB', { weekday: 'long' });
  }
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
  if (date.getFullYear() !== now.getFullYear()) {
    opts.year = 'numeric';
  }
  return date.toLocaleDateString('en-GB', opts);
}

function formatAgo(isoOrDate: string | Date): string {
  const k = diffDays(isoOrDate);
  if (k <= 0) return 'today';
  if (k === 1) return 'yesterday';
  if (k < 60) return `${k} days ago`;
  return `${Math.round(k / 30)} months ago`;
}

function getRecencyGroup(iso: string): 'Today' | 'This week' | 'Earlier' {
  const k = diffDays(iso);
  if (k <= 0) return 'Today';
  if (k < 7) return 'This week';
  return 'Earlier';
}

function formatPlural(count: number, singular: string, plural: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? singular : plural}`;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  isOpen = true,
  brandingLanguage,
  logoMode,
  recentProjects,
  onNewDatabaseProject,
  onOpenExternalFile,
  onOpenRecent,
  onRestoreBackup,
  onExportBackup,
  onExportProjectDirectly,
  onSaveAsProjectDirectly,
  onDeleteProjectDirectly,
  canDismiss = true,
  onDismiss = () => {},
  lastBackup: lastBackupProp,
  templates,
  onNewFromTemplate,
  hasPreviousSession = false,
  previousSessionCount = 0,
  onRestorePreviousSession,
  onLoadProjectForPreview,
}) => {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLElement>(null);
  const rowsRef = useRef<HTMLUListElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const menuAnchorRef = useRef<HTMLElement | null>(null);
  const scrimDownRef = useRef(false);
  const dragDepthRef = useRef(0);

  const { mounted, scrimClassName } = useModalTransition(isOpen);

  const [selectedId, setSelectedId] = useState<string | null>(
    recentProjects[0]?.id ?? null
  );
  const [previewThumbnail, setPreviewThumbnail] = useState<FirstPageThumbnail | null>(null);
  const [previewImageError, setPreviewImageError] = useState<boolean>(false);
  const [query, setQuery] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const [storedBackupAt, setStoredBackupAt] = useState<string | null>(() => {
    try {
      return typeof localStorage !== 'undefined'
        ? localStorage.getItem(LAST_BACKUP_STORAGE_KEY)
        : null;
    } catch {
      return null;
    }
  });
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    project: RecentProject;
  } | null>(null);
  const [menuActiveIndex, setMenuActiveIndex] = useState(0);

  const isMac =
    typeof navigator !== 'undefined' &&
    /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
  const modKey = isMac ? '⌘' : 'Ctrl+';

  const effectiveLastBackup =
    lastBackupProp !== undefined ? lastBackupProp : storedBackupAt;

  const showSearch = recentProjects.length > 6;

  const visibleProjects = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return recentProjects;
    return recentProjects.filter((p) =>
      (p.title || 'Untitled Screenplay').toLowerCase().includes(trimmed)
    );
  }, [recentProjects, query]);

  // Keep selectedId valid whenever visibleProjects changes
  useEffect(() => {
    if (visibleProjects.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!visibleProjects.some((p) => p.id === selectedId)) {
      setSelectedId(visibleProjects[0].id);
    }
  }, [visibleProjects, selectedId]);

  const selectedProject = useMemo(
    () => visibleProjects.find((p) => p.id === selectedId) ?? null,
    [visibleProjects, selectedId]
  );

  // Load or generate canonical title-page thumbnail for the selected project
  useEffect(() => {
    setPreviewImageError(false);
    if (!isOpen || !selectedProject) {
      setPreviewThumbnail(null);
      return;
    }

    const cached = getCachedThumbnail(selectedProject);
    if (cached) {
      setPreviewThumbnail(cached);
      return;
    }

    setPreviewThumbnail(null);
    if (!onLoadProjectForPreview) return;

    let cancelled = false;
    const loadAndRender = async () => {
      try {
        const fullProject = await onLoadProjectForPreview(selectedProject);
        if (cancelled || !fullProject) return;
        const thumb = await generateFirstPageThumbnail(fullProject, {
          recentMeta: selectedProject,
        });
        if (!cancelled) {
          setPreviewThumbnail(thumb);
        }
      } catch {
        // Graceful fallback to title-only card if project load fails
      }
    };

    void loadAndRender();
    return () => {
      cancelled = true;
    };
  }, [isOpen, selectedProject, onLoadProjectForPreview]);

  // Focus dialog on mount
  useEffect(() => {
    if (!mounted || !isOpen) return;
    const timer = window.setTimeout(() => {
      dialogRef.current?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [mounted, isOpen]);

  // Global document-level shortcuts (Cmd/Ctrl+N, Cmd/Ctrl+O, Escape)
  useEffect(() => {
    if (!isOpen) return;
    const handleDocKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        onNewDatabaseProject();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        onOpenExternalFile();
        return;
      }
      if (e.key === 'Escape') {
        if (contextMenu) {
          e.stopPropagation();
          setContextMenu(null);
          menuAnchorRef.current?.focus({ preventScroll: true });
          return;
        }
        if (canDismiss) {
          onDismiss();
        }
      }
    };
    document.addEventListener('keydown', handleDocKeyDown);
    return () => document.removeEventListener('keydown', handleDocKeyDown);
  }, [
    isOpen,
    contextMenu,
    canDismiss,
    onDismiss,
    onNewDatabaseProject,
    onOpenExternalFile,
  ]);

  // Close context menu on outside pointerdown
  useEffect(() => {
    if (!contextMenu) return;
    const handleOutside = (e: PointerEvent) => {
      if (
        contextMenuRef.current &&
        !contextMenuRef.current.contains(e.target as Node)
      ) {
        setContextMenu(null);
      }
    };
    document.addEventListener('pointerdown', handleOutside, true);
    return () => document.removeEventListener('pointerdown', handleOutside, true);
  }, [contextMenu]);

  // Focus first menu item when context menu opens
  useEffect(() => {
    if (!contextMenu) return;
    const first = contextMenuRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitem"]'
    );
    first?.focus({ preventScroll: true });
  }, [contextMenu]);

  const openContextMenuAt = (
    clientX: number,
    clientY: number,
    rec: RecentProject,
    anchor: HTMLElement | null = null
  ) => {
    const menuWidth = 232;
    const menuHeight = 260;
    const margin = 8;
    const x = Math.max(
      margin,
      Math.min(clientX, window.innerWidth - menuWidth - margin)
    );
    const y = Math.max(
      margin,
      Math.min(clientY, window.innerHeight - menuHeight - margin)
    );
    menuAnchorRef.current = anchor;
    setMenuActiveIndex(0);
    setContextMenu({ x, y, project: rec });
  };

  const closeContextMenu = () => {
    setContextMenu(null);
    menuAnchorRef.current?.focus({ preventScroll: true });
  };

  const handleBackupClick = () => {
    if (!onExportBackup) return;
    onExportBackup();
    const nowIso = new Date().toISOString();
    setStoredBackupAt(nowIso);
    try {
      localStorage.setItem(LAST_BACKUP_STORAGE_KEY, nowIso);
    } catch {
      // Ignore storage errors in restricted environments
    }
  };

  const selectRowById = (id: string, focusRow = false) => {
    setSelectedId(id);
    if (focusRow) {
      window.requestAnimationFrame(() => {
        const btn = rowsRef.current?.querySelector<HTMLButtonElement>(
          `.lc-row[data-id="${CSS.escape(id)}"]`
        );
        if (btn) {
          btn.focus();
          btn.scrollIntoView({ block: 'nearest' });
        }
      });
    }
  };

  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    const inSearch = e.target === searchInputRef.current;

    if (e.key === '/' && !inSearch && !mod && showSearch) {
      e.preventDefault();
      searchInputRef.current?.focus();
    }
  };

  const handleRowKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
    rec: RecentProject
  ) => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = visibleProjects[Math.min(idx + 1, visibleProjects.length - 1)];
      if (next) selectRowById(next.id, true);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = visibleProjects[Math.max(idx - 1, 0)];
      if (prev) selectRowById(prev.id, true);
      return;
    }
    if (e.key === 'Home') {
      e.preventDefault();
      if (visibleProjects[0]) selectRowById(visibleProjects[0].id, true);
      return;
    }
    if (e.key === 'End') {
      e.preventDefault();
      const last = visibleProjects[visibleProjects.length - 1];
      if (last) selectRowById(last.id, true);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      onOpenRecent(rec);
      return;
    }
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      openContextMenuAt(rect.left + 48, rect.bottom - 8, rec, e.currentTarget);
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (onDeleteProjectDirectly) {
        e.preventDefault();
        onDeleteProjectDirectly(rec);
      }
      return;
    }
    if (
      e.key.length === 1 &&
      !mod &&
      !e.altKey &&
      e.key !== '/' &&
      showSearch
    ) {
      searchInputRef.current?.focus();
    }
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = contextMenuRef.current
      ? Array.from(
          contextMenuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
        )
      : [];
    if (items.length === 0) return;

    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    const go = (nextIdx: number) => {
      setMenuActiveIndex(nextIdx);
      items[nextIdx]?.focus();
    };

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      go((currentIdx + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      go((currentIdx - 1 + items.length) % items.length);
    } else if (e.key === 'Home') {
      e.preventDefault();
      go(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      go(items.length - 1);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      closeContextMenu();
    }
  };

  const hasDraggedFiles = (e: React.DragEvent) =>
    Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files'));

  const handleDragEnter = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
  };

  const handleDragLeave = () => {
    dragDepthRef.current -= 1;
    if (dragDepthRef.current <= 0) {
      dragDepthRef.current = 0;
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOver(false);

    const file = e.dataTransfer.files?.[0] as (File & { path?: string }) | undefined;
    if (file?.path) {
      onOpenRecent({
        id: '',
        source: 'external',
        title: file.name,
        filePath: file.path,
        modifiedAt: new Date(file.lastModified || Date.now()).toISOString(),
        lastOpenedAt: new Date().toISOString(),
      });
    } else {
      onOpenExternalFile();
    }
  };

  if (!mounted) return null;

  const isEmpty = recentProjects.length === 0;
  const shouldGroup = recentProjects.length > 6 && !query.trim();
  const isStaleBackup =
    !effectiveLastBackup || diffDays(effectiveLastBackup) > 14;

  const menuActions: Array<
    | { type: 'sep' }
    | {
        type: 'item';
        id: string;
        label: string;
        icon: React.ReactNode;
        kbd?: string;
        danger?: boolean;
        onSelect: (p: RecentProject) => void;
      }
  > = [
    {
      type: 'item',
      id: 'open',
      label: 'Open screenplay',
      icon: <FileText size={16} strokeWidth={1.3} />,
      kbd: 'Enter',
      onSelect: (p) => onOpenRecent(p),
    },
    ...(onExportProjectDirectly
      ? [
          {
            type: 'item' as const,
            id: 'pdf',
            label: 'Export as PDF…',
            icon: <Upload size={16} strokeWidth={1.4} />,
            onSelect: (p: RecentProject) => onExportProjectDirectly(p, 'pdf'),
          },
          {
            type: 'item' as const,
            id: 'fountain',
            label: 'Export as Fountain…',
            icon: <Upload size={16} strokeWidth={1.4} />,
            onSelect: (p: RecentProject) => onExportProjectDirectly(p, 'fountain'),
          },
          {
            type: 'item' as const,
            id: 'bundle',
            label: 'Export project bundle…',
            icon: <Upload size={16} strokeWidth={1.4} />,
            onSelect: (p: RecentProject) => onExportProjectDirectly(p, 'bundle'),
          },
        ]
      : []),
    ...(onSaveAsProjectDirectly
      ? [
          {
            type: 'item' as const,
            id: 'saveas',
            label: 'Save as…',
            icon: <FileText size={16} strokeWidth={1.3} />,
            onSelect: (p: RecentProject) => onSaveAsProjectDirectly(p),
          },
        ]
      : []),
    ...(onDeleteProjectDirectly
      ? [
          { type: 'sep' as const },
          {
            type: 'item' as const,
            id: 'delete',
            label: 'Delete screenplay',
            icon: <Trash2 size={16} strokeWidth={1.3} />,
            kbd: 'Del',
            danger: true,
            onSelect: (p: RecentProject) => onDeleteProjectDirectly(p),
          },
        ]
      : []),
  ];

  let lastGroup = '';

  return (
    <div
      className={`${scrimClassName} wl-scrim`}
      onMouseDown={(e) => {
        scrimDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && scrimDownRef.current && canDismiss) {
          onDismiss();
        }
      }}
    >
      <section
        ref={dialogRef}
        className={`ds-dialog lc ${isDragOver ? 'is-drop' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Akhar Studio"
        data-state="open"
        data-mode={isEmpty ? 'empty' : 'list'}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* ---- Zone 1: Rail ---- */}
        <aside className="lc-rail">
          <div className="lc-brand">
            <div className="lc-mark">
              <img
                src={iconSvg}
                alt="Akhar Studio"
                className="pointer-events-none select-none"
              />
            </div>
            <div>
              <div className="lc-brand__name">
                {(() => {
                  const lang = normalizeProjectLanguage(
                    brandingLanguage ?? logoMode,
                    DEFAULT_PROJECT_LANGUAGE
                  );
                  if (lang === 'hi-Deva') return 'अक्षर Studio';
                  if (lang === 'en') return 'Akhar Studio';
                  return 'ਅੱਖਰ Studio';
                })()}
              </div>
              <div className="lc-brand__ver">
                <span className="lc-edition">GO</span>
                <span>Version {APP_VERSION}</span>
              </div>
            </div>
          </div>

          <div>
            <h2 className="lc-sec" style={{ marginBottom: 'var(--space-2)' }}>
              Start
            </h2>
            <nav className="lc-nav">
              <button
                type="button"
                className="ds-row ds-row--lead"
                data-act="new"
                onClick={onNewDatabaseProject}
              >
                <Plus size={16} strokeWidth={1.5} />
                <span>New screenplay</span>
                <span className="ds-kbd">{modKey}N</span>
              </button>
              <button
                type="button"
                className="ds-row"
                data-act="openfile"
                onClick={onOpenExternalFile}
              >
                <Folder size={16} strokeWidth={1.3} />
                <span>Open file…</span>
                <span className="ds-kbd">{modKey}O</span>
              </button>
              {onRestorePreviousSession && (() => {
                const isRestoreEligible = Boolean(hasPreviousSession) && previousSessionCount >= 2;
                return (
                  <button
                    type="button"
                    className="ds-row"
                    data-act="restore-session"
                    disabled={!isRestoreEligible}
                    aria-disabled={!isRestoreEligible}
                    tabIndex={!isRestoreEligible ? -1 : undefined}
                    onClick={(e) => {
                      if (!isRestoreEligible) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      onRestorePreviousSession();
                    }}
                    onKeyDown={(e) => {
                      if (!isRestoreEligible) {
                        e.preventDefault();
                        e.stopPropagation();
                      }
                    }}
                    onFocus={(e) => {
                      if (!isRestoreEligible) {
                        e.currentTarget.blur();
                      }
                    }}
                  >
                    <History size={16} strokeWidth={1.3} />
                    <span>Restore Session</span>
                    {isRestoreEligible && (
                      <span className="ds-kbd">
                        {previousSessionCount} tabs
                      </span>
                    )}
                  </button>
                );
              })()}
            </nav>
          </div>

          {templates && templates.length > 0 && onNewFromTemplate && (
            <div>
              <h2 className="lc-sec" style={{ marginBottom: 'var(--space-2)' }}>
                Templates
              </h2>
              <nav className="lc-nav lc-nav--tpl">
                {templates.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="ds-row"
                    onClick={() => onNewFromTemplate(t.id)}
                  >
                    <FileText size={16} strokeWidth={1.3} />
                    <span>{t.name}</span>
                  </button>
                ))}
              </nav>
            </div>
          )}

          <div className="lc-backup">
            <h2 className="lc-sec" style={{ padding: 0 }}>
              Database backup
            </h2>
            <p className="lc-backup__state" aria-live="polite">
              {!effectiveLastBackup ? (
                <>
                  <b>No backup yet.</b> Your screenplays are stored only on this
                  computer.
                </>
              ) : isStaleBackup ? (
                <>
                  <b>Last backup {formatAgo(effectiveLastBackup)}.</b> Worth
                  refreshing before big edits.
                </>
              ) : (
                <>
                  Last backup <b>{formatAgo(effectiveLastBackup)}</b>.
                </>
              )}
            </p>
            <div className="lc-backup__btns">
              {onExportBackup && (
                <button
                  type="button"
                  className="ds-btn"
                  data-act="backup"
                  onClick={handleBackupClick}
                >
                  Back up now
                </button>
              )}
              <button
                type="button"
                className="ds-btn ds-btn--quiet"
                data-act="restore"
                onClick={onRestoreBackup}
              >
                {t('welcome.restoreBackup')}
              </button>
            </div>
          </div>
        </aside>

        {/* ---- Zone 2: Recent List ---- */}
        <section className="lc-list" aria-labelledby="lc-recent">
          <div className="lc-list__head">
            <h2 className="lc-sec" id="lc-recent" style={{ padding: 0 }}>
              Recent
            </h2>
            <span className="lc-count" aria-live="polite">
              {recentProjects.length > 0
                ? query.trim()
                  ? `${visibleProjects.length} of ${recentProjects.length}`
                  : formatPlural(recentProjects.length, 'screenplay', 'screenplays')
                : ''}
            </span>
          </div>

          <div className="lc-search" hidden={!showSearch}>
            <input
              ref={searchInputRef}
              className="ds-input"
              type="search"
              placeholder="Search screenplays"
              aria-label="Search screenplays"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.stopPropagation();
                  setQuery('');
                } else if (e.key === 'ArrowDown' && visibleProjects.length > 0) {
                  e.preventDefault();
                  const targetId =
                    visibleProjects.find((p) => p.id === selectedId)?.id ??
                    visibleProjects[0].id;
                  selectRowById(targetId, true);
                }
              }}
            />
          </div>

          <ul className="lc-rows" ref={rowsRef} role="listbox" aria-labelledby="lc-recent">
            {visibleProjects.length === 0 ? (
              <li className="lc-none" role="presentation">
                No screenplay matches “{query}”.
              </li>
            ) : (
              visibleProjects.map((rec, idx) => {
                const title = rec.title || 'Untitled Screenplay';
                const pages = rec.pageCount ?? 1;
                const dateIso = rec.lastOpenedAt || rec.modifiedAt;
                const relDate = formatRelDate(dateIso);
                const groupLabel = shouldGroup ? getRecencyGroup(dateIso) : '';
                const showGroupHeader = shouldGroup && groupLabel !== lastGroup;
                if (showGroupHeader) {
                  lastGroup = groupLabel;
                }
                const isSelected = rec.id === selectedId;

                return (
                  <React.Fragment key={rec.id}>
                    {showGroupHeader && (
                      <li className="lc-group lc-sec" role="presentation">
                        {groupLabel}
                      </li>
                    )}
                    <li role="presentation">
                      <button
                        type="button"
                        className="lc-row"
                        role="option"
                        data-id={rec.id}
                        aria-selected={isSelected}
                        tabIndex={isSelected ? 0 : -1}
                        onClick={() => setSelectedId(rec.id)}
                        onDoubleClick={() => onOpenRecent(rec)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setSelectedId(rec.id);
                          openContextMenuAt(
                            e.clientX,
                            e.clientY,
                            rec,
                            e.currentTarget
                          );
                        }}
                        onKeyDown={(e) => handleRowKeyDown(e, idx, rec)}
                      >
                        <span className="lc-row__title" title={title}>
                          {title}
                        </span>
                        <span className="lc-row__sub">
                          {relDate
                            ? `${relDate} · ${formatPlural(pages, 'page', 'pages')}`
                            : formatPlural(pages, 'page', 'pages')}
                        </span>
                        <span
                          className="ds-icon-btn lc-row__more"
                          role="button"
                          tabIndex={-1}
                          aria-label={`More actions for ${title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedId(rec.id);
                            const rect = e.currentTarget.getBoundingClientRect();
                            openContextMenuAt(
                              rect.right - 232,
                              rect.bottom + 4,
                              rec,
                              e.currentTarget.closest('.lc-row') as HTMLElement | null
                            );
                          }}
                        >
                          <MoreHorizontal size={16} strokeWidth={1.5} />
                        </span>
                      </button>
                    </li>
                  </React.Fragment>
                );
              })
            )}
          </ul>

          <p className="lc-hint">↑ ↓ browse · Enter open · / search</p>
        </section>

        {/* ---- Zone 3: Stage ---- */}
        <section
          className={`lc-stage ${isEmpty ? 'lc-stage--first' : ''}`}
          aria-live="polite"
        >
          {isEmpty ? (
            <div className="lc-first lc-in">
              <div className="lc-mark lc-mark--lg">
                <img
                  src={iconSvg}
                  alt=""
                  className="pointer-events-none select-none"
                />
              </div>
              <h2>Start your first screenplay</h2>
              <p>
                Type in English letters and get Gurmukhi as you go. Everything
                works offline and stays on this computer.
              </p>
              <div className="lc-first__btns">
                <button
                  type="button"
                  className="ds-btn ds-btn--primary ds-btn--lg"
                  data-act="new"
                  onClick={onNewDatabaseProject}
                >
                  New screenplay
                </button>
                <button
                  type="button"
                  className="ds-btn ds-btn--lg"
                  data-act="openfile"
                  onClick={onOpenExternalFile}
                >
                  Open file…
                </button>
              </div>
              <small>or drop a file anywhere in this window</small>
            </div>
          ) : !selectedProject ? (
            <p className="lc-pick">Select a screenplay to preview it.</p>
          ) : (
            <React.Fragment key={selectedProject.id}>
              <div className="lc-hero lc-in" data-pid={selectedProject.id}>
                {(() => {
                  const tp = previewThumbnail?.titlePage;
                  const metrics = getTitlePagePreviewMetrics(
                    previewThumbnail?.paperSize ?? 'a4',
                    Boolean(tp?.titleImageUrl && !previewImageError)
                  );
                  return (
                    <div
                      className="lc-sheet"
                      style={{ aspectRatio: metrics.aspectRatio }}
                    >
                      <div className="lc-paper" aria-hidden="true">
                        {tp ? (
                          <div
                            className="lc-pg lc-pg--title"
                            data-testid="welcome-title-page-preview"
                            style={{ paddingTop: metrics.topSpacerCqw }}
                          >
                            {tp.titleImageUrl && !previewImageError && (
                              <div className="lc-artwork-wrap">
                                <img
                                  src={tp.titleImageUrl}
                                  alt="Title artwork"
                                  className="lc-artwork"
                                  style={{
                                    maxWidth: metrics.imageMaxWidthPct,
                                    maxHeight: metrics.imageMaxHeightCqw,
                                  }}
                                  onError={() => setPreviewImageError(true)}
                                />
                              </div>
                            )}
                            {tp.titleImageUrl && previewImageError && (
                              <div className="lc-artwork-error" data-testid="welcome-image-error">
                                Artwork unavailable
                              </div>
                            )}
                            <p className="lc-t" lang="pa">
                              {tp.title}
                            </p>
                            <p className="lc-by">{tp.creditLine}</p>
                            {tp.author && <p className="lc-au">{tp.author}</p>}
                            {(tp.rights || tp.contact) && (
                              <div className="lc-bottom">
                                {tp.rights && <p className="lc-rg">{tp.rights}</p>}
                                {tp.contact && <p className="lc-ct">{tp.contact}</p>}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="lc-pg lc-pg--title" data-testid="welcome-title-fallback">
                            <p className="lc-t">
                              {selectedProject.title || 'Untitled Screenplay'}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                <div className="lc-info">
                  <h3
                    className="lc-title"
                    title={selectedProject.title || 'Untitled Screenplay'}
                  >
                    {selectedProject.title || 'Untitled Screenplay'}
                  </h3>
                  <p className="lc-meta">
                    {selectedProject.source === 'external' ? 'File' : 'Database'}
                    {(() => {
                      const d = formatRelDate(
                        selectedProject.lastOpenedAt || selectedProject.modifiedAt
                      );
                      return d ? ` · Edited ${d.toLowerCase()}` : '';
                    })()}
                  </p>
                  <dl className="lc-stats">
                    <div className="lc-stat">
                      <dd>{(selectedProject.pageCount ?? 1).toLocaleString('en-US')}</dd>
                      <dt>
                        {(selectedProject.pageCount ?? 1) === 1 ? 'page' : 'pages'}
                      </dt>
                    </div>
                    <div className="lc-stat">
                      <dd>{(selectedProject.wordCount ?? 0).toLocaleString('en-US')}</dd>
                      <dt>
                        {(selectedProject.wordCount ?? 0) === 1 ? 'word' : 'words'}
                      </dt>
                    </div>
                    {selectedProject.sceneCount != null && (
                      <div className="lc-stat">
                        <dd>{selectedProject.sceneCount.toLocaleString('en-US')}</dd>
                        <dt>
                          {selectedProject.sceneCount === 1 ? 'scene' : 'scenes'}
                        </dt>
                      </div>
                    )}
                  </dl>
                  <div className="lc-open">
                    <button
                      type="button"
                      className="ds-btn ds-btn--primary ds-btn--lg"
                      data-act="open"
                      onClick={() => onOpenRecent(selectedProject)}
                    >
                      Open
                    </button>
                  </div>
                </div>
              </div>

              {(onExportProjectDirectly ||
                onSaveAsProjectDirectly ||
                onDeleteProjectDirectly) && (
                <div className="lc-acts lc-in">
                  <h2 className="lc-sec" style={{ padding: 0 }}>
                    Export and manage
                  </h2>
                  <div className="lc-acts__grid">
                    {onExportProjectDirectly && (
                      <>
                        <button
                          type="button"
                          className="ds-btn"
                          onClick={() =>
                            onExportProjectDirectly(selectedProject, 'pdf')
                          }
                        >
                          Export PDF…
                        </button>
                        <button
                          type="button"
                          className="ds-btn"
                          onClick={() =>
                            onExportProjectDirectly(selectedProject, 'fountain')
                          }
                        >
                          Export Fountain…
                        </button>
                        <button
                          type="button"
                          className="ds-btn"
                          onClick={() =>
                            onExportProjectDirectly(selectedProject, 'bundle')
                          }
                        >
                          Export bundle…
                        </button>
                      </>
                    )}
                    {onSaveAsProjectDirectly && (
                      <button
                        type="button"
                        className="ds-btn"
                        onClick={() => onSaveAsProjectDirectly(selectedProject)}
                      >
                        Save as…
                      </button>
                    )}
                  </div>
                  {onDeleteProjectDirectly && (
                    <button
                      type="button"
                      className="ds-btn ds-btn--quiet ds-btn--danger lc-del"
                      onClick={() => onDeleteProjectDirectly(selectedProject)}
                    >
                      Delete screenplay
                    </button>
                  )}
                </div>
              )}
            </React.Fragment>
          )}
        </section>

        {/* Close button */}
        {canDismiss && (
          <div className="lc-close">
            <Tooltip content="Close (Esc)" position="bottom">
              <button
                type="button"
                className="ds-icon-btn"
                data-act="dismiss"
                aria-label="Close"
                onClick={onDismiss}
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            </Tooltip>
          </div>
        )}

        {/* Quiet bottom-right credit */}
        <p className="lc-credit">Created by {APP_AUTHOR}</p>

        {/* Drop overlay */}
        <div className="lc-drop">Drop to open</div>
      </section>

      {/* Context Menu */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="ds-menu lc-menu"
          role="menu"
          data-state="open"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onKeyDown={handleMenuKeyDown}
        >
          <div className="lc-menu__head">
            {contextMenu.project.title || 'Untitled Screenplay'}
          </div>
          {(() => {
            let actionIdx = -1;
            return menuActions.map((item, idx) => {
              if (item.type === 'sep') {
                return (
                  <div
                    key={`sep-${idx}`}
                    className="ds-menu__sep"
                    role="separator"
                  />
                );
              }
              actionIdx += 1;
              const myIdx = actionIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={`ds-row${item.danger ? ' ds-row--danger' : ''}${
                    menuActiveIndex === myIdx ? ' is-active' : ''
                  }`}
                  onMouseMove={() => setMenuActiveIndex(myIdx)}
                  onClick={() => {
                    const p = contextMenu.project;
                    closeContextMenu();
                    item.onSelect(p);
                  }}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.kbd && <span className="ds-kbd">{item.kbd}</span>}
                </button>
              );
            });
          })()}
        </div>
      )}
    </div>
  );
};
