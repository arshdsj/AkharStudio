// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ProjectTabs, ProjectTabItem } from '../src/renderer/components/ProjectTabs';
import { VersionTabs } from '../src/renderer/components/VersionTabs';
import { HeaderRow1 } from '../src/renderer/components/HeaderRow1';
import { HeaderRow2 } from '../src/renderer/components/HeaderRow2';
import { ScriptDraft } from '../src/types/screenplay';
import { loadPersistedTabsState, savePersistedTabsState } from '../src/renderer/utils/tabStorage';

const sampleProjects: ProjectTabItem[] = [
  { id: 'p1', title: 'Baba Balak Nath', activeVersionName: 'V3' },
  { id: 'p2', title: 'Guru Nanak Dev Ji' },
  { id: 'p3', title: 'Heer Ranjha' },
];

const sampleDrafts: ScriptDraft[] = [
  {
    id: 'd_master',
    name: 'Master Draft',
    isMain: true,
    createdAt: '2026-01-01T00:00:00Z',
    modifiedAt: '2026-01-01T00:00:00Z',
    blocks: [],
  },
  {
    id: 'd_v2',
    name: 'V2',
    isMain: false,
    createdAt: '2026-01-02T00:00:00Z',
    modifiedAt: '2026-01-02T00:00:00Z',
    blocks: [],
  },
  {
    id: 'd_v3',
    name: 'V3',
    isMain: false,
    createdAt: '2026-01-03T00:00:00Z',
    modifiedAt: '2026-01-03T00:00:00Z',
    blocks: [],
  },
];

describe('Two-Level Tab System (Projects -> Versions)', () => {
  beforeEach(() => {
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  describe('ProjectTabs', () => {
    it('renders project tabs with ARIA roles, active state, and pinned + button', () => {
      const onNew = vi.fn();
      const onSelectProject = vi.fn();
      const onCloseProject = vi.fn();

      render(
        <ProjectTabs
          projects={sampleProjects}
          activeProjectId="p1"
          onNew={onNew}
          onSelectProject={onSelectProject}
          onCloseProject={onCloseProject}
          onCloseOtherProjects={vi.fn()}
          onCloseProjectsToRight={vi.fn()}
          onReorderProjects={vi.fn()}
          onShowInProjects={vi.fn()}
        />
      );

      const tablist = screen.getByRole('tablist', { name: 'Projects' });
      expect(tablist).toBeInTheDocument();

      const tabs = screen.getAllByRole('tab');
      expect(tabs).toHaveLength(3);
      expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
      expect(tabs[0]).toHaveAttribute('tabindex', '0');
      expect(tabs[1]).toHaveAttribute('aria-selected', 'false');
      expect(tabs[1]).toHaveAttribute('tabindex', '-1');

      // Clicking inactive tab selects it
      fireEvent.click(tabs[1]);
      expect(onSelectProject).toHaveBeenCalledWith('p2');

      // Clicking close button closes without selecting
      const closeP2 = screen.getByLabelText('Close Guru Nanak Dev Ji');
      fireEvent.click(closeP2);
      expect(onCloseProject).toHaveBeenCalledWith('p2');

      // Clicking "+" opens Welcome via onNew
      const newBtn = screen.getByLabelText('Open project');
      fireEvent.click(newBtn);
      expect(onNew).toHaveBeenCalledTimes(1);
    });

    it('opens context menu with proper disabled states and closes on Escape', () => {
      const onCloseOtherProjects = vi.fn();
      const onCloseProjectsToRight = vi.fn();
      const onShowInProjects = vi.fn();

      render(
        <ProjectTabs
          projects={sampleProjects}
          activeProjectId="p1"
          onNew={vi.fn()}
          onSelectProject={vi.fn()}
          onCloseProject={vi.fn()}
          onCloseOtherProjects={onCloseOtherProjects}
          onCloseProjectsToRight={onCloseProjectsToRight}
          onReorderProjects={vi.fn()}
          onShowInProjects={onShowInProjects}
        />
      );

      const lastTab = screen.getByRole('tab', { name: /Heer Ranjha/i });
      fireEvent.contextMenu(lastTab, { clientX: 100, clientY: 20 });

      const menu = screen.getByRole('menu', { name: 'Heer Ranjha' });
      expect(menu).toBeInTheDocument();

      const closeOthers = screen.getByRole('menuitem', { name: 'Close other tabs' });
      const closeRight = screen.getByRole('menuitem', { name: 'Close tabs to the right' });
      expect(closeOthers).not.toHaveAttribute('aria-disabled', 'true');
      expect(closeRight).toHaveAttribute('aria-disabled', 'true');

      fireEvent.click(screen.getByRole('menuitem', { name: 'Show in Projects' }));
      expect(onShowInProjects).toHaveBeenCalledWith('p3');
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();

      // Re-open with Shift+F10 and dismiss with Escape
      fireEvent.keyDown(lastTab, { key: 'F10', shiftKey: true });
      const reopened = screen.getByRole('menu');
      expect(reopened).toBeInTheDocument();
      fireEvent.keyDown(reopened, { key: 'Escape' });
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('supports middle-click close and keyboard navigation', () => {
      const onCloseProject = vi.fn();
      const onSelectProject = vi.fn();

      render(
        <ProjectTabs
          projects={sampleProjects}
          activeProjectId="p1"
          onNew={vi.fn()}
          onSelectProject={onSelectProject}
          onCloseProject={onCloseProject}
          onCloseOtherProjects={vi.fn()}
          onCloseProjectsToRight={vi.fn()}
          onReorderProjects={vi.fn()}
          onShowInProjects={vi.fn()}
        />
      );

      const tab2 = screen.getByRole('tab', { name: /Guru Nanak Dev Ji/i });
      fireEvent(tab2, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
      expect(onCloseProject).toHaveBeenCalledWith('p2');

      const tab1 = screen.getByRole('tab', { name: /Baba Balak Nath/i });
      fireEvent.keyDown(tab1, { key: 'ArrowRight' });
      expect(tab2).toHaveAttribute('tabindex', '0');

      fireEvent.keyDown(tab2, { key: 'Enter' });
      expect(onSelectProject).toHaveBeenCalledWith('p2');
    });
  });

  describe('VersionTabs', () => {
    it('renders Master Draft without a close button in the DOM and V2/V3 with close buttons', () => {
      const onSelectDraft = vi.fn();
      const onCreateDraft = vi.fn();
      const onDeleteDraft = vi.fn();

      const { container } = render(
        <VersionTabs
          projectId="p1"
          projectTitle="Baba Balak Nath"
          drafts={sampleDrafts}
          activeDraftId="d_v3"
          onSelectDraft={onSelectDraft}
          onCreateDraft={onCreateDraft}
          onDeleteDraft={onDeleteDraft}
        />
      );

      const group = screen.getByRole('group', { name: 'Versions of Baba Balak Nath' });
      expect(group).toBeInTheDocument();

      const masterChip = container.querySelector('[data-vid="d_master"]')!;
      expect(masterChip).toHaveAttribute('data-master');
      expect(masterChip.querySelector('[data-close]')).toBeNull();
      expect(masterChip.querySelector('.lucide-pencil')).toBeInTheDocument();

      // Master Draft ignores Delete and middle-click
      fireEvent.keyDown(masterChip, { key: 'Delete' });
      fireEvent(masterChip, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
      expect(onDeleteDraft).not.toHaveBeenCalled();

      // V2 has close button and no layers icon
      const v2Chip = container.querySelector('[data-vid="d_v2"]')!;
      expect(v2Chip.querySelector('[data-close]')).not.toBeNull();
      expect(v2Chip.querySelector('.lucide-layers')).toBeNull();

      fireEvent.click(v2Chip.querySelector('[data-close]')!);
      expect(onDeleteDraft).toHaveBeenCalledWith('d_v2');

      // Clicking + calls onCreateDraft
      fireEvent.click(screen.getByLabelText('New version'));
      expect(onCreateDraft).toHaveBeenCalledTimes(1);
    });
  });

  describe('HeaderRow1 & HeaderRow2 integration', () => {
    it('removes static title input, document icon, and search icon from HeaderRow1 while keeping right cluster', () => {
      render(
        <HeaderRow1
          title="Baba Balak Nath"
          onTitleChange={vi.fn()}
          openProjects={sampleProjects}
          activeProjectId="p1"
          saveStatus="clean"
          currentFilePath={null}
          onOpenLibrary={vi.fn()}
          onOpenSearch={vi.fn()}
          onRetrySave={vi.fn()}
        />
      );

      expect(screen.queryByLabelText('Project Title')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Expand Full Title Page')).not.toBeInTheDocument();
      expect(screen.queryByTitle(/Find in Script/i)).not.toBeInTheDocument();
      expect(screen.getByText('Saved')).toBeInTheDocument();
      expect(screen.getByText('Projects')).toBeInTheDocument();
      expect(screen.getByRole('tablist', { name: 'Projects' })).toBeInTheDocument();
    });

    it('renders VersionTabs inside HeaderRow2 alongside sidebar toggle, Title Page shortcut, zoom, and export', () => {
      render(
        <HeaderRow2
          projectId="p1"
          projectTitle="Baba Balak Nath"
          drafts={sampleDrafts}
          activeDraftId="d_v3"
          onSelectDraft={vi.fn()}
          onCreateDraft={vi.fn()}
          onDeleteDraft={vi.fn()}
          hasActiveProject={true}
          isTitlePageExpanded={false}
          onToggleTitlePage={vi.fn()}
          zoom={100}
          onZoomChange={vi.fn()}
          onOpenExport={vi.fn()}
          sidebarOpen={false}
          onToggleSidebar={vi.fn()}
        />
      );

      expect(screen.getByRole('tablist', { name: 'Versions of Baba Balak Nath' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Title Page' })).toBeInTheDocument();
      expect(screen.queryByRole('radiogroup', { name: /Paper format/i })).not.toBeInTheDocument();
      expect(screen.getByText('Export')).toBeInTheDocument();
    });

    it('keeps unused header areas draggable while interactive controls stay non-draggable and ignores double-click on tabs', () => {
      const toggleMaximizeMock = vi.fn().mockResolvedValue(true);
      (window as any).electronAPI = {
        ...(window as any).electronAPI,
        toggleMaximize: toggleMaximizeMock,
      };

      const { container } = render(
        <>
          <HeaderRow1
            title="Baba Balak Nath"
            onTitleChange={vi.fn()}
            openProjects={sampleProjects}
            activeProjectId="p1"
            saveStatus="clean"
            currentFilePath={null}
            onOpenLibrary={vi.fn()}
            onOpenSearch={vi.fn()}
            onRetrySave={vi.fn()}
          />
          <HeaderRow2
            projectId="p1"
            projectTitle="Baba Balak Nath"
            drafts={sampleDrafts}
            activeDraftId="d_v3"
            onSelectDraft={vi.fn()}
            onCreateDraft={vi.fn()}
            onDeleteDraft={vi.fn()}
            hasActiveProject={true}
            onToggleTitlePage={vi.fn()}
            zoom={100}
            onZoomChange={vi.fn()}
            onOpenExport={vi.fn()}
            sidebarOpen={false}
            onToggleSidebar={vi.fn()}
          />
        </>
      );

      const header1 = container.querySelector('header')!;
      const header2 = header1.nextElementSibling as HTMLElement;
      expect(header1).toHaveClass('app-drag');
      expect(header2).toHaveClass('app-drag');
      expect(container.querySelector('.tb-projects')).toHaveClass('no-drag');

      // Double-clicking a project tab or version chip must NOT toggle maximize
      fireEvent.doubleClick(screen.getByRole('tab', { name: /Baba Balak Nath/i }));
      fireEvent.doubleClick(screen.getByRole('tab', { name: /V3/i }));
      expect(toggleMaximizeMock).not.toHaveBeenCalled();

      // Double-clicking empty header space toggles maximize on non-Mac
      fireEvent.doubleClick(header1);
      fireEvent.doubleClick(header2);
      expect(toggleMaximizeMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('tabStorage persistence', () => {
    it('persists and restores open project IDs, active project ID, and per-project state', () => {
      savePersistedTabsState({
        openProjectIds: ['p1', 'p2'],
        activeProjectId: 'p2',
        perProjectState: {
          p1: { activeDraftId: 'd_v3', scrollTop: 420, zoom: 125 },
          p2: { activeDraftId: 'd_master', scrollTop: 0, zoom: 100 },
        },
      });

      const loaded = loadPersistedTabsState();
      expect(loaded.openProjectIds).toEqual(['p1', 'p2']);
      expect(loaded.activeProjectId).toBe('p2');
      expect(loaded.perProjectState.p1).toEqual({
        activeDraftId: 'd_v3',
        scrollTop: 420,
        zoom: 125,
      });
    });
  });
});
