/**
 * App.tsx - Main Screenplay Application Shell (UI-01, UI-02, UI-03, UI-05, VIS-01, SAVE-01, REL-01)
 */

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { HeaderRow1 } from './components/HeaderRow1';
import { HeaderRow2 } from './components/HeaderRow2';
import { ScreenplayCanvas } from './components/ScreenplayCanvas';
import { LeftSidebar } from './components/LeftSidebar';
import { LeftFormattingToolbar } from './components/LeftFormattingToolbar';
import { UndoRedoPill } from './components/UndoRedoPill';
import { RightFormattingToolbar } from './components/RightFormattingToolbar';
import { StatusChip } from './components/StatusChip';
import { WelcomeScreen } from './components/WelcomeScreen';
import { ProjectLibraryModal } from './components/ProjectLibraryModal';
import { RecoveryModal } from './components/RecoveryModal';
import { HelpShortcutsModal } from './components/HelpShortcutsModal';
import { ExportModal } from './components/ExportModal';
import { ContdPromptModal } from './components/ContdPromptModal';
import { CustomDictionaryModal } from './components/CustomDictionaryModal';
import { DiagnosticModal } from './components/DiagnosticModal';
import { VirtualGurmukhiKeyboard } from './components/VirtualGurmukhiKeyboard';
import { ProseMirrorEditorHandle } from './components/ProseMirrorEditor';
import { globalCustomDict, globalUserDict } from '../core/transliteration/defaultEngine';
import { globalDiagnosticRecorder } from '../core/diagnostics/diagnosticRecorder';

import {
  ScriptProject,
  ScriptDraft,
  SaveStatus,
  ProjectSource,
  RecentProject,
  RecoverySnapshot,
  SessionRecoveryCheckpoint,
  ScreenplayBlock,
  ScreenplayBlockType,
  TitleMetadata,
  PaperSize,
  ContdSetting,
  ProjectLanguage,
} from '../types/screenplay';
import { PaginationResult } from '../core/layout/paginationEngine';

import {
  createDefaultProject,
  createScriptVersion,
  getNextVersionNumber,
  deleteDraft,
  getActiveDraft,
  updateProjectTitle,
  calculateScreenplayStats,
  DEFAULT_PROJECT_LANGUAGE,
  normalizeProjectLanguage,
  projectLanguageToInputMode,
  inputModeToProjectLanguage,
  ShortInputMode,
} from '../core/model/ProjectModel';
import { exportToPlainText } from '../core/export/textExporter';
import { exportToFountain } from '../core/export/fountainExporter';
import { importFromFountain } from '../core/export/fountainImporter';
import { exportProjectBundle, importProjectBundle } from '../core/storage/projectBundle';
import { AboutModal } from './components/AboutModal';
import { AccountModal } from './components/AccountModal';
import { CloudAuthProvider, useCloudAuth } from './context/CloudAuthContext';
import { CloudSyncProvider, useCloudSync } from './context/CloudSyncContext';
import { ConflictResolutionModal } from './components/ConflictResolutionModal';
import { InitialSyncModal } from './components/InitialSyncModal';
import { CloseConfirmationModal } from './components/CloseConfirmationModal';
import { ExitProgressOverlay } from './components/ExitProgressOverlay';
import { CreateVersionModal } from './components/CreateVersionModal';
import { SwitchVersionModal } from './components/SwitchVersionModal';
import { RemoveVersionModal } from './components/RemoveVersionModal';
import { PasteConvertModal } from './components/PasteConvertModal';
import { DirectPastePromptModal } from './components/DirectPastePromptModal';
import { ExportPdfOptions, ExportSceneItem, ScopedExportOptions } from './components/ExportModal';
import { extractScenes, filterDraftBySceneIds } from '../core/model/sceneManager';
import {
  getActiveDraftFromProject,
  resolveAndPaginateExportDocument,
} from '../core/export/exportPipeline';
import { invalidateProjectThumbnailCache } from '../core/export/welcomeThumbnail';
import { FindBar } from './components/FindBar';
import { SearchState } from '../core/editor/searchPlugin';
import { HighlightCharactersSetting } from '../types/screenplay';
import { getStoredTheme, setTheme as applyAndSaveTheme, ThemeMode } from './utils/theme';
import { applyHidePersistentHints } from './hooks/useHidePersistentHints';
import { DEFAULT_APP_SETTINGS, normalizeAppSettings } from '../core/settings/settingsDefaults';
import { AppSettings } from '../types/settings';
import { SettingsModal } from './settings/SettingsWindowApp';
import {
  PaginationEngineSetting,
  getStoredPaginationEngine,
  setStoredPaginationEngine,
} from './utils/paginationSetting';
import {
  getProjectPagePosition,
  saveProjectPagePosition,
  resolveTargetBlockForRestoration,
} from './utils/lastPageStorage';
import {
  loadPersistedTabsState,
  savePersistedTabsState,
  PerProjectTabState,
  PersistedTabsState,
} from './utils/tabStorage';
import { ProjectTabItem } from './components/ProjectTabs';

interface TabSession {
  project: ScriptProject;
  projectSource: ProjectSource;
  currentFilePath: string | null;
  saveStatus: SaveStatus;
  lastSavedRevision: number;
  history: ScriptProject[];
  future: ScriptProject[];
  zoom: number;
  scrollTop: number;
  isTitlePageExpanded?: boolean;
}

export const AppContent: React.FC = () => {
  const { authState, user: cloudUser } = useCloudAuth();
  const { status: cloudSyncStatus } = useCloudSync();
  const cloudSyncStatusRef = useRef(cloudSyncStatus);
  cloudSyncStatusRef.current = cloudSyncStatus;
  const prevAuthActorRef = useRef<string | null | undefined>(undefined);
  const [project, setProject] = useState<ScriptProject>(() => createDefaultProject());
  const [projectSource, setProjectSource] = useState<ProjectSource>('database');
  const [currentFilePath, setCurrentFilePath] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('clean');
  const [lastSavedAt, setLastSavedAt] = useState<number>(() => Date.now());
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [recoverySnapshot, setRecoverySnapshot] = useState<RecoverySnapshot | SessionRecoveryCheckpoint | null>(null);

  // Autosave configuration & persistence (Stage 1.B)
  const [autosaveEnabled, setAutosaveEnabled] = useState<boolean>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('akhar_autosave_enabled');
      if (saved !== null) return saved === 'true';
    }
    return true; // Enabled by default for new installations
  });

  // Close Confirmation state (Stage 1.D)
  const [isCloseModalOpen, setIsCloseModalOpen] = useState<boolean>(false);
  const [isClosingSave, setIsClosingSave] = useState<boolean>(false);
  const [closeSaveError, setCloseSaveError] = useState<string | null>(null);
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null);
  const [exitProgress, setExitProgress] = useState<{ open: boolean; saving: boolean; syncing: boolean }>({
    open: false,
    saving: false,
    syncing: false,
  });

  // Multi-project tab state
  const [openTabIds, setOpenTabIds] = useState<string[]>([]);
  const [previousSession, setPreviousSession] = useState<PersistedTabsState | null>(null);
  const tabSessionsRef = useRef<Record<string, TabSession>>({});
  const openTabIdsRef = useRef<string[]>([]);
  openTabIdsRef.current = openTabIds;

  // Script Version Management state (Stage 2)
  const [isCreateVersionModalOpen, setIsCreateVersionModalOpen] = useState<boolean>(false);
  const [isSwitchVersionModalOpen, setIsSwitchVersionModalOpen] = useState<boolean>(false);
  const [pendingTargetVersionId, setPendingTargetVersionId] = useState<string | null>(null);
  const [draftToRemove, setDraftToRemove] = useState<ScriptDraft | null>(null);

  // Application Theme & Settings Dialog state
  const [theme, setThemeState] = useState<ThemeMode>(() => getStoredTheme());
  const [settingsModalOpen, setSettingsModalOpen] = useState<boolean>(false);
  const [appSettings, setAppSettings] = useState<AppSettings>(() => DEFAULT_APP_SETTINGS);

  const applySettingsSnapshot = useCallback((raw: unknown) => {
    const next = normalizeAppSettings(raw);
    setAppSettings(next);
    applyHidePersistentHints(next.general.hidePersistentHints);
    setDefaultProjectLanguage(next.general.defaultLanguage);
    setShowWordCount(next.general.showWordCount);
    setAutosaveEnabled(next.general.autosaveEnabled);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('akhar_show_word_count', String(next.general.showWordCount));
      localStorage.setItem('akhar_autosave_enabled', String(next.general.autosaveEnabled));
    }

    const prefersLight =
      next.general.matchSystem &&
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: light)').matches;
    const effectiveTheme: ThemeMode = prefersLight
      ? 'light'
      : next.general.matchSystem && next.general.theme === 'light'
      ? 'dark'
      : next.general.theme;
    setThemeState(applyAndSaveTheme(effectiveTheme));

    setProject((prev) =>
      prev.settings.paperSize === next.general.paperSize
        ? prev
        : { ...prev, settings: { ...prev.settings, paperSize: next.general.paperSize } }
    );
  }, []);

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.getAllSettings) return;
    let mounted = true;
    api.getAllSettings().then((loaded) => {
      if (mounted) applySettingsSnapshot(loaded);
    }).catch(() => {});
    return () => {
      mounted = false;
    };
  }, [applySettingsSnapshot]);

  useEffect(() => {
    if (!appSettings.general.matchSystem || typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => applySettingsSnapshot(appSettings);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [appSettings, applySettingsSnapshot]);

  // Welcome Screen & Launch state (Requirement 6 & 8)
  const [isWelcomeOpen, setIsWelcomeOpen] = useState<boolean>(true);
  const [defaultProjectLanguage, setDefaultProjectLanguage] = useState<ProjectLanguage>(
    DEFAULT_PROJECT_LANGUAGE
  );

  // UI state
  const [zoom, setZoom] = useState<number>(100);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(false);
  const [libraryModalOpen, setLibraryModalOpen] = useState<boolean>(false);
  const [helpModalOpen, setHelpModalOpen] = useState<boolean>(false);
  const [aboutModalOpen, setAboutModalOpen] = useState<boolean>(false);
  const [exportModalOpen, setExportModalOpen] = useState<boolean>(false);
  const [highlightedBlocksForExport, setHighlightedBlocksForExport] = useState<ScreenplayBlock[] | null>(null);
  const [showWordCount, setShowWordCount] = useState<boolean>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('akhar_show_word_count');
      if (saved !== null) return saved === 'true';
    }
    return true;
  });
  const [customDictionaryOpen, setCustomDictionaryOpen] = useState<boolean>(false);
  const [diagnosticModalOpen, setDiagnosticModalOpen] = useState<boolean>(false);
  const [virtualKeyboardOpen, setVirtualKeyboardOpen] = useState<boolean>(false);
  const [measuredKeyboardHeight, setMeasuredKeyboardHeight] = useState<number>(300);
  const keyboardDockRef = useRef<HTMLDivElement>(null);
  const [keyboardHorizontalOffset, setKeyboardHorizontalOffset] = useState<number>(0);
  const [isShiftHeld, setIsShiftHeld] = useState<boolean>(false);
  const [isAltOrCtrlHeld, setIsAltOrCtrlHeld] = useState<boolean>(false);
  // Single source of truth for active project writing language
  const activeProjectLanguage: ProjectLanguage = normalizeProjectLanguage(
    project.settings.language,
    DEFAULT_PROJECT_LANGUAGE
  );
  const inputMode: ShortInputMode = projectLanguageToInputMode(activeProjectLanguage);
  const isEffectiveKeyboardOpen = virtualKeyboardOpen && inputMode !== 'en';

  useEffect(() => {
    const dockEl = keyboardDockRef.current;
    if (!dockEl) return;

    const updateAlignment = () => {
      const dockRect = dockEl.getBoundingClientRect();
      if (dockRect.width <= 0) return;
      const paperEl = dockEl.parentElement?.querySelector('.screenplay-paper') as HTMLElement | null;
      const dockCenterX = dockRect.left + dockRect.width / 2;
      const targetCenterX = paperEl
        ? paperEl.getBoundingClientRect().left + paperEl.getBoundingClientRect().width / 2
        : dockCenterX;
      const availableWidth = Math.max(0, dockRect.width - 16);
      const kbWidth = Math.min(880, availableWidth);
      const maxOffset = Math.max(0, (availableWidth - kbWidth) / 2);
      const rawOffset = targetCenterX - dockCenterX;
      const clampedOffset = Math.round(Math.max(-maxOffset, Math.min(maxOffset, rawOffset)));
      setKeyboardHorizontalOffset((prev) => (prev === clampedOffset ? prev : clampedOffset));
    };

    updateAlignment();
    window.addEventListener('resize', updateAlignment);

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        updateAlignment();
      });
      ro.observe(dockEl);
      const paperEl = dockEl.parentElement?.querySelector('.screenplay-paper');
      if (paperEl) ro.observe(paperEl);
      return () => {
        window.removeEventListener('resize', updateAlignment);
        ro.disconnect();
      };
    }

    return () => {
      window.removeEventListener('resize', updateAlignment);
    };
  }, [isEffectiveKeyboardOpen, zoom, project.settings.paperSize]);

  const effectiveDockHeight = isEffectiveKeyboardOpen ? measuredKeyboardHeight + 16 : 0;
  const brandingLanguage: ProjectLanguage = isWelcomeOpen
    ? defaultProjectLanguage
    : activeProjectLanguage;
  const [isTitlePageExpanded, setIsTitlePageExpanded] = useState<boolean>(false);
  const savedScrollTopBeforeTitleRef = useRef<number>(0);

  const handleToggleTitlePageExpand = useCallback(() => {
    const activeId = projectRef.current?.id;
    if (!activeId || !openTabIdsRef.current.includes(activeId)) {
      return;
    }
    setIsTitlePageExpanded((prev) => {
      if (!prev) {
        savedScrollTopBeforeTitleRef.current = getCanvasScrollTop();
        restoreCanvasScrollTop(0);
        return true;
      }
      restoreCanvasScrollTop(savedScrollTopBeforeTitleRef.current);
      requestAnimationFrame(() => {
        editorRef.current?.focus();
      });
      return false;
    });
  }, []);
  const [formatPainterActive, setFormatPainterActive] = useState<boolean>(false);
  const [contdPrompt, setContdPrompt] = useState<{ isOpen: boolean; characterName: string }>({
    isOpen: false,
    characterName: '',
  });

  // In-Draft Search & Replace state (ORG-04 P0)
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [replaceText, setReplaceText] = useState<string>('');
  const [searchCaseSensitive, setSearchCaseSensitive] = useState<boolean>(false);
  const [searchWholeWord, setSearchWholeWord] = useState<boolean>(false);
  const [searchState, setSearchState] = useState<SearchState>({
    query: '',
    caseSensitive: false,
    wholeWord: false,
    matches: [],
    activeIndex: -1,
  });

  // Pagination Engine state & persistence (Milestone M2E & M2E.1 Audit)
  const [paginationEngine, setPaginationEngine] = useState<PaginationEngineSetting>(() =>
    getStoredPaginationEngine()
  );
  const isUnifiedPaginationActive = paginationEngine === 'unified';
  const [, setIsEditorFallback] = useState<boolean>(false);

  const handlePaginationEngineChange = (engine: PaginationEngineSetting) => {
    setPaginationEngine(engine);
    setStoredPaginationEngine(engine);
    setIsEditorFallback(false);
  };

  // Roman Punjabi to Gurmukhi Conversion state (Stage 3)
  const [isPasteConvertOpen, setIsPasteConvertOpen] = useState<boolean>(false);
  const [pasteConvertInitialText, setPasteConvertInitialText] = useState<string>('');
  const [directPastePrompt, setDirectPastePrompt] = useState<{ isOpen: boolean; text: string } | null>(null);

  const handleOpenRomanConverter = useCallback((initialText?: string) => {
    const text = typeof initialText === 'string' ? initialText : '';
    setPasteConvertInitialText(text);
    setIsPasteConvertOpen(true);
  }, []);

  const handleInsertConvertedText = useCallback((gurmukhiText: string, mode: 'cursor' | 'replace-all' = 'cursor') => {
    editorRef.current?.insertConvertedText(gurmukhiText, mode);
  }, []);

  const handleDetectRomanPunjabiPaste = useCallback((text: string) => {
    setDirectPastePrompt({ isOpen: true, text });
  }, []);

  const handleDirectPasteConvertAndInsert = useCallback((convertedText: string) => {
    editorRef.current?.insertConvertedText(convertedText, 'cursor');
    setDirectPastePrompt(null);
  }, []);

  const handleDirectPasteOpenInConverter = useCallback((text: string) => {
    setDirectPastePrompt(null);
    handleOpenRomanConverter(text);
  }, [handleOpenRomanConverter]);

  const handleDirectPasteAsIs = useCallback((rawText: string) => {
    editorRef.current?.insertConvertedText(rawText, 'cursor');
    setDirectPastePrompt(null);
  }, []);

  const handleDirectPasteCancel = useCallback(() => {
    setDirectPastePrompt(null);
  }, []);

  // Diagnostic recording state & toast notifications
  const [isDiagnosticsRecording, setIsDiagnosticsRecording] = useState<boolean>(() =>
    globalDiagnosticRecorder.isRecording()
  );
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((curr) => (curr === msg ? null : curr));
    }, 3000);
  }, []);

  useEffect(() => {
    return globalDiagnosticRecorder.subscribe((isRec) => {
      setIsDiagnosticsRecording(isRec);
    });
  }, []);

  const handleStartDiagnostics = useCallback(() => {
    const prefs = globalUserDict.getAllPreferences();
    globalDiagnosticRecorder.startRecording(prefs);
    setIsDiagnosticsRecording(true);
    showToast('Diagnostics recording started');
  }, [showToast]);

  const handleStopDiagnostics = useCallback(() => {
    const session = globalDiagnosticRecorder.stopRecording();
    setIsDiagnosticsRecording(false);
    const count = session?.events.length || 0;
    showToast(`Diagnostics recording stopped (${count} events captured)`);
  }, [showToast]);

  const handleExportDiagnostics = useCallback(() => {
    const jsonStr = globalDiagnosticRecorder.exportSessionJSON();
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'session.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Exported current diagnostics to session.json');
  }, [showToast]);

  const handleClearOlderDiagnostics = useCallback(() => {
    const count = globalDiagnosticRecorder.clearOlderDiagnostics();
    showToast(
      count > 0
        ? `Cleared ${count} older diagnostic sessions (current session preserved)`
        : 'Older diagnostics cleared (active session preserved)'
    );
  }, [showToast]);

  // Editor ref for direct virtual keyboard insertion
  const editorRef = useRef<ProseMirrorEditorHandle>(null);

  // Active element focus tracking for toolbar (TOOL-01, TITLE-02)
  const [activeBlock, setActiveBlock] = useState<ScreenplayBlock | null>(null);
  const [isMixedSelection, setIsMixedSelection] = useState<boolean>(false);
  const [isTitleEditing, setIsTitleEditing] = useState<boolean>(false);

  // History stack for Undo/Redo (TOOL-02)
  const [history, setHistory] = useState<ScriptProject[]>([]);
  const [future, setFuture] = useState<ScriptProject[]>([]);

  const autosaveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const activeDraft = getActiveDraft(project);
  const stats = calculateScreenplayStats(activeDraft);

  // References to eliminate stale closures and prevent save race conditions (Stage 1.A)
  const projectRef = useRef(project);
  projectRef.current = project;

  const saveStatusRef = useRef(saveStatus);
  saveStatusRef.current = saveStatus;

  const autosaveEnabledRef = useRef(autosaveEnabled);
  autosaveEnabledRef.current = autosaveEnabled;

  const activeBlockRef = useRef(activeBlock);
  activeBlockRef.current = activeBlock;

  const isSavingInProgressRef = useRef(false);
  const lastSavedRevisionRef = useRef(project.revision);
  const lastSavedTimeRef = useRef(Date.now());
  const lastPaginationResultRef = useRef<PaginationResult | null>(null);
  const restoringProjectIdRef = useRef<string | null>(null);
  const activeProjectIdRef = useRef<string>(project.id);
  activeProjectIdRef.current = project.id;

  // Dynamic current page tracking based on active block in screenplay
  const currentPage = useMemo(() => {
    if (!activeBlock || !activeDraft.blocks.length) return 1;
    let linesSoFar = 0;
    for (const b of activeDraft.blocks) {
      if (b.id === activeBlock.id) break;
      const text = b.text.trim();
      let charsPerLine = 60;
      if (b.type === 'dialogue') charsPerLine = 35;
      else if (b.type === 'character' || b.type === 'parenthetical') charsPerLine = 25;
      const lines = text.length > 0 ? Math.max(1, Math.ceil(text.length / charsPerLine)) : 1;
      linesSoFar += lines + 1;
    }
    return Math.min(stats.pageCount, Math.max(1, Math.floor(linesSoFar / 54) + 1));
  }, [activeBlock, activeDraft.blocks, stats.pageCount]);

  // Restore last active page/block independently per project after project & blocks finish loading
  useEffect(() => {
    const targetProjectId = project.id;
    lastPaginationResultRef.current = null;
    const blocks = activeDraft.blocks || [];
    const saved = getProjectPagePosition(targetProjectId);

    if (!saved || blocks.length === 0) {
      restoringProjectIdRef.current = null;
      return;
    }

    restoringProjectIdRef.current = targetProjectId;
    let cancelled = false;

    const rafId = requestAnimationFrame(() => {
      if (cancelled || activeProjectIdRef.current !== targetProjectId) {
        return;
      }
      const targetBlock = resolveTargetBlockForRestoration(
        blocks,
        saved,
        lastPaginationResultRef.current
      );
      if (targetBlock) {
        editorRef.current?.focusBlockById?.(targetBlock.id);
        setActiveBlock(targetBlock);
      }
      restoringProjectIdRef.current = null;
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [project.id]);

  // Persist active page/block per project (guarded against overwriting during project restoration)
  useEffect(() => {
    if (restoringProjectIdRef.current === project.id) return;
    if (!activeBlock?.id) return;
    if (!activeDraft.blocks.some((b) => b.id === activeBlock.id)) return;

    saveProjectPagePosition(project.id, {
      blockId: activeBlock.id,
      pageNumber: currentPage,
      draftId: activeDraft.id,
    });
  }, [activeBlock?.id, currentPage, project.id, activeDraft.id, activeDraft.blocks]);

  // Word count toggle persistence (Requirement 4)
  const handleToggleWordCount = (val: boolean) => {
    setShowWordCount(val);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('akhar_show_word_count', String(val));
    }
    setProject((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        showWordCount: val,
      },
    }));
  };

  // Highlight Characters configuration & persistence (Requirement 5)
  const highlightCharactersSetting: HighlightCharactersSetting = project.settings.highlightCharacters || {
    enabled: false,
    color: 'rgba(167, 139, 250, 0.35)',
    selectedCharacters: [],
  };

  const handleHighlightCharactersChange = (newSetting: HighlightCharactersSetting) => {
    setProject((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        highlightCharacters: newSetting,
      },
      revision: prev.revision + 1,
    }));
  };

  // Capture selection reliably before opening export dialog (Requirement 3.C)
  const handleOpenExport = useCallback(() => {
    const selected = editorRef.current?.getSelectedBlocks() || null;
    setHighlightedBlocksForExport(selected);
    setExportModalOpen(true);
  }, []);

  const exportScenes: ExportSceneItem[] = useMemo(() => {
    if (!exportModalOpen) return [];
    const extracted = extractScenes(activeDraft);
    const blockPageMap = lastPaginationResultRef.current?.blockPageMap;
    const totalBlocks = Math.max(1, activeDraft.blocks?.length || 1);
    const maxPages = Math.max(1, stats.pageCount);
    return extracted.map((sc) => {
      let fromPage = Math.max(
        1,
        Math.min(maxPages, Math.floor((sc.startIndex / totalBlocks) * maxPages) + 1)
      );
      let toPage = Math.max(
        fromPage,
        Math.min(
          maxPages,
          Math.floor((Math.max(sc.startIndex, sc.endIndex - 1) / totalBlocks) * maxPages) + 1
        )
      );
      if (blockPageMap) {
        let minP = Infinity;
        let maxP = -Infinity;
        for (const blk of sc.blocks) {
          const pagesForBlk = blockPageMap.get(blk.id);
          if (pagesForBlk && pagesForBlk.length > 0) {
            minP = Math.min(minP, pagesForBlk[0]);
            maxP = Math.max(maxP, pagesForBlk[pagesForBlk.length - 1]);
          }
        }
        if (minP !== Infinity && maxP !== -Infinity) {
          fromPage = minP;
          toPage = maxP;
        }
      }
      return {
        id: sc.id,
        number: String(sc.sceneNumber),
        heading: sc.headingText,
        fromPage,
        toPage,
        length: Math.max(0.5, toPage - fromPage + 1),
      };
    });
  }, [exportModalOpen, activeDraft, stats.pageCount]);

  // Checkpoint session recorder helper (Stage 1.C)
  const recordSessionCheckpoint = useCallback(async (projToRecord: ScriptProject) => {
    if (!window.electronAPI?.saveSessionCheckpoint) return;
    try {
      const draft = getActiveDraft(projToRecord);
      const activeScene = draft.blocks.find(
        (b) => b.type === 'scene_heading' && (activeBlockRef.current ? b.id === activeBlockRef.current.id : true)
      );
      const checkpoint: SessionRecoveryCheckpoint = {
        timestamp: new Date().toISOString(),
        projectId: projToRecord.id,
        projectTitle: projToRecord.title,
        activeDraftId: projToRecord.activeDraftId,
        activeDraftName: draft.name,
        activeSceneId: activeScene?.id,
        activeSceneHeading: activeScene?.text,
        projectSnapshot: projToRecord,
      };
      await window.electronAPI.saveSessionCheckpoint(checkpoint);
    } catch (err) {
      console.warn('Failed to record session checkpoint:', err);
    }
  }, []);

  // Transactional flush save with race condition prevention (Stage 1.A)
  const flushSave = useCallback(
    async (forcedProj?: ScriptProject): Promise<boolean> => {
      const targetProj = forcedProj || projectRef.current;
      if (!window.electronAPI) return false;

      // If not dirty and not forced, save is clean
      if (!forcedProj && saveStatusRef.current === 'clean') {
        return true;
      }

      if (isSavingInProgressRef.current) {
        return false;
      }

      const savingRevision = targetProj.revision;
      isSavingInProgressRef.current = true;
      setSaveStatus('saving');

      try {
        await window.electronAPI.dbSaveProject(targetProj);
        invalidateProjectThumbnailCache(targetProj.id);
        await recordSessionCheckpoint(targetProj);
        lastSavedRevisionRef.current = savingRevision;
        lastSavedTimeRef.current = Date.now();
        setLastSavedAt(Date.now());

        // Prevent race condition: only transition to 'clean' if no newer edits occurred during the save
        if (projectRef.current.revision <= savingRevision) {
          setSaveStatus('clean');
        } else {
          setSaveStatus('dirty');
        }

        const recents = await window.electronAPI.getRecentProjects();
        setRecentProjects(recents);
        return true;
      } catch (err) {
        console.error('Transactional save error:', err);
        setSaveStatus('error');
        throw err;
      } finally {
        isSavingInProgressRef.current = false;
      }
    },
    [recordSessionCheckpoint]
  );

  // Autosave toggle persistence (Stage 1.B)
  const handleToggleAutosave = useCallback((val: boolean) => {
    setAutosaveEnabled(val);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('akhar_autosave_enabled', String(val));
    }
    setProject((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        autosave: val,
      },
    }));
    showToast(val ? 'Autosave enabled' : 'Autosave disabled (manual save required)');
  }, [showToast]);

  // Single Source of Truth: Project writing language update + immediate DB/sync persistence
  const handleProjectLanguageChange = useCallback(
    async (nextModeOrLanguage: ShortInputMode | ProjectLanguage) => {
      const nextLanguage = inputModeToProjectLanguage(nextModeOrLanguage);
      const currentProj = projectRef.current;
      if (currentProj.settings.language === nextLanguage) {
        return;
      }
      const updatedProj: ScriptProject = {
        ...currentProj,
        settings: {
          ...currentProj.settings,
          language: nextLanguage,
        },
        revision: currentProj.revision + 1,
      };
      setProject(updatedProj);
      projectRef.current = updatedProj;
      if (openTabIdsRef.current.includes(updatedProj.id) && tabSessionsRef.current[updatedProj.id]) {
        tabSessionsRef.current[updatedProj.id].project = updatedProj;
      }
      try {
        await flushSave(updatedProj);
      } catch (err) {
        console.error('Failed to persist project language change:', err);
      }
    },
    [flushSave]
  );

  const handleToggleInputMode = useCallback(() => {
    const currentLang = normalizeProjectLanguage(
      projectRef.current.settings.language,
      DEFAULT_PROJECT_LANGUAGE
    );
    const nextLang: ProjectLanguage =
      currentLang === 'pa-Guru' ? 'hi-Deva' : currentLang === 'hi-Deva' ? 'en' : 'pa-Guru';
    void handleProjectLanguageChange(nextLang);
  }, [handleProjectLanguageChange]);

  const handleDefaultProjectLanguageChange = useCallback(
    async (language: ProjectLanguage): Promise<boolean> => {
      if (window.electronAPI?.setDefaultProjectLanguage) {
        const persisted = await window.electronAPI.setDefaultProjectLanguage(language);
        setDefaultProjectLanguage(normalizeProjectLanguage(persisted, DEFAULT_PROJECT_LANGUAGE));
        return true;
      }
      setDefaultProjectLanguage(normalizeProjectLanguage(language, DEFAULT_PROJECT_LANGUAGE));
      return true;
    },
    []
  );

  // 1. Startup: Check for recovery snapshot & load recent projects (Stage 1.C)
  useEffect(() => {
    async function init() {
      if (window.electronAPI) {
        try {
          if (window.electronAPI.getDefaultProjectLanguage) {
            const defLang = await window.electronAPI.getDefaultProjectLanguage();
            if (defLang) {
              setDefaultProjectLanguage(normalizeProjectLanguage(defLang, DEFAULT_PROJECT_LANGUAGE));
            }
          }

          // Check for interrupted crash session checkpoint first
          let foundRecovery: SessionRecoveryCheckpoint | RecoverySnapshot | null = null;
          if (window.electronAPI.checkInterruptedSession) {
            const interrupted = await window.electronAPI.checkInterruptedSession();
            if (interrupted && interrupted.projectSnapshot) {
              foundRecovery = interrupted;
            }
          }

          if (!foundRecovery && window.electronAPI.checkRecovery) {
            const snapshot = await window.electronAPI.checkRecovery();
            if (snapshot && snapshot.project) {
              foundRecovery = snapshot;
            }
          }

          if (foundRecovery) {
            setRecoverySnapshot(foundRecovery);
          }

          const recents = await window.electronAPI.getRecentProjects();
          setRecentProjects(recents);

          // Inspect previous workspace session for explicit Welcome Screen restoration
          // (Do not auto-open previous tabs when launching or opening an individual project)
          const persisted = loadPersistedTabsState();
          if (persisted.openProjectIds.length > 0 && window.electronAPI.dbGetProject) {
            const validIds: string[] = [];
            for (const pid of persisted.openProjectIds) {
              try {
                const loaded = await window.electronAPI.dbGetProject(pid);
                if (loaded) {
                  validIds.push(pid);
                }
              } catch {
                // Skip inaccessible or deleted projects
              }
            }
            if (validIds.length > 0) {
              const validActiveId =
                persisted.activeProjectId && validIds.includes(persisted.activeProjectId)
                  ? persisted.activeProjectId
                  : validIds[0];
              setPreviousSession({
                openProjectIds: validIds,
                activeProjectId: validActiveId,
                perProjectState: persisted.perProjectState,
              });
            }
          }

          // Phase 3 Persistence Hardening: Reconcile and migrate global custom dictionary
          await globalCustomDict.syncWithDatabase();
        } catch (err) {
          console.error('Initialization error:', err);
        }
      }
    }
    init();
  }, []);

  // Intercept close / quit requests with origin-aware behaviour:
  // - window-close (macOS red traffic light / Windows close X): show confirmation only when unsaved changes exist
  // - keyboard-quit (Cmd+Q / Alt+F4): exit without confirmation; if saving or syncing is active, show loading screen until complete
  useEffect(() => {
    if (!window.electronAPI?.onRequestClose) return;

    const waitForInFlightSave = async () => {
      const deadline = Date.now() + 10000;
      while (isSavingInProgressRef.current && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (autosaveEnabledRef.current && saveStatusRef.current === 'dirty') {
        try {
          await flushSave();
        } catch {
          // Local save error should not deadlock quit
        }
      }
    };

    const waitForActiveSync = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }
      const initial = await window.electronAPI?.syncGetStatus?.().catch(() => null);
      if (initial && (!initial.isSyncing || initial.isOffline)) {
        return;
      }
      if (!initial && (!cloudSyncStatusRef.current.isSyncing || cloudSyncStatusRef.current.isOffline)) {
        return;
      }

      await new Promise<void>((resolve) => {
        let settled = false;
        let pollTimer: NodeJS.Timeout | null = null;
        let timeoutTimer: NodeJS.Timeout | null = null;
        let unsub: (() => void) | undefined;

        const finish = () => {
          if (settled) return;
          settled = true;
          if (pollTimer) clearInterval(pollTimer);
          if (timeoutTimer) clearTimeout(timeoutTimer);
          if (unsub) unsub();
          resolve();
        };

        if (window.electronAPI?.onSyncStatusChanged) {
          unsub = window.electronAPI.onSyncStatusChanged((status) => {
            if (!status.isSyncing || status.isOffline) {
              finish();
            }
          });
        }

        pollTimer = setInterval(async () => {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            finish();
            return;
          }
          try {
            const rep = await window.electronAPI?.syncGetStatus?.();
            if (!rep || !rep.isSyncing || rep.isOffline) {
              finish();
            }
          } catch {
            finish();
          }
        }, 400);

        // Bounded safety timeout matching sync manager's remote timeout so offline/stalled sync never hangs exit forever
        timeoutTimer = setTimeout(finish, 20000);
      });
    };

    const unsubscribe = window.electronAPI.onRequestClose(async (payload) => {
      const origin = payload?.origin ?? 'window-close';

      if (origin === 'window-close') {
        const hasOtherUnsavedTabs = Object.entries(tabSessionsRef.current).some(
          ([id, sess]) =>
            id !== projectRef.current.id &&
            (sess.saveStatus === 'dirty' || sess.saveStatus === 'error' || sess.saveStatus === 'saving')
        );
        const activeUnsaved =
          saveStatusRef.current === 'dirty' ||
          saveStatusRef.current === 'error' ||
          saveStatusRef.current === 'saving' ||
          (!autosaveEnabledRef.current && saveStatusRef.current !== 'clean');

        if (activeUnsaved || hasOtherUnsavedTabs) {
          setPendingCloseTabId(null);
          setCloseSaveError(null);
          setIsCloseModalOpen(true);
        } else {
          await window.electronAPI?.confirmQuit?.();
        }
        return;
      }

      // origin === 'keyboard-quit' (Cmd+Q / Alt+F4): never show confirmation warning
      const saveActive =
        isSavingInProgressRef.current ||
        saveStatusRef.current === 'saving' ||
        (autosaveEnabledRef.current && saveStatusRef.current === 'dirty');

      const syncReport = await window.electronAPI?.syncGetStatus?.().catch(() => null);
      const isOffline =
        (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        Boolean(syncReport?.isOffline ?? cloudSyncStatusRef.current.isOffline);
      const syncActive =
        !isOffline && Boolean(syncReport?.isSyncing ?? cloudSyncStatusRef.current.isSyncing);

      if (!saveActive && !syncActive) {
        await window.electronAPI?.confirmQuit?.();
        return;
      }

      setExitProgress({ open: true, saving: saveActive, syncing: syncActive });

      if (saveActive) {
        await waitForInFlightSave();
        const postSaveSync = await window.electronAPI?.syncGetStatus?.().catch(() => null);
        const postOffline =
          (typeof navigator !== 'undefined' && navigator.onLine === false) ||
          Boolean(postSaveSync?.isOffline ?? cloudSyncStatusRef.current.isOffline);
        const postSyncActive =
          !postOffline && Boolean(postSaveSync?.isSyncing ?? cloudSyncStatusRef.current.isSyncing);

        if (postSyncActive) {
          setExitProgress({ open: true, saving: false, syncing: true });
          await waitForActiveSync();
        }
      } else if (syncActive) {
        await waitForActiveSync();
      }

      setExitProgress({ open: false, saving: false, syncing: false });
      await window.electronAPI?.confirmQuit?.();
    });

    return unsubscribe;
  }, [flushSave]);

  // Update window title on project title change
  useEffect(() => {
    if (window.electronAPI) {
      window.electronAPI.setWindowTitle(project.title);
    }
  }, [project.title]);

  // Push to history helper
  const commitProjectChange = useCallback(
    (newProject: ScriptProject) => {
      setHistory((prev) => [...prev.slice(-30), project]); // Keep up to 30 history states
      setFuture([]);
      setProject(newProject);
      setSaveStatus('dirty');
    },
    [project]
  );

  // Autosave controller (Debounced + Continuous Typing Max Interval) (Stage 1.A, 1.B)
  useEffect(() => {
    if (!autosaveEnabled || saveStatus !== 'dirty') return;

    // Check if continuous typing interval exceeded maximum of 5000ms
    const timeSinceLastSave = Date.now() - lastSavedTimeRef.current;
    if (timeSinceLastSave >= 5000) {
      flushSave().catch((err) => console.error('Continuous interval save error:', err));
      return;
    }

    if (autosaveTimeoutRef.current) {
      clearTimeout(autosaveTimeoutRef.current);
    }

    // Inactivity debounce timer (1200ms)
    autosaveTimeoutRef.current = setTimeout(() => {
      flushSave().catch((err) => console.error('Inactivity autosave error:', err));
    }, 1200);

    // Continuous typing safety timer (guarantees save within 5000ms even if typing never pauses)
    const continuousTimer = setTimeout(() => {
      if (saveStatusRef.current === 'dirty') {
        flushSave().catch((err) => console.error('Periodic max interval save error:', err));
      }
    }, Math.max(400, 5000 - timeSinceLastSave));

    return () => {
      if (autosaveTimeoutRef.current) {
        clearTimeout(autosaveTimeoutRef.current);
      }
      clearTimeout(continuousTimer);
    };
  }, [project, saveStatus, autosaveEnabled, flushSave]);

  // Actions
  const handleSave = useCallback(async () => {
    if (!window.electronAPI) return;
    try {
      setSaveStatus('saving');
      // Direct database save (Requirement 1: Database is single source of truth)
      await window.electronAPI.dbSaveProject(project);
      invalidateProjectThumbnailCache(project.id);
      setSaveStatus('clean');
      setLastSavedAt(Date.now());
      const recents = await window.electronAPI.getRecentProjects();
      setRecentProjects(recents);
    } catch (err) {
      console.error('Save failed:', err);
      setSaveStatus('error');
    }
  }, [project]);

  const handleSaveAs = useCallback(async () => {
    if (!window.electronAPI) return;
    try {
      // External project files are strictly for export and sharing (Requirement 1)
      await window.electronAPI.exportProjectBundleDialog(project.title, project);
    } catch (err) {
      console.error('Export failed:', err);
    }
  }, [project]);

  const getCanvasScrollTop = (): number => {
    const el = document.querySelector<HTMLElement>('.screenplay-canvas-scroller');
    return el ? el.scrollTop : 0;
  };

  const restoreCanvasScrollTop = (scrollTop: number) => {
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>('.screenplay-canvas-scroller');
      if (el) el.scrollTop = scrollTop;
    });
  };

  const persistTabs = useCallback((ids: string[], activeId: string | null) => {
    const perProjectState: Record<string, PerProjectTabState> = {};
    for (const id of ids) {
      if (id === projectRef.current.id) {
        perProjectState[id] = {
          activeDraftId: projectRef.current.activeDraftId,
          scrollTop: getCanvasScrollTop(),
          zoom,
        };
      } else {
        const sess = tabSessionsRef.current[id];
        if (sess) {
          perProjectState[id] = {
            activeDraftId: sess.project.activeDraftId,
            scrollTop: sess.scrollTop,
            zoom: sess.zoom,
          };
        }
      }
    }
    savePersistedTabsState({
      openProjectIds: ids,
      activeProjectId: activeId,
      perProjectState,
    });
  }, [zoom]);

  const syncActiveIntoSession = useCallback(() => {
    const cur = projectRef.current;
    if (!cur?.id || !openTabIdsRef.current.includes(cur.id)) return;
    tabSessionsRef.current[cur.id] = {
      project: cur,
      projectSource,
      currentFilePath,
      saveStatus: saveStatusRef.current,
      lastSavedRevision: lastSavedRevisionRef.current,
      history,
      future,
      zoom,
      scrollTop: getCanvasScrollTop(),
      isTitlePageExpanded,
    };
  }, [projectSource, currentFilePath, history, future, zoom, isTitlePageExpanded]);

  const activateOrAddProjectTab = useCallback(
    (
      targetProject: ScriptProject,
      options?: { source?: ProjectSource; filePath?: string | null }
    ) => {
      const existingIds = openTabIdsRef.current;
      // Save current active tab's state before switching
      if (existingIds.includes(projectRef.current.id) && projectRef.current.id !== targetProject.id) {
        syncActiveIntoSession();
      }

      // If already open in a tab, switch to it without duplicating or losing state
      if (existingIds.includes(targetProject.id)) {
        if (projectRef.current.id !== targetProject.id) {
          const sess = tabSessionsRef.current[targetProject.id];
          if (sess) {
            setProject(sess.project);
            setProjectSource(sess.projectSource);
            setCurrentFilePath(sess.currentFilePath);
            setSaveStatus(sess.saveStatus);
            lastSavedRevisionRef.current = sess.lastSavedRevision;
            setHistory(sess.history);
            setFuture(sess.future);
            setZoom(sess.zoom);
            setIsTitlePageExpanded(Boolean(sess.isTitlePageExpanded));
            restoreCanvasScrollTop(sess.scrollTop);
          }
        }
        setIsWelcomeOpen(false);
        persistTabs(existingIds, targetProject.id);
        return;
      }

      // Otherwise add a new tab at the right end and activate it
      const persisted = loadPersistedTabsState().perProjectState[targetProject.id];
      const nextZoom = typeof persisted?.zoom === 'number' ? persisted.zoom : 100;
      const nextScrollTop = typeof persisted?.scrollTop === 'number' ? persisted.scrollTop : 0;
      const validDraftId =
        persisted?.activeDraftId && targetProject.drafts.some((d) => d.id === persisted.activeDraftId)
          ? persisted.activeDraftId
          : targetProject.activeDraftId;
      const projReady =
        validDraftId !== targetProject.activeDraftId
          ? { ...targetProject, activeDraftId: validDraftId }
          : targetProject;

      const newSession: TabSession = {
        project: projReady,
        projectSource: options?.source ?? 'database',
        currentFilePath: options?.filePath ?? null,
        saveStatus: 'clean',
        lastSavedRevision: projReady.revision,
        history: [],
        future: [],
        zoom: nextZoom,
        scrollTop: nextScrollTop,
      };
      tabSessionsRef.current[projReady.id] = newSession;

      const nextIds = [...existingIds, projReady.id];
      setOpenTabIds(nextIds);
      setProject(projReady);
      setProjectSource(newSession.projectSource);
      setCurrentFilePath(newSession.currentFilePath);
      setSaveStatus('clean');
      lastSavedRevisionRef.current = projReady.revision;
      setHistory([]);
      setFuture([]);
      setZoom(nextZoom);
      restoreCanvasScrollTop(nextScrollTop);
      setIsWelcomeOpen(false);
      persistTabs(nextIds, projReady.id);
    },
    [syncActiveIntoSession, persistTabs]
  );

  const handleSelectProjectTab = useCallback(
    async (pid: string) => {
      if (pid === projectRef.current.id) return;
      if (autosaveEnabledRef.current && saveStatusRef.current === 'dirty') {
        await flushSave();
      }
      syncActiveIntoSession();
      const sess = tabSessionsRef.current[pid];
      if (!sess) return;

      setProject(sess.project);
      setProjectSource(sess.projectSource);
      setCurrentFilePath(sess.currentFilePath);
      setSaveStatus(sess.saveStatus);
      lastSavedRevisionRef.current = sess.lastSavedRevision;
      setHistory(sess.history);
      setFuture(sess.future);
      setZoom(sess.zoom);
      setIsTitlePageExpanded(Boolean(sess.isTitlePageExpanded));
      restoreCanvasScrollTop(sess.scrollTop);
      persistTabs(openTabIdsRef.current, pid);
    },
    [flushSave, syncActiveIntoSession, persistTabs]
  );

  const performCloseTab = useCallback(
    (pid: string) => {
      const currentIds = openTabIdsRef.current;
      const idx = currentIds.indexOf(pid);
      if (idx < 0) return;

      const nextIds = currentIds.filter((id) => id !== pid);
      delete tabSessionsRef.current[pid];
      setOpenTabIds(nextIds);

      if (nextIds.length === 0) {
        setIsWelcomeOpen(true);
        persistTabs([], null);
        return;
      }

      if (pid === projectRef.current.id) {
        const nextActiveId = nextIds[idx] ?? nextIds[idx - 1];
        const sess = tabSessionsRef.current[nextActiveId];
        if (sess) {
          setProject(sess.project);
          setProjectSource(sess.projectSource);
          setCurrentFilePath(sess.currentFilePath);
          setSaveStatus(sess.saveStatus);
          lastSavedRevisionRef.current = sess.lastSavedRevision;
          setHistory(sess.history);
          setFuture(sess.future);
          setZoom(sess.zoom);
          restoreCanvasScrollTop(sess.scrollTop);
        }
        persistTabs(nextIds, nextActiveId);
      } else {
        persistTabs(nextIds, projectRef.current.id);
      }
    },
    [persistTabs]
  );

  const handleCloseProjectTab = useCallback(
    async (pid: string) => {
      const isTargetActive = pid === projectRef.current.id;
      const targetSaveStatus = isTargetActive
        ? saveStatusRef.current
        : tabSessionsRef.current[pid]?.saveStatus ?? 'clean';
      const targetProject = isTargetActive
        ? projectRef.current
        : tabSessionsRef.current[pid]?.project;

      if (targetSaveStatus === 'dirty' && targetProject) {
        if (autosaveEnabledRef.current) {
          await flushSave(targetProject);
          performCloseTab(pid);
          return;
        }
        setCloseSaveError(null);
        setPendingCloseTabId(pid);
        setIsCloseModalOpen(true);
        return;
      }

      performCloseTab(pid);
    },
    [flushSave, performCloseTab]
  );

  const handleCloseOtherProjectTabs = useCallback(
    async (pid: string) => {
      if (pid !== projectRef.current.id) {
        await handleSelectProjectTab(pid);
      }
      const others = openTabIdsRef.current.filter((id) => id !== pid);
      for (const otherId of others) {
        await handleCloseProjectTab(otherId);
      }
    },
    [handleSelectProjectTab, handleCloseProjectTab]
  );

  const handleCloseProjectTabsToRight = useCallback(
    async (pid: string) => {
      const ids = openTabIdsRef.current;
      const i = ids.indexOf(pid);
      if (i < 0) return;
      const toRight = ids.slice(i + 1);
      for (const rightId of toRight) {
        await handleCloseProjectTab(rightId);
      }
    },
    [handleCloseProjectTab]
  );

  const handleReorderProjectTabs = useCallback(
    (newIds: string[]) => {
      setOpenTabIds(newIds);
      persistTabs(newIds, projectRef.current.id);
    },
    [persistTabs]
  );

  const handleShowProjectInProjects = useCallback(() => {
    setIsWelcomeOpen(true);
  }, []);

  const handleRestorePreviousSession = useCallback(async () => {
    if (!previousSession || previousSession.openProjectIds.length < 2) return;

    // Preserve any active in-memory tab edits before restoring
    if (openTabIdsRef.current.includes(projectRef.current.id)) {
      syncActiveIntoSession();
    }

    const restoredIds: string[] = [];
    for (const pid of previousSession.openProjectIds) {
      if (restoredIds.includes(pid)) continue;
      // Reuse existing in-memory session if this project is already open (avoid duplicates or losing edits)
      if (tabSessionsRef.current[pid]) {
        restoredIds.push(pid);
        continue;
      }
      if (!window.electronAPI?.dbGetProject) continue;
      try {
        const loaded = await window.electronAPI.dbGetProject(pid);
        if (!loaded) continue;
        const perState = previousSession.perProjectState[pid];
        const validDraftId =
          perState?.activeDraftId && loaded.drafts.some((d) => d.id === perState.activeDraftId)
            ? perState.activeDraftId
            : loaded.activeDraftId;
        const projWithDraft =
          validDraftId !== loaded.activeDraftId ? { ...loaded, activeDraftId: validDraftId } : loaded;

        tabSessionsRef.current[pid] = {
          project: projWithDraft,
          projectSource: 'database',
          currentFilePath: null,
          saveStatus: 'clean',
          lastSavedRevision: projWithDraft.revision,
          history: [],
          future: [],
          zoom: typeof perState?.zoom === 'number' ? perState.zoom : 100,
          scrollTop: typeof perState?.scrollTop === 'number' ? perState.scrollTop : 0,
        };
        restoredIds.push(pid);
      } catch {
        // Skip deleted or inaccessible project
      }
    }

    if (restoredIds.length === 0) {
      setPreviousSession(null);
      return;
    }

    const targetActiveId =
      previousSession.activeProjectId && restoredIds.includes(previousSession.activeProjectId)
        ? previousSession.activeProjectId
        : restoredIds[0];

    const activeSession = tabSessionsRef.current[targetActiveId];
    setOpenTabIds(restoredIds);
    if (activeSession) {
      setProject(activeSession.project);
      setProjectSource(activeSession.projectSource);
      setCurrentFilePath(activeSession.currentFilePath);
      setSaveStatus(activeSession.saveStatus);
      lastSavedRevisionRef.current = activeSession.lastSavedRevision;
      setHistory(activeSession.history);
      setFuture(activeSession.future);
      setZoom(activeSession.zoom);
      restoreCanvasScrollTop(activeSession.scrollTop);
    }
    setPreviousSession(null);
    setIsWelcomeOpen(false);
    persistTabs(restoredIds, targetActiveId);
  }, [previousSession, syncActiveIntoSession, persistTabs]);

  const handleNewProject = useCallback(async () => {
    if (window.electronAPI?.dbCreateProject) {
      try {
        const newProj = await window.electronAPI.dbCreateProject();
        activateOrAddProjectTab(newProj, { source: 'database', filePath: null });
        const recents = await window.electronAPI.getRecentProjects();
        setRecentProjects(recents);
        return;
      } catch (err) {
        console.error('Database project creation failed:', err);
      }
    }

    const newProj = createDefaultProject(defaultProjectLanguage);
    activateOrAddProjectTab(newProj, { source: 'database', filePath: null });
  }, [activateOrAddProjectTab, defaultProjectLanguage]);

  const handleOpenFile = useCallback(async () => {
    if (!window.electronAPI) return;
    try {
      const result = await window.electronAPI.openFileDialog();
      if (result) {
        activateOrAddProjectTab(result.project, { source: 'database', filePath: null });
        const recents = await window.electronAPI.getRecentProjects();
        setRecentProjects(recents);
      }
    } catch (err) {
      alert(`Unable to open project: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [activateOrAddProjectTab]);

  const handleOpenRecent = useCallback(async (recentItem: RecentProject | string) => {
    if (!window.electronAPI) return;
    try {
      if (typeof recentItem === 'string') {
        const result = await window.electronAPI.openRecentFile(recentItem);
        if (result) {
          activateOrAddProjectTab(result.project, { source: 'database', filePath: null });
          const recents = await window.electronAPI.getRecentProjects();
          setRecentProjects(recents);
        }
        return;
      }

      if (recentItem.id) {
        // If already open in a tab, switch directly to it without reloading from DB
        if (openTabIdsRef.current.includes(recentItem.id)) {
          await handleSelectProjectTab(recentItem.id);
          setIsWelcomeOpen(false);
          return;
        }
        const loaded = await window.electronAPI.dbGetProject(recentItem.id);
        if (loaded) {
          activateOrAddProjectTab(loaded, { source: 'database', filePath: null });
          return;
        }
      }

      if (recentItem.filePath) {
        const result = await window.electronAPI.openRecentFile(recentItem.filePath);
        if (result) {
          activateOrAddProjectTab(result.project, { source: 'database', filePath: null });
          const recents = await window.electronAPI.getRecentProjects();
          setRecentProjects(recents);
        }
      }
    } catch (err) {
      alert(`Unable to open project: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [activateOrAddProjectTab, handleSelectProjectTab]);

  const handleExportDatabaseBackup = useCallback(async () => {
    if (!window.electronAPI?.exportDatabaseBackupDialog) return;
    try {
      const res = await window.electronAPI.exportDatabaseBackupDialog();
      if (res.success && res.filePath) {
        const filename = res.filePath.split('/').pop() || res.filePath.split('\\').pop() || res.filePath;
        showToast(`Full database backup exported to ${filename}`);
      }
    } catch (err) {
      console.error('Database backup export failed:', err);
      alert(`Backup export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [showToast]);

  const handleRestoreDatabaseBackup = useCallback(async () => {
    if (!window.electronAPI?.importDatabaseBackupDialog) return;
    try {
      const res = await window.electronAPI.importDatabaseBackupDialog();
      if (res.success) {
        showToast(`Restored ${res.restoredProjectCount || 0} screenplay(s) from backup`);
        const recents = await window.electronAPI.getRecentProjects();
        setRecentProjects(recents);
        await globalCustomDict.syncWithDatabase();
      }
    } catch (err) {
      console.error('Database backup restore failed:', err);
      alert(`Backup restore failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [showToast]);

  // Listen to native Electron menu actions
  useEffect(() => {
    if (window.electronAPI) {
      const unsubscribe = window.electronAPI.onMenuAction((action) => {
        if (action === 'new-project') handleNewProject();
        else if (action === 'open-project') handleOpenFile();
        else if (action === 'save-project') handleSave();
        else if (action === 'save-project-as') handleSaveAs();
        else if (action === 'export-pdf') handleOpenExport();
        else if (action === 'export-db-backup') handleExportDatabaseBackup();
        else if (action === 'import-db-backup') handleRestoreDatabaseBackup();
        else if (action === 'about') setAboutModalOpen(true);
        else if (action === 'settings') setSettingsModalOpen(true);
      });
      return unsubscribe;
    }
  }, [
    handleNewProject,
    handleOpenFile,
    handleSave,
    handleSaveAs,
    handleOpenExport,
    handleExportDatabaseBackup,
    handleRestoreDatabaseBackup,
  ]);

  // Refresh account-scoped recent projects and clear foreign active project on auth transitions
  useEffect(() => {
    if (!window.electronAPI?.getRecentProjects || authState === 'restoring') {
      return;
    }
    const actorKey =
      authState === 'authenticated' || authState === 'auth_unverified'
        ? (cloudUser?.id ?? null)
        : authState === 'offline_unverified'
          ? 'offline_unverified'
          : null;

    let cancelled = false;
    window.electronAPI
      .getRecentProjects()
      .then(async (recents) => {
        if (cancelled) return;
        setRecentProjects(recents);

        const prevActor = prevAuthActorRef.current;
        prevAuthActorRef.current = actorKey;

        // If auth actor changed after mount and current DB project is no longer accessible, clear it
        if (
          prevActor !== undefined &&
          prevActor !== actorKey &&
          projectSource === 'database' &&
          window.electronAPI?.dbGetProject
        ) {
          const accessible = await window.electronAPI.dbGetProject(project.id);
          if (!cancelled && !accessible) {
            setHistory([]);
            setFuture([]);
            setProject(createDefaultProject());
            setCurrentFilePath(null);
            setSaveStatus('clean');
          }
        }
      })
      .catch(() => {
        // ignore refresh errors
      });

    return () => {
      cancelled = true;
    };
  }, [authState, cloudUser?.id, project.id, projectSource]);

  // Listen to OS file association open event (e.g. double clicking .fountain or .scriptproject in file manager)
  useEffect(() => {
    if (window.electronAPI?.onFileOpened) {
      const unsubscribe = window.electronAPI.onFileOpened((data) => {
        setHistory([]);
        setFuture([]);
        setProject(data.project);
        setCurrentFilePath(data.filePath || null);
        setProjectSource(data.filePath ? 'external' : 'database');
        setSaveStatus('clean');
        setIsWelcomeOpen(false);
        setLibraryModalOpen(false);
        showToast(`Opened: ${data.project.title}`);
        window.electronAPI?.getRecentProjects().then(setRecentProjects);
      });
      return unsubscribe;
    }
  }, [showToast]);

  // In-Draft Search handlers (ORG-04 P0)
  const handleOpenSearch = useCallback(() => {
    setIsSearchOpen(true);
  }, []);

  const handleCloseSearch = useCallback(() => {
    setIsSearchOpen(false);
    editorRef.current?.clearSearch();
    editorRef.current?.focus();
  }, []);

  const handleSearchQueryChange = useCallback(
    (query: string) => {
      setSearchQuery(query);
      editorRef.current?.setSearch(query, searchCaseSensitive, searchWholeWord);
    },
    [searchCaseSensitive, searchWholeWord]
  );

  const handleToggleCaseSensitive = useCallback(() => {
    setSearchCaseSensitive((prev) => {
      const next = !prev;
      editorRef.current?.setSearch(searchQuery, next, searchWholeWord);
      return next;
    });
  }, [searchQuery, searchWholeWord]);

  const handleToggleWholeWord = useCallback(() => {
    setSearchWholeWord((prev) => {
      const next = !prev;
      editorRef.current?.setSearch(searchQuery, searchCaseSensitive, next);
      return next;
    });
  }, [searchQuery, searchCaseSensitive]);

  const handleFindNext = useCallback(() => {
    editorRef.current?.findNext();
  }, []);

  const handleFindPrev = useCallback(() => {
    editorRef.current?.findPrev();
  }, []);

  const handleReplace = useCallback(() => {
    editorRef.current?.replaceCurrent(replaceText);
  }, [replaceText]);

  const handleReplaceAll = useCallback(() => {
    editorRef.current?.replaceAll(replaceText);
  }, [replaceText]);

  // Global Keyboard shortcuts (Mod+S, Mod+O, Mod+N, Mod+F)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const isMac = /Mac|iPod|iPhone|iPad/.test(navigator.userAgent);
      const mod = isMac ? e.metaKey : e.ctrlKey;

      if (mod && e.key === 's') {
        e.preventDefault();
        if (e.shiftKey) handleSaveAs();
        else handleSave();
      } else if (mod && e.key === 'o') {
        e.preventDefault();
        handleOpenFile();
      } else if (mod && e.key === 'n') {
        e.preventDefault();
        handleNewProject();
      } else if (mod && e.key === 'f') {
        e.preventDefault();
        handleOpenSearch();
      } else if (mod && e.key === ',') {
        e.preventDefault();
        setSettingsModalOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSave, handleSaveAs, handleOpenFile, handleNewProject, handleOpenSearch]);

  // Undo / Redo
  const handleUndo = () => {
    if (history.length === 0) return;
    const previous = history[history.length - 1];
    setHistory((prev) => prev.slice(0, prev.length - 1));
    setFuture((prev) => [project, ...prev]);
    setProject(previous);
    setSaveStatus('dirty');
    const prevDraft = getActiveDraft(previous);
    editorRef.current?.syncWithDraft?.(prevDraft);
  };

  const handleRedo = () => {
    if (future.length === 0) return;
    const next = future[0];
    setFuture((prev) => prev.slice(1));
    setHistory((prev) => [...prev, project]);
    setProject(next);
    setSaveStatus('dirty');
    const nextDraft = getActiveDraft(next);
    editorRef.current?.syncWithDraft?.(nextDraft);
  };

  // Title changes
  const handleTitleChange = (newTitle: string) => {
    invalidateProjectThumbnailCache(project.id);
    commitProjectChange(updateProjectTitle(project, newTitle));
  };

  const handleMetadataChange = (newMeta: TitleMetadata) => {
    invalidateProjectThumbnailCache(project.id);
    commitProjectChange({
      ...project,
      title: newMeta.title,
      metadata: newMeta,
      revision: project.revision + 1,
    });
  };

  // Script Version Switching (Stage 2.C)
  const handleSelectDraft = useCallback(
    async (targetDraftId: string) => {
      if (targetDraftId === project.activeDraftId) return;

      // If autosave is enabled, flush pending changes before switching
      if (autosaveEnabledRef.current) {
        if (saveStatusRef.current === 'dirty') {
          await flushSave();
        }
        setProject((prev) => ({
          ...prev,
          activeDraftId: targetDraftId,
        }));
        return;
      }

      // If autosave is disabled and changes are pending, prompt the user
      if (saveStatusRef.current === 'dirty') {
        setPendingTargetVersionId(targetDraftId);
        setIsSwitchVersionModalOpen(true);
        return;
      }

      setProject((prev) => ({
        ...prev,
        activeDraftId: targetDraftId,
      }));
    },
    [project.activeDraftId, flushSave]
  );

  // Script Version Creation (Stage 2.A)
  const handleCreateVersion = useCallback(
    async (customName?: string) => {
      if (autosaveEnabledRef.current && saveStatusRef.current === 'dirty') {
        await flushSave();
      }
      const newProj = createScriptVersion(project, project.activeDraftId, customName);
      commitProjectChange(newProj);
      if (autosaveEnabledRef.current) {
        await flushSave(newProj);
      }
      const createdDraft = getActiveDraft(newProj);
      showToast(`Created ${createdDraft.name}`);
    },
    [project, commitProjectChange, flushSave, showToast]
  );

  const handleCreateDraft = () => {
    setIsCreateVersionModalOpen(true);
  };

  const handleSaveAndSwitchVersion = useCallback(async () => {
    if (!pendingTargetVersionId) return;
    await flushSave();
    setProject((prev) => ({
      ...prev,
      activeDraftId: pendingTargetVersionId,
    }));
    setIsSwitchVersionModalOpen(false);
    setPendingTargetVersionId(null);
  }, [pendingTargetVersionId, flushSave]);

  const handleDiscardAndSwitchVersion = useCallback(async () => {
    if (!pendingTargetVersionId) return;
    if (window.electronAPI) {
      const loaded = await window.electronAPI.dbGetProject(project.id);
      if (loaded) {
        setProject({
          ...loaded,
          activeDraftId: pendingTargetVersionId,
        });
        setSaveStatus('clean');
      } else {
        setProject((prev) => ({
          ...prev,
          activeDraftId: pendingTargetVersionId,
        }));
      }
    } else {
      setProject((prev) => ({
        ...prev,
        activeDraftId: pendingTargetVersionId,
      }));
    }
    setIsSwitchVersionModalOpen(false);
    setPendingTargetVersionId(null);
  }, [pendingTargetVersionId, project.id]);

  const handleDeleteDraft = (draftId: string) => {
    const draftToDelete = project.drafts.find((d) => d.id === draftId);
    if (!draftToDelete) return;
    if (project.drafts.length <= 1) return;

    const hasContent = draftToDelete.blocks.some((b) => b.text.trim().length > 0);
    if (hasContent) {
      setDraftToRemove(draftToDelete);
      return;
    }
    commitProjectChange(deleteDraft(project, draftId));
  };

  const handleConfirmRemoveVersion = () => {
    if (!draftToRemove) return;
    commitProjectChange(deleteDraft(project, draftToRemove.id));
    setDraftToRemove(null);
  };

  const handleThemeChange = (newTheme: ThemeMode) => {
    setThemeState(newTheme);
    applyAndSaveTheme(newTheme);
  };

  // Draft updates from ProseMirror (with line completion trigger)
  const handleDraftChange = useCallback(
    (updatedDraft: ScriptDraft, options?: { isLineCompleted?: boolean }) => {
      const updatedDrafts = project.drafts.map((d) =>
        d.id === updatedDraft.id ? updatedDraft : d
      );
      const nextProject: ScriptProject = {
        ...project,
        drafts: updatedDrafts,
        revision: project.revision + 1,
      };
      commitProjectChange(nextProject);

      // Line completion immediate save trigger (Stage 1.A)
      if (options?.isLineCompleted && autosaveEnabledRef.current) {
        flushSave(nextProject).catch((err) =>
          console.error('Line completion autosave error:', err)
        );
      }
    },
    [project, commitProjectChange, flushSave]
  );

  const handleSceneSwitch = useCallback(
    (_sceneBlockId: string) => {
      if (autosaveEnabledRef.current && saveStatusRef.current === 'dirty') {
        flushSave().catch((err) => console.error('Scene switch autosave error:', err));
      }
    },
    [flushSave]
  );

  const handleSceneUpdateDraft = useCallback(
    (updatedDraft: ScriptDraft) => {
      handleDraftChange(updatedDraft);
      editorRef.current?.syncWithDraft?.(updatedDraft);
    },
    [handleDraftChange]
  );

  const handleContdChoice = (choice: ContdSetting) => {
    commitProjectChange({
      ...project,
      settings: {
        ...project.settings,
        contdSetting: choice,
      },
      revision: project.revision + 1,
    });
    setContdPrompt({ isOpen: false, characterName: '' });
  };

  const handleBlockTypeChange = (blockId: string, newType: ScreenplayBlockType) => {
    const draft = getActiveDraft(project);
    const updatedBlocks = draft.blocks.map((b) =>
      b.id === blockId ? { ...b, type: newType } : b
    );
    const updatedDrafts = project.drafts.map((d) =>
      d.id === draft.id ? { ...d, blocks: updatedBlocks, modifiedAt: new Date().toISOString() } : d
    );
    commitProjectChange({
      ...project,
      drafts: updatedDrafts,
      revision: project.revision + 1,
    });
  };

  // Paper Size change (PAGE-01, DEC-014)
  const handlePaperSizeChange = (paperSize: PaperSize) => {
    commitProjectChange({
      ...project,
      settings: {
        ...project.settings,
        paperSize,
      },
      revision: project.revision + 1,
    });
  };

  // Recovery modal actions (Stage 1.C, REL-01)
  const handleRestoreRecovery = () => {
    if (recoverySnapshot) {
      const restored =
        'projectSnapshot' in recoverySnapshot
          ? recoverySnapshot.projectSnapshot
          : recoverySnapshot.project;

      setProject(restored);
      if ('activeDraftId' in recoverySnapshot && recoverySnapshot.activeDraftId) {
        setProject((p) => ({ ...p, activeDraftId: recoverySnapshot.activeDraftId! }));
      }
      setSaveStatus('dirty');
      setRecoverySnapshot(null);
      if (window.electronAPI?.clearSessionCheckpoint) {
        window.electronAPI.clearSessionCheckpoint();
      }
      showToast('Previous session restored successfully');
    }
  };

  const handleDiscardRecovery = async () => {
    setRecoverySnapshot(null);
    if (window.electronAPI) {
      if (window.electronAPI.clearSessionCheckpoint) {
        await window.electronAPI.clearSessionCheckpoint();
      }
      if (window.electronAPI.clearRecovery) {
        await window.electronAPI.clearRecovery();
      }
    }
    showToast('Recovery checkpoint discarded');
  };

  // Persist active draft / zoom changes for the active tab
  useEffect(() => {
    if (openTabIds.includes(project.id)) {
      persistTabs(openTabIds, project.id);
    }
  }, [openTabIds, project.id, project.activeDraftId, zoom, persistTabs]);

  // Derived project tab items for HeaderRow1
  const openProjectTabs: ProjectTabItem[] = useMemo(() => {
    return openTabIds
      .map((id): ProjectTabItem | null => {
        const p = id === project.id ? project : tabSessionsRef.current[id]?.project;
        if (!p) return null;
        const activeVer = p.drafts.find((d) => d.id === p.activeDraftId);
        return {
          id: p.id,
          title: p.title,
          activeVersionName: activeVer && !activeVer.isMain ? activeVer.name : undefined,
        };
      })
      .filter((item): item is ProjectTabItem => item !== null);
  }, [openTabIds, project]);

  // Close confirmation actions (Stage 1.D, 1.E, plus per-tab close)
  const handleConfirmClose = useCallback(async () => {
    setIsCloseModalOpen(false);
    if (pendingCloseTabId) {
      const pid = pendingCloseTabId;
      setPendingCloseTabId(null);
      performCloseTab(pid);
      return;
    }
    if (window.electronAPI?.confirmQuit) {
      await window.electronAPI.confirmQuit();
    }
  }, [pendingCloseTabId, performCloseTab]);

  const handleCloseWithoutSaving = useCallback(async () => {
    setIsCloseModalOpen(false);
    if (pendingCloseTabId) {
      const pid = pendingCloseTabId;
      setPendingCloseTabId(null);
      performCloseTab(pid);
      return;
    }
    if (window.electronAPI?.confirmQuit) {
      await window.electronAPI.confirmQuit({ forceQuit: true });
    }
  }, [pendingCloseTabId, performCloseTab]);

  const handleSaveAndClose = useCallback(async () => {
    setIsClosingSave(true);
    setCloseSaveError(null);
    try {
      if (pendingCloseTabId) {
        const pid = pendingCloseTabId;
        const targetProj =
          pid === projectRef.current.id
            ? projectRef.current
            : tabSessionsRef.current[pid]?.project;
        if (targetProj) {
          await flushSave(targetProj);
        }
        setPendingCloseTabId(null);
        setIsCloseModalOpen(false);
        performCloseTab(pid);
        return;
      }
      await flushSave();
      if (window.electronAPI?.confirmQuit) {
        await window.electronAPI.confirmQuit();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCloseSaveError(msg);
    } finally {
      setIsClosingSave(false);
    }
  }, [pendingCloseTabId, flushSave, performCloseTab]);

  // Export handlers (EXPORT-01, EXPORT-02, STORE-02)
  const handleExportPdf = async (options: ExportPdfOptions) => {
    if (!window.electronAPI) {
      alert('PDF generation is available in the desktop application.');
      return;
    }
    try {
      // Immutable snapshot of project (EXPORT-01)
      const snapshot: ScriptProject = JSON.parse(JSON.stringify(project));

      const resolved =
        options.resolvedExport ??
        (await resolveAndPaginateExportDocument({
          project: snapshot,
          paperSize: options.paperSize,
          exportArea: options.exportArea,
          includeTitlePage: options.includeTitlePage,
          preserveCharacterHighlights: options.preserveCharacterHighlights,
          selectedSceneIds: options.selectedSceneIds,
          highlightedBlocks: options.highlightedBlocks,
          pageRange: options.pageRange,
        }));

      if (
        options.exportArea === 'selected_scenes' &&
        (resolved.selectedSceneCount === 0 || resolved.draft.blocks.length === 0)
      ) {
        alert('Please select at least one valid scene to export.');
        return;
      }

      const activeSnapshotDraft = getActiveDraftFromProject(snapshot);
      const customDraft =
        resolved.draft !== activeSnapshotDraft &&
        (options.exportArea === 'selected_scenes' || options.exportArea === 'highlighted_text')
          ? resolved.draft
          : undefined;

      const res = await window.electronAPI.exportPdf({
        project: snapshot,
        paperSize: resolved.paperSize,
        includeTitlePage: resolved.includeTitlePage,
        exportArea: resolved.exportArea,
        pageRanges: resolved.pageRanges,
        customDraft,
        password: options.password,
        preserveCharacterHighlights: resolved.preserveCharacterHighlights,
        paginationResult: resolved.paginationResult || undefined,
      });
      if (res.success) {
        console.log('PDF exported successfully to:', res.filePath);
        showToast('PDF exported successfully');
      }
    } catch (err) {
      console.error('PDF export failed:', err);
      alert(`PDF export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const resolveScopedDraft = useCallback(
    (options?: ScopedExportOptions): { draft: ScriptDraft; title: string; isScoped: boolean } | null => {
      if (!options?.selectedSceneIds) {
        return { draft: activeDraft, title: project.title, isScoped: false };
      }
      const filtered = filterDraftBySceneIds(activeDraft, options.selectedSceneIds);
      if (filtered.selectedSceneCount === 0 || filtered.draft.blocks.length === 0) {
        alert('Please select at least one valid scene to export.');
        return null;
      }
      const baseTitle = (project.title || 'Screenplay').trim() || 'Screenplay';
      return {
        draft: filtered.draft,
        title: `${baseTitle} (selected scenes)`,
        isScoped: true,
      };
    },
    [activeDraft, project.title]
  );

  const handleExportText = async (options?: ScopedExportOptions) => {
    const resolved = resolveScopedDraft(options);
    if (!resolved) return;

    const formattedText = exportToPlainText(resolved.draft, project.metadata, {
      includeTitlePage: !resolved.isScoped,
    });
    if (window.electronAPI) {
      try {
        await window.electronAPI.exportTextFile(resolved.title, formattedText);
      } catch (err) {
        console.error('Text export failed:', err);
      }
    } else {
      const blob = new Blob([formattedText], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${resolved.title || 'Screenplay'}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  const handleExportFountain = async (options?: ScopedExportOptions) => {
    const resolved = resolveScopedDraft(options);
    if (!resolved) return;

    const fountainText = exportToFountain(resolved.draft, project.metadata);
    if (window.electronAPI) {
      try {
        await window.electronAPI.exportFountainFile(resolved.title, fountainText);
      } catch (err) {
        console.error('Fountain export failed:', err);
      }
    } else {
      const blob = new Blob([fountainText], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${resolved.title || 'Screenplay'}.fountain`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  const handleExportNativeProject = async (options?: ScopedExportOptions) => {
    const snapshot: ScriptProject = JSON.parse(JSON.stringify(project));
    let exportTitle = project.title;

    if (options?.selectedSceneIds) {
      const snapshotActiveDraft = getActiveDraft(snapshot);
      const filtered = filterDraftBySceneIds(snapshotActiveDraft, options.selectedSceneIds);
      if (filtered.selectedSceneCount === 0 || filtered.draft.blocks.length === 0) {
        alert('Please select at least one valid scene to export.');
        return;
      }
      snapshot.drafts = [filtered.draft];
      snapshot.activeDraftId = filtered.draft.id;
      const baseTitle = (project.title || 'Screenplay').trim() || 'Screenplay';
      exportTitle = `${baseTitle} (selected scenes)`;
    }

    if (window.electronAPI) {
      try {
        await window.electronAPI.exportProjectBundleDialog(exportTitle, snapshot);
      } catch (err) {
        console.error('Project bundle export failed:', err);
      }
    } else {
      const json = exportProjectBundle(snapshot);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${exportTitle || 'Screenplay'}.scriptproject`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  // Import handlers (STORE-02, EXPORT-02, TM-16)
  const handleImportFountain = async () => {
    if (!window.electronAPI) return;
    try {
      const res = await window.electronAPI.importFountainDialog();
      if (res && res.content) {
        const { metadata, draft } = importFromFountain(res.content);
        setHistory([]);
        setFuture([]);
        setProject((prev) => ({
          ...prev,
          title: metadata.title || 'Imported Screenplay',
          metadata,
          drafts: [draft],
          activeDraftId: draft.id,
          revision: prev.revision + 1,
        }));
        setCurrentFilePath(null);
        setSaveStatus('dirty');
      }
    } catch (err) {
      console.error('Import fountain failed:', err);
      alert(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleImportBundle = async () => {
    if (!window.electronAPI) return;
    try {
      const res = await window.electronAPI.importProjectBundleDialog();
      if (res && res.content) {
        // STORE-02: import as new project with fresh IDs and save into DB with collision safety
        const newProj = importProjectBundle(res.content, true);
        const savedProj = window.electronAPI.dbImportProject
          ? await window.electronAPI.dbImportProject(newProj)
          : (await window.electronAPI.dbSaveProject(newProj), newProj);
        setHistory([]);
        setFuture([]);
        setProject(savedProj);
        setCurrentFilePath(null);
        setProjectSource('database');
        setSaveStatus('clean');
        const recents = await window.electronAPI.getRecentProjects();
        setRecentProjects(recents);
      }
    } catch (err) {
      console.error('Import bundle failed:', err);
      alert(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Context Menu: Direct Export from Projects Window without opening
  const handleExportProjectDirectly = useCallback(
    async (rec: RecentProject, format: 'pdf' | 'fountain' | 'bundle') => {
      if (!window.electronAPI) return;
      try {
        let targetProj: ScriptProject | null = null;
        if (rec.source === 'database' || !rec.filePath) {
          targetProj = await window.electronAPI.dbGetProject(rec.id);
        } else {
          targetProj = await window.electronAPI.getProjectData(rec.id, rec.filePath);
        }

        if (!targetProj) {
          alert('Unable to load project for export.');
          return;
        }

        const title = targetProj.title || 'Screenplay';
        const activeDr = getActiveDraft(targetProj);

        if (format === 'pdf') {
          const resolved = await resolveAndPaginateExportDocument({
            project: targetProj,
            paperSize: targetProj.settings?.paperSize || 'a4',
            exportArea: 'entire_script',
            includeTitlePage: true,
          });
          const res = await window.electronAPI.exportPdf({
            project: targetProj,
            paperSize: resolved.paperSize,
            includeTitlePage: resolved.includeTitlePage,
            exportArea: resolved.exportArea,
            paginationResult: resolved.paginationResult || undefined,
          });
          if (res?.success) {
            showToast(`Exported "${title}" to PDF`);
          }
        } else if (format === 'fountain') {
          const fountainText = exportToFountain(activeDr, targetProj.metadata);
          const res = await window.electronAPI.exportFountainFile(title, fountainText);
          if (res?.success) {
            showToast(`Exported "${title}" to Fountain`);
          }
        } else if (format === 'bundle') {
          const res = await window.electronAPI.exportProjectBundleDialog(title, targetProj);
          if (res?.success) {
            showToast(`Exported "${title}" project bundle`);
          }
        }
      } catch (err) {
        console.error('Direct export failed:', err);
        alert(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [showToast]
  );

  // Context Menu: Direct Save As from Projects Window
  const handleSaveAsProjectDirectly = useCallback(
    async (rec: RecentProject) => {
      if (!window.electronAPI) return;
      try {
        let targetProj: ScriptProject | null = null;
        if (rec.source === 'database' || !rec.filePath) {
          targetProj = await window.electronAPI.dbGetProject(rec.id);
        } else {
          targetProj = await window.electronAPI.getProjectData(rec.id, rec.filePath);
        }

        if (!targetProj) {
          alert('Unable to load project.');
          return;
        }

        const title = targetProj.title || 'Screenplay';
        const savedPath = await window.electronAPI.saveProjectDialog(title, targetProj);
        if (savedPath) {
          const recents = await window.electronAPI.getRecentProjects();
          setRecentProjects(recents);
          showToast(`Saved copy to ${savedPath.split('/').pop() || savedPath.split('\\').pop()}`);
        }
      } catch (err) {
        console.error('Direct Save As failed:', err);
        alert(`Save As failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [showToast]
  );

  // Context Menu: Direct Delete from Projects Window
  const handleDeleteProjectDirectly = useCallback(
    async (rec: RecentProject) => {
      if (!window.electronAPI) return;
      const title = rec.title || 'Untitled Screenplay';
      const confirmed = window.confirm(`Are you sure you want to delete "${title}"? This cannot be undone.`);
      if (!confirmed) return;

      try {
        await window.electronAPI.deleteProject(rec.id, rec.filePath);
        invalidateProjectThumbnailCache(rec.id);

        // Remove deleted project from previousSession & persisted tab metadata so count never goes stale
        setPreviousSession((prev) => {
          if (!prev || !prev.openProjectIds.includes(rec.id)) return prev;
          const remaining = prev.openProjectIds.filter((id) => id !== rec.id);
          if (remaining.length === 0) return null;
          const nextPerState = { ...prev.perProjectState };
          delete nextPerState[rec.id];
          return {
            openProjectIds: remaining,
            activeProjectId:
              prev.activeProjectId === rec.id ? remaining[0] : prev.activeProjectId,
            perProjectState: nextPerState,
          };
        });
        const persisted = loadPersistedTabsState();
        if (persisted.openProjectIds.includes(rec.id)) {
          const remainingIds = persisted.openProjectIds.filter((id) => id !== rec.id);
          const nextPerState = { ...persisted.perProjectState };
          delete nextPerState[rec.id];
          savePersistedTabsState({
            openProjectIds: remainingIds,
            activeProjectId:
              persisted.activeProjectId === rec.id
                ? remainingIds[0] ?? null
                : persisted.activeProjectId,
            perProjectState: nextPerState,
          });
        }

        // If the deleted project was the currently opened project in editor, reset editor to a fresh project
        if (project.id === rec.id || (rec.filePath && currentFilePath === rec.filePath)) {
          const fresh = createDefaultProject();
          setHistory([]);
          setFuture([]);
          setProject(fresh);
          setCurrentFilePath(null);
          setProjectSource('database');
          setSaveStatus('clean');
        }

        const recents = await window.electronAPI.getRecentProjects();
        setRecentProjects(recents);
        showToast(`Deleted "${title}"`);
      } catch (err) {
        console.error('Delete project failed:', err);
        alert(`Delete failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [project.id, currentFilePath, showToast]
  );

  const handleLoadProjectForPreview = useCallback(async (rec: RecentProject): Promise<ScriptProject | null> => {
    if (projectRef.current.id === rec.id) {
      return projectRef.current;
    }
    const inMemory = tabSessionsRef.current[rec.id];
    if (inMemory) {
      return inMemory.project;
    }
    if (!window.electronAPI) return null;
    try {
      if (rec.source === 'database' || !rec.filePath) {
        return await window.electronAPI.dbGetProject(rec.id);
      }
      return await window.electronAPI.getProjectData(rec.id, rec.filePath);
    } catch {
      return null;
    }
  }, []);

  return (
    <div
      className="ds-app flex flex-col h-screen w-screen overflow-hidden select-none"
      style={{ background: 'var(--surface-canvas)', color: 'var(--text-primary)' }}
    >
      {/* Header Row 1 (UI-01, UI-02, SAVE-01) */}
      <HeaderRow1
        title={project.title}
        onTitleChange={handleTitleChange}
        openProjects={openProjectTabs}
        activeProjectId={openTabIds.includes(project.id) ? project.id : openTabIds[0] ?? null}
        shortcutsDisabled={
          isWelcomeOpen ||
          libraryModalOpen ||
          exportModalOpen ||
          isCloseModalOpen ||
          isCreateVersionModalOpen ||
          isSwitchVersionModalOpen ||
          Boolean(draftToRemove)
        }
        onNewTab={() => setIsWelcomeOpen(true)}
        onSelectProjectTab={handleSelectProjectTab}
        onCloseProjectTab={handleCloseProjectTab}
        onCloseOtherProjectTabs={handleCloseOtherProjectTabs}
        onCloseProjectTabsToRight={handleCloseProjectTabsToRight}
        onReorderProjectTabs={handleReorderProjectTabs}
        onShowProjectInProjects={handleShowProjectInProjects}
        saveStatus={saveStatus}
        autosaveEnabled={autosaveEnabled}
        inputMode={inputMode}
        brandingLanguage={brandingLanguage}
        onToggleInputMode={handleToggleInputMode}
        currentFilePath={currentFilePath}
        projectSource={projectSource}
        onOpenLibrary={() => setIsWelcomeOpen(true)}
        onOpenSearch={handleOpenSearch}
        onRetrySave={handleSave}
        onExpandTitlePage={() => setIsTitlePageExpanded((prev) => !prev)}
        onOpenCustomDictionary={() => setCustomDictionaryOpen(true)}
        onOpenDiagnostics={() => setDiagnosticModalOpen(true)}
        isDiagnosticsRecording={isDiagnosticsRecording}
        onStartDiagnostics={handleStartDiagnostics}
        onStopDiagnostics={handleStopDiagnostics}
        onExportDiagnostics={handleExportDiagnostics}
        onClearOlderDiagnostics={handleClearOlderDiagnostics}
      />

      {/* Header Row 2 (UI-01, UI-03, DRAFT-01, PAGE-01) */}
      <HeaderRow2
        projectId={openTabIds.includes(project.id) ? project.id : null}
        projectTitle={project.title}
        drafts={project.drafts}
        activeDraftId={project.activeDraftId}
        onSelectDraft={handleSelectDraft}
        onCreateDraft={handleCreateDraft}
        onDeleteDraft={handleDeleteDraft}
        hasActiveProject={openTabIds.includes(project.id)}
        isTitlePageExpanded={isTitlePageExpanded}
        onToggleTitlePage={handleToggleTitlePageExpand}
        zoom={zoom}
        onZoomChange={setZoom}
        onOpenExport={handleOpenExport}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
      />

      {/* Main Document Workspace */}
      <div
        className="flex-1 min-h-0 flex overflow-hidden relative select-text"
        style={{
          '--left-panel-width': sidebarOpen ? 'var(--panel-width)' : '0px',
        } as React.CSSProperties}
      >
        {/* Left Sidebar Panel (Navigation, Language & Settings) */}
        <LeftSidebar
          isOpen={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          inputMode={inputMode}
          onToggleInputMode={handleToggleInputMode}
          onInputModeChange={handleProjectLanguageChange}
          defaultProjectLanguage={defaultProjectLanguage}
          onDefaultProjectLanguageChange={handleDefaultProjectLanguageChange}
          paperSize={project.settings.paperSize}
          onPaperSizeChange={handlePaperSizeChange}
          contdSetting={project.settings.contdSetting}
          onContdSettingChange={handleContdChoice}
          autosaveEnabled={autosaveEnabled}
          onToggleAutosave={handleToggleAutosave}
          showWordCount={showWordCount}
          onToggleWordCount={handleToggleWordCount}
          highlightCharactersSetting={highlightCharactersSetting}
          onHighlightCharactersSettingChange={handleHighlightCharactersChange}
          customDict={globalCustomDict}
          onOpenCustomDictionary={() => {}}
          onOpenRomanConverter={handleOpenRomanConverter}
          onOpenHelp={() => setHelpModalOpen(true)}
          onOpenAbout={() => setAboutModalOpen(true)}
          onOpenDiagnostics={() => setDiagnosticModalOpen(true)}
          onOpenLibrary={() => setLibraryModalOpen(true)}
          onOpenSettings={() => setSettingsModalOpen(true)}
          draft={activeDraft}
          onToggleKeyboard={() => {
            setVirtualKeyboardOpen((prev) => !prev);
            requestAnimationFrame(() => editorRef.current?.focus());
          }}
          onSceneSwitch={handleSceneSwitch}
          activeBlockId={activeBlock?.id}
          onUpdateDraft={handleSceneUpdateDraft}
          theme={theme}
          onThemeChange={handleThemeChange}
          paginationEngine={paginationEngine}
          onPaginationEngineChange={handlePaginationEngineChange}
          projectTitle={project.title}
          saveStatus={saveStatus}
          lastSavedAt={lastSavedAt}
          onSaveNow={handleSave}
          onBackupNow={handleExportDatabaseBackup}
          onOpenExport={handleOpenExport}
          projectCount={recentProjects.length || 1}
        />

        {/* Editor Column: owns the screenplay viewport & bottom-anchored virtual keyboard */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden relative">
          {/* Screenplay Document Canvas & Scroller */}
          <ScreenplayCanvas
            ref={editorRef}
            draft={activeDraft}
            metadata={project.metadata}
            onMetadataChange={handleMetadataChange}
            onDraftChange={handleDraftChange}
            contdSetting={project.settings.contdSetting}
            inputMode={inputMode}
            isVirtualKeyboardOpen={isEffectiveKeyboardOpen}
            keyboardHeight={effectiveDockHeight}
            onToggleVirtualKeyboard={() => {
              setVirtualKeyboardOpen((prev) => !prev);
              requestAnimationFrame(() => editorRef.current?.focus());
            }}
          onShiftChange={setIsShiftHeld}
          onAltOrCtrlChange={setIsAltOrCtrlHeld}
          onTriggerContdPrompt={(characterName) =>
            setContdPrompt({ isOpen: true, characterName })
          }
          paperSize={project.settings.paperSize}
          spellcheck={project.settings.spellcheck}
          zoom={zoom}
          onFocusTitle={setIsTitleEditing}
          onFocusBlock={(block, isMixed) => {
            setActiveBlock(block);
            setIsMixedSelection(Boolean(isMixed));
          }}
          isTitlePageExpanded={isTitlePageExpanded}
          onToggleTitlePageExpand={handleToggleTitlePageExpand}
          highlightCharacters={highlightCharactersSetting}
          isModalOpen={
            isWelcomeOpen ||
            libraryModalOpen ||
            helpModalOpen ||
            aboutModalOpen ||
            exportModalOpen ||
            diagnosticModalOpen ||
            customDictionaryOpen ||
            recoverySnapshot !== null ||
            isCloseModalOpen ||
            isCreateVersionModalOpen ||
            isSwitchVersionModalOpen ||
            draftToRemove !== null ||
            isPasteConvertOpen ||
            Boolean(directPastePrompt?.isOpen) ||
            contdPrompt.isOpen
          }
          onSearchStateChange={setSearchState}
          onDetectRomanPunjabiPaste={handleDetectRomanPunjabiPaste}
          useUnifiedPagination={isUnifiedPaginationActive}
          onPaginationEngineStatusChange={(status) => {
            setIsEditorFallback(status.isFallback);
            if (status.isFallback && status.fallbackReason) {
              console.warn(`[App] Editor pagination fell back to legacy: ${status.fallbackReason}`);
            }
          }}
          onPaginationChange={(res) => {
            lastPaginationResultRef.current = res;
            (window as any).__lastPaginationResult = res;
          }}
        />

          {/* Floating Virtual Keyboard Anchor (transparent; only the keyboard surface intercepts pointer events) */}
          <div
            ref={keyboardDockRef}
            data-testid="virtual-keyboard-dock"
            className="virtual-keyboard-dock w-full flex justify-center items-end"
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: '8px',
              padding: '0 8px',
              height: isEffectiveKeyboardOpen ? `${effectiveDockHeight}px` : '0px',
              overflow: isEffectiveKeyboardOpen ? 'visible' : 'hidden',
              background: 'transparent',
              borderTop: 'none',
              pointerEvents: 'none',
              zIndex: 35,
            }}
          >
            <div
              className="w-full flex justify-center items-end"
              style={{
                pointerEvents: 'none',
                transform:
                  keyboardHorizontalOffset !== 0
                    ? `translateX(${keyboardHorizontalOffset}px)`
                    : undefined,
              }}
            >
              <VirtualGurmukhiKeyboard
                scriptMode={inputMode === 'hi' ? 'hi' : 'pa'}
                isOpen={isEffectiveKeyboardOpen}
                onClose={() => {
                  setVirtualKeyboardOpen(false);
                  editorRef.current?.focus();
                }}
                onInsertOutput={(output) => {
                  editorRef.current?.insertKeyOutput(output);
                  editorRef.current?.focus();
                }}
                onBackspace={() => {
                  editorRef.current?.backspace();
                  editorRef.current?.focus();
                }}
                onDelete={() => {
                  editorRef.current?.deleteForward?.();
                  editorRef.current?.focus();
                }}
                onEnter={() => {
                  editorRef.current?.enter?.();
                  editorRef.current?.focus();
                }}
                onTab={() => {
                  editorRef.current?.tab?.();
                  editorRef.current?.focus();
                }}
                onNavigate={(dir) => {
                  editorRef.current?.navigateArrow?.(dir);
                  editorRef.current?.focus();
                }}
                onUndo={() => handleUndo()}
                onRedo={() => handleRedo()}
                onCopy={() => {
                  void editorRef.current?.copySelection?.();
                }}
                onCut={() => {
                  void editorRef.current?.cutSelection?.();
                }}
                onPaste={() => {
                  void editorRef.current?.pasteFromClipboard?.();
                }}
                onSelectAll={() => {
                  editorRef.current?.selectAll?.();
                }}
                onKeepFocus={() => {
                  editorRef.current?.focus();
                }}
                externalShift={isShiftHeld}
                onShiftChange={setIsShiftHeld}
                externalAltOrCtrl={isAltOrCtrlHeld}
                onAltOrCtrlChange={setIsAltOrCtrlHeld}
                onMeasuredHeight={(h) => {
                  if (h > 0) setMeasuredKeyboardHeight(h);
                }}
              />
            </div>
          </div>
        </div>

        {/* In-Draft Find and Replace Bar (ORG-04 P0, A11Y-01) */}
        <FindBar
          isOpen={isSearchOpen}
          onClose={handleCloseSearch}
          query={searchQuery}
          onQueryChange={handleSearchQueryChange}
          replaceText={replaceText}
          onReplaceTextChange={setReplaceText}
          matchesCount={searchState.matches.length}
          activeIndex={searchState.activeIndex}
          caseSensitive={searchCaseSensitive}
          onToggleCaseSensitive={handleToggleCaseSensitive}
          wholeWord={searchWholeWord}
          onToggleWholeWord={handleToggleWholeWord}
          onFindNext={handleFindNext}
          onFindPrev={handleFindPrev}
          onReplace={handleReplace}
          onReplaceAll={handleReplaceAll}
          inputMode={inputMode}
        />

        {/* Contextual Right-Side Formatting Toolbar (Claude Redesign) */}
        <RightFormattingToolbar
          activeBlock={activeBlock}
          isMixedSelection={isMixedSelection}
          isTitleEditing={isTitleEditing}
          onSelectBlockType={(type) => {
            if (editorRef.current) {
              editorRef.current.setBlockType(type);
            } else if (activeBlock) {
              handleBlockTypeChange(activeBlock.id, type);
            }
            editorRef.current?.focus();
          }}
          onKeepFocus={() => editorRef.current?.focus()}
        />

        {/* Left Vertical Formatting Toolbar (13 icons in 3 groups) */}
        <LeftFormattingToolbar
          activeBlock={activeBlock}
          isTitleEditing={isTitleEditing}
          onApplyFormat={(fmt) => {
            editorRef.current?.toggleFormat(fmt);
            editorRef.current?.focus();
          }}
          onHighlight={() => {
            editorRef.current?.toggleHighlight();
            editorRef.current?.focus();
          }}
          onFormatPainter={() => {
            const active = editorRef.current?.triggerFormatPainter();
            setFormatPainterActive(Boolean(active));
            editorRef.current?.focus();
          }}
          isFormatPainterActive={formatPainterActive}
          onLink={(url) => {
            editorRef.current?.setLink(url);
            editorRef.current?.focus();
          }}
          onAddAnnotationLayer={(layer) => {
            editorRef.current?.setBlockAnnotation(layer);
            editorRef.current?.focus();
          }}
          onComment={(comment) => {
            editorRef.current?.setBlockComment(comment);
            editorRef.current?.focus();
          }}
          onToggleCase={() => {
            editorRef.current?.focus();
          }}
          onCopy={() => {
            if (activeBlock) {
              navigator.clipboard.writeText(activeBlock.text);
            }
            editorRef.current?.focus();
          }}
          isKeyboardOpen={virtualKeyboardOpen}
          onToggleKeyboard={() => {
            setVirtualKeyboardOpen((prev) => !prev);
            editorRef.current?.focus();
          }}
          onKeepFocus={() => editorRef.current?.focus()}
        />

        {/* Bottom-Left Standalone Undo / Redo Pill */}
        <UndoRedoPill
          canUndo={history.length > 0}
          canRedo={future.length > 0}
          onUndo={() => {
            handleUndo();
            editorRef.current?.focus();
          }}
          onRedo={() => {
            handleRedo();
            editorRef.current?.focus();
          }}
          onKeepFocus={() => editorRef.current?.focus()}
          isKeyboardOpen={isEffectiveKeyboardOpen}
          keyboardHeight={effectiveDockHeight}
        />
      </div>

      {/* Bottom-Right Status Chip (STAT-01, PAGE-03, Requirement 4) */}
      <StatusChip
        stats={stats}
        currentPage={currentPage}
        showWordCount={showWordCount}
        onOpenHelp={() => setHelpModalOpen(true)}
        isKeyboardOpen={isEffectiveKeyboardOpen}
        keyboardHeight={effectiveDockHeight}
      />

      {/* Modals & Dialogs */}
      <DiagnosticModal
        isOpen={diagnosticModalOpen}
        onClose={() => setDiagnosticModalOpen(false)}
      />
      <CustomDictionaryModal
        isOpen={customDictionaryOpen}
        onClose={() => setCustomDictionaryOpen(false)}
        customDict={globalCustomDict}
      />
      <ProjectLibraryModal
        isOpen={libraryModalOpen}
        onClose={() => setLibraryModalOpen(false)}
        onNewProject={handleNewProject}
        onOpenFile={handleOpenFile}
        recentProjects={recentProjects}
        onOpenRecent={handleOpenRecent}
        onImportFountain={handleImportFountain}
        onImportBundle={handleImportBundle}
        onExportBackup={handleExportDatabaseBackup}
        onRestoreBackup={handleRestoreDatabaseBackup}
        onExportProjectDirectly={handleExportProjectDirectly}
        onSaveAsProjectDirectly={handleSaveAsProjectDirectly}
        onDeleteProjectDirectly={handleDeleteProjectDirectly}
      />

      <RecoveryModal
        snapshot={recoverySnapshot}
        onRestore={handleRestoreRecovery}
        onDiscard={handleDiscardRecovery}
      />

      <CloseConfirmationModal
        isOpen={isCloseModalOpen}
        autosaveEnabled={autosaveEnabled}
        saveStatus={
          pendingCloseTabId && pendingCloseTabId !== project.id
            ? tabSessionsRef.current[pendingCloseTabId]?.saveStatus ?? 'clean'
            : saveStatus
        }
        projectTitle={
          pendingCloseTabId && pendingCloseTabId !== project.id
            ? tabSessionsRef.current[pendingCloseTabId]?.project.title ?? project.title
            : project.title
        }
        onConfirmClose={handleConfirmClose}
        onSaveAndClose={handleSaveAndClose}
        onCloseWithoutSaving={handleCloseWithoutSaving}
        onCancel={() => {
          setIsCloseModalOpen(false);
          setPendingCloseTabId(null);
          void window.electronAPI?.cancelClose?.();
        }}
        isSaving={isClosingSave}
        saveError={closeSaveError}
      />

      <ExitProgressOverlay
        isOpen={exitProgress.open}
        isSaving={exitProgress.saving}
        isSyncing={exitProgress.syncing}
      />

      <CreateVersionModal
        isOpen={isCreateVersionModalOpen}
        onClose={() => setIsCreateVersionModalOpen(false)}
        onCreate={handleCreateVersion}
        nextVersionNumber={getNextVersionNumber(project)}
        activeVersionName={activeDraft.name}
      />

      <SwitchVersionModal
        isOpen={isSwitchVersionModalOpen}
        onCancel={() => {
          setIsSwitchVersionModalOpen(false);
          setPendingTargetVersionId(null);
        }}
        onSaveAndSwitch={handleSaveAndSwitchVersion}
        onDiscardAndSwitch={handleDiscardAndSwitchVersion}
        targetVersionName={
          project.drafts.find((d) => d.id === pendingTargetVersionId)?.name || 'target version'
        }
      />

      <RemoveVersionModal
        isOpen={Boolean(draftToRemove)}
        versionName={draftToRemove?.name || ''}
        onCancel={() => setDraftToRemove(null)}
        onConfirm={handleConfirmRemoveVersion}
      />

      <HelpShortcutsModal
        isOpen={helpModalOpen}
        onClose={() => setHelpModalOpen(false)}
      />

      <AboutModal
        isOpen={aboutModalOpen}
        onClose={() => setAboutModalOpen(false)}
        brandingLanguage={brandingLanguage}
      />

      <SettingsModal
        isOpen={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        settings={appSettings}
        lastSavedAt={lastSavedAt}
        onSettingsChange={applySettingsSnapshot}
        onSaveNow={() => void flushSave()}
        onOpenLibrary={() => setLibraryModalOpen(true)}
        onOpenExport={() => setExportModalOpen(true)}
        onRefreshLibrary={() => {
          if (window.electronAPI?.getRecentProjects) {
            window.electronAPI.getRecentProjects().then((r) => setRecentProjects(r)).catch(() => {});
          }
        }}
      />

      <ContdPromptModal
        isOpen={contdPrompt.isOpen}
        characterName={contdPrompt.characterName}
        onChoice={handleContdChoice}
      />

      {/* Stage 3: Roman Punjabi to Gurmukhi Paste & Convert Modal */}
      <PasteConvertModal
        isOpen={isPasteConvertOpen}
        onClose={() => setIsPasteConvertOpen(false)}
        onInsert={handleInsertConvertedText}
        initialText={pasteConvertInitialText}
        hasSelection={editorRef.current?.hasSelection() ?? false}
        projectLanguage={activeProjectLanguage}
      />

      {/* Stage 3.D: Direct Paste Detection Prompt */}
      <DirectPastePromptModal
        isOpen={Boolean(directPastePrompt?.isOpen)}
        pastedText={directPastePrompt?.text || ''}
        onConvertAndInsert={handleDirectPasteConvertAndInsert}
        onOpenInConverter={handleDirectPasteOpenInConverter}
        onPasteAsIs={handleDirectPasteAsIs}
        onCancel={handleDirectPasteCancel}
      />

      <ExportModal
        isOpen={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        project={project}
        currentPaperSize={project.settings.paperSize}
        totalPages={stats.pageCount}
        highlightedBlocks={highlightedBlocksForExport}
        scenes={exportScenes}
        enableOriginalPageRef={false}
        onBackToScript={() => editorRef.current?.focus()}
        onExportPdf={handleExportPdf}
        onExportText={handleExportText}
        onExportFountain={handleExportFountain}
        onExportNativeProject={handleExportNativeProject}
        onExportDatabaseBackup={handleExportDatabaseBackup}
      />

      {/* Welcome Screen on launch and upon opening Projects (Requirement 6, 7, 8) */}
      <WelcomeScreen
        isOpen={isWelcomeOpen}
        brandingLanguage={brandingLanguage}
        recentProjects={recentProjects}
        onNewDatabaseProject={handleNewProject}
        onOpenExternalFile={handleOpenFile}
        onOpenRecent={handleOpenRecent}
        hasPreviousSession={Boolean(previousSession && previousSession.openProjectIds.length >= 2)}
        previousSessionCount={previousSession?.openProjectIds.length ?? 0}
        onRestorePreviousSession={handleRestorePreviousSession}
        onLoadProjectForPreview={handleLoadProjectForPreview}
        onRestoreBackup={handleRestoreDatabaseBackup}
        onExportBackup={handleExportDatabaseBackup}
        onExportProjectDirectly={handleExportProjectDirectly}
        onSaveAsProjectDirectly={handleSaveAsProjectDirectly}
        onDeleteProjectDirectly={handleDeleteProjectDirectly}
        canDismiss={true}
        onDismiss={() => {
          if (openTabIdsRef.current.length === 0) {
            activateOrAddProjectTab(projectRef.current, { source: projectSource, filePath: currentFilePath });
          } else {
            setIsWelcomeOpen(false);
          }
        }}
      />

      {/* Non-intrusive Monochromatic Toast Notification */}
      {toastMessage && (
        <div
          className="fixed bottom-12 left-6 z-50 px-3.5 py-2 flex items-center gap-2 animate-in fade-in slide-in-from-bottom-2 duration-150"
          style={{
            background: 'var(--surface-overlay)',
            boxShadow: 'var(--shadow-overlay), inset 0 1px 0 var(--line-edge)',
            borderRadius: 'var(--radius-md)',
            color: 'var(--text-primary)',
            fontSize: 'var(--text-xs)',
          }}
        >
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--accent-fill)' }} />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Account Management Modal (Phase 3A) */}
      <AccountModal />

      {/* Cloud Synchronisation Modals (Phase 4) */}
      <ConflictResolutionModal />
      <InitialSyncModal />
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <CloudAuthProvider>
      <CloudSyncProvider>
        <AppContent />
      </CloudSyncProvider>
    </CloudAuthProvider>
  );
};
