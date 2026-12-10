/**
 * HeaderRow2.tsx - Second header row (UI-01, UI-03, DRAFT-01, PAGE-01, DEC-014)
 * Adheres strictly to the Script Editor Design System (tokens.css, components.css, reference.html)
 */

import React from 'react';
import {
  FileDown,
  FileText,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { ScriptDraft } from '../../types/screenplay';
import { VersionTabs } from './VersionTabs';
import { SelectDropdown } from './SelectDropdown';

interface HeaderRow2Props {
  projectId?: string | null;
  projectTitle?: string;
  drafts: ScriptDraft[];
  activeDraftId: string;
  onSelectDraft: (draftId: string) => void;
  onCreateDraft: () => void;
  onDeleteDraft?: (draftId: string) => void;
  hasActiveProject?: boolean;
  isTitlePageExpanded?: boolean;
  onToggleTitlePage?: () => void;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  onOpenExport: () => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
}

export const HeaderRow2: React.FC<HeaderRow2Props> = ({
  projectId = 'default',
  projectTitle = 'Project',
  drafts,
  activeDraftId,
  onSelectDraft,
  onCreateDraft,
  onDeleteDraft,
  hasActiveProject,
  isTitlePageExpanded = false,
  onToggleTitlePage,
  zoom,
  onZoomChange,
  onOpenExport,
  sidebarOpen,
  onToggleSidebar,
}) => {
  const isProjectActive = hasActiveProject ?? Boolean(projectId);
  const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.userAgent);

  const handleBarDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (
      target.closest(
        '.no-drag, button, input, select, a, [role="tab"], [role="button"], .tb-chip, .tb-vnew'
      )
    ) {
      return;
    }
    if (!isMac) {
      void window.electronAPI?.toggleMaximize?.();
    }
  };

  return (
    <div
      className="flex items-center justify-between select-none app-drag"
      onDoubleClick={handleBarDoubleClick}
      style={{
        height: 'var(--tabs-h)',
        background: 'var(--surface-chrome)',
        boxShadow: 'inset 0 -1px 0 var(--line-separator)',
        padding: '0 var(--panel-pad)',
        WebkitAppRegion: 'drag',
      } as React.CSSProperties}
    >
      {/* Left controls: Sidebar toggle & Version tabs */}
      <div className="flex-1 min-w-0 h-full flex items-center space-x-2 overflow-x-auto no-scrollbar">
        {/* Left Sidebar Toggle Button */}
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarOpen ? 'Collapse Sidebar (Navigation & Settings)' : 'Expand Sidebar (Navigation & Settings)'}
          aria-label={sidebarOpen ? 'Collapse Left Sidebar' : 'Expand Left Sidebar'}
          className="ds-icon-btn shrink-0 no-drag"
          style={sidebarOpen ? { background: 'var(--surface-control)', color: 'var(--text-primary)' } : undefined}
        >
          {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
        </button>

        <div className="shrink-0" style={{ width: '1px', height: '16px', background: 'var(--line-separator)' }} />

        {/* Level 2: Version Tabs */}
        <VersionTabs
          projectId={projectId}
          projectTitle={projectTitle}
          drafts={drafts}
          activeDraftId={activeDraftId}
          onSelectDraft={onSelectDraft}
          onCreateDraft={onCreateDraft}
          onDeleteDraft={onDeleteDraft}
        />
      </div>

      {/* Right controls: Title Page, Zoom, Export */}
      <div className="shrink-0 flex items-center space-x-2 no-drag">
        {/* Title Page Shortcut */}
        <button
          type="button"
          onClick={onToggleTitlePage}
          disabled={!isProjectActive || !onToggleTitlePage}
          aria-label="Title Page"
          aria-pressed={Boolean(isTitlePageExpanded && isProjectActive)}
          title="Title Page"
          className="ds-icon-btn shrink-0 no-drag"
          style={
            isTitlePageExpanded && isProjectActive
              ? { background: 'var(--surface-selected)', color: 'var(--text-accent)' }
              : undefined
          }
        >
          <FileText size={16} strokeWidth={1.5} />
        </button>

        {/* Zoom Selector */}
        <SelectDropdown
          value={zoom}
          onChange={onZoomChange}
          options={[
            { value: 75, label: '75%' },
            { value: 100, label: '100%' },
            { value: 125, label: '125%' },
            { value: 150, label: '150%' },
          ]}
          ariaLabel="Document Zoom"
          title="Document Zoom"
          align="right"
          style={{ width: '76px' }}
        />

        {/* Export Button (P0 EXPORT-01 trigger) */}
        <button
          type="button"
          onClick={onOpenExport}
          className="ds-btn ds-btn--primary flex items-center gap-1.5"
          title="Export Screenplay (PDF / Text)"
        >
          <FileDown size={14} />
          <span>Export</span>
        </button>
      </div>
    </div>
  );
};
