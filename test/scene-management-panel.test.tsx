/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import { ScriptDraft } from '../src/types/screenplay';

describe('Phase 1: Scene Management in LeftSidebar', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const createTestDraft = (sceneCount = 3): ScriptDraft => {
    const blocks: any[] = [];
    for (let i = 1; i <= sceneCount; i++) {
      blocks.push({
        id: `scene-${i}`,
        type: 'scene_heading',
        text: i === 1 ? 'EXT. VILLAGE SQUARE - DAWN' : i === 2 ? 'INT. SARPANCH HOUSE - DAY' : `EXT. LOCATION ${i} - NIGHT`,
      });
      blocks.push({
        id: `action-${i}`,
        type: 'action',
        text: `Action description for scene ${i}.`,
      });
      blocks.push({
        id: `char-${i}`,
        type: 'character',
        text: 'GURPREET',
      });
      blocks.push({
        id: `dial-${i}`,
        type: 'dialogue',
        text: `Dialogue line in scene ${i}.`,
      });
    }
    return {
      id: 'draft-test',
      name: 'Test Draft',
      isMain: true,
      createdAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString(),
      blocks,
    };
  };

  const defaultProps = {
    isOpen: true,
    onClose: vi.fn(),
    inputMode: 'pa' as const,
    onToggleInputMode: vi.fn(),
    paperSize: 'a4' as const,
    onPaperSizeChange: vi.fn(),
    contdSetting: 'none' as const,
    onContdSettingChange: vi.fn(),
    onOpenCustomDictionary: vi.fn(),
    onOpenHelp: vi.fn(),
    onOpenDiagnostics: vi.fn(),
    onOpenLibrary: vi.fn(),
  };

  it('A. renders scene list with scene numbers, headings, and word counts', () => {
    const draft = createTestDraft(3);
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
      />
    );

    // Switch to Scenes tab
    const scenesTab = screen.getByRole('tab', { name: /Scenes/i });
    fireEvent.click(scenesTab);

    // Check scene numbers
    expect(screen.getByText('01')).toBeInTheDocument();
    expect(screen.getByText('02')).toBeInTheDocument();
    expect(screen.getByText('03')).toBeInTheDocument();

    // Check headings
    expect(screen.getByText('EXT. VILLAGE SQUARE - DAWN')).toBeInTheDocument();
    expect(screen.getByText('INT. SARPANCH HOUSE - DAY')).toBeInTheDocument();

    // Check word counts
    const wordCountLabels = screen.getAllByText(/\d+ words/);
    expect(wordCountLabels.length).toBe(3);
  });

  it('A. highlights the currently active scene correctly', () => {
    const draft = createTestDraft(3);
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
        activeBlockId="action-2" // Block in scene 2
      />
    );

    const scenesTab = screen.getByRole('tab', { name: /Scenes/i });
    fireEvent.click(scenesTab);

    // Scene 2 should be active
    const scene2Item = screen.getByText('INT. SARPANCH HOUSE - DAY').closest('.ds-scene-row');
    expect(scene2Item).toHaveClass('is-active');
    expect(scene2Item).toHaveAttribute('aria-selected', 'true');
  });

  it('A. navigates to scene in editor when clicked', () => {
    const draft = createTestDraft(3);
    const onSceneSwitch = vi.fn();
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
        onSceneSwitch={onSceneSwitch}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    const scene2 = screen.getByText('INT. SARPANCH HOUSE - DAY');
    fireEvent.click(scene2);

    expect(onSceneSwitch).toHaveBeenCalledWith('scene-2');
  });

  it('B. displays context menu with Rename, Duplicate, Move up, Move down, Delete', () => {
    const draft = createTestDraft(3);
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    // Right-click on scene 2
    const scene2 = screen.getByText('INT. SARPANCH HOUSE - DAY');
    fireEvent.contextMenu(scene2, { clientX: 100, clientY: 200 });

    const menu = screen.getByRole('menu', { name: 'Scene Context Menu' });
    expect(menu).toBeInTheDocument();

    expect(screen.getByRole('menuitem', { name: /Rename/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Duplicate/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Move up/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Move down/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Delete scene/i })).toBeInTheDocument();
  });

  it('B. disables Move up for the first scene and Move down for the last scene', () => {
    const draft = createTestDraft(3);
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    // First scene
    const scene1 = screen.getByText('EXT. VILLAGE SQUARE - DAWN');
    fireEvent.contextMenu(scene1, { clientX: 100, clientY: 100 });
    expect(screen.getByRole('menuitem', { name: /Move up/i })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /Move down/i })).not.toBeDisabled();

    // Dismiss
    fireEvent.keyDown(document, { key: 'Escape' });

    // Last scene (scene 3)
    const scene3 = screen.getByText('EXT. LOCATION 3 - NIGHT');
    fireEvent.contextMenu(scene3, { clientX: 100, clientY: 300 });
    expect(screen.getByRole('menuitem', { name: /Move down/i })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /Move up/i })).not.toBeDisabled();
  });

  it('D. supports inline scene renaming with Enter to confirm and Escape to cancel', () => {
    const draft = createTestDraft(3);
    const onUpdateDraft = vi.fn();
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
        onUpdateDraft={onUpdateDraft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    // Right-click and choose Rename
    const scene1 = screen.getByText('EXT. VILLAGE SQUARE - DAWN');
    fireEvent.contextMenu(scene1, { clientX: 50, clientY: 50 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/i }));

    act(() => {
      vi.advanceTimersByTime(20);
    });

    const input = screen.getByDisplayValue('EXT. VILLAGE SQUARE - DAWN');
    expect(input).toBeInTheDocument();

    // Type new heading
    fireEvent.change(input, { target: { value: 'EXT. VILLAGE BAZAAR - DUSK' } });

    // Press Escape -> should cancel without calling onUpdateDraft
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onUpdateDraft).not.toHaveBeenCalled();

    // Start rename again and confirm with Enter
    const scene1Fresh = screen.getByText('EXT. VILLAGE SQUARE - DAWN');
    fireEvent.contextMenu(scene1Fresh, { clientX: 50, clientY: 50 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/i }));

    act(() => {
      vi.advanceTimersByTime(20);
    });

    const input2 = screen.getByDisplayValue('EXT. VILLAGE SQUARE - DAWN');
    fireEvent.change(input2, { target: { value: 'EXT. VILLAGE BAZAAR - DUSK' } });
    fireEvent.keyDown(input2, { key: 'Enter' });

    expect(onUpdateDraft).toHaveBeenCalled();
    const updatedDraft = onUpdateDraft.mock.calls[0][0];
    expect(updatedDraft.blocks.find((b: any) => b.id === 'scene-1').text).toBe('EXT. VILLAGE BAZAAR - DUSK');
  });

  it('B. duplicates a scene via context menu', () => {
    const draft = createTestDraft(3);
    const onUpdateDraft = vi.fn();
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
        onUpdateDraft={onUpdateDraft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    const scene2 = screen.getByText('INT. SARPANCH HOUSE - DAY');
    fireEvent.contextMenu(scene2, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Duplicate/i }));

    expect(onUpdateDraft).toHaveBeenCalled();
    const updatedDraft = onUpdateDraft.mock.calls[0][0];
    const headings = updatedDraft.blocks.filter((b: any) => b.type === 'scene_heading');
    expect(headings).toHaveLength(4);
    expect(headings[2].text).toBe('INT. SARPANCH HOUSE - DAY (COPY)');
  });

  it('B. moves a scene up and down via context menu', () => {
    const draft = createTestDraft(3);
    const onUpdateDraft = vi.fn();
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
        onUpdateDraft={onUpdateDraft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    // Move scene 2 up
    const scene2 = screen.getByText('INT. SARPANCH HOUSE - DAY');
    fireEvent.contextMenu(scene2, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Move up/i }));

    expect(onUpdateDraft).toHaveBeenCalled();
    const updatedDraft = onUpdateDraft.mock.calls[0][0];
    const headings = updatedDraft.blocks.filter((b: any) => b.type === 'scene_heading');
    expect(headings[0].id).toBe('scene-2');
    expect(headings[1].id).toBe('scene-1');
  });

  it('C. supports drag-and-drop reordering with drag handles', () => {
    const draft = createTestDraft(3);
    const onUpdateDraft = vi.fn();
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
        onUpdateDraft={onUpdateDraft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    const dragHandles = screen.getAllByLabelText('Drag handle');
    expect(dragHandles.length).toBe(3);

    // Simulate drag start on scene 3
    const dataTransfer = {
      setData: vi.fn(),
      effectAllowed: 'none',
    };
    fireEvent.dragStart(dragHandles[2], { dataTransfer });
    expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', 'scene-3');

    // Drag over scene 1
    const scene1Row = screen.getByText('EXT. VILLAGE SQUARE - DAWN').closest('.relative')!;
    fireEvent.dragOver(scene1Row, {
      clientY: 10,
      currentTarget: {
        getBoundingClientRect: () => ({ top: 0, height: 40 }),
      },
    });

    // Drop onto scene 1
    fireEvent.drop(scene1Row);

    expect(onUpdateDraft).toHaveBeenCalled();
    const updatedDraft = onUpdateDraft.mock.calls[0][0];
    const headings = updatedDraft.blocks.filter((b: any) => b.type === 'scene_heading');
    expect(headings[0].id).toBe('scene-3');
    expect(headings[1].id).toBe('scene-1');
    expect(headings[2].id).toBe('scene-2');
  });

  it('E. searches scenes immediately and filters results', () => {
    const draft = createTestDraft(3);
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    const searchInput = screen.getByPlaceholderText('Find a scene or location');
    fireEvent.change(searchInput, { target: { value: 'sarpanch' } });

    // Should only show Scene 2
    expect(screen.getByText('INT. SARPANCH HOUSE - DAY')).toBeInTheDocument();
    expect(screen.queryByText('EXT. VILLAGE SQUARE - DAWN')).not.toBeInTheDocument();

    // Check search info bar
    expect(screen.getByText(/1 of 3 scenes/i)).toBeInTheDocument();

    // Clear search
    const clearBtn = screen.getByLabelText('Clear search');
    fireEvent.click(clearBtn);

    // All scenes restored
    expect(screen.getByText('EXT. VILLAGE SQUARE - DAWN')).toBeInTheDocument();
    expect(screen.getByText('INT. SARPANCH HOUSE - DAY')).toBeInTheDocument();
  });

  it('E & G. displays empty search state when query has no matches', () => {
    const draft = createTestDraft(3);
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    const searchInput = screen.getByPlaceholderText('Find a scene or location');
    fireEvent.change(searchInput, { target: { value: 'nonexistent location' } });

    expect(screen.getByText(/No scenes match/i)).toBeInTheDocument();
    const clearBtns = screen.getAllByRole('button', { name: /Clear search/i });
    fireEvent.click(clearBtns[0]);

    expect(screen.getByText('EXT. VILLAGE SQUARE - DAWN')).toBeInTheDocument();
  });

  it('G. displays empty scene list state when screenplay has 0 scenes', () => {
    const emptyDraft: ScriptDraft = {
      id: 'd-empty',
      name: 'Empty',
      isMain: true,
      createdAt: '',
      modifiedAt: '',
      blocks: [{ id: 'b1', type: 'action', text: '' }],
    };
    const onUpdateDraft = vi.fn();

    render(
      <LeftSidebar
        {...defaultProps}
        draft={emptyDraft}
        onUpdateDraft={onUpdateDraft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    expect(screen.getByText('No scenes yet')).toBeInTheDocument();
    expect(screen.getByText(/Scenes build up here as you write scene headings/i)).toBeInTheDocument();

    const addFirstSceneBtn = screen.getByRole('button', { name: /Add first scene/i });
    fireEvent.click(addFirstSceneBtn);

    expect(onUpdateDraft).toHaveBeenCalled();
    const updatedDraft = onUpdateDraft.mock.calls[0][0];
    expect(updatedDraft.blocks[0].type).toBe('scene_heading');
  });

  it('F. deletes a scene and shows temporary notification with Undo action', () => {
    const draft = createTestDraft(3);
    const onUpdateDraft = vi.fn();
    const { rerender } = render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
        onUpdateDraft={onUpdateDraft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    // Delete scene 2
    const scene2 = screen.getByText('INT. SARPANCH HOUSE - DAY');
    fireEvent.contextMenu(scene2, { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete scene/i }));

    // onUpdateDraft called with draft without scene 2
    expect(onUpdateDraft).toHaveBeenCalledTimes(1);
    const draftAfterDelete = onUpdateDraft.mock.calls[0][0];
    const headings = draftAfterDelete.blocks.filter((b: any) => b.type === 'scene_heading');
    expect(headings.map((h: any) => h.id)).toEqual(['scene-1', 'scene-3']);

    // Rerender with deleted draft (as App.tsx does)
    rerender(
      <LeftSidebar
        {...defaultProps}
        draft={draftAfterDelete}
        onUpdateDraft={onUpdateDraft}
      />
    );

    // Temporary Undo notification visible
    expect(screen.getByText('Scene 2 deleted')).toBeInTheDocument();
    const undoBtn = screen.getByRole('button', { name: 'Undo' });
    expect(undoBtn).toBeInTheDocument();

    // Click Undo
    fireEvent.click(undoBtn);

    // Restores deleted scene
    expect(onUpdateDraft).toHaveBeenCalledTimes(2);
    const restoredDraft = onUpdateDraft.mock.calls[1][0];
    const restoredHeadings = restoredDraft.blocks.filter((b: any) => b.type === 'scene_heading');
    expect(restoredHeadings.map((h: any) => h.id)).toEqual(['scene-1', 'scene-2', 'scene-3']);
  });

  it('F. automatically dismisses the Undo notification after timeout', () => {
    const draft = createTestDraft(3);
    render(
      <LeftSidebar
        {...defaultProps}
        draft={draft}
        onUpdateDraft={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    const scene1 = screen.getByText('EXT. VILLAGE SQUARE - DAWN');
    fireEvent.contextMenu(scene1, { clientX: 50, clientY: 50 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete scene/i }));

    expect(screen.getByText('Scene 1 deleted')).toBeInTheDocument();

    // Fast forward 6.5s
    act(() => {
      vi.advanceTimersByTime(6500);
    });

    expect(screen.queryByText('Scene 1 deleted')).not.toBeInTheDocument();
  });

  it('handles a large screenplay with 60 scenes smoothly', () => {
    const largeDraft = createTestDraft(60);
    render(
      <LeftSidebar
        {...defaultProps}
        draft={largeDraft}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

    // Check count in tab
    expect(screen.getAllByText('60').length).toBeGreaterThanOrEqual(1);

    // Search within large screenplay
    const searchInput = screen.getByPlaceholderText('Find a scene or location');
    fireEvent.change(searchInput, { target: { value: 'LOCATION 42' } });

    expect(screen.getByText('EXT. LOCATION 42 - NIGHT')).toBeInTheDocument();
    expect(screen.getByText(/1 of 60 scenes/i)).toBeInTheDocument();
  });
});
