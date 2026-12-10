// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ExportModal, ExportSceneItem } from '../src/renderer/components/ExportModal';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { ScriptProject } from '../src/types/screenplay';

function makeProjectWithScenes(): ScriptProject {
  const project = createDefaultProject();
  project.title = 'Baba Balak Nath';
  project.drafts[0].blocks = [
    { id: 'b1', type: 'scene_heading', text: 'INT. DHARAMSHALA - NIGHT' },
    { id: 'b2', type: 'action', text: 'Rain falls outside.' },
    { id: 'b3', type: 'scene_heading', text: 'EXT. TEMPLE STEPS - DAY' },
    { id: 'b4', type: 'action', text: 'Villagers gather.' },
    { id: 'b5', type: 'scene_heading', text: 'INT. DHABA - MORNING' },
    { id: 'b6', type: 'action', text: 'Tea is served.' },
    { id: 'b7', type: 'scene_heading', text: 'EXT. VILLAGE LANE - NOON' },
    { id: 'b8', type: 'action', text: 'Kids run past.' },
  ];
  return project;
}

const sampleScenes: ExportSceneItem[] = [
  { id: 'b1', number: '1', heading: 'INT. DHARAMSHALA - NIGHT', fromPage: 1, toPage: 2, length: 1.5 },
  { id: 'b3', number: '2', heading: 'EXT. TEMPLE STEPS - DAY', fromPage: 2, toPage: 3, length: 1 },
  { id: 'b5', number: '3', heading: 'INT. DHABA - MORNING', fromPage: 4, toPage: 4, length: 1 },
  { id: 'b7', number: '4', heading: 'EXT. VILLAGE LANE - NOON', fromPage: 5, toPage: 6, length: 1.5 },
];

describe('ExportModal v2 — Stage 1 UI & Interactions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      font: '',
      measureText: vi.fn().mockImplementation(function (this: { font: string }, text: string) {
        if (this.font.includes('__AkharNonExistentFallbackFont__')) {
          return { width: text.length * 4 };
        }
        return { width: text.length * 8 };
      }),
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        ready: Promise.resolve(),
        load: vi.fn().mockResolvedValue([]),
        check: vi.fn().mockReturnValue(true),
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('handles Start/End page input sanitization, leading zeros, max 4 chars, and arrow stepping', () => {
    const project = makeProjectWithScenes();
    render(
      <ExportModal
        isOpen={true}
        onClose={vi.fn()}
        project={project}
        currentPaperSize="a4"
        totalPages={20}
        scenes={sampleScenes}
        onExportPdf={vi.fn()}
        onExportText={vi.fn()}
        onExportFountain={vi.fn()}
        onExportNativeProject={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: /Export area/i }));
    fireEvent.click(screen.getByRole('option', { name: /Selected pages/i }));

    const startInput = screen.getByLabelText('Start page') as HTMLInputElement;
    const endInput = screen.getByLabelText('End page') as HTMLInputElement;

    expect(startInput.value).toBe('1');
    expect(endInput.value).toBe('20');

    // Digits only + strip leading zeros + max 4 chars
    fireEvent.change(startInput, { target: { value: '005abc' } });
    expect(startInput.value).toBe('5');

    fireEvent.change(endInput, { target: { value: '123456' } });
    expect(endInput.value).toBe('1234');

    // Arrow stepping clamped to 1..20
    fireEvent.change(startInput, { target: { value: '1' } });
    fireEvent.keyDown(startInput, { key: 'ArrowDown' });
    expect(startInput.value).toBe('1');
    fireEvent.keyDown(startInput, { key: 'ArrowUp' });
    expect(startInput.value).toBe('2');

    fireEvent.change(endInput, { target: { value: '20' } });
    fireEvent.keyDown(endInput, { key: 'ArrowUp' });
    expect(endInput.value).toBe('20');
    fireEvent.keyDown(endInput, { key: 'ArrowDown' });
    expect(endInput.value).toBe('19');
  });

  it('validates Start/End pages with exact messages and focuses offending field on Export', () => {
    const onExportPdf = vi.fn();
    const project = makeProjectWithScenes();
    render(
      <ExportModal
        isOpen={true}
        onClose={vi.fn()}
        project={project}
        currentPaperSize="a4"
        totalPages={12}
        scenes={sampleScenes}
        onExportPdf={onExportPdf}
        onExportText={vi.fn()}
        onExportFountain={vi.fn()}
        onExportNativeProject={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: /Export area/i }));
    fireEvent.click(screen.getByRole('option', { name: /Selected pages/i }));

    const startInput = screen.getByLabelText('Start page') as HTMLInputElement;
    const endInput = screen.getByLabelText('End page') as HTMLInputElement;
    const exportBtn = screen.getByRole('button', { name: /Export PDF/i });

    // Empty end page
    fireEvent.change(endInput, { target: { value: '' } });
    fireEvent.click(exportBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a start page and an end page.');
    expect(document.activeElement).toBe(endInput);
    expect(onExportPdf).not.toHaveBeenCalled();

    // Out of bounds
    fireEvent.change(endInput, { target: { value: '15' } });
    fireEvent.click(exportBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('This script has 12 pages.');
    expect(document.activeElement).toBe(endInput);

    // Start > End
    fireEvent.change(startInput, { target: { value: '8' } });
    fireEvent.change(endInput, { target: { value: '4' } });
    fireEvent.click(exportBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('Start page can’t be after end page.');
    expect(document.activeElement).toBe(startInput);
    expect(onExportPdf).not.toHaveBeenCalled();
  });

  it('blocks Highlighted text when nothing is highlighted and wires Back to script', () => {
    const onExportPdf = vi.fn();
    const onClose = vi.fn();
    const onBackToScript = vi.fn();
    const project = makeProjectWithScenes();

    render(
      <ExportModal
        isOpen={true}
        onClose={onClose}
        onBackToScript={onBackToScript}
        project={project}
        currentPaperSize="a4"
        totalPages={10}
        highlightedBlocks={null}
        scenes={sampleScenes}
        onExportPdf={onExportPdf}
        onExportText={vi.fn()}
        onExportFountain={vi.fn()}
        onExportNativeProject={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: /Export area/i }));
    fireEvent.click(screen.getByRole('option', { name: /Highlighted text/i }));

    expect(screen.getByText('Nothing is highlighted yet')).toBeInTheDocument();
    expect(screen.getByText('No highlighted text')).toBeInTheDocument();

    const exportBtn = screen.getByRole('button', { name: /Export PDF/i });
    expect(exportBtn).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(exportBtn);
    expect(onExportPdf).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Back to script/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onBackToScript).toHaveBeenCalledTimes(1);
  });

  it('renders inline password row, toggles visibility, and validates empty password', () => {
    const onExportPdf = vi.fn();
    const project = makeProjectWithScenes();

    render(
      <ExportModal
        isOpen={true}
        onClose={vi.fn()}
        project={project}
        currentPaperSize="a4"
        totalPages={5}
        scenes={sampleScenes}
        onExportPdf={onExportPdf}
        onExportText={vi.fn()}
        onExportFountain={vi.fn()}
        onExportNativeProject={vi.fn()}
      />
    );

    const lockCheck = screen.getByLabelText(/Password-protect this PDF/i);
    fireEvent.click(lockCheck);

    const pwInput = screen.getByLabelText('PDF password') as HTMLInputElement;
    expect(pwInput).toHaveAttribute('type', 'password');

    const toggleBtn = screen.getByRole('button', { name: /Show password/i });
    fireEvent.click(toggleBtn);
    expect(pwInput).toHaveAttribute('type', 'text');

    fireEvent.click(screen.getByRole('button', { name: /Export PDF/i }));
    expect(screen.getByText('Enter a password, or turn this off.')).toBeInTheDocument();
    expect(onExportPdf).not.toHaveBeenCalled();
  });

  it('supports Selected Scenes picker filtering, visible-only Select all/Clear, Shift-range, keyboard nav, Cancel/Done, and Escape', () => {
    vi.useFakeTimers();
    const project = makeProjectWithScenes();
    const onClose = vi.fn();

    render(
      <ExportModal
        isOpen={true}
        onClose={onClose}
        project={project}
        currentPaperSize="a4"
        totalPages={6}
        scenes={sampleScenes}
        onExportPdf={vi.fn()}
        onExportText={vi.fn()}
        onExportFountain={vi.fn()}
        onExportNativeProject={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: /Export area/i }));
    fireEvent.click(screen.getByRole('option', { name: /Selected scenes/i }));

    // Auto-opens picker on first selection
    act(() => {
      vi.advanceTimersByTime(100);
    });

    const pickerDialog = screen.getByRole('dialog', { name: /Select scenes/i });
    expect(pickerDialog).toBeInTheDocument();

    // Filter by heading
    const searchInput = within(pickerDialog).getByLabelText('Filter scenes');
    fireEvent.change(searchInput, { target: { value: 'TEMPLE' } });

    let options = within(pickerDialog).getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('EXT. TEMPLE STEPS - DAY');

    // Select all visible (only TEMPLE)
    fireEvent.click(within(pickerDialog).getByRole('button', { name: 'Select all' }));
    expect(within(pickerDialog).getByText((_, node) => node?.textContent === '1 of 4 selected')).toBeInTheDocument();

    // Clear filter and verify only 1 is selected
    fireEvent.change(searchInput, { target: { value: '' } });
    options = within(pickerDialog).getAllByRole('option');
    expect(options).toHaveLength(4);
    expect(options[1]).toHaveAttribute('aria-selected', 'true');

    // Clear visible
    fireEvent.click(within(pickerDialog).getByRole('button', { name: 'Clear' }));
    expect(within(pickerDialog).getByText((_, node) => node?.textContent === '0 of 4 selected')).toBeInTheDocument();

    // Individual click + Shift-click range (row 0 to row 2)
    fireEvent.click(options[0]);
    fireEvent.click(options[2], { shiftKey: true });
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(options[2]).toHaveAttribute('aria-selected', 'true');
    expect(options[3]).toHaveAttribute('aria-selected', 'false');

    // Cancel discards draft
    fireEvent.click(within(pickerDialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: /Select scenes/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /No scenes chosen/i })).toBeInTheDocument();

    // Reopen via Choose… button and test keyboard + Done
    const chooseBtn = screen.getByRole('button', { name: /No scenes chosen/i });
    fireEvent.click(chooseBtn);
    act(() => {
      vi.advanceTimersByTime(50);
    });

    const picker2 = screen.getByRole('dialog', { name: /Select scenes/i });
    const listbox = within(picker2).getByRole('listbox', { name: 'Scenes' });
    const rows2 = within(picker2).getAllByRole('option');
    rows2[0].focus();
    fireEvent.keyDown(listbox, { key: ' ' });
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(within(picker2).getByText((_, node) => node?.textContent === '2 of 4 selected')).toBeInTheDocument();

    // Done commits selection
    fireEvent.click(within(picker2).getByRole('button', { name: 'Done' }));
    expect(screen.getByText('2 of 4 scenes')).toBeInTheDocument();

    // Open picker again and press Escape -> closes ONLY picker, Export stays open
    fireEvent.click(screen.getByRole('button', { name: /2 of 4 scenes/i }));
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(screen.getByRole('dialog', { name: /Select scenes/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /Select scenes/i })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Export' })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    vi.useRealTimers();
  });

  it('keeps Original page numbers hidden by default, preserves Character Highlights, and keeps full-project export handlers unchanged', () => {
    const onExportPdf = vi.fn();
    const onExportText = vi.fn();
    const onExportFountain = vi.fn();
    const onExportNativeProject = vi.fn();

    const project = makeProjectWithScenes();
    project.settings.highlightCharacters = {
      enabled: true,
      color: 'rgba(167, 139, 250, 0.35)',
      selectedCharacters: ['JASSI'],
    };

    render(
      <ExportModal
        isOpen={true}
        onClose={vi.fn()}
        project={project}
        currentPaperSize="a4"
        totalPages={6}
        scenes={sampleScenes}
        onExportPdf={onExportPdf}
        onExportText={onExportText}
        onExportFountain={onExportFountain}
        onExportNativeProject={onExportNativeProject}
      />
    );

    // Original page reference is permanently hidden behind false flag
    expect(screen.queryByLabelText(/Show original page numbers/i)).not.toBeInTheDocument();

    // Preserve character highlights is present and checked
    const preserveHl = screen.getByLabelText(/Preserve character highlights/i);
    expect(preserveHl).toBeChecked();

    // Other formats remain unscoped and invoke existing handlers
    fireEvent.click(screen.getByRole('button', { name: /Plain text/i }));
    expect(onExportText).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Fountain/i }));
    expect(onExportFountain).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Native project/i }));
    expect(onExportNativeProject).toHaveBeenCalledTimes(1);

    // Export PDF passes preserveCharacterHighlights and does not pass sceneIds
    fireEvent.click(screen.getByRole('button', { name: /Export PDF/i }));
    expect(onExportPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        exportArea: 'entire_script',
        preserveCharacterHighlights: true,
      })
    );
    expect((onExportPdf.mock.calls[0][0] as Record<string, unknown>).selectedSceneIds).toBeUndefined();
  });

  it('passes selectedSceneIds in original script order to onExportPdf when Selected scenes is active and blocks empty selection', () => {
    vi.useFakeTimers();
    const onExportPdf = vi.fn();
    const project = makeProjectWithScenes();

    render(
      <ExportModal
        isOpen={true}
        onClose={vi.fn()}
        project={project}
        currentPaperSize="a4"
        totalPages={6}
        scenes={sampleScenes}
        onExportPdf={onExportPdf}
        onExportText={vi.fn()}
        onExportFountain={vi.fn()}
        onExportNativeProject={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: /Export area/i }));
    fireEvent.click(screen.getByRole('option', { name: /Selected scenes/i }));
    act(() => {
      vi.advanceTimersByTime(100);
    });

    const picker = screen.getByRole('dialog', { name: /Select scenes/i });
    const rows = within(picker).getAllByRole('option');
    // Select scene 4 then scene 2 (out of order)
    fireEvent.click(rows[3]);
    fireEvent.click(rows[1]);
    fireEvent.click(within(picker).getByRole('button', { name: 'Done' }));

    fireEvent.click(screen.getByRole('button', { name: /Export PDF/i }));
    expect(onExportPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        exportArea: 'selected_scenes',
        includeTitlePage: false,
        selectedSceneIds: ['b3', 'b7'],
      })
    );

    vi.useRealTimers();
  });

  it('scopes Plain text, Fountain, and Native project to selectedSceneIds while keeping Database backup unscoped', () => {
    vi.useFakeTimers();
    const onExportText = vi.fn();
    const onExportFountain = vi.fn();
    const onExportNativeProject = vi.fn();
    const onExportDatabaseBackup = vi.fn();
    const project = makeProjectWithScenes();

    render(
      <ExportModal
        isOpen={true}
        onClose={vi.fn()}
        project={project}
        currentPaperSize="a4"
        totalPages={6}
        scenes={sampleScenes}
        onExportPdf={vi.fn()}
        onExportText={onExportText}
        onExportFountain={onExportFountain}
        onExportNativeProject={onExportNativeProject}
        onExportDatabaseBackup={onExportDatabaseBackup}
      />
    );

    // Entire script: backup sub-line is default, handlers receive no arguments
    expect(screen.getByText('.akharbackup archive')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Plain text/i }));
    expect(onExportText).toHaveBeenLastCalledWith();

    // Switch to Selected scenes (0 chosen): clicking Plain text opens picker instead of exporting
    fireEvent.click(screen.getByRole('combobox', { name: /Export area/i }));
    fireEvent.click(screen.getByRole('option', { name: /Selected scenes/i }));
    act(() => {
      vi.advanceTimersByTime(100);
    });
    const picker = screen.getByRole('dialog', { name: /Select scenes/i });
    fireEvent.click(within(picker).getByRole('button', { name: 'Cancel' }));

    expect(screen.getByText('Always the full database')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Plain text/i }));
    expect(onExportText).toHaveBeenCalledTimes(1); // Not called again with 0 scenes
    const pickerReopened = screen.getByRole('dialog', { name: /Select scenes/i });
    const rows = within(pickerReopened).getAllByRole('option');
    fireEvent.click(rows[3]);
    fireEvent.click(rows[1]);
    fireEvent.click(within(pickerReopened).getByRole('button', { name: 'Done' }));

    // Sub-lines reflect 2 scenes
    expect(screen.getByText('2 scenes · .txt')).toBeInTheDocument();
    expect(screen.getByText('2 scenes · .fountain')).toBeInTheDocument();
    expect(screen.getByText('2 scenes · .scriptproject')).toBeInTheDocument();
    expect(screen.getByText('Always the full database')).toBeInTheDocument();

    // Clicking Plain text, Fountain, Native project passes selectedSceneIds in original order
    fireEvent.click(screen.getByRole('button', { name: /Plain text/i }));
    expect(onExportText).toHaveBeenLastCalledWith({ selectedSceneIds: ['b3', 'b7'] });

    fireEvent.click(screen.getByRole('button', { name: /Fountain/i }));
    expect(onExportFountain).toHaveBeenLastCalledWith({ selectedSceneIds: ['b3', 'b7'] });

    fireEvent.click(screen.getByRole('button', { name: /Native project/i }));
    expect(onExportNativeProject).toHaveBeenLastCalledWith({ selectedSceneIds: ['b3', 'b7'] });

    // Database backup remains unscoped (zero arguments)
    fireEvent.click(screen.getByRole('button', { name: /Full database backup/i }));
    expect(onExportDatabaseBackup).toHaveBeenCalledWith();

    vi.useRealTimers();
  });

  it('clears committed and temporary scene selection when active draft or project identity changes, even with shared block IDs', () => {
    vi.useFakeTimers();
    const onExportPdf = vi.fn();

    const baseProject = makeProjectWithScenes();
    baseProject.id = 'proj-a';
    baseProject.drafts = [
      {
        id: 'draft-a',
        name: 'Draft A',
        isMain: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        modifiedAt: '2026-01-01T00:00:00.000Z',
        blocks: [
          { id: 'shared-scene-1', type: 'scene_heading', text: '1 INT. DRAFT A ROOM - DAY' },
          { id: 'a-act', type: 'action', text: 'Draft A action.' },
          { id: 'a-scene-2', type: 'scene_heading', text: '2 EXT. DRAFT A ROAD - NIGHT' },
        ],
      },
      {
        id: 'draft-b',
        name: 'Draft B',
        isMain: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        modifiedAt: '2026-01-02T00:00:00.000Z',
        blocks: [
          { id: 'shared-scene-1', type: 'scene_heading', text: '1 INT. DRAFT B STUDIO - DAY' },
          { id: 'b-act', type: 'action', text: 'Draft B action.' },
        ],
      },
    ];
    baseProject.activeDraftId = 'draft-a';

    const { rerender } = render(
      <ExportModal
        isOpen={true}
        onClose={vi.fn()}
        project={baseProject}
        currentPaperSize="a4"
        totalPages={4}
        onExportPdf={onExportPdf}
        onExportText={vi.fn()}
        onExportFountain={vi.fn()}
        onExportNativeProject={vi.fn()}
      />
    );

    // 1. Select 'shared-scene-1' in Draft A and commit with Done
    fireEvent.click(screen.getByRole('combobox', { name: /Export area/i }));
    fireEvent.click(screen.getByRole('option', { name: /Selected scenes/i }));
    act(() => {
      vi.advanceTimersByTime(100);
    });
    const pickerA = screen.getByRole('dialog', { name: /Select scenes/i });
    const rowsA = within(pickerA).getAllByRole('option');
    fireEvent.click(rowsA[0]); // shared-scene-1
    fireEvent.click(within(pickerA).getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: /1 of 2 scenes/i })).toBeInTheDocument();

    // 2. Reopen picker in Draft A, toggle second scene as temporary selection (do NOT click Done)
    fireEvent.click(screen.getByRole('button', { name: /1 of 2 scenes/i }));
    act(() => {
      vi.advanceTimersByTime(50);
    });
    const pickerATemp = screen.getByRole('dialog', { name: /Select scenes/i });
    fireEvent.click(within(pickerATemp).getAllByRole('option')[1]);

    // 3. Switch activeDraftId to 'draft-b' while modal (and picker) are open; Draft B shares 'shared-scene-1'
    const projectDraftB: ScriptProject = {
      ...baseProject,
      activeDraftId: 'draft-b',
    };
    rerender(
      <ExportModal
        isOpen={true}
        onClose={vi.fn()}
        project={projectDraftB}
        currentPaperSize="a4"
        totalPages={4}
        onExportPdf={onExportPdf}
        onExportText={vi.fn()}
        onExportFountain={vi.fn()}
        onExportNativeProject={vi.fn()}
      />
    );

    // Stale picker is closed and committed selection is cleared (not carried over to Draft B's shared-scene-1)
    expect(screen.queryByRole('dialog', { name: /Select scenes/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /No scenes chosen/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export PDF/i })).toHaveAttribute('aria-disabled', 'true');

    // Reopening picker shows Draft B's scene list with 0 selected (no stale temporary selection)
    fireEvent.click(screen.getByRole('button', { name: /No scenes chosen/i }));
    act(() => {
      vi.advanceTimersByTime(50);
    });
    const pickerB = screen.getByRole('dialog', { name: /Select scenes/i });
    const rowsB = within(pickerB).getAllByRole('option');
    expect(rowsB).toHaveLength(1);
    expect(rowsB[0]).toHaveTextContent('1 INT. DRAFT B STUDIO - DAY');
    expect(rowsB[0]).toHaveAttribute('aria-selected', 'false');
    expect(within(pickerB).getByText((_, node) => node?.textContent === '0 of 1 selected')).toBeInTheDocument();

    // Select in Draft B and click Done, then switch project.id -> selection clears again
    fireEvent.click(rowsB[0]);
    fireEvent.click(within(pickerB).getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: /1 of 1 scenes/i })).toBeInTheDocument();

    const otherProject: ScriptProject = {
      ...projectDraftB,
      id: 'proj-b',
    };
    rerender(
      <ExportModal
        isOpen={true}
        onClose={vi.fn()}
        project={otherProject}
        currentPaperSize="a4"
        totalPages={4}
        onExportPdf={onExportPdf}
        onExportText={vi.fn()}
        onExportFountain={vi.fn()}
        onExportNativeProject={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: /No scenes chosen/i })).toBeInTheDocument();

    vi.useRealTimers();
  });
});
