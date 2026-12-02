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
} from '../../types/screenplay';
import {
  Info,
  Languages,
  PanelLeftClose,
  HelpCircle,
  Activity,
  Folder,
  ChevronRight,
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
} from 'lucide-react';
import { ThemeMode } from '../utils/theme';
import { PaginationEngineSetting } from '../utils/paginationSetting';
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
  onOpenHighlightCharacters?: () => void;
  onOpenCustomDictionary: () => void;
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
  highlightCharactersSetting = { enabled: false, color: 'rgba(167, 139, 250, 0.35)', selectedCharacters: [] },
  onHighlightCharactersSettingChange = () => {},
  onOpenHighlightCharacters = () => {},
  onOpenCustomDictionary,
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
}) => {
  const [activeTab, setActiveTab] = useState<'tools' | 'scenes' | 'settings'>('tools');
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);

  // Search state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const searchInputRef = useRef<HTMLInputElement>(null);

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

  // Global '/' shortcut to focus search when scenes tab is open
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (activeTab !== 'scenes' || !isOpen) return;
      const target = e.target as HTMLElement;
      const isEditing =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable;
      if (!isEditing && e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab, isOpen]);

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
        {/* Panel Header */}
        <header className="ds-panel__header">
          <span>Panel</span>
          <button
            type="button"
            onClick={onClose}
            className="ds-icon-btn"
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
            onClick={() => setActiveTab('scenes')}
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
            onClick={() => setActiveTab('settings')}
          >
            <span>Settings</span>
          </button>
        </div>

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
                className="absolute left-2.5 pointer-events-none"
                style={{ color: 'var(--text-secondary)' }}
              />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Find a scene or location"
                className="ds-input font-mono text-xs w-full"
                style={{
                  height: 'var(--h-md)',
                  paddingLeft: '28px',
                  paddingRight: searchQuery ? '26px' : '22px',
                  background: 'var(--surface-sunken)',
                }}
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 p-0.5 rounded text-zinc-400 hover:text-zinc-200 transition-colors"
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
          className="ds-panel__body flex-1 overflow-y-auto"
          id="tab-tools"
          hidden={activeTab !== 'tools'}
        >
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

          {/* Dialogue & Formatting Controls */}
          <section className="ds-section">
            <h3 className="ds-section__title">Formatting</h3>
            <div className="ds-field">
              <span className="ds-label">Dialogue split markers</span>
              <select
                value={contdSetting}
                onChange={(e) => onContdSettingChange(e.target.value as ContdSetting)}
                className="ds-select"
              >
                <option value="none">None (clean split, default)</option>
                <option value="more_only">More only ((MORE) at bottom)</option>
                <option value="contd_only">Cont&apos;d only ((CONT&apos;D) at top)</option>
                <option value="both">Both ((MORE) and (CONT&apos;D))</option>
                <option value="reprint_name">Reprint speaker name (without (CONT&apos;D))</option>
              </select>
            </div>

            {/* Show Word Count */}
            <div className="ds-field">
              <label className="ds-switch-row">
                <span className="ds-label">Show word count</span>
                <input
                  className="ds-switch"
                  type="checkbox"
                  role="switch"
                  checked={showWordCount}
                  onChange={(e) => onToggleWordCount(e.target.checked)}
                />
              </label>
              <p className="ds-help">Display screenplay word count in the bottom-right status bar.</p>
            </div>

            {/* Highlight Characters */}
            <div className="ds-field">
              <label className="ds-switch-row">
                <span className="ds-label">Highlight characters</span>
                <input
                  className="ds-switch"
                  type="checkbox"
                  role="switch"
                  checked={highlightCharactersSetting.enabled}
                  onChange={(e) =>
                    onHighlightCharactersSettingChange({
                      ...highlightCharactersSetting,
                      enabled: e.target.checked,
                    })
                  }
                />
              </label>

              <button
                type="button"
                onClick={onOpenHighlightCharacters}
                className="ds-row ds-row--two-line w-full rounded text-left mt-1"
                style={{ background: 'var(--surface-control)' }}
              >
                <span className="ds-row__label">
                  <span className="flex items-center gap-2">
                    <span>Character Selection</span>
                    <span
                      className="w-2.5 h-2.5 rounded-full inline-block"
                      style={{ backgroundColor: highlightCharactersSetting.color || '#a78bfa' }}
                    />
                  </span>
                  <span className="ds-row__sub">
                    {highlightCharactersSetting.selectedCharacters &&
                    highlightCharactersSetting.selectedCharacters.length > 0
                      ? `${highlightCharactersSetting.selectedCharacters.length} character(s) selected`
                      : 'Click to select characters...'}
                  </span>
                </span>
                <svg className="ds-row__chevron"><use href="#i-chevron" /></svg>
              </button>
              <p className="ds-help">Highlight dialogue cues, dialogue, and parentheticals.</p>
            </div>
          </section>

          {/* Writing Tools */}
          <section className="ds-section">
            <h3 className="ds-section__title">Writing Tools</h3>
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
                  <Languages size={15} className="mr-2" style={{ color: 'var(--text-accent)' }} />
                  <span className="ds-row__label">Roman Punjabi to Gurmukhi</span>
                  <svg className="ds-row__chevron"><use href="#i-chevron" /></svg>
                </button>
              )}
              <button type="button" onClick={onOpenCustomDictionary} className="ds-row">
                <svg className="ds-row__icon"><use href="#i-book" /></svg>
                <span className="ds-row__label">Custom dictionary</span>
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
        </div>

        {/* 3. Dedicated Settings Tab Body (Requirement 5) */}
        <div
          className="ds-panel__body flex-1 overflow-y-auto"
          id="tab-settings"
          hidden={activeTab !== 'settings'}
        >
          {/* Appearance Settings: Light, Dark, Darker (Requirement 4 & 5) */}
          <section className="ds-section">
            <h3 className="ds-section__title">Appearance</h3>
            <div className="ds-seg" role="radiogroup" aria-label="Theme" data-theme-control>
              <button
                type="button"
                className="ds-seg__item"
                role="radio"
                aria-checked={theme === 'dark'}
                onClick={() => onThemeChange?.('dark')}
                data-theme-value="dark"
              >
                Dark
              </button>
              <button
                type="button"
                className="ds-seg__item"
                role="radio"
                aria-checked={theme === 'darker'}
                onClick={() => onThemeChange?.('darker')}
                data-theme-value="darker"
              >
                Darker
              </button>
              <button
                type="button"
                className="ds-seg__item"
                role="radio"
                aria-checked={theme === 'light'}
                onClick={() => onThemeChange?.('light')}
                data-theme-value="light"
              >
                Light
              </button>
            </div>
            <p className="ds-help">
              Dark Mode is the default studio appearance. Darker deepens blacks for low-light writing. Light provides a high-contrast writing desk.
            </p>
          </section>

          {/* Paper Format (Requirement 5) */}
          <section className="ds-section">
            <h3 className="ds-section__title">Paper Format</h3>
            <div className="ds-field">
              <span className="ds-label">Page dimensions</span>
              <div className="ds-seg" role="radiogroup" aria-label="Paper format">
                <button
                  type="button"
                  className="ds-seg__item"
                  role="radio"
                  aria-checked={paperSize === 'a4'}
                  onClick={() => onPaperSizeChange('a4')}
                >
                  A4
                </button>
                <button
                  type="button"
                  className="ds-seg__item"
                  role="radio"
                  aria-checked={paperSize === 'letter'}
                  onClick={() => onPaperSizeChange('letter')}
                >
                  US Letter
                </button>
              </div>
              <p className="ds-help">
                A4 (210 &times; 297 mm) is default; US Letter (8.5 &times; 11 in) is available as an alternative.
              </p>
            </div>
          </section>

          {/* Autosave (Requirement 5) */}
          <section className="ds-section">
            <h3 className="ds-section__title">Autosave</h3>
            <div className="ds-field">
              <label className="ds-switch-row">
                <span className="ds-label">Autosave</span>
                <input
                  className="ds-switch"
                  type="checkbox"
                  role="switch"
                  checked={autosaveEnabled}
                  onChange={(e) => onToggleAutosave(e.target.checked)}
                />
              </label>
              <p className="ds-help">
                {autosaveEnabled
                  ? 'Continuously saves script changes directly to local storage while you write.'
                  : 'Autosave disabled. You must save manually (Cmd+S / Ctrl+S). Unsaved changes cannot be recovered through content autosaving.'}
              </p>
            </div>
          </section>

          {/* Project Library & Backups (Requirement 5) */}
          <section className="ds-section">
            <h3 className="ds-section__title">Project Library &amp; Backups</h3>
            <button
              type="button"
              onClick={onOpenLibrary}
              className="ds-row ds-row--two-line w-full text-left rounded"
              style={{ background: 'var(--surface-control)' }}
            >
              <Folder className="ds-row__icon shrink-0" size={16} style={{ color: 'var(--text-accent)' }} />
              <span className="ds-row__label">
                <span className="font-medium">Project Library &amp; Backups</span>
                <span className="ds-row__sub">
                  Browse screenplays, export backups, and restore archive files
                </span>
              </span>
              <ChevronRight className="ds-row__chevron shrink-0" size={16} />
            </button>
            <p className="ds-help">
              Access database screenplays, manage external bundles, and create full backup snapshots.
            </p>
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
