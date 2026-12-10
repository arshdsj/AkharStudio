// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import fs from 'fs';
import path from 'path';
import { UndoRedoPill } from '../src/renderer/components/UndoRedoPill';
import { LeftFormattingToolbar } from '../src/renderer/components/LeftFormattingToolbar';
import { WelcomeScreen } from '../src/renderer/components/WelcomeScreen';
import { App } from '../src/renderer/App';
import { savePersistedTabsState } from '../src/renderer/utils/tabStorage';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { ScriptProject } from '../src/types/screenplay';

function makeProject(id: string, title: string, activeDraftId = 'd_master'): ScriptProject {
  const base = createDefaultProject();
  return {
    ...base,
    id,
    title,
    revision: 1,
    activeDraftId,
    metadata: { ...base.metadata, title },
    drafts: [
      {
        id: 'd_master',
        name: 'Master Draft',
        isMain: true,
        createdAt: '2026-01-01T00:00:00Z',
        modifiedAt: '2026-01-01T00:00:00Z',
        blocks: [{ id: `${id}_b1`, type: 'action', text: `${title} master` }],
      },
      {
        id: 'd_v2',
        name: 'V2',
        isMain: false,
        createdAt: '2026-01-02T00:00:00Z',
        modifiedAt: '2026-01-02T00:00:00Z',
        blocks: [{ id: `${id}_b2`, type: 'action', text: `${title} v2` }],
      },
    ],
  };
}

describe('Theme Consistency & Explicit Session Restoration', () => {
  beforeEach(() => {
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe('Theme responsiveness of Formatting Strip & Undo/Redo', () => {
    it('toolrail.css uses semantic theme tokens instead of hardcoded dark hex colors', () => {
      const css = fs.readFileSync(
        path.resolve(process.cwd(), 'src/renderer/styles/toolrail.css'),
        'utf-8'
      );
      expect(css).not.toContain('#232323');
      expect(css).not.toContain('#2e2e2e');
      expect(css).not.toContain('#2a2a2a');
      expect(css).not.toContain('#424242');
      expect(css).toContain('background: var(--surface-panel)');
      expect(css).toContain('background: var(--surface-overlay)');
      expect(css).toContain('var(--surface-hover)');
      expect(css).toContain('var(--surface-pressed)');
    });

    it('UndoRedoPill uses theme tokens for background and separator and handles disabled state', () => {
      const onUndo = vi.fn();
      const onRedo = vi.fn();
      const { container } = render(
        <UndoRedoPill canUndo={true} canRedo={false} onUndo={onUndo} onRedo={onRedo} />
      );

      const toolbar = container.querySelector('.undo-redo-pill') as HTMLElement;
      expect(toolbar.style.background).toBe('var(--surface-overlay)');

      const separator = screen.getByRole('separator');
      expect(separator.style.backgroundColor).toBe('var(--line-separator)');

      const undoBtn = screen.getByRole('button', { name: /^Undo/i });
      const redoBtn = screen.getByRole('button', { name: /^Redo/i });
      expect(undoBtn).not.toBeDisabled();
      expect(redoBtn).toBeDisabled();
      expect(undoBtn).toHaveClass('undo-redo-btn');
      expect(redoBtn).toHaveClass('undo-redo-btn');
    });

    it('LeftFormattingToolbar renders ds-palette and ds-tool classes without hardcoded dark inline styles', () => {
      const { container } = render(
        <LeftFormattingToolbar
          activeBlock={null}
          isTitleEditing={false}
          onApplyFormat={vi.fn()}
          onToggleCase={vi.fn()}
          onCopy={vi.fn()}
          activeFormats={{ bold: true }}
        />
      );

      const nav = container.querySelector('.left-formatting-toolbar') as HTMLElement;
      expect(nav).toHaveClass('ds-palette');
      expect(nav.style.background).toBe('');

      const boldBtn = screen.getByLabelText(/Bold/i);
      expect(boldBtn).toHaveClass('ds-tool', 'is-active');
    });
  });

  describe('WelcomeScreen Restore Session UI', () => {
    it('disables Restore Session when no previous session exists (0 tabs)', () => {
      const onRestore = vi.fn();
      render(
        <WelcomeScreen
          isOpen={true}
          logoMode="pa"
          recentProjects={[]}
          onNewDatabaseProject={vi.fn()}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={vi.fn()}
          onRestoreBackup={vi.fn()}
          hasPreviousSession={false}
          previousSessionCount={0}
          onRestorePreviousSession={onRestore}
        />
      );

      const btn = screen.getByRole('button', { name: /Restore Session/i });
      expect(btn).toBeDisabled();
      expect(btn).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(btn);
      expect(onRestore).not.toHaveBeenCalled();
    });

    it('renders Restore Session enabled when at least 2 valid tabs exist and invokes callback', () => {
      const onRestore = vi.fn();
      render(
        <WelcomeScreen
          isOpen={true}
          logoMode="pa"
          recentProjects={[]}
          onNewDatabaseProject={vi.fn()}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={vi.fn()}
          onRestoreBackup={vi.fn()}
          hasPreviousSession={true}
          previousSessionCount={2}
          onRestorePreviousSession={onRestore}
        />
      );

      const btn = screen.getByRole('button', { name: /Restore Session/i });
      expect(btn).toBeEnabled();
      expect(btn).toHaveAttribute('aria-disabled', 'false');
      expect(screen.getByText('2 tabs')).toBeInTheDocument();
      fireEvent.click(btn);
      expect(onRestore).toHaveBeenCalledTimes(1);
    });
  });

  describe('Explicit Session Restoration Lifecycle in App', () => {
    const projA = makeProject('proj_a', 'Project A', 'd_master');
    const projB = makeProject('proj_b', 'Project B', 'd_v2');

    function setupMockElectron(dbMap: Record<string, ScriptProject>) {
      (window as any).electronAPI = {
        getLaunchLogoMode: vi.fn().mockResolvedValue('pa'),
        checkInterruptedSession: vi.fn().mockResolvedValue(null),
        checkRecovery: vi.fn().mockResolvedValue(null),
        getRecentProjects: vi.fn().mockResolvedValue(
          Object.values(dbMap).map((p) => ({
            id: p.id,
            title: p.title,
            lastOpened: '2026-01-01T00:00:00Z',
            source: 'database',
          }))
        ),
        dbGetProject: vi.fn(async (id: string) => dbMap[id] ?? null),
        dbSaveProject: vi.fn().mockResolvedValue(true),
        saveSessionCheckpoint: vi.fn().mockResolvedValue(true),
        setWindowTitle: vi.fn(),
        onMenuAction: vi.fn().mockReturnValue(() => {}),
        onFileOpened: vi.fn().mockReturnValue(() => {}),
        onRequestClose: vi.fn().mockReturnValue(() => {}),
        confirmQuit: vi.fn().mockResolvedValue(true),
        cancelClose: vi.fn().mockResolvedValue(true),
        syncGetStatus: vi.fn().mockResolvedValue({
          isEnabled: false,
          isSyncing: false,
          isOffline: false,
          deviceId: 'd1',
          lastSyncedAt: null,
          pendingCount: 0,
          conflictCount: 0,
          lastError: null,
        }),
        syncGetConflicts: vi.fn().mockResolvedValue([]),
        onSyncStatusChanged: vi.fn().mockReturnValue(() => {}),
        onSyncConflictDetected: vi.fn().mockReturnValue(() => {}),
        syncNotifyNetworkStatus: vi.fn(),
        cloudGetAuthState: vi.fn().mockResolvedValue({ authState: 'signed_out', user: null }),
        onCloudAuthChanged: vi.fn().mockReturnValue(() => {}),
        getCustomDictionaryEntries: vi.fn().mockResolvedValue([]),
      };
    }

    it('opening Project A normally opens only Project A; returning to Welcome and restoring brings back [A, B] in order without duplicates', async () => {
      savePersistedTabsState({
        openProjectIds: ['proj_a', 'proj_b'],
        activeProjectId: 'proj_b',
        perProjectState: {
          proj_a: { activeDraftId: 'd_v2', scrollTop: 120, zoom: 125 },
          proj_b: { activeDraftId: 'd_master', scrollTop: 0, zoom: 100 },
        },
      });
      setupMockElectron({ proj_a: projA, proj_b: projB });

      render(<App />);

      // Wait for Welcome Screen to show Restore Session (2 tabs)
      await waitFor(() =>
        expect(screen.getByRole('button', { name: /Restore Session/i })).toBeEnabled()
      );
      expect(screen.getByText('2 tabs')).toBeInTheDocument();

      // Open Project A normally from Welcome (double-click row in recent list)
      const projARow = screen.getByRole('option', { name: /Project A/i });
      await act(async () => {
        fireEvent.doubleClick(projARow);
      });

      // Only Project A should be open in the tab strip
      await waitFor(() => {
        const tabs = screen.getAllByRole('tab').filter((el) => el.classList.contains('tb-ptab'));
        expect(tabs).toHaveLength(1);
        expect(tabs[0]).toHaveTextContent('Project A');
      });

      // Return to Welcome via "+" button
      await act(async () => {
        fireEvent.click(screen.getByLabelText('Open project'));
      });

      // Click Restore Session
      const restoreBtn = await screen.findByRole('button', { name: /Restore Session/i });
      await act(async () => {
        fireEvent.click(restoreBtn);
      });

      // Both Project A and Project B should be restored in original order, with Project B active, no duplicates
      await waitFor(() => {
        const projectTabs = screen
          .getAllByRole('tab')
          .filter((el) => el.classList.contains('tb-ptab'));
        expect(projectTabs).toHaveLength(2);
        expect(projectTabs[0]).toHaveTextContent('Project A');
        expect(projectTabs[1]).toHaveTextContent('Project B');
        expect(projectTabs[1]).toHaveAttribute('aria-selected', 'true');
      });
    });

    it('disables Restore Session and hides tab count when deleted projects leave fewer than 2 valid tabs', async () => {
      savePersistedTabsState({
        openProjectIds: ['proj_deleted', 'proj_b'],
        activeProjectId: 'proj_deleted',
        perProjectState: {},
      });
      setupMockElectron({ proj_b: projB });

      render(<App />);

      await waitFor(() =>
        expect(screen.getByRole('button', { name: /Restore Session/i })).toBeDisabled()
      );
      const restoreBtn = screen.getByRole('button', { name: /Restore Session/i });
      expect(restoreBtn).toHaveAttribute('aria-disabled', 'true');
      expect(screen.queryByText('1 tab')).not.toBeInTheDocument();

      await act(async () => {
        fireEvent.click(restoreBtn);
      });

      // Should remain on Welcome Screen and not open a tab
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('updates Restore Session count and disables it when a previous-session project is deleted from Welcome Screen', async () => {
      savePersistedTabsState({
        openProjectIds: ['proj_a', 'proj_b'],
        activeProjectId: 'proj_a',
        perProjectState: {},
      });
      const dbMap: Record<string, ScriptProject> = { proj_a: projA, proj_b: projB };
      setupMockElectron(dbMap);
      (window as any).electronAPI.deleteProject = vi.fn().mockImplementation(async (id: string) => {
        delete dbMap[id];
        return true;
      });
      (window as any).electronAPI.getRecentProjects = vi.fn().mockImplementation(async () =>
        Object.values(dbMap).map((p) => ({
          id: p.id,
          source: 'database',
          title: p.title,
          modifiedAt: p.drafts[0].modifiedAt,
          lastOpenedAt: p.drafts[0].modifiedAt,
          wordCount: 1,
          pageCount: 1,
        }))
      );
      vi.spyOn(window, 'confirm').mockReturnValue(true);

      render(<App />);

      await waitFor(() =>
        expect(screen.getByRole('button', { name: /Restore Session/i })).toBeEnabled()
      );
      expect(screen.getByText('2 tabs')).toBeInTheDocument();

      // Delete Project A from Welcome Screen
      const deleteBtn = await screen.findByRole('button', { name: /Delete Project A/i }).catch(() => null);
      if (deleteBtn) {
        await act(async () => {
          fireEvent.click(deleteBtn);
        });
      } else {
        // Trigger via More actions -> Delete if action button is inside menu
        const moreBtn = screen.getByRole('button', { name: /More actions for Project A/i });
        await act(async () => {
          fireEvent.click(moreBtn);
        });
        const menuDelete = await screen.findByRole('menuitem', { name: /Delete/i });
        await act(async () => {
          fireEvent.click(menuDelete);
        });
      }

      await waitFor(() => {
        const restoreBtn = screen.getByRole('button', { name: /Restore Session/i });
        expect(restoreBtn).toBeDisabled();
        expect(screen.queryByText('2 tabs')).not.toBeInTheDocument();
        expect(screen.queryByText('1 tab')).not.toBeInTheDocument();
      });
    });
  });
});
