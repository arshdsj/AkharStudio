// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { HeaderRow2 } from '../src/renderer/components/HeaderRow2';
import { App } from '../src/renderer/App';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { ScriptProject } from '../src/types/screenplay';

function makeProject(id: string, title: string, author: string): ScriptProject {
  const project = createDefaultProject();
  project.id = id;
  project.title = title;
  project.metadata = {
    title,
    author,
    basedOn: '',
    rights: '',
    contact: '',
  };
  project.drafts[0].blocks = [
    { id: `${id}-b1`, type: 'scene_heading', text: 'INT. STUDIO - DAY' },
    { id: `${id}-b2`, type: 'action', text: `Unsaved script text for ${title}.` },
  ];
  return project;
}

describe('Phase 4: Top-Right Title Page Shortcut & Paper-Format Removal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('removes paper-format segmented control from HeaderRow2 and disables Title Page when no project is active', () => {
    const onToggle = vi.fn();
    const project = createDefaultProject();
    render(
      <HeaderRow2
        projectId={null}
        drafts={project.drafts}
        activeDraftId={project.activeDraftId}
        onSelectDraft={vi.fn()}
        onCreateDraft={vi.fn()}
        hasActiveProject={false}
        isTitlePageExpanded={false}
        onToggleTitlePage={onToggle}
        zoom={100}
        onZoomChange={vi.fn()}
        onOpenExport={vi.fn()}
        sidebarOpen={false}
        onToggleSidebar={vi.fn()}
      />
    );

    expect(screen.queryByRole('radiogroup', { name: /Paper format/i })).not.toBeInTheDocument();
    expect(screen.queryByText('A4')).not.toBeInTheDocument();
    expect(screen.queryByText('Letter')).not.toBeInTheDocument();

    const btn = screen.getByRole('button', { name: 'Title Page' });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('title', 'Title Page');
    fireEvent.click(btn);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('opens the active tab Title Page across multiple tabs, persists edits, and restores scroll & editor state on close', async () => {
    const projA = makeProject('tab_a', 'Script Alpha', 'Author Alpha');
    const projB = makeProject('tab_b', 'Script Beta', 'Author Beta');
    const dbMap: Record<string, ScriptProject> = { tab_a: projA, tab_b: projB };

    (window as any).electronAPI = {
      getLaunchLogoMode: vi.fn().mockResolvedValue('pa'),
      getDefaultProjectLanguage: vi.fn().mockResolvedValue('pa-Guru'),
      checkInterruptedSession: vi.fn().mockResolvedValue(null),
      checkRecovery: vi.fn().mockResolvedValue(null),
      getRecentProjects: vi.fn().mockResolvedValue([
        { id: 'tab_a', source: 'database', title: projA.title, modifiedAt: projA.drafts[0].modifiedAt, lastOpenedAt: projA.drafts[0].modifiedAt, wordCount: 5, pageCount: 1 },
        { id: 'tab_b', source: 'database', title: projB.title, modifiedAt: projB.drafts[0].modifiedAt, lastOpenedAt: projB.drafts[0].modifiedAt, wordCount: 5, pageCount: 1 },
      ]),
      dbGetProject: vi.fn().mockImplementation(async (id: string) => dbMap[id] || null),
      dbSaveProject: vi.fn().mockResolvedValue(true),
      getCustomDictionaryEntries: vi.fn().mockResolvedValue([]),
      setWindowTitle: vi.fn().mockResolvedValue(true),
      onRequestClose: vi.fn().mockReturnValue(() => {}),
      onMenuAction: vi.fn().mockReturnValue(() => {}),
      onMenuExportPdf: vi.fn().mockReturnValue(() => {}),
      onMenuExportDbBackup: vi.fn().mockReturnValue(() => {}),
      onFileOpened: vi.fn().mockReturnValue(() => {}),
      onSyncStatusChange: vi.fn().mockReturnValue(() => {}),
      getCloudSyncStatus: vi.fn().mockResolvedValue({ status: 'offline' }),
      getCloudSessionStatus: vi.fn().mockResolvedValue({ authenticated: false }),
      getSyncConflicts: vi.fn().mockResolvedValue([]),
      cloudPing: vi.fn().mockResolvedValue({ reachable: false }),
      cloudRestoreSession: vi.fn().mockResolvedValue({ authenticated: false }),
    };

    render(<App />);

    // Open Tab A from Welcome Screen
    const rowA = await screen.findByRole('option', { name: /Script Alpha/i });
    await act(async () => {
      fireEvent.doubleClick(rowA);
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Title Page' })).toBeEnabled();
    });

    // Simulate scrolling down in the screenplay canvas
    const scroller = screen.getByTestId('screenplay-canvas-scroller');
    Object.defineProperty(scroller, 'scrollTop', { writable: true, value: 420 });
    scroller.scrollTop = 420;

    // Click Title Page shortcut -> opens Tab A's Title Page and scrolls to top (0)
    const titlePageBtn = screen.getByRole('button', { name: 'Title Page' });
    await act(async () => {
      fireEvent.click(titlePageBtn);
    });

    expect(titlePageBtn).toHaveAttribute('aria-pressed', 'true');
    const titleInput = screen.getByLabelText('Screenplay Title') as HTMLInputElement;
    expect(titleInput.value).toBe('Script Alpha');
    await waitFor(() => expect(scroller.scrollTop).toBe(0));

    // Edit title in Tab A's Title Page
    await act(async () => {
      fireEvent.change(titleInput, { target: { value: 'Script Alpha Revised' } });
    });

    // Collapse Title Page -> restores previous scrollTop (420) and preserves screenplay content
    await act(async () => {
      fireEvent.click(titlePageBtn);
    });
    expect(titlePageBtn).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(scroller.scrollTop).toBe(420));
    expect(screen.getByText(/Unsaved script text for Script Alpha\./i)).toBeInTheDocument();

    // Open Tab B from Projects (+)
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Open project'));
    });
    const rowB = await screen.findByRole('option', { name: /Script Beta/i });
    await act(async () => {
      fireEvent.doubleClick(rowB);
    });

    await waitFor(() => {
      const tabs = screen.getAllByRole('tab').filter((el) => el.classList.contains('tb-ptab'));
      expect(tabs).toHaveLength(2);
    });

    // Click Title Page shortcut on Tab B -> opens Tab B's Title Page (not Tab A's)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Title Page' }));
    });
    const titleInputB = screen.getByLabelText('Screenplay Title') as HTMLInputElement;
    expect(titleInputB.value).toBe('Script Beta');

    // Switch back to Tab A -> Tab A retains its edited title metadata
    const tabA = screen.getAllByRole('tab').find((t) => t.textContent?.includes('Script Alpha Revised'));
    expect(tabA).toBeDefined();
    await act(async () => {
      fireEvent.click(tabA!);
    });

    // Open Tab A's Title Page again -> shows 'Script Alpha Revised'
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Title Page' }));
    });
    expect((screen.getByLabelText('Screenplay Title') as HTMLInputElement).value).toBe(
      'Script Alpha Revised'
    );
  });
});
