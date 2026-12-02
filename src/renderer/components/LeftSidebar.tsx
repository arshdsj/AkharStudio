/**
 * LeftSidebar.tsx - Collapsible Left Sidebar with Scenes, Tools, and Dedicated Settings
 * Adheres strictly to the Script Editor Design System (tokens.css, components.css, themes.css, reference.html)
 */

import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  ScriptDraft,
  PaperSize,
  ContdSetting,
  HighlightCharactersSetting,
  SaveStatus,
} from '../../types/screenplay';
import {
  Info,
  Languages,
  PanelLeftClose,
  HelpCircle,
  Activity,
  ChevronLeft,
  ChevronDown,
  Users,
  Search,
  X,
  Plus,
  MoreHorizontal,
  GripVertical,
  Pencil,
  Copy,
  ArrowUp,
  ArrowDown,
  Trash2,
  Film,
  Download,
  BookOpen,
  Check,
  AlertCircle,
  User,
} from 'lucide-react';
import { ThemeMode } from '../utils/theme';
import { PaginationEngineSetting } from '../utils/paginationSetting';
import { useCloudAuth } from '../context/CloudAuthContext';
import { CloudAuthState, CloudUser } from '../../types/electron';
import { TransliteratedInput, TransliteratedInputHandle } from './TransliteratedInput';
import { defaultTransliterator, globalCustomDict } from '../../core/transliteration/defaultEngine';
import { CustomDictionary, CustomDictionaryEntry } from '../../core/transliteration/customDictionary';
import {
  extractCharactersFromDraft,
  filterCharacters,
  HIGHLIGHT_PALETTE,
  resolveSwatchForColor,
} from '../../core/model/characterManager';
import {
  DeletedSceneSnapshot,
  extractScenes,
  renameSceneInDraft,
  duplicateSceneInDraft,
  reorderScenesInDraft,
  moveSceneUpInDraft,
  moveSceneDownInDraft,
  deleteSceneFromDraft,
  restoreDeletedSceneInDraft,
  searchScenes,
  addInitialSceneToDraft,
} from '../../core/model/sceneManager';
import { convertRomanPunjabiToGurmukhi } from '../../core/transliteration/textConverter';

interface LeftSidebarProps {
  isOpen: boolean;
  onClose: () => void;
  inputMode: 'pa' | 'en';
  onToggleInputMode: () => void;
  paperSize: PaperSize;
  onPaperSizeChange: (size: PaperSize) => void;
  contdSetting: ContdSetting;
  onContdSettingChange: (setting: ContdSetting) => void;
  showWordCount?: boolean;
  onToggleWordCount?: (show: boolean) => void;
  autosaveEnabled?: boolean;
  onToggleAutosave?: (enabled: boolean) => void;
  highlightCharactersSetting?: HighlightCharactersSetting;
  onHighlightCharactersSettingChange?: (settings: HighlightCharactersSetting) => void;
  customDict?: CustomDictionary;
  onOpenCustomDictionary?: () => void;
  onOpenRomanConverter?: () => void;
  onOpenHelp: () => void;
  onOpenAbout?: () => void;
  onOpenDiagnostics: () => void;
  onOpenLibrary: () => void;
  draft: ScriptDraft;
  onToggleKeyboard?: () => void;
  onSceneSwitch?: (sceneBlockId: string) => void;
  theme?: ThemeMode;
  onThemeChange?: (theme: ThemeMode) => void;
  paginationEngine?: PaginationEngineSetting;
  onPaginationEngineChange?: (engine: PaginationEngineSetting) => void;
  activeBlockId?: string;
  onUpdateDraft?: (updatedDraft: ScriptDraft) => void;

  // Phase 4 Settings Redesign Props
  projectTitle?: string;
  saveStatus?: SaveStatus;
  lastSavedAt?: number;
  onSaveNow?: () => void;
  onBackupNow?: () => void;
  onOpenExport?: () => void;
  projectCount?: number;
  lastBackupDate?: string;

  // Phase 3A Account Props
  authState?: CloudAuthState;
  user?: CloudUser | null;
  onOpenAccount?: (view?: 'sign_in' | 'register' | 'verify_otp' | 'account_details') => void;
}

const DEFAULT_HIGHLIGHT_SETTING: HighlightCharactersSetting = {
  enabled: false,
  color: 'rgba(167, 139, 250, 0.35)',
  selectedCharacters: [],
};

function formatLastSavedTime(timestamp?: number): string {
  if (!timestamp) return 'just now';
  const diffMs = Date.now() - timestamp;
  if (diffMs < 60000) return 'just now';
  const date = new Date(timestamp);
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  isOpen,
  onClose,
  inputMode,
  onToggleInputMode,
  paperSize,
  onPaperSizeChange,
  contdSetting,
  onContdSettingChange,
  showWordCount = true,
  onToggleWordCount = () => {},
  autosaveEnabled = true,
  onToggleAutosave = () => {},
  highlightCharactersSetting = DEFAULT_HIGHLIGHT_SETTING,
  onHighlightCharactersSettingChange = () => {},
  customDict = globalCustomDict,
  onOpenCustomDictionary = () => {},
  onOpenRomanConverter,
  onOpenHelp,
  onOpenAbout = () => {},
  onOpenDiagnostics,
  onOpenLibrary,
  draft,
  onToggleKeyboard,
  onSceneSwitch,
  theme = 'dark',
  onThemeChange,
  activeBlockId,
  onUpdateDraft,
  projectTitle = 'Untitled Screenplay',
  saveStatus = 'clean',
  lastSavedAt,
  onSaveNow = () => {},
  onBackupNow = () => {},
  onOpenExport = () => {},
  projectCount = 1,
  lastBackupDate,
  authState: propAuthState,
  user: propUser,
  onOpenAccount,
}) => {
  const authContext = useCloudAuth();
  const effectiveAuthState = propAuthState ?? authContext.authState;
  const effectiveUser = propUser ?? authContext.user;
  const handleOpenAccount = onOpenAccount ?? authContext.openAccountModal;
  const handleRetry = authContext.retryConnection;
  const handleLogout = authContext.logout;
  const [activeTab, setActiveTab] = useState<'tools' | 'scenes' | 'settings'>('tools');
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);

  // Search state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const searchInputRef = useRef<TransliteratedInputHandle>(null);

  // Tools subview state
  const [toolsView, setToolsView] = useState<'main' | 'characters' | 'dictionary'>('main');
  const [charSearchQuery, setCharSearchQuery] = useState<string>('');
  const charSearchInputRef = useRef<TransliteratedInputHandle>(null);
  const [pendingSelected, setPendingSelected] = useState<Set<string>>(
    () =>
      new Set(
        (highlightCharactersSetting.selectedCharacters || []).map((c) => c.toUpperCase().trim())
      )
  );
  const [pendingColors, setPendingColors] = useState<Record<string, string>>(
    () => ({ ...(highlightCharactersSetting.characterColors || {}) })
  );
  const [activeColorPickerChar, setActiveColorPickerChar] = useState<string | null>(null);

  // Sync pending state when highlightCharactersSetting changes from outside
  const selectedCharsKey = (highlightCharactersSetting.selectedCharacters || []).join(',');
  const colorsKey = JSON.stringify(highlightCharactersSetting.characterColors || {});

  useEffect(() => {
    setPendingSelected(
      new Set(
        (highlightCharactersSetting.selectedCharacters || []).map((c) => c.toUpperCase().trim())
      )
    );
    setPendingColors({ ...(highlightCharactersSetting.characterColors || {}) });
  }, [selectedCharsKey, colorsKey]);

  const handleOpenCharacterSelection = useCallback(() => {
    setPendingSelected(
      new Set(
        (highlightCharactersSetting.selectedCharacters || []).map((c) => c.toUpperCase().trim())
      )
    );
    setPendingColors({ ...(highlightCharactersSetting.characterColors || {}) });
    setCharSearchQuery('');
    setActiveColorPickerChar(null);
    setToolsView('characters');
    setTimeout(() => {
      charSearchInputRef.current?.focus();
    }, 0);
  }, [highlightCharactersSetting]);

  const handleCancelCharacterSelection = useCallback(() => {
    setPendingSelected(
      new Set(
        (highlightCharactersSetting.selectedCharacters || []).map((c) => c.toUpperCase().trim())
      )
    );
    setPendingColors({ ...(highlightCharactersSetting.characterColors || {}) });
    setActiveColorPickerChar(null);
    setToolsView('main');
  }, [highlightCharactersSetting]);

  const handleDoneCharacterSelection = useCallback(() => {
    onHighlightCharactersSettingChange({
      ...highlightCharactersSetting,
      selectedCharacters: Array.from(pendingSelected),
      characterColors: pendingColors,
    });
    setActiveColorPickerChar(null);
    setToolsView('main');
  }, [highlightCharactersSetting, onHighlightCharactersSettingChange, pendingSelected, pendingColors]);

  const handleTogglePendingCharacter = useCallback((charId: string) => {
    setPendingSelected((prev) => {
      const next = new Set(prev);
      if (next.has(charId)) {
        next.delete(charId);
      } else {
        next.add(charId);
      }
      return next;
    });
  }, []);

  const handleSelectAllCharacters = useCallback((charsToSelect: { id: string }[]) => {
    setPendingSelected((prev) => {
      const next = new Set(prev);
      for (const c of charsToSelect) {
        next.add(c.id);
      }
      return next;
    });
  }, []);

  const handleClearAllCharacters = useCallback(() => {
    setPendingSelected(new Set());
  }, []);

  const handleSetCharacterColor = useCallback((charId: string, color: string) => {
    setPendingColors((prev) => ({
      ...prev,
      [charId]: color,
    }));
    setActiveColorPickerChar(null);
  }, []);

  const detectedCharacterItems = useMemo(() => {
    return extractCharactersFromDraft(draft, {
      ...(highlightCharactersSetting.characterColors || {}),
      ...pendingColors,
    });
  }, [draft, highlightCharactersSetting.characterColors, pendingColors]);

  const filteredCharacters = useMemo(() => {
    return filterCharacters(detectedCharacterItems, charSearchQuery);
  }, [detectedCharacterItems, charSearchQuery]);

  // Custom Dictionary subview state (Phase 3)
  const [dictEntries, setDictEntries] = useState<CustomDictionaryEntry[]>(() => customDict.getAllEntries());
  const [dictSearchQuery, setDictSearchQuery] = useState<string>('');
  const [dictSortOrder, setDictSortOrder] = useState<'az' | 'za' | 'recent'>('az');
  const [addRoman, setAddRoman] = useState<string>('');
  const [addGurmukhi, setAddGurmukhi] = useState<string>('');
  const [addConflict, setAddConflict] = useState<CustomDictionaryEntry | null>(null);
  const [editingDictId, setEditingDictId] = useState<string | null>(null);
  const [editRoman, setEditRoman] = useState<string>('');
  const [editGurmukhi, setEditGurmukhi] = useState<string>('');
  const [editConflict, setEditConflict] = useState<CustomDictionaryEntry | null>(null);
  const [dictDeletedToast, setDictDeletedToast] = useState<{
    entry: CustomDictionaryEntry;
    timeoutId: any;
  } | null>(null);

  const refreshDictEntries = useCallback(() => {
    setDictEntries(customDict.getAllEntries());
  }, [customDict]);

  useEffect(() => {
    refreshDictEntries();
    if (!customDict) return;
    return customDict.subscribe(() => {
      refreshDictEntries();
    });
  }, [customDict, refreshDictEntries]);

  const handleAddRomanChange = (val: string) => {
    setAddRoman(val);
    const trimmed = val.trim();
    if (trimmed) {
      const conflict = customDict.findConflict(trimmed);
      setAddConflict(conflict);
    } else {
      setAddConflict(null);
    }
  };

  const handleAddWord = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const normRoman = addRoman.trim().toLowerCase();
    const normGurmukhi = addGurmukhi.trim();
    if (!normRoman || !normGurmukhi || addConflict) return;

    try {
      customDict.addEntry(normGurmukhi, [normRoman]);
      refreshDictEntries();
      setAddRoman('');
      setAddGurmukhi('');
      setAddConflict(null);
    } catch {
      // Handled by conflict check
    }
  };

  const handleReplaceConflict = () => {
    if (!addConflict) return;
    const normRoman = addRoman.trim().toLowerCase();
    const normGurmukhi = addGurmukhi.trim() || addConflict.gurmukhi;
    try {
      customDict.updateEntry(addConflict.id, normGurmukhi, [normRoman], addConflict.notes, true);
      refreshDictEntries();
      setAddRoman('');
      setAddGurmukhi('');
      setAddConflict(null);
    } catch {
      // ignore
    }
  };

  const handleStartEditDict = (entry: CustomDictionaryEntry) => {
    setEditingDictId(entry.id);
    setEditRoman(entry.aliases[0] || '');
    setEditGurmukhi(entry.gurmukhi);
    setEditConflict(null);
  };

  const handleCancelEditDict = () => {
    setEditingDictId(null);
    setEditRoman('');
    setEditGurmukhi('');
    setEditConflict(null);
  };

  const handleEditRomanChange = (val: string, currentEntryId: string) => {
    setEditRoman(val);
    const trimmed = val.trim();
    if (trimmed) {
      const conflict = customDict.findConflict(trimmed, currentEntryId);
      setEditConflict(conflict);
    } else {
      setEditConflict(null);
    }
  };

  const handleSaveEditDict = (entryId: string) => {
    const normRoman = editRoman.trim().toLowerCase();
    const normGurmukhi = editGurmukhi.trim();
    if (!normRoman || !normGurmukhi || editConflict) return;

    try {
      customDict.updateEntry(entryId, normGurmukhi, [normRoman]);
      refreshDictEntries();
      handleCancelEditDict();
    } catch {
      // ignore
    }
  };

  const handleDeleteDictWord = (entry: CustomDictionaryEntry) => {
    customDict.deleteEntry(entry.id);
    refreshDictEntries();

    if (dictDeletedToast?.timeoutId) {
      clearTimeout(dictDeletedToast.timeoutId);
    }

    const timeoutId = setTimeout(() => {
      setDictDeletedToast(null);
    }, 5000);

    setDictDeletedToast({ entry, timeoutId });
  };

  const handleUndoDeleteDictWord = () => {
    if (!dictDeletedToast) return;
    clearTimeout(dictDeletedToast.timeoutId);
    customDict.restoreEntry(dictDeletedToast.entry);
    refreshDictEntries();
    setDictDeletedToast(null);
  };

  const handleExportDictTSV = () => {
    const tsvData = customDict.exportTSV();
    const blob = new Blob([tsvData], { type: 'text/tab-separated-values;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `punjabi_custom_dictionary_${new Date().toISOString().slice(0, 10)}.tsv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const toggleDictSortOrder = () => {
    setDictSortOrder((prev) => {
      if (prev === 'az') return 'za';
      if (prev === 'za') return 'recent';
      return 'az';
    });
  };

  const filteredDictEntries = useMemo(() => {
    let list = [...dictEntries];

    if (dictSearchQuery.trim()) {
      const q = dictSearchQuery.trim().toLowerCase();
      list = list.filter((e) => {
        const matchesRoman = e.aliases.some((a) => a.toLowerCase().includes(q));
        const matchesGurmukhi = e.gurmukhi.toLowerCase().includes(q);
        return matchesRoman || matchesGurmukhi;
      });
    }

    if (dictSortOrder === 'az') {
      list.sort((a, b) => (a.aliases[0] || '').localeCompare(b.aliases[0] || ''));
    } else if (dictSortOrder === 'za') {
      list.sort((a, b) => (b.aliases[0] || '').localeCompare(a.aliases[0] || ''));
    } else if (dictSortOrder === 'recent') {
      list.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    return list;
  }, [dictEntries, dictSearchQuery, dictSortOrder]);

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    sceneId: string;
    x: number;
    y: number;
  } | null>(null);

  // Inline rename state
  const [renamingSceneId, setRenamingSceneId] = useState<string | null>(null);
  const [renamingText, setRenamingText] = useState<string>('');
  const renameInputRef = useRef<HTMLInputElement>(null);

  // Drag and drop state
  const [draggedSceneId, setDraggedSceneId] = useState<string | null>(null);
  const [dragOverSceneId, setDragOverSceneId] = useState<string | null>(null);
  const [dropPosition, setDropPosition] = useState<'before' | 'after' | null>(null);

  // Deleted toast notification state
  const [deletedToast, setDeletedToast] = useState<{
    snapshot: DeletedSceneSnapshot;
    timeoutId: any;
  } | null>(null);

  // Extract structured scenes from draft
  const scenes = useMemo(() => extractScenes(draft), [draft]);

  // Compute active scene from focused block or manual selection
  const activeSceneId = useMemo(() => {
    if (selectedSceneId && scenes.some((s) => s.id === selectedSceneId)) {
      return selectedSceneId;
    }
    if (activeBlockId) {
      const blockIdx = draft.blocks.findIndex((b) => b.id === activeBlockId);
      if (blockIdx !== -1) {
        const found = scenes.find((s) => blockIdx >= s.startIndex && blockIdx < s.endIndex);
        if (found) return found.id;
      }
    }
    return scenes[0]?.id || null;
  }, [scenes, selectedSceneId, activeBlockId, draft.blocks]);

  // Search results with transliteration support
  const { matches: filteredScenes, transliteratedQuery } = useMemo(() => {
    return searchScenes(scenes, searchQuery, (text) => {
      const res = convertRomanPunjabiToGurmukhi(text);
      return res.convertedText;
    });
  }, [scenes, searchQuery]);

  const handleJumpToScene = useCallback(
    (blockId: string) => {
      setSelectedSceneId(blockId);
      onSceneSwitch?.(blockId);
      const el = document.querySelector(`[data-block-id="${blockId}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('ring-2', 'ring-zinc-400');
        setTimeout(() => {
          el.classList.remove('ring-2', 'ring-zinc-400');
        }, 1200);
      }
    },
    [onSceneSwitch]
  );

  // Context menu dismissal
  useEffect(() => {
    if (!contextMenu) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.ds-menu')) {
        setContextMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [contextMenu]);

  // Global '/' shortcut to focus search when scenes tab or character selection view is open
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return;
      const target = e.target as HTMLElement;
      const isEditing =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable;
      if (!isEditing && e.key === '/') {
        if (activeTab === 'scenes') {
          e.preventDefault();
          searchInputRef.current?.focus();
        } else if (activeTab === 'tools' && toolsView === 'characters') {
          e.preventDefault();
          charSearchInputRef.current?.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab, toolsView, isOpen]);

  // Rename handlers
  const handleStartRename = (sceneId: string, currentText: string) => {
    setContextMenu(null);
    setRenamingSceneId(sceneId);
    setRenamingText(currentText);
    setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 10);
  };

  const handleCommitRename = () => {
    if (!renamingSceneId) return;
    const trimmed = renamingText.trim().toUpperCase();
    const scene = scenes.find((s) => s.id === renamingSceneId);
    if (trimmed && scene && trimmed !== scene.headingText) {
      const updated = renameSceneInDraft(draft, renamingSceneId, trimmed);
      onUpdateDraft?.(updated);
    }
    setRenamingSceneId(null);
  };

  // Duplicate handler
  const handleDuplicateScene = (sceneId: string) => {
    setContextMenu(null);
    const { updatedDraft, newSceneId } = duplicateSceneInDraft(draft, sceneId);
    onUpdateDraft?.(updatedDraft);
    setSelectedSceneId(newSceneId);
    setTimeout(() => handleJumpToScene(newSceneId), 50);
  };

  // Move up/down handlers
  const handleMoveSceneUp = (sceneId: string) => {
    setContextMenu(null);
    const updated = moveSceneUpInDraft(draft, sceneId);
    onUpdateDraft?.(updated);
    setSelectedSceneId(sceneId);
  };

  const handleMoveSceneDown = (sceneId: string) => {
    setContextMenu(null);
    const updated = moveSceneDownInDraft(draft, sceneId);
    onUpdateDraft?.(updated);
    setSelectedSceneId(sceneId);
  };

  // Delete scene handler
  const handleDeleteScene = (sceneId: string) => {
    setContextMenu(null);
    if (deletedToast) {
      clearTimeout(deletedToast.timeoutId);
    }

    const sceneIdx = scenes.findIndex((s) => s.id === sceneId);
    const { updatedDraft, snapshot } = deleteSceneFromDraft(draft, sceneId);
    if (!snapshot) return;

    onUpdateDraft?.(updatedDraft);

    // Adjust active scene if active scene was deleted
    if (activeSceneId === sceneId) {
      const remainingScenes = scenes.filter((s) => s.id !== sceneId);
      const nextActive = remainingScenes[sceneIdx] || remainingScenes[sceneIdx - 1] || null;
      setSelectedSceneId(nextActive?.id || null);
      if (nextActive) {
        handleJumpToScene(nextActive.id);
      }
    }

    const timeoutId = setTimeout(() => {
      setDeletedToast(null);
    }, 6000);

    setDeletedToast({ snapshot, timeoutId });
  };

  // Undo delete handler
  const handleUndoDelete = useCallback(() => {
    if (!deletedToast) return;
    clearTimeout(deletedToast.timeoutId);
    const restored = restoreDeletedSceneInDraft(draft, deletedToast.snapshot);
    onUpdateDraft?.(restored);
    setSelectedSceneId(deletedToast.snapshot.sceneId);
    setTimeout(() => handleJumpToScene(deletedToast.snapshot.sceneId), 50);
    setDeletedToast(null);
  }, [deletedToast, draft, onUpdateDraft, handleJumpToScene]);

  // Toast keyboard listeners (Cmd+Z or Escape)
  useEffect(() => {
    if (!deletedToast) return;
    const handleToastKeyDown = (e: KeyboardEvent) => {
      const isMod = e.metaKey || e.ctrlKey;
      if (isMod && e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndoDelete();
      } else if (e.key === 'Escape') {
        clearTimeout(deletedToast.timeoutId);
        setDeletedToast(null);
      }
    };
    window.addEventListener('keydown', handleToastKeyDown);
    return () => window.removeEventListener('keydown', handleToastKeyDown);
  }, [deletedToast, handleUndoDelete]);

  // Add initial or new scene
  const handleAddScene = () => {
    const { updatedDraft, sceneId } = addInitialSceneToDraft(draft);
    onUpdateDraft?.(updatedDraft);
    setSelectedSceneId(sceneId);
    setTimeout(() => {
      handleJumpToScene(sceneId);
      handleStartRename(sceneId, 'EXT. NEW SCENE - DAY');
    }, 50);
  };

  // Drag and Drop handlers
  const handleDragStart = (e: React.DragEvent, sceneId: string) => {
    setDraggedSceneId(sceneId);
    e.dataTransfer.setData('text/plain', sceneId);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: React.DragEvent, sceneId: string) => {
    e.preventDefault();
    if (!draggedSceneId || draggedSceneId === sceneId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relY = e.clientY - rect.top;
    const pos: 'before' | 'after' =
      rect.height > 0 && relY >= rect.height / 2 ? 'after' : 'before';
    setDragOverSceneId(sceneId);
    setDropPosition(pos);
  };

  const handleDragLeave = (_e: React.DragEvent, sceneId: string) => {
    if (dragOverSceneId === sceneId) {
      setDragOverSceneId(null);
      setDropPosition(null);
    }
  };

  const handleDrop = (e: React.DragEvent, targetSceneId: string) => {
    e.preventDefault();
    const effectiveDropPos = dropPosition || 'before';
    if (draggedSceneId && draggedSceneId !== targetSceneId) {
      const updated = reorderScenesInDraft(draft, draggedSceneId, targetSceneId, effectiveDropPos);
      onUpdateDraft?.(updated);
      setSelectedSceneId(draggedSceneId);
    }
    setDraggedSceneId(null);
    setDragOverSceneId(null);
    setDropPosition(null);
  };

  const handleDragEnd = () => {
    setDraggedSceneId(null);
    setDragOverSceneId(null);
    setDropPosition(null);
  };

  return (
    <div
      className={`ds-panel-container ${isOpen ? 'is-open' : 'is-closed'}`}
      aria-hidden={!isOpen}
    >
      <aside className="ds-panel" id="panel" aria-label="Sidebar Navigation and Settings">
        {/* Panel Header & Navigation Tabs */}
        {activeTab === 'tools' && toolsView === 'characters' ? (
          <header
            className="ds-panel__header flex items-center justify-between border-b px-3 select-none shrink-0"
            style={{
              height: 'var(--panel-header-h)',
              borderColor: 'var(--line-separator)',
            }}
          >
            <button
              type="button"
              onClick={handleCancelCharacterSelection}
              className="ds-btn ds-btn--quiet p-1 -ml-1 text-xs flex items-center gap-1"
              style={{ color: 'var(--text-secondary)' }}
              aria-label="Back to Tools"
            >
              <ChevronLeft size={16} />
              <span>Tools</span>
            </button>
            <h2 className="text-sm font-semibold truncate m-0" style={{ color: 'var(--text-primary)' }}>
              Highlight characters
            </h2>
            <div className="w-10" />
          </header>
        ) : activeTab === 'tools' && toolsView === 'dictionary' ? (
          <header
            className="ds-panel__header flex items-center justify-between border-b px-3 select-none shrink-0"
            style={{
              height: 'var(--panel-header-h)',
              borderColor: 'var(--line-separator)',
            }}
          >
            <button
              type="button"
              onClick={() => setToolsView('main')}
              className="ds-btn ds-btn--quiet p-1 -ml-1 text-xs flex items-center gap-1"
              style={{ color: 'var(--text-secondary)' }}
              aria-label="Back to Tools"
            >
              <ChevronLeft size={16} />
              <span>Tools</span>
            </button>
            <h2 className="text-sm font-semibold truncate m-0" style={{ color: 'var(--text-primary)' }}>
              Custom dictionary
            </h2>
            <button
              type="button"
              onClick={handleExportDictTSV}
              className="ds-icon-btn shrink-0"
              title="Export custom dictionary as TSV"
              aria-label="Export custom dictionary"
            >
              <Download size={15} />
            </button>
          </header>
        ) : (
          <>
            <header
              className="ds-panel__header flex items-center justify-between border-b px-3 select-none shrink-0"
              style={{
                height: 'var(--panel-header-h)',
                borderColor: 'var(--line-separator)',
              }}
            >
              <div className="flex flex-col min-w-0 pr-2">
                <span
                  className="text-sm font-semibold truncate"
                  style={{ color: 'var(--text-primary)' }}
                  title={projectTitle}
                >
                  {projectTitle}
                </span>
                <span className="text-[11px] flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                  {!autosaveEnabled ? (
                    saveStatus === 'dirty' ? (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0 inline-block" />
                        <span className="text-amber-300 font-medium">Autosave off · unsaved changes</span>
                      </>
                    ) : (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-stone-400 shrink-0 inline-block" />
                        <span>Autosave off · saved</span>
                      </>
                    )
                  ) : saveStatus === 'saving' ? (
                    <>
                      <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse shrink-0 inline-block" />
                      <span>Saving...</span>
                    </>
                  ) : saveStatus === 'error' ? (
                    <>
                      <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0 inline-block" />
                      <span className="text-red-400">Save failed</span>
                    </>
                  ) : saveStatus === 'dirty' ? (
                    <>
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0 inline-block" />
                      <span>Unsaved changes</span>
                    </>
                  ) : (
                    <>
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0 inline-block" />
                      <span>Saved · {formatLastSavedTime(lastSavedAt)}</span>
                    </>
                  )}
                </span>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="ds-icon-btn shrink-0"
                aria-label="Collapse panel"
                title="Collapse Panel (Cmd/Ctrl+\ or click icon)"
              >
                <PanelLeftClose size={16} />
              </button>
            </header>

            {/* Three balanced navigation tabs: Scenes, Tools, and Dedicated Settings */}
            <div className="ds-tabs" role="tablist">
              <button
                type="button"
                className="ds-tab"
                role="tab"
                aria-selected={activeTab === 'scenes'}
                onClick={() => {
                  setActiveTab('scenes');
                  setToolsView('main');
                }}
              >
                <span>Scenes</span>
                <span className="ds-tab__count">{scenes.length}</span>
              </button>
              <button
                type="button"
                className="ds-tab"
                role="tab"
                aria-selected={activeTab === 'tools'}
                onClick={() => setActiveTab('tools')}
              >
                <span>Tools</span>
              </button>
              <button
                type="button"
                className="ds-tab"
                role="tab"
                aria-selected={activeTab === 'settings'}
                onClick={() => {
                  setActiveTab('settings');
                  setToolsView('main');
                }}
              >
                <span>Settings</span>
              </button>
            </div>
          </>
        )}

        {/* 1. Scenes Tab Body */}
        <div
          className="ds-panel__body flex-1 overflow-hidden p-0 flex flex-col"
          id="tab-scenes"
          hidden={activeTab !== 'scenes'}
          style={{ padding: 0, gap: 0 }}
        >
          {/* Top Search & Actions Bar */}
          <div
            className="shrink-0 flex items-center gap-1.5 p-2.5 border-b select-none"
            style={{ borderColor: 'var(--line-separator)' }}
          >
            <div className="relative flex-1 flex items-center">
              <Search
                size={13}
                className="absolute left-2.5 pointer-events-none z-10"
                style={{ color: 'var(--text-secondary)' }}
              />
              <TransliteratedInput
                ref={searchInputRef}
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder="Find a scene or location"
                ariaLabel="Find a scene or location"
                inputMode={inputMode}
                transliterator={defaultTransliterator}
                className="ds-input font-mono text-xs w-full"
                containerClassName="relative flex-1 flex items-center min-w-0"
                style={{
                  height: 'var(--h-md)',
                  paddingLeft: '28px',
                  paddingRight: searchQuery ? '26px' : '22px',
                  background: 'var(--surface-sunken)',
                }}
                onKeyDown={(e, isTranslitActive) => {
                  if (e.key === 'Escape') {
                    setSearchQuery('');
                  } else if (e.key === 'Enter' && !isTranslitActive) {
                    if (filteredScenes.length > 0) {
                      handleJumpToScene(filteredScenes[0].id);
                    }
                  }
                }}
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 p-0.5 rounded text-zinc-400 hover:text-zinc-200 transition-colors z-10"
                  aria-label="Clear search"
                  title="Clear search"
                >
                  <X size={12} />
                </button>
              ) : (
                <span
                  className="absolute right-2 text-[10px] pointer-events-none font-mono"
                  style={{ color: 'var(--text-disabled)' }}
                >
                  /
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={handleAddScene}
              className="ds-icon-btn shrink-0"
              style={{
                width: 'var(--h-md)',
                height: 'var(--h-md)',
                background: 'var(--surface-control)',
              }}
              title="Add scene"
              aria-label="Add scene"
            >
              <Plus size={15} />
            </button>
          </div>

          {/* Search Match Info Subheader */}
          {searchQuery.trim().length > 0 && (
            <div
              className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 text-[11px] border-b select-none"
              style={{
                borderColor: 'var(--line-separator)',
                background: 'var(--surface-panel)',
                color: 'var(--text-secondary)',
              }}
            >
              <Languages size={12} style={{ color: 'var(--text-accent)' }} />
              <span className="truncate">
                {transliteratedQuery ? (
                  <>
                    Matching <strong style={{ color: 'var(--text-primary)' }}>{transliteratedQuery}</strong> ·{' '}
                    {filteredScenes.length} of {scenes.length} scenes
                  </>
                ) : (
                  <>
                    {filteredScenes.length} of {scenes.length} {scenes.length === 1 ? 'scene' : 'scenes'}
                  </>
                )}
              </span>
            </div>
          )}

          {/* Scene List Scroll Area */}
          <div className="flex-1 overflow-y-auto px-2 py-1.5">
            {scenes.length === 0 ? (
              /* Global Empty State (07-scenes-empty.png) */
              <div className="ds-empty h-full flex flex-col items-center justify-center text-center p-6 gap-2.5">
                <div
                  className="w-12 h-12 rounded-full flex items-center justify-center mb-1"
                  style={{
                    border: '1px dashed var(--line-separator)',
                    background: 'var(--surface-sunken)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <Film size={20} />
                </div>
                <div
                  className="font-semibold text-sm"
                  style={{ color: 'var(--text-primary)' }}
                >
                  No scenes yet
                </div>
                <p
                  className="text-xs max-w-[240px] leading-relaxed"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Scenes build up here as you write scene headings — or start with one now.
                </p>
                <button
                  type="button"
                  onClick={handleAddScene}
                  className="ds-btn ds-btn--primary flex items-center gap-1.5 mt-2"
                >
                  <Plus size={14} />
                  <span>Add first scene</span>
                </button>
                <span
                  className="text-[11px] mt-2 select-none"
                  style={{ color: 'var(--text-disabled)' }}
                >
                  Tip: type <strong className="font-mono" style={{ color: 'var(--text-secondary)' }}>INT.</strong> or <strong className="font-mono" style={{ color: 'var(--text-secondary)' }}>EXT.</strong> to begin a heading
                </span>
              </div>
            ) : filteredScenes.length === 0 ? (
              /* Search Empty State (06-scenes-search-empty.png) */
              <div className="ds-empty h-full flex flex-col items-center justify-center text-center p-6 gap-2.5">
                <div
                  className="w-12 h-12 rounded-full flex items-center justify-center mb-1"
                  style={{
                    border: '1px dashed var(--line-separator)',
                    background: 'var(--surface-sunken)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <Search size={20} />
                </div>
                <div
                  className="font-semibold text-sm"
                  style={{ color: 'var(--text-primary)' }}
                >
                  No scenes match &ldquo;{searchQuery}&rdquo;
                </div>
                <p
                  className="text-xs max-w-[240px] leading-relaxed"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Try another spelling, or search by location, like INT. or EXT.
                </p>
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="ds-btn mt-2"
                  style={{ background: 'var(--surface-control)' }}
                >
                  Clear search
                </button>
              </div>
            ) : (
              /* Scene List Rows (01-scenes-default.png, 03-scenes-drag-reorder.png, 04-scenes-rename.png) */
              <div className="ds-scene-list" role="list" aria-label="Scenes">
                {filteredScenes.map((item) => {
                  const isActive = item.id === activeSceneId;
                  const isRenaming = renamingSceneId === item.id;
                  const isDragging = draggedSceneId === item.id;
                  const isDragOver = dragOverSceneId === item.id;
                  const formattedNum = String(item.sceneNumber).padStart(2, '0');

                  return (
                    <div
                      key={item.id}
                      className="relative group"
                      onDragOver={(e) => handleDragOver(e, item.id)}
                      onDragLeave={(e) => handleDragLeave(e, item.id)}
                      onDrop={(e) => handleDrop(e, item.id)}
                    >
                      {/* Insertion Indicator Line (top) */}
                      {isDragOver && dropPosition === 'before' && (
                        <div className="ds-drag-indicator ds-drag-indicator--top" />
                      )}

                      <div
                        role="listitem"
                        tabIndex={0}
                        onClick={() => {
                          if (!isRenaming) handleJumpToScene(item.id);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setContextMenu({
                            sceneId: item.id,
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'F2') {
                            e.preventDefault();
                            handleStartRename(item.id, item.headingText);
                          } else if (e.key === 'Enter') {
                            if (!isRenaming) handleJumpToScene(item.id);
                          } else if (e.altKey && e.key === 'ArrowUp') {
                            e.preventDefault();
                            handleMoveSceneUp(item.id);
                          } else if (e.altKey && e.key === 'ArrowDown') {
                            e.preventDefault();
                            handleMoveSceneDown(item.id);
                          }
                        }}
                        className={`ds-scene-row select-none ${isActive ? 'is-active' : ''} ${
                          isDragging ? 'is-dragging' : ''
                        }`}
                        aria-selected={isActive}
                        title={`Scene ${item.sceneNumber}: ${item.headingText}`}
                      >
                        {/* Drag Handle */}
                        <div
                          draggable
                          onDragStart={(e) => handleDragStart(e, item.id)}
                          onDragEnd={handleDragEnd}
                          onClick={(e) => e.stopPropagation()}
                          className="ds-drag-handle"
                          title="Drag to reorder scene"
                          aria-label="Drag handle"
                        >
                          <GripVertical size={13} />
                        </div>

                        {/* Scene Sequence Number */}
                        <span
                          className="font-mono text-xs shrink-0 select-none"
                          style={{
                            width: '20px',
                            color: isActive ? 'var(--text-accent)' : 'var(--text-secondary)',
                            fontWeight: isActive ? '600' : 'normal',
                          }}
                        >
                          {formattedNum}
                        </span>

                        {/* Scene Heading Content / Inline Rename */}
                        <div className="flex-1 min-w-0 flex flex-col justify-center gap-0.5">
                          {isRenaming ? (
                            <div className="w-full" onClick={(e) => e.stopPropagation()}>
                              <input
                                ref={renameInputRef}
                                type="text"
                                value={renamingText}
                                onChange={(e) => setRenamingText(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handleCommitRename();
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    setRenamingSceneId(null);
                                  }
                                }}
                                onBlur={handleCommitRename}
                                className="ds-input font-mono uppercase text-xs w-full"
                                style={{
                                  height: '24px',
                                  padding: '0 6px',
                                  background: 'var(--surface-sunken)',
                                  border: '1px solid var(--focus-ring)',
                                  borderRadius: 'var(--radius-sm)',
                                }}
                              />
                              <div
                                className="flex items-center gap-1.5 text-[10px] mt-1 select-none"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                <kbd
                                  className="px-1 py-0.2 rounded font-mono text-[9px]"
                                  style={{
                                    background: 'var(--surface-control)',
                                    color: 'var(--text-primary)',
                                  }}
                                >
                                  ↵
                                </kbd>
                                <span>save</span>
                                <kbd
                                  className="px-1 py-0.2 rounded font-mono text-[9px]"
                                  style={{
                                    background: 'var(--surface-control)',
                                    color: 'var(--text-primary)',
                                  }}
                                >
                                  esc
                                </kbd>
                                <span>cancel</span>
                              </div>
                            </div>
                          ) : (
                            <>
                              <span
                                className="font-mono text-xs truncate tracking-wide"
                                style={{
                                  color: isActive ? 'var(--text-primary)' : 'inherit',
                                  fontWeight: isActive ? '500' : 'normal',
                                }}
                              >
                                {item.headingText}
                              </span>
                              <span
                                className="text-[11px] select-none"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                {item.wordCount} words
                              </span>
                            </>
                          )}
                        </div>

                        {/* Action Buttons / Options */}
                        {!isRenaming && (
                          <div className="shrink-0 flex items-center gap-1">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setContextMenu({
                                  sceneId: item.id,
                                  x: rect.left,
                                  y: rect.bottom + 4,
                                });
                              }}
                              className="p-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-white/10 transition-opacity"
                              style={{ color: 'var(--text-secondary)' }}
                              title="Scene options"
                              aria-label="Scene options"
                            >
                              <MoreHorizontal size={14} />
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Insertion Indicator Line (bottom) */}
                      {isDragOver && dropPosition === 'after' && (
                        <div className="ds-drag-indicator ds-drag-indicator--bottom" />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Search Result Bottom Bar */}
          {searchQuery.trim().length > 0 && filteredScenes.length > 0 && (
            <div
              className="shrink-0 flex items-center justify-between px-3 py-1.5 text-xs border-t select-none"
              style={{
                borderColor: 'var(--line-separator)',
                background: 'var(--surface-panel)',
                color: 'var(--text-secondary)',
              }}
            >
              <span>
                {filteredScenes.length} {filteredScenes.length === 1 ? 'result' : 'results'}
              </span>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-xs hover:underline cursor-pointer"
                style={{ color: 'var(--text-accent)' }}
              >
                Clear search
              </button>
            </div>
          )}

          {/* Deletion Undo Notification Toast (09-scenes-deleted-undo.png) */}
          {deletedToast && (
            <div className="p-2 shrink-0 select-none">
              <div
                className="ds-toast flex items-center justify-between px-3 py-2 text-xs"
                role="status"
                aria-live="polite"
              >
                <div className="flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
                  <Trash2 size={13} style={{ color: 'var(--text-secondary)' }} />
                  <span>Scene {deletedToast.snapshot.sceneNumber} deleted</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleUndoDelete}
                    className="cursor-pointer font-medium hover:underline"
                    style={{ color: 'var(--text-accent)', background: 'none', border: 'none', padding: 0 }}
                  >
                    Undo
                  </button>
                  <span className="font-mono text-[10px]" style={{ color: 'var(--text-disabled)' }}>
                    ⌘Z
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      clearTimeout(deletedToast.timeoutId);
                      setDeletedToast(null);
                    }}
                    className="cursor-pointer p-0.5 rounded"
                    style={{ color: 'var(--text-secondary)', background: 'none', border: 'none' }}
                    aria-label="Dismiss"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 2. Tools Tab Body (Writing & Transliteration Tools) */}
        <div
          className={`ds-panel__body flex-1 ${
            toolsView === 'characters' || toolsView === 'dictionary'
              ? 'p-0 gap-0 overflow-hidden flex flex-col'
              : 'overflow-y-auto'
          }`}
          id="tab-tools"
          hidden={activeTab !== 'tools'}
          style={toolsView === 'characters' || toolsView === 'dictionary' ? { padding: 0, gap: 0 } : undefined}
        >
          {toolsView === 'characters' ? (
            /* Character Selection Subview (16-characters-selected.png / 17-characters-empty.png) */
            <div className="flex-1 flex flex-col h-full overflow-hidden">
              {detectedCharacterItems.length === 0 ? (
                /* Empty state (17-characters-empty.png) */
                <div className="ds-empty flex-1 flex flex-col items-center justify-center text-center p-6 gap-3">
                  <div
                    className="w-16 h-16 rounded-full flex items-center justify-center mb-1"
                    style={{
                      border: '1px dashed var(--line-separator)',
                      background: 'var(--surface-sunken)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <Users size={24} />
                  </div>
                  <div className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>
                    No characters yet
                  </div>
                  <p className="text-xs max-w-[220px]" style={{ color: 'var(--text-secondary)' }}>
                    Characters appear here automatically once you write a dialogue cue in your script.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setToolsView('main');
                      onClose?.();
                    }}
                    className="ds-btn flex items-center gap-1.5 mt-2 text-xs"
                    aria-label="Back to script"
                  >
                    <ChevronLeft size={14} />
                    <span>Back to script</span>
                  </button>
                  <p className="text-[11px] mt-6" style={{ color: 'var(--text-disabled)' }}>
                    Tip: cues are lines in capitals, like BUTA SINGH
                  </p>
                </div>
              ) : (
                /* Character list (16-characters-selected.png) */
                <>
                  {/* Search Bar */}
                  <div
                    className="shrink-0 flex items-center gap-1.5 p-2.5 border-b select-none"
                    style={{ borderColor: 'var(--line-separator)' }}
                  >
                    <div className="relative flex-1 flex items-center">
                      <Search
                        size={13}
                        className="absolute left-2.5 pointer-events-none z-10"
                        style={{ color: 'var(--text-secondary)' }}
                      />
                      <TransliteratedInput
                        ref={charSearchInputRef}
                        value={charSearchQuery}
                        onChange={setCharSearchQuery}
                        placeholder="Find a character"
                        ariaLabel="Find a character"
                        inputMode={inputMode}
                        transliterator={defaultTransliterator}
                        className="ds-input font-mono text-xs w-full"
                        containerClassName="relative flex-1 flex items-center min-w-0"
                        style={{
                          height: 'var(--h-md)',
                          paddingLeft: '28px',
                          paddingRight: charSearchQuery ? '26px' : '22px',
                          background: 'var(--surface-sunken)',
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            setCharSearchQuery('');
                          }
                        }}
                      />
                      {charSearchQuery ? (
                        <button
                          type="button"
                          onClick={() => setCharSearchQuery('')}
                          className="absolute right-2 p-0.5 rounded text-zinc-400 hover:text-zinc-200 transition-colors z-10"
                          aria-label="Clear character search"
                        >
                          <X size={12} />
                        </button>
                      ) : (
                        <span
                          className="absolute right-2 text-[10px] pointer-events-none font-mono"
                          style={{ color: 'var(--text-disabled)' }}
                        >
                          /
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Subheader with counts and select all / clear */}
                  <div
                    className="shrink-0 flex items-center justify-between px-3 py-2 text-xs border-b select-none"
                    style={{
                      borderColor: 'var(--line-separator)',
                      background: 'var(--surface-panel)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <span className="text-[11px]">
                      {detectedCharacterItems.length}{' '}
                      {detectedCharacterItems.length === 1 ? 'character' : 'characters'} in this script
                    </span>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleSelectAllCharacters(filteredCharacters)}
                        className="text-[11px] hover:underline transition-colors cursor-pointer"
                        style={{ color: 'var(--text-accent)', background: 'none', border: 'none', padding: 0 }}
                      >
                        Select all
                      </button>
                      <button
                        type="button"
                        onClick={handleClearAllCharacters}
                        className="text-[11px] hover:underline transition-colors cursor-pointer"
                        style={{ color: 'var(--text-secondary)', background: 'none', border: 'none', padding: 0 }}
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {/* Character Rows List */}
                  <div className="flex-1 overflow-y-auto px-2 py-1.5 flex flex-col gap-1">
                    {filteredCharacters.length === 0 ? (
                      <div className="p-4 text-center text-xs" style={{ color: 'var(--text-secondary)' }}>
                        No characters match &ldquo;{charSearchQuery}&rdquo;
                      </div>
                    ) : (
                      filteredCharacters.map((char) => {
                        const isSelected = pendingSelected.has(char.id);
                        const assignedColor = pendingColors[char.id] || char.assignedColor;
                        const swatch = resolveSwatchForColor(assignedColor);
                        const isPickerOpen = activeColorPickerChar === char.id;

                        return (
                          <div key={char.id} className="relative">
                            <div
                              className={`flex items-center justify-between p-2 rounded transition-colors ${
                                isSelected ? 'bg-zinc-800/40' : 'hover:bg-zinc-800/20'
                              }`}
                              style={{
                                border: isSelected
                                  ? '1px solid var(--line-separator)'
                                  : '1px solid transparent',
                              }}
                            >
                              {/* Checkbox + Avatar + Name + Lines */}
                              <label className="flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer select-none">
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => handleTogglePendingCharacter(char.id)}
                                  className="w-4 h-4 rounded accent-blue-600 shrink-0 cursor-pointer"
                                  aria-label={`Select ${char.name}`}
                                />

                                <div
                                  className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 font-medium text-xs"
                                  style={{
                                    backgroundColor: assignedColor
                                      .replace('0.35', '0.2')
                                      .replace('rgb(', 'rgba('),
                                    color: swatch,
                                    border: `1px solid ${swatch}33`,
                                  }}
                                >
                                  {char.initial}
                                </div>

                                <div className="flex-1 min-w-0">
                                  <div
                                    className="font-mono text-xs font-semibold uppercase tracking-wide truncate"
                                    style={{ color: 'var(--text-primary)' }}
                                  >
                                    {char.name}
                                  </div>
                                  <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                                    {char.lineCount} {char.lineCount === 1 ? 'line' : 'lines'}
                                  </div>
                                </div>
                              </label>

                              {/* Color picker dropdown trigger (visible when selected) */}
                              {isSelected && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setActiveColorPickerChar((prev) =>
                                      prev === char.id ? null : char.id
                                    )
                                  }
                                  className="flex items-center gap-1 p-1 rounded hover:bg-zinc-700/40 transition-colors ml-2 shrink-0 cursor-pointer"
                                  style={{ background: 'none', border: 'none' }}
                                  aria-label={`Change highlight color for ${char.name}`}
                                  title="Change color"
                                >
                                  <span
                                    className="w-3.5 h-3.5 rounded-full inline-block"
                                    style={{ backgroundColor: swatch }}
                                  />
                                  <ChevronDown size={11} style={{ color: 'var(--text-secondary)' }} />
                                </button>
                              )}
                            </div>

                            {/* Popover palette when color picker is open for this character */}
                            {isPickerOpen && (
                              <div
                                className="absolute right-2 top-10 z-30 p-2 rounded shadow-xl flex items-center gap-1.5 animate-in fade-in zoom-in-95 duration-100"
                                style={{
                                  background: 'var(--surface-overlay)',
                                  border: '1px solid var(--line-separator)',
                                  boxShadow: 'var(--shadow-overlay)',
                                }}
                              >
                                {HIGHLIGHT_PALETTE.map((pal) => (
                                  <button
                                    key={pal.id}
                                    type="button"
                                    onClick={() => handleSetCharacterColor(char.id, pal.color)}
                                    className="w-5 h-5 rounded-full transition-transform hover:scale-110 flex items-center justify-center cursor-pointer"
                                    style={{
                                      backgroundColor: pal.swatch,
                                      outline:
                                        swatch.toLowerCase() === pal.swatch.toLowerCase()
                                          ? '2px solid var(--text-primary)'
                                          : 'none',
                                      outlineOffset: '1px',
                                      border: 'none',
                                    }}
                                    title={pal.name}
                                    aria-label={pal.name}
                                  />
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* Sticky Footer with selected count and Done / Cancel */}
                  <div
                    className="shrink-0 flex items-center justify-between p-3 border-t select-none"
                    style={{
                      borderColor: 'var(--line-separator)',
                      background: 'var(--surface-panel)',
                    }}
                  >
                    <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                      <strong style={{ color: 'var(--text-primary)' }}>{pendingSelected.size}</strong>{' '}
                      selected
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleCancelCharacterSelection}
                        className="ds-btn ds-btn--quiet text-xs"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleDoneCharacterSelection}
                        className="ds-btn ds-btn--primary text-xs"
                      >
                        Done
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          ) : toolsView === 'dictionary' ? (
            /* Custom Dictionary Subview (21-dictionary-list.png, 22-dictionary-edit.png, 23-dictionary-duplicate-error.png, 24-dictionary-empty.png) */
            <div className="flex-1 flex flex-col h-full overflow-hidden">
              {/* ADD A WORD Section (21-dictionary-list.png, 23-dictionary-duplicate-error.png) */}
              <div className="shrink-0 p-3 border-b" style={{ borderColor: 'var(--line-separator)' }}>
                <div
                  className="text-[10px] font-semibold tracking-wider uppercase mb-2 select-none"
                  style={{ color: 'var(--text-disabled)' }}
                >
                  ADD A WORD
                </div>
                <form onSubmit={handleAddWord} className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={addRoman}
                      onChange={(e) => handleAddRomanChange(e.target.value)}
                      placeholder="roman"
                      className={`ds-input font-mono text-xs flex-1 ${
                        addConflict ? 'border-amber-500 ring-1 ring-amber-500' : ''
                      }`}
                      style={{
                        height: 'var(--h-md)',
                        background: 'var(--surface-sunken)',
                        paddingLeft: '10px',
                        paddingRight: '10px',
                      }}
                      aria-label="Roman trigger"
                    />
                    <span className="text-xs select-none" style={{ color: 'var(--text-disabled)' }}>
                      →
                    </span>
                    <TransliteratedInput
                      value={addGurmukhi}
                      onChange={setAddGurmukhi}
                      placeholder="ਗੁਰਮੁਖੀ"
                      ariaLabel="Gurmukhi word"
                      inputMode={inputMode}
                      transliterator={defaultTransliterator}
                      className="ds-input font-mono text-xs flex-1"
                      containerClassName="flex-1 min-w-0"
                      style={{
                        height: 'var(--h-md)',
                        background: 'var(--surface-sunken)',
                        paddingLeft: '10px',
                        paddingRight: '10px',
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          handleAddWord(e);
                        }
                      }}
                    />
                    <button
                      type="submit"
                      disabled={!addRoman.trim() || !addGurmukhi.trim() || !!addConflict}
                      className="ds-btn ds-btn--primary shrink-0 flex items-center justify-center p-0"
                      style={{ width: 'var(--h-md)', height: 'var(--h-md)' }}
                      aria-label="Add word"
                      title="Add word"
                    >
                      <Plus size={14} />
                    </button>
                  </div>

                  {/* Duplicate warning & inline Replace action (23-dictionary-duplicate-error.png) */}
                  {addConflict && (
                    <div className="flex items-center gap-1.5 text-[11px] text-amber-400 mt-1.5 animate-fadeIn">
                      <AlertCircle size={12} className="shrink-0" />
                      <span className="truncate">
                        "{addConflict.aliases[0] || addRoman.trim()}" already exists as {addConflict.gurmukhi}
                      </span>
                      <span style={{ color: 'var(--text-disabled)' }}>·</span>
                      <button
                        type="button"
                        onClick={handleReplaceConflict}
                        className="font-medium underline hover:text-amber-300 cursor-pointer shrink-0"
                      >
                        Replace
                      </button>
                    </div>
                  )}
                </form>
              </div>

              {dictEntries.length === 0 ? (
                /* Empty state (24-dictionary-empty.png) */
                <div className="ds-empty flex-1 flex flex-col items-center justify-center text-center p-6 gap-2">
                  <div
                    className="w-16 h-16 rounded-full flex items-center justify-center mb-1"
                    style={{
                      border: '1px dashed var(--line-separator)',
                      background: 'var(--surface-sunken)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <BookOpen size={24} />
                  </div>
                  <div className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>
                    No custom words yet
                  </div>
                  <p className="text-xs max-w-[220px]" style={{ color: 'var(--text-secondary)' }}>
                    Teach the converter names, places and spellings it gets wrong. They work offline and apply as you type.
                  </p>
                  <div className="font-mono text-xs mt-3 flex items-center gap-1.5" style={{ color: 'var(--text-disabled)' }}>
                    <span>jeet</span>
                    <span>→</span>
                    <span className="font-sans font-medium" style={{ color: 'var(--text-primary)' }}>
                      ਜੀਤ
                    </span>
                  </div>
                </div>
              ) : (
                /* Dictionary list (21-dictionary-list.png, 22-dictionary-edit.png) */
                <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                  {/* Subheader with word count and sort order */}
                  <div
                    className="shrink-0 flex items-center justify-between px-3 py-2 border-b select-none"
                    style={{ borderColor: 'var(--line-separator)' }}
                  >
                    <span className="text-xs font-mono" style={{ color: 'var(--text-secondary)' }}>
                      {dictEntries.length} {dictEntries.length === 1 ? 'word' : 'words'}
                    </span>
                    <button
                      type="button"
                      onClick={toggleDictSortOrder}
                      className="ds-btn ds-btn--quiet text-xs flex items-center gap-1 p-1 -mr-1"
                      style={{ color: 'var(--text-secondary)' }}
                      aria-label="Toggle sort order"
                    >
                      <span>{dictSortOrder === 'az' ? 'A → Z' : dictSortOrder === 'za' ? 'Z → A' : 'Recent'}</span>
                      <ChevronDown size={12} />
                    </button>
                  </div>

                  {/* Word Search / Filter Input */}
                  <div
                    className="shrink-0 p-2 border-b select-none"
                    style={{ borderColor: 'var(--line-separator)' }}
                  >
                    <div className="relative flex items-center">
                      <Search
                        size={12}
                        className="absolute left-2.5 pointer-events-none"
                        style={{ color: 'var(--text-secondary)' }}
                      />
                      <input
                        type="text"
                        value={dictSearchQuery}
                        onChange={(e) => setDictSearchQuery(e.target.value)}
                        placeholder="Find a word"
                        aria-label="Find a word"
                        className="ds-input font-mono text-xs w-full"
                        style={{
                          height: 'var(--h-sm, 26px)',
                          paddingLeft: '26px',
                          paddingRight: dictSearchQuery ? '22px' : '8px',
                          background: 'var(--surface-sunken)',
                        }}
                      />
                      {dictSearchQuery && (
                        <button
                          type="button"
                          onClick={() => setDictSearchQuery('')}
                          className="absolute right-1.5 p-0.5 text-zinc-400 hover:text-zinc-200"
                          aria-label="Clear word search"
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Scrollable Entries List */}
                  <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                    {filteredDictEntries.length === 0 ? (
                      <div className="flex-1 flex flex-col items-center justify-center text-center p-6 gap-1">
                        <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                          No matching words
                        </p>
                        <p className="text-[11px]" style={{ color: 'var(--text-disabled)' }}>
                          No entries match "{dictSearchQuery}"
                        </p>
                        <button
                          type="button"
                          onClick={() => setDictSearchQuery('')}
                          className="ds-btn ds-btn--quiet text-xs mt-2"
                        >
                          Clear search
                        </button>
                      </div>
                    ) : (
                      filteredDictEntries.map((entry) => {
                        const isEditingThis = editingDictId === entry.id;

                        if (isEditingThis) {
                          return (
                            <div
                              key={entry.id}
                              className="p-2 my-1 rounded border ring-1 ring-blue-500/70"
                              style={{
                                background: 'var(--surface-control)',
                                borderColor: 'var(--accent-primary)',
                              }}
                            >
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={editRoman}
                                  onChange={(e) => handleEditRomanChange(e.target.value, entry.id)}
                                  className={`ds-input font-mono text-xs flex-1 ${
                                    editConflict ? 'border-amber-500 ring-1 ring-amber-500' : ''
                                  }`}
                                  style={{ height: 'var(--h-sm, 28px)', background: 'var(--surface-sunken)' }}
                                  aria-label="Edit Roman trigger"
                                  autoFocus
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') handleCancelEditDict();
                                    if (e.key === 'Enter') handleSaveEditDict(entry.id);
                                  }}
                                />
                                <span className="text-xs select-none" style={{ color: 'var(--text-disabled)' }}>
                                  →
                                </span>
                                <TransliteratedInput
                                  value={editGurmukhi}
                                  onChange={setEditGurmukhi}
                                  ariaLabel="Edit Gurmukhi word"
                                  inputMode={inputMode}
                                  transliterator={defaultTransliterator}
                                  className="ds-input font-mono text-xs flex-1"
                                  containerClassName="flex-1 min-w-0"
                                  style={{ height: 'var(--h-sm, 28px)', background: 'var(--surface-sunken)' }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') handleCancelEditDict();
                                    if (e.key === 'Enter') handleSaveEditDict(entry.id);
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => handleSaveEditDict(entry.id)}
                                  disabled={!editRoman.trim() || !editGurmukhi.trim() || !!editConflict}
                                  className="p-1 rounded text-emerald-400 hover:text-emerald-300 hover:bg-zinc-700/60"
                                  title="Save"
                                  aria-label="Save edit"
                                >
                                  <Check size={13} />
                                </button>
                                <button
                                  type="button"
                                  onClick={handleCancelEditDict}
                                  className="p-1 rounded text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700/60"
                                  title="Cancel"
                                  aria-label="Cancel edit"
                                >
                                  <X size={13} />
                                </button>
                              </div>
                              {editConflict && (
                                <div className="text-[11px] text-amber-400 mt-1 flex items-center gap-1">
                                  <AlertCircle size={11} />
                                  <span>
                                    "{editConflict.aliases[0]}" is already assigned to {editConflict.gurmukhi}
                                  </span>
                                </div>
                              )}
                            </div>
                          );
                        }

                        return (
                          <div
                            key={entry.id}
                            className="group flex items-center justify-between px-2.5 py-1.5 text-xs rounded transition-colors hover:bg-zinc-800/60"
                            style={{ borderBottom: '1px solid var(--line-separator)' }}
                          >
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <span className="font-mono truncate" style={{ color: 'var(--text-secondary)' }}>
                                {entry.aliases.join(', ')}
                              </span>
                              <span className="text-xs select-none" style={{ color: 'var(--text-disabled)' }}>
                                →
                              </span>
                              <span className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                                {entry.gurmukhi}
                              </span>
                            </div>
                            <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity shrink-0">
                              <button
                                type="button"
                                onClick={() => handleStartEditDict(entry)}
                                className="p-1 rounded text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700/50"
                                title="Edit word"
                                aria-label={`Edit ${entry.aliases[0]}`}
                              >
                                <Pencil size={12} />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteDictWord(entry)}
                                className="p-1 rounded text-zinc-400 hover:text-red-400 hover:bg-zinc-700/50"
                                title="Delete word"
                                aria-label={`Delete ${entry.aliases[0]}`}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* Delete Undo Toast Notification (09-scenes-deleted-undo.png style) */}
              {dictDeletedToast && (
                <div className="p-2 shrink-0 select-none">
                  <div
                    className="ds-toast flex items-center justify-between px-3 py-2 text-xs"
                    role="status"
                    aria-live="polite"
                  >
                    <div className="flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
                      <Trash2 size={13} style={{ color: 'var(--text-secondary)' }} />
                      <span>Deleted "{dictDeletedToast.entry.aliases[0]}"</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleUndoDeleteDictWord}
                        className="cursor-pointer font-medium hover:underline"
                        style={{ color: 'var(--text-accent)', background: 'none', border: 'none', padding: 0 }}
                      >
                        Undo
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          clearTimeout(dictDeletedToast.timeoutId);
                          setDictDeletedToast(null);
                        }}
                        className="cursor-pointer p-0.5 rounded"
                        style={{ color: 'var(--text-secondary)', background: 'none', border: 'none' }}
                        aria-label="Dismiss"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Main Tools Tab */
            <>
              {/* Language Input Section */}
              <section className="ds-section">
                <h3 className="ds-section__title">Language</h3>
                <div className="ds-seg" role="radiogroup" aria-label="Language">
                  <button
                    type="button"
                    className="ds-seg__item gurmukhi"
                    role="radio"
                    aria-checked={inputMode === 'pa'}
                    onClick={() => {
                      if (inputMode !== 'pa') onToggleInputMode();
                    }}
                  >
                    ਪੰਜਾਬੀ
                  </button>
                  <button
                    type="button"
                    className="ds-seg__item"
                    role="radio"
                    aria-checked={inputMode === 'en'}
                    onClick={() => {
                      if (inputMode !== 'en') onToggleInputMode();
                    }}
                  >
                    English
                  </button>
                </div>
                <p className="ds-help">Phonetic transliteration: type in Roman letters, get Gurmukhi.</p>
              </section>

              {/* Dialogue Formatting Controls */}
              <section className="ds-section">
                <h3 className="ds-section__title">Formatting</h3>
                <div className="ds-field">
                  <span className="ds-label">Dialogue split markers</span>
                  <select
                    value={contdSetting}
                    onChange={(e) => onContdSettingChange(e.target.value as ContdSetting)}
                    className="ds-select"
                    aria-label="Dialogue split markers"
                  >
                    <option value="none">None (clean split, default)</option>
                    <option value="more_only">More only ((MORE) at bottom)</option>
                    <option value="contd_only">Cont&apos;d only ((CONT&apos;D) at top)</option>
                    <option value="both">Both ((MORE) and (CONT&apos;D))</option>
                    <option value="reprint_name">Reprint speaker name (without (CONT&apos;D))</option>
                  </select>
                </div>
              </section>

              {/* Characters Section */}
              <section className="ds-section">
                <h3 className="ds-section__title">Characters</h3>
                <div className="ds-switch-row ds-switch-row--described">
                  <div className="ds-switch-row__text">
                    <label className="ds-label" htmlFor="panel-hl-switch">
                      Highlight characters
                    </label>
                    <p className="ds-help" id="panel-hl-desc">
                      Colour the dialogue of chosen characters.
                    </p>
                  </div>
                  <input
                    className="ds-switch"
                    id="panel-hl-switch"
                    type="checkbox"
                    role="switch"
                    aria-label="Highlight characters"
                    aria-describedby="panel-hl-desc"
                    checked={highlightCharactersSetting.enabled}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      onHighlightCharactersSettingChange({
                        ...highlightCharactersSetting,
                        enabled: checked,
                      });
                      if (checked) {
                        handleOpenCharacterSelection();
                      }
                    }}
                  />
                </div>
                <div className="ds-list">
                  <button
                    type="button"
                    onClick={handleOpenCharacterSelection}
                    className="ds-row"
                    aria-label="Choose characters"
                  >
                    <Users size={16} strokeWidth={1.5} className="ds-row__icon" />
                    <span className="ds-row__label">Choose characters</span>
                    {highlightCharactersSetting.selectedCharacters &&
                      highlightCharactersSetting.selectedCharacters.length > 0 && (
                        <span className="ds-row__meta">
                          {highlightCharactersSetting.selectedCharacters.length}
                        </span>
                      )}
                    <svg className="ds-row__chevron"><use href="#i-chevron" /></svg>
                  </button>
                </div>
              </section>

              {/* Writing Tools */}
              <section className="ds-section">
                <h3 className="ds-section__title">Writing tools</h3>
                <div className="ds-list">
                  {onOpenRomanConverter && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenRomanConverter();
                      }}
                      className="ds-row"
                    >
                      <Languages size={16} strokeWidth={1.5} className="ds-row__icon" />
                      <span className="ds-row__label">Roman Punjabi to Gurmukhi</span>
                      <svg className="ds-row__chevron"><use href="#i-chevron" /></svg>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setToolsView('dictionary');
                      onOpenCustomDictionary();
                    }}
                    className="ds-row"
                  >
                    <svg className="ds-row__icon"><use href="#i-book" /></svg>
                    <span className="ds-row__label">Custom dictionary</span>
                    {dictEntries.length > 0 && (
                      <span className="ds-tab__count mr-1" style={{ fontSize: '10px' }}>
                        {dictEntries.length}
                      </span>
                    )}
                    <svg className="ds-row__chevron"><use href="#i-chevron" /></svg>
                  </button>
                  {onToggleKeyboard && (
                    <button type="button" onClick={onToggleKeyboard} className="ds-row">
                      <svg className="ds-row__icon"><use href="#i-keyboard" /></svg>
                      <span className="ds-row__label">On-screen Gurmukhi keyboard</span>
                      <svg className="ds-row__chevron"><use href="#i-chevron" /></svg>
                    </button>
                  )}
                </div>
              </section>
            </>
          )}
        </div>

        {/* 3. Dedicated Settings Tab Body (Phase 4 Redesign) */}
        <div
          className="ds-panel__body flex-1 overflow-y-auto flex flex-col"
          id="tab-settings"
          hidden={activeTab !== 'settings'}
          style={{ scrollbarWidth: 'none' }}
        >
          {/* Section 0: ACCOUNT & CLOUD */}
          <section className="ds-section" aria-labelledby="heading-account">
            <h3 id="heading-account" className="ds-section__title">
              Account &amp; cloud
            </h3>
            <div className="ds-account">
              <div className="ds-account__who">
                <span className="ds-account__name">
                  {effectiveAuthState === 'authenticated' && effectiveUser
                    ? effectiveUser.name || effectiveUser.email
                    : effectiveAuthState === 'restoring'
                    ? 'Connecting to Cloud…'
                    : effectiveAuthState === 'auth_unverified'
                    ? 'Session unverified'
                    : effectiveAuthState === 'offline_unverified'
                    ? 'Cloud offline'
                    : effectiveAuthState === 'session_invalid'
                    ? 'Session expired'
                    : 'Not signed in'}
                </span>
                <p className="ds-help">
                  {effectiveAuthState === 'authenticated' && effectiveUser
                    ? `${effectiveUser.email} · ${effectiveUser.emailVerification ? 'Verified' : 'Unverified'}`
                    : effectiveAuthState === 'offline_unverified'
                    ? 'Saved credentials preserved on disk.'
                    : effectiveAuthState === 'auth_unverified'
                    ? 'Session verification required.'
                    : 'Sign in to back up scripts and sync them across devices.'}
                </p>
              </div>
              <div className="ds-btn-pair">
                {effectiveAuthState === 'authenticated' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => handleOpenAccount('account_details')}
                      className="ds-btn ds-btn--primary"
                    >
                      Account details
                    </button>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="ds-btn"
                    >
                      Sign out
                    </button>
                  </>
                ) : effectiveAuthState === 'auth_unverified' || effectiveAuthState === 'offline_unverified' ? (
                  <>
                    <button
                      type="button"
                      onClick={handleRetry}
                      className="ds-btn ds-btn--primary"
                    >
                      Reconnect
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenAccount('sign_in')}
                      className="ds-btn"
                    >
                      Sign in
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => handleOpenAccount('sign_in')}
                      className="ds-btn ds-btn--primary"
                    >
                      Sign in
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenAccount('register')}
                      className="ds-btn"
                    >
                      Register
                    </button>
                  </>
                )}
              </div>
            </div>
          </section>

          {/* Section 1: APPEARANCE */}
          <section className="ds-section" aria-labelledby="heading-appearance">
            <h3 id="heading-appearance" className="ds-section__title">
              Appearance
            </h3>
            <div
              className="ds-themes"
              role="radiogroup"
              aria-label="Appearance"
              data-theme-control
              onKeyDown={(e) => {
                const order: ThemeMode[] = ['dark', 'darker', 'light'];
                const curIdx = order.indexOf(theme);
                let nextIdx = -1;
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (curIdx + 1) % order.length;
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (curIdx + order.length - 1) % order.length;
                else if (e.key === 'Home') nextIdx = 0;
                else if (e.key === 'End') nextIdx = order.length - 1;
                if (nextIdx >= 0) {
                  e.preventDefault();
                  const nextTheme = order[nextIdx];
                  onThemeChange?.(nextTheme);
                  const btn = e.currentTarget.querySelector<HTMLButtonElement>(`[data-theme-value="${nextTheme}"]`);
                  btn?.focus();
                }
              }}
            >
              <button
                type="button"
                className="ds-theme"
                role="radio"
                aria-checked={theme === 'dark'}
                tabIndex={theme === 'dark' ? 0 : -1}
                onClick={() => onThemeChange?.('dark')}
                data-theme-value="dark"
              >
                <span className="ds-theme__thumb" aria-hidden="true">
                  <i />
                  <span className="ds-theme__page" />
                </span>
                Dark
              </button>
              <button
                type="button"
                className="ds-theme"
                role="radio"
                aria-checked={theme === 'darker'}
                tabIndex={theme === 'darker' ? 0 : -1}
                onClick={() => onThemeChange?.('darker')}
                data-theme-value="darker"
              >
                <span className="ds-theme__thumb" aria-hidden="true">
                  <i />
                  <span className="ds-theme__page" />
                </span>
                Darker
              </button>
              <button
                type="button"
                className="ds-theme"
                role="radio"
                aria-checked={theme === 'light'}
                tabIndex={theme === 'light' ? 0 : -1}
                onClick={() => onThemeChange?.('light')}
                data-theme-value="light"
              >
                <span className="ds-theme__thumb" aria-hidden="true">
                  <i />
                  <span className="ds-theme__page" />
                </span>
                Light
              </button>
            </div>
            <p className="ds-help">
              {theme === 'darker'
                ? 'Dark, with deeper blacks. Easier in a dim room.'
                : theme === 'light'
                ? 'A white page with black text, for daylight.'
                : 'The default studio look.'}
            </p>
          </section>

          {/* Section 2: PAPER FORMAT */}
          <section className="ds-section" aria-labelledby="heading-paper-format">
            <h3 id="heading-paper-format" className="ds-section__title">
              Paper format
            </h3>
            <div
              className="ds-choices"
              role="radiogroup"
              aria-label="Paper format"
              onKeyDown={(e) => {
                const order: PaperSize[] = ['a4', 'letter'];
                const curIdx = order.indexOf(paperSize);
                let nextIdx = -1;
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (curIdx + 1) % order.length;
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (curIdx + order.length - 1) % order.length;
                else if (e.key === 'Home') nextIdx = 0;
                else if (e.key === 'End') nextIdx = order.length - 1;
                if (nextIdx >= 0) {
                  e.preventDefault();
                  const nextPaper = order[nextIdx];
                  onPaperSizeChange(nextPaper);
                  const btn = e.currentTarget.querySelector<HTMLButtonElement>(`[data-paper="${nextPaper}"]`);
                  btn?.focus();
                }
              }}
            >
              <button
                type="button"
                className="ds-choice"
                role="radio"
                aria-label="A4, 210 × 297 mm"
                aria-checked={paperSize === 'a4'}
                tabIndex={paperSize === 'a4' ? 0 : -1}
                data-paper="a4"
                onClick={() => onPaperSizeChange('a4')}
              >
                <span className="ds-choice__name">A4</span>
                <span className="ds-choice__meta">210 × 297 mm</span>
              </button>
              <button
                type="button"
                className="ds-choice"
                role="radio"
                aria-label="US Letter, 8.5 × 11 in"
                aria-checked={paperSize === 'letter'}
                tabIndex={paperSize === 'letter' ? 0 : -1}
                data-paper="letter"
                onClick={() => onPaperSizeChange('letter')}
              >
                <span className="ds-choice__name">US Letter</span>
                <span className="ds-choice__meta">8.5 × 11 in</span>
              </button>
            </div>
            <p className="ds-help">
              {paperSize === 'letter'
                ? 'US Letter is the standard for American productions. Changing size re-flows pagination, so page numbers may shift.'
                : 'A4 is the default. Changing size re-flows pagination, so page numbers may shift.'}
            </p>
          </section>

          {/* Section 3: EDITOR */}
          <section className="ds-section" aria-labelledby="heading-editor">
            <h3 id="heading-editor" className="ds-section__title">
              Editor
            </h3>
            <div className="ds-switch-row ds-switch-row--described">
              <div
                className="ds-switch-row__text"
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('label, a, button')) return;
                  onToggleWordCount(!showWordCount);
                }}
              >
                <label className="ds-label" htmlFor="panel-wc-switch">
                  Show word count
                </label>
                <p className="ds-help" id="panel-wc-desc">
                  In the bottom-right status bar.
                </p>
              </div>
              <input
                className="ds-switch"
                id="panel-wc-switch"
                type="checkbox"
                role="switch"
                aria-label="Show word count"
                aria-describedby="panel-wc-desc"
                checked={showWordCount}
                onChange={(e) => onToggleWordCount(e.target.checked)}
              />
            </div>
          </section>

          {/* Section 4: SAVING */}
          <section className="ds-section" aria-labelledby="heading-saving">
            <h3 id="heading-saving" className="ds-section__title">
              Saving
            </h3>
            <div className="ds-switch-row ds-switch-row--described">
              <div
                className="ds-switch-row__text"
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('label, a, button')) return;
                  onToggleAutosave(!autosaveEnabled);
                }}
              >
                <label className="ds-label" htmlFor="panel-as-switch">
                  Autosave
                </label>
                <p className="ds-help" id="panel-as-desc">
                  Saves as you write, locally.
                </p>
              </div>
              <input
                className="ds-switch"
                id="panel-as-switch"
                type="checkbox"
                role="switch"
                aria-label="Autosave"
                aria-describedby="panel-as-desc"
                checked={autosaveEnabled}
                onChange={(e) => onToggleAutosave(e.target.checked)}
              />
            </div>
            {autosaveEnabled ? (
              <p className="ds-status" role="status">
                <span className="ds-status__ok">Saved</span> {formatLastSavedTime(lastSavedAt)} · stored locally
              </p>
            ) : (
              <p className="ds-status" role="status">
                <span style={{ color: 'var(--text-danger)', fontWeight: 'var(--weight-medium)' }}>
                  Changes aren&apos;t being saved
                </span>
                {' · '}
                <button
                  type="button"
                  onClick={onSaveNow}
                  className="au-link"
                  style={{ fontSize: 'inherit' }}
                >
                  Save now
                </button>
              </p>
            )}
          </section>

          {/* Section 5: PROJECT LIBRARY & BACKUPS */}
          <section className="ds-section" aria-labelledby="heading-library">
            <h3 id="heading-library" className="ds-section__title">
              Project library &amp; backups
            </h3>
            <div className="ds-list">
              <button
                type="button"
                onClick={onOpenLibrary}
                aria-label="Project Library & Backups"
                className="ds-row ds-row--two-line"
              >
                <svg className="ds-row__icon" aria-hidden="true"><use href="#i-folder" /></svg>
                <span className="ds-row__label">
                  <span>Library &amp; backups</span>
                  <span className="ds-row__sub">
                    {projectCount} {projectCount === 1 ? 'screenplay' : 'screenplays'} · backup{' '}
                    {lastBackupDate || 'recent'}
                  </span>
                </span>
                <svg className="ds-row__chevron"><use href="#i-chevron" /></svg>
              </button>
            </div>
            <div className="ds-btn-pair">
              <button
                type="button"
                onClick={onBackupNow}
                className="ds-btn"
                title="Export full database backup (.akharbackup)"
              >
                Back up now
              </button>
              <button
                type="button"
                onClick={onOpenExport}
                className="ds-btn"
                title="Open screenplay export options (PDF, Text, Fountain)"
              >
                Export…
              </button>
            </div>
          </section>
        </div>

        {/* 4. Bottom Collapsible Navigation Section (Requirement 6) */}
        <div
          className="ds-panel__bottom shrink-0 flex items-center gap-1.5 p-2 border-t select-none"
          style={{
            borderColor: 'var(--line-separator)',
            background: 'var(--surface-panel)',
          }}
          role="navigation"
          aria-label="Help and Studio info"
        >
          {/* Keyboard Shortcuts & Help */}
          <button
            type="button"
            onClick={onOpenHelp}
            className="sidebar-bottom-item"
            aria-label="Keyboard Shortcuts & Help"
            title="Keyboard Shortcuts & Help"
          >
            <span className="sidebar-bottom-item__icon">
              <HelpCircle size={15} />
            </span>
            <span className="sidebar-bottom-item__label">
              Keyboard Shortcuts &amp; Help
            </span>
          </button>

          {/* About Akhar Studio */}
          <button
            type="button"
            onClick={onOpenAbout}
            className="sidebar-bottom-item"
            aria-label="About Akhar Studio"
            title="About Akhar Studio"
          >
            <span className="sidebar-bottom-item__icon">
              <Info size={15} />
            </span>
            <span className="sidebar-bottom-item__label">
              About Akhar Studio
            </span>
          </button>

          {/* Account & Cloud */}
          <button
            type="button"
            onClick={() => handleOpenAccount(effectiveAuthState === 'authenticated' ? 'account_details' : 'sign_in')}
            className="sidebar-bottom-item"
            aria-label="Account & Cloud"
            title="Account & Cloud"
          >
            <span className="sidebar-bottom-item__icon">
              <User size={15} />
            </span>
            <span className="sidebar-bottom-item__label">
              {effectiveAuthState === 'authenticated' && effectiveUser
                ? effectiveUser.name || effectiveUser.email
                : 'Account'}
            </span>
          </button>

          {/* Diagnostics Console */}
          <button
            type="button"
            onClick={onOpenDiagnostics}
            className="sidebar-bottom-item"
            aria-label="Diagnostics Console"
            title="Diagnostics Console"
          >
            <span className="sidebar-bottom-item__icon">
              <Activity size={15} />
            </span>
            <span className="sidebar-bottom-item__label">
              Diagnostics Console
            </span>
          </button>
        </div>

        {/* Scene Context Menu (02-scenes-context-menu.png) */}
        {contextMenu && (
          <div
            className="ds-menu"
            style={{
              position: 'fixed',
              left: `${Math.min(contextMenu.x, window.innerWidth - 210)}px`,
              top: `${Math.min(contextMenu.y, window.innerHeight - 200)}px`,
              zIndex: 100,
            }}
            role="menu"
            aria-label="Scene Context Menu"
          >
            {/* Rename */}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const sc = scenes.find((s) => s.id === contextMenu.sceneId);
                if (sc) handleStartRename(sc.id, sc.headingText);
              }}
              className="ds-row flex items-center justify-between w-full"
            >
              <div className="flex items-center gap-2">
                <Pencil size={13} style={{ color: 'var(--text-secondary)' }} />
                <span>Rename</span>
              </div>
              <span className="font-mono text-[10px]" style={{ color: 'var(--text-disabled)' }}>
                F2
              </span>
            </button>

            {/* Duplicate */}
            <button
              type="button"
              role="menuitem"
              onClick={() => handleDuplicateScene(contextMenu.sceneId)}
              className="ds-row flex items-center justify-between w-full"
            >
              <div className="flex items-center gap-2">
                <Copy size={13} style={{ color: 'var(--text-secondary)' }} />
                <span>Duplicate</span>
              </div>
              <span className="font-mono text-[10px]" style={{ color: 'var(--text-disabled)' }}>
                ⌘D
              </span>
            </button>

            {/* Move Up */}
            <button
              type="button"
              role="menuitem"
              disabled={scenes.findIndex((s) => s.id === contextMenu.sceneId) === 0}
              onClick={() => handleMoveSceneUp(contextMenu.sceneId)}
              className="ds-row flex items-center justify-between w-full"
            >
              <div className="flex items-center gap-2">
                <ArrowUp size={13} style={{ color: 'var(--text-secondary)' }} />
                <span>Move up</span>
              </div>
              <span className="font-mono text-[10px]" style={{ color: 'var(--text-disabled)' }}>
                ⌥↑
              </span>
            </button>

            {/* Move Down */}
            <button
              type="button"
              role="menuitem"
              disabled={scenes.findIndex((s) => s.id === contextMenu.sceneId) === scenes.length - 1}
              onClick={() => handleMoveSceneDown(contextMenu.sceneId)}
              className="ds-row flex items-center justify-between w-full"
            >
              <div className="flex items-center gap-2">
                <ArrowDown size={13} style={{ color: 'var(--text-secondary)' }} />
                <span>Move down</span>
              </div>
              <span className="font-mono text-[10px]" style={{ color: 'var(--text-disabled)' }}>
                ⌥↓
              </span>
            </button>

            <div className="ds-menu__sep" />

            {/* Delete Scene */}
            <button
              type="button"
              role="menuitem"
              onClick={() => handleDeleteScene(contextMenu.sceneId)}
              className="ds-row flex items-center justify-between w-full"
              style={{ color: 'var(--text-danger)' }}
            >
              <div className="flex items-center gap-2">
                <Trash2 size={13} style={{ color: 'var(--text-danger)' }} />
                <span>Delete scene</span>
              </div>
              <span
                className="font-mono text-[10px]"
                style={{ color: 'var(--text-danger)', opacity: 0.8 }}
              >
                ⌫
              </span>
            </button>
          </div>
        )}
      </aside>
    </div>
  );
};
