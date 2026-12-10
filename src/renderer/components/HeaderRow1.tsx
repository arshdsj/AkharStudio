/**
 * HeaderRow1.tsx - Topmost header row (UI-01, UI-02, SAVE-01)
 * Adheres strictly to the Script Editor Design System (tokens.css, components.css, reference.html)
 */

import React from 'react';
import {
  FolderOpen,
  Check,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { SaveStatus, ProjectSource, ProjectLanguage } from '../../types/screenplay';
import { AkharStudioLogo } from './AkharStudioLogo';
import { AccountEntryButton } from './AccountEntryButton';
import { CloudSyncIndicator } from './CloudSyncIndicator';
import { ProjectTabs, ProjectTabItem } from './ProjectTabs';

interface HeaderRow1Props {
  title: string;
  onTitleChange: (newTitle: string) => void;
  openProjects?: ProjectTabItem[];
  activeProjectId?: string | null;
  shortcutsDisabled?: boolean;
  onNewTab?: () => void;
  onSelectProjectTab?: (id: string) => void;
  onCloseProjectTab?: (id: string) => void;
  onCloseOtherProjectTabs?: (id: string) => void;
  onCloseProjectTabsToRight?: (id: string) => void;
  onReorderProjectTabs?: (ids: string[]) => void;
  onShowProjectInProjects?: (id: string) => void;
  saveStatus: SaveStatus;
  autosaveEnabled?: boolean;
  inputMode?: 'pa' | 'hi' | 'en';
  brandingLanguage?: ProjectLanguage;
  onToggleInputMode?: () => void;
  currentFilePath: string | null;
  projectSource?: ProjectSource;
  onOpenLibrary: () => void;
  onOpenSearch: () => void;
  onRetrySave: () => void;
  onOpenAccount?: () => void;
  onExpandTitlePage?: () => void;
  onOpenCustomDictionary?: () => void;
  onOpenDiagnostics?: () => void;
  isDiagnosticsRecording?: boolean;
  onStartDiagnostics?: () => void;
  onStopDiagnostics?: () => void;
  onExportDiagnostics?: () => void;
  onClearOlderDiagnostics?: () => void;
}

export const HeaderRow1: React.FC<HeaderRow1Props> = ({
  title,
  onTitleChange: _onTitleChange,
  openProjects,
  activeProjectId,
  shortcutsDisabled = false,
  onNewTab,
  onSelectProjectTab,
  onCloseProjectTab,
  onCloseOtherProjectTabs,
  onCloseProjectTabsToRight,
  onReorderProjectTabs,
  onShowProjectInProjects,
  saveStatus,
  autosaveEnabled = true,
  inputMode,
  brandingLanguage,
  currentFilePath,
  projectSource: _projectSource = 'database',
  onOpenLibrary,
  onOpenSearch: _onOpenSearch,
  onRetrySave,
  onOpenAccount,
  onExpandTitlePage: _onExpandTitlePage,
  onOpenDiagnostics: _onOpenDiagnostics = () => {},
  isDiagnosticsRecording: _isDiagnosticsRecording = false,
  onStartDiagnostics: _onStartDiagnostics = () => {},
  onStopDiagnostics: _onStopDiagnostics = () => {},
  onExportDiagnostics: _onExportDiagnostics = () => {},
  onClearOlderDiagnostics: _onClearOlderDiagnostics = () => {},
}) => {
  const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.userAgent);

  const handleHeaderDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (
      target.closest(
        '.no-drag, button, input, select, a, [role="tab"], [role="button"], .tb-ptab, .tb-pnew'
      )
    ) {
      return;
    }
    if (!isMac) {
      void window.electronAPI?.toggleMaximize?.();
    }
  };

  return (
    <header
      className="select-none app-drag flex items-center justify-between gap-2"
      onDoubleClick={handleHeaderDoubleClick}
      style={{
        height: 'var(--panel-header-h)',
        background: 'var(--surface-chrome)',
        boxShadow: 'inset 0 -1px 0 var(--line-separator)',
        padding: '0 var(--panel-pad)',
        WebkitAppRegion: 'drag',
      } as React.CSSProperties}
    >
      {/* Left controls: macOS traffic lights spacer, Brand Logo, Project Tabs */}
      <div className="flex-1 min-w-0 h-full flex items-center space-x-2">
        {/* macOS Traffic Lights spacer */}
        {isMac && <div className="w-[72px] shrink-0 pointer-events-none" aria-hidden="true" />}

        {/* AkharStudio Brand Logo (Fixed width container prevents layout shifting on language swap) */}
        <div className="w-[160px] shrink-0 flex items-center no-drag">
          <AkharStudioLogo
            className="mr-1"
            language={brandingLanguage ?? (inputMode === 'hi' ? 'hi-Deva' : inputMode === 'en' ? 'en' : 'pa-Guru')}
          />
        </div>

        <div className="shrink-0" style={{ width: '1px', height: '16px', background: 'var(--line-separator)' }} />

        {/* Level 1: Project Tabs */}
        <ProjectTabs
          projects={openProjects ?? [{ id: 'default', title }]}
          activeProjectId={activeProjectId === undefined ? 'default' : activeProjectId}
          shortcutsDisabled={shortcutsDisabled}
          onNew={onNewTab ?? onOpenLibrary}
          onSelectProject={onSelectProjectTab ?? (() => {})}
          onCloseProject={onCloseProjectTab ?? (() => {})}
          onCloseOtherProjects={onCloseOtherProjectTabs ?? (() => {})}
          onCloseProjectsToRight={onCloseProjectTabsToRight ?? (() => {})}
          onReorderProjects={onReorderProjectTabs ?? (() => {})}
          onShowInProjects={onShowProjectInProjects ?? (() => onOpenLibrary())}
        />
      </div>

      {/* Far Right Area: Save Status & Projects Button */}
      <div className="shrink-0 flex items-center space-x-2.5 no-drag">
        {/* Optional standalone file path (Local database indicator removed in v1.6) */}
        {currentFilePath && (
          <>
            <div
              className="flex items-center gap-1.5 truncate max-w-[240px] font-mono"
              style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}
            >
              <span title={currentFilePath} className="truncate">
                {currentFilePath.split('/').pop() || currentFilePath.split('\\').pop()}
              </span>
            </div>
            <div style={{ width: '1px', height: '16px', background: 'var(--line-separator)' }} />
          </>
        )}

        {/* Save Status Chip (Positioned to the left of Projects button) */}
        <div className="flex items-center no-drag">
          {saveStatus === 'clean' && (
            <div
              className="flex items-center gap-1 rounded font-medium"
              style={{
                height: 'var(--h-sm)',
                padding: '0 var(--space-2)',
                background: 'var(--surface-control)',
                color: 'var(--text-secondary)',
                fontSize: 'var(--text-xs)',
              }}
              title={autosaveEnabled ? 'All changes saved to disk' : 'All changes saved to disk (Autosave is off)'}
            >
              <Check size={11} strokeWidth={2.5} style={{ color: 'var(--text-secondary)' }} />
              <span>{autosaveEnabled ? 'Saved' : 'Saved (Manual)'}</span>
            </div>
          )}

          {saveStatus === 'saving' && (
            <div
              className="flex items-center gap-1 rounded font-medium ds-status-transition"
              style={{
                height: 'var(--h-sm)',
                padding: '0 var(--space-2)',
                background: 'var(--surface-control)',
                color: 'var(--text-secondary)',
                fontSize: 'var(--text-xs)',
              }}
              title="Saving changes to disk..."
            >
              <Loader2 size={11} className="animate-spin" />
              <span>Saving...</span>
            </div>
          )}

          {saveStatus === 'dirty' && (
            <div
              className="flex items-center gap-1.5 rounded font-medium"
              style={{
                height: 'var(--h-sm)',
                padding: '0 var(--space-2)',
                background: 'var(--surface-sunken)',
                color: autosaveEnabled ? 'var(--text-disabled)' : 'var(--text-accent)',
                fontSize: 'var(--text-xs)',
              }}
              title={
                autosaveEnabled
                  ? 'Unsaved changes in document'
                  : 'Unsaved changes in document (Autosave is off — manual save required: Cmd/Ctrl+S)'
              }
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: autosaveEnabled ? 'var(--text-disabled)' : 'var(--text-accent)' }}
              />
              <span>{autosaveEnabled ? 'Unsaved' : 'Unsaved (Manual)'}</span>
            </div>
          )}

          {saveStatus === 'error' && (
            <button
              type="button"
              onClick={onRetrySave}
              className="ds-btn flex items-center gap-1 cursor-pointer no-drag"
              style={{
                height: 'var(--h-sm)',
                padding: '0 var(--space-2)',
                background: 'var(--surface-control)',
                color: 'var(--text-danger)',
                fontSize: 'var(--text-xs)',
              }}
              title="Autosave failed. Click to retry save."
            >
              <AlertCircle size={11} />
              <span>Save Failed (Retry)</span>
            </button>
          )}
        </div>

        <div style={{ width: '1px', height: '16px', background: 'var(--line-separator)' }} />

        {/* Cloud Sync Status Indicator (Phase 4) */}
        <CloudSyncIndicator />

        <div style={{ width: '1px', height: '16px', background: 'var(--line-separator)' }} />

        {/* Account Entry Button (Phase 3A) */}
        <AccountEntryButton onOpen={onOpenAccount} />

        <div style={{ width: '1px', height: '16px', background: 'var(--line-separator)' }} />

        {/* Projects button (Moved to the far right, replacing Diagnostic Shortcuts) */}
        <button
          type="button"
          onClick={onOpenLibrary}
          title="Project Library & Files (Cmd/Ctrl+O)"
          className="ds-btn ds-btn--quiet flex items-center gap-1.5"
          style={{ height: 'var(--h-md)', padding: '0 var(--space-2)', fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}
        >
          <FolderOpen size={15} />
          <span>Projects</span>
        </button>
      </div>
    </header>
  );
};
