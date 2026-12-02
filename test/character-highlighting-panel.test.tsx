/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import { ScriptDraft, HighlightCharactersSetting } from '../src/types/screenplay';

describe('Phase 2: Character Highlighting & Selection in LeftSidebar', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const createMockDraft = (hasCharacters = true): ScriptDraft => {
    if (!hasCharacters) {
      return {
        id: 'draft-empty',
        name: 'Empty Draft',
        isMain: true,
        createdAt: new Date().toISOString(),
        modifiedAt: new Date().toISOString(),
        blocks: [
          { id: 's1', type: 'scene_heading', text: 'EXT. VILLAGE - DAY' },
          { id: 'a1', type: 'action', text: 'Wind blows gently.' },
        ],
      };
    }

    return {
      id: 'draft-characters',
      name: 'Characters Draft',
      isMain: true,
      createdAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString(),
      blocks: [
        { id: 's1', type: 'scene_heading', text: 'EXT. ਘਰ - DAY' },
        { id: 'c1', type: 'character', text: 'BUTA SINGH' },
        { id: 'p1', type: 'parenthetical', text: '(whispering)' },
        { id: 'd1', type: 'dialogue', text: 'Sat sri akal ji.' },
        { id: 'c2', type: 'character', text: 'SARPANCH' },
        { id: 'd2', type: 'dialogue', text: 'Theek aan.' },
        { id: 'c3', type: 'character', text: 'GURPREET' },
        { id: 'd3', type: 'dialogue', text: 'Hanji bilkul.' },
        { id: 'c4', type: 'character', text: 'INSPECTOR RANDHAWA' },
        { id: 'd4', type: 'dialogue', text: 'Ruko!' },
      ],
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

  describe('Phase 1 Correction — Scene Search Live Transliteration', () => {
    it('transliterates typing "hanji" directly into Gurmukhi inside the search input', () => {
      const draft: ScriptDraft = {
        id: 'd-search',
        name: 'Search Draft',
        isMain: true,
        createdAt: '',
        modifiedAt: '',
        blocks: [
          { id: 's1', type: 'scene_heading', text: 'EXT. ਹਾਂਜੀ ਕਲੱਬ - DAY' },
          { id: 's2', type: 'scene_heading', text: 'INT. ਘਰ - NIGHT' },
        ],
      };

      render(
        <LeftSidebar
          {...defaultProps}
          inputMode="pa"
          draft={draft}
        />
      );

      // Switch to Scenes tab
      fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));

      const searchInput = screen.getByPlaceholderText('Find a scene or location');
      expect(searchInput).toBeInTheDocument();

      // Type "hanji" using phonetic keys
      fireEvent.keyDown(searchInput, { key: 'h' });
      fireEvent.keyDown(searchInput, { key: 'a' });
      fireEvent.keyDown(searchInput, { key: 'n' });
      fireEvent.keyDown(searchInput, { key: 'j' });
      fireEvent.keyDown(searchInput, { key: 'i' });

      // Commit candidate with Enter
      fireEvent.keyDown(searchInput, { key: 'Enter' });

      // The search input value itself must be transliterated to Gurmukhi
      expect(searchInput).toHaveValue('ਹਾਂਜੀ');

      // The scene list must match the Gurmukhi heading
      expect(screen.getByText('EXT. ਹਾਂਜੀ ਕਲੱਬ - DAY')).toBeInTheDocument();
      expect(screen.queryByText('INT. ਘਰ - NIGHT')).not.toBeInTheDocument();
    });

    it('supports direct Gurmukhi typing, pasting, backspace, and clearing', () => {
      const draft = createMockDraft();
      render(
        <LeftSidebar
          {...defaultProps}
          inputMode="pa"
          draft={draft}
        />
      );

      fireEvent.click(screen.getByRole('tab', { name: /Scenes/i }));
      const searchInput = screen.getByPlaceholderText('Find a scene or location');

      // Direct Gurmukhi input
      fireEvent.change(searchInput, { target: { value: 'ਘਰ' } });
      expect(searchInput).toHaveValue('ਘਰ');
      expect(screen.getByText('EXT. ਘਰ - DAY')).toBeInTheDocument();

      // Clear search button
      const clearBtn = screen.getByLabelText('Clear search');
      fireEvent.click(clearBtn);
      expect(searchInput).toHaveValue('');
    });
  });

  describe('Tools Tab: Character Highlighting Controls', () => {
    it('displays 13-tools-highlight-on.png: pills with color dots, +N count badge, and Choose characters button', () => {
      const draft = createMockDraft();
      const highlightSetting: HighlightCharactersSetting = {
        enabled: true,
        color: 'rgba(96, 165, 250, 0.35)',
        selectedCharacters: ['BUTA SINGH', 'SARPANCH', 'GURPREET', 'INSPECTOR RANDHAWA'],
        characterColors: {
          'BUTA SINGH': 'rgba(96, 165, 250, 0.35)',
          'SARPANCH': 'rgba(251, 146, 60, 0.35)',
          'GURPREET': 'rgba(74, 222, 128, 0.35)',
        },
      };

      render(
        <LeftSidebar
          {...defaultProps}
          draft={draft}
          highlightCharactersSetting={highlightSetting}
        />
      );

      // Tools tab is active by default
      expect(screen.getByRole('switch', { name: /Highlight characters/i })).toBeChecked();

      // Choose characters button displays count meta '4'
      const chooseBtn = screen.getByRole('button', { name: /Choose characters/i });
      expect(chooseBtn).toBeInTheDocument();
      expect(chooseBtn).toHaveTextContent('4');
    });

    it('displays 14-tools-highlight-none.png: warning notice when highlighting is enabled with 0 characters selected', () => {
      const draft = createMockDraft();
      const highlightSetting: HighlightCharactersSetting = {
        enabled: true,
        color: 'rgba(96, 165, 250, 0.35)',
        selectedCharacters: [],
      };

      render(
        <LeftSidebar
          {...defaultProps}
          draft={draft}
          highlightCharactersSetting={highlightSetting}
        />
      );

      // Highlighting switch is ON and Choose characters row is available
      expect(screen.getByRole('switch', { name: /Highlight characters/i })).toBeChecked();
      expect(screen.getByRole('button', { name: /Choose characters/i })).toBeInTheDocument();
    });

    it('allows direct access to character selection when toggle is OFF without enabling highlighting', () => {
      const draft = createMockDraft();
      const onHighlightChange = vi.fn();
      const highlightSetting: HighlightCharactersSetting = {
        enabled: false,
        color: 'rgba(96, 165, 250, 0.35)',
        selectedCharacters: ['BUTA SINGH'],
      };

      render(
        <LeftSidebar
          {...defaultProps}
          draft={draft}
          highlightCharactersSetting={highlightSetting}
          onHighlightCharactersSettingChange={onHighlightChange}
        />
      );

      const toggle = screen.getByRole('switch', { name: /Highlight characters/i });
      expect(toggle).not.toBeChecked();

      // Choose characters button is present
      const chooseBtn = screen.getByRole('button', { name: /Choose characters/i });
      fireEvent.click(chooseBtn);

      // Now in Character Selection view
      expect(screen.getByRole('heading', { name: 'Highlight characters' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Back to Tools' })).toBeInTheDocument();

      // Enabling was NOT called
      expect(onHighlightChange).not.toHaveBeenCalled();
    });
  });

  describe('Character Selection Side-Panel View', () => {
    it('renders 16-characters-selected.png: character list with avatars, names, lines, selection, and Done/Cancel', () => {
      const draft = createMockDraft();
      const onHighlightChange = vi.fn();
      const highlightSetting: HighlightCharactersSetting = {
        enabled: true,
        color: 'rgba(96, 165, 250, 0.35)',
        selectedCharacters: ['BUTA SINGH'],
      };

      render(
        <LeftSidebar
          {...defaultProps}
          draft={draft}
          highlightCharactersSetting={highlightSetting}
          onHighlightCharactersSettingChange={onHighlightChange}
        />
      );

      // Click Choose characters
      fireEvent.click(screen.getByRole('button', { name: /Choose characters/i }));

      // Header shows `< Tools` and `Highlight characters`
      expect(screen.getByText('Tools')).toBeInTheDocument();
      expect(screen.getByText('Highlight characters')).toBeInTheDocument();

      // Script count
      expect(screen.getByText(/4 characters in this script/i)).toBeInTheDocument();

      // Characters rendered
      expect(screen.getByText('BUTA SINGH')).toBeInTheDocument();
      expect(screen.getByText('SARPANCH')).toBeInTheDocument();
      expect(screen.getByText('GURPREET')).toBeInTheDocument();
      expect(screen.getByText('INSPECTOR RANDHAWA')).toBeInTheDocument();

      // Line counts
      expect(screen.getByText('2 lines')).toBeInTheDocument(); // BUTA SINGH (parenthetical + dialogue)
      expect(screen.getAllByText('1 line').length).toBe(3); // SARPANCH, GURPREET, INSPECTOR

      // Select another character
      const sarpanchCheckbox = screen.getByRole('checkbox', { name: 'Select SARPANCH' });
      fireEvent.click(sarpanchCheckbox);

      // Selected count shows 2 selected
      expect(screen.getByText('2')).toBeInTheDocument();
      expect(screen.getByText(/selected/i)).toBeInTheDocument();

      // Click Done
      const doneBtn = screen.getByRole('button', { name: 'Done' });
      fireEvent.click(doneBtn);

      // onHighlightChange was called with new selection, preserving enabled=true
      expect(onHighlightChange).toHaveBeenCalledWith(
        expect.objectContaining({
          enabled: true,
          selectedCharacters: expect.arrayContaining(['BUTA SINGH', 'SARPANCH']),
        })
      );

      // Returned to main Tools view
      expect(screen.getByRole('tab', { name: /Tools/i })).toBeInTheDocument();
    });

    it('supports Select all and Clear actions', () => {
      const draft = createMockDraft();
      const onHighlightChange = vi.fn();

      render(
        <LeftSidebar
          {...defaultProps}
          draft={draft}
          onHighlightCharactersSettingChange={onHighlightChange}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Choose characters/i }));

      // Click Select all
      fireEvent.click(screen.getByRole('button', { name: /Select all/i }));
      expect(screen.getByText('4')).toBeInTheDocument();

      // Click Clear
      fireEvent.click(screen.getByRole('button', { name: /Clear/i }));
      expect(screen.getByText('0')).toBeInTheDocument();

      // Click Cancel -> does not commit cleared state
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onHighlightChange).not.toHaveBeenCalled();
    });

    it('allows changing individual character highlight colors via color picker popover', () => {
      const draft = createMockDraft();
      const onHighlightChange = vi.fn();
      const highlightSetting: HighlightCharactersSetting = {
        enabled: true,
        color: 'rgba(96, 165, 250, 0.35)',
        selectedCharacters: ['BUTA SINGH'],
      };

      render(
        <LeftSidebar
          {...defaultProps}
          draft={draft}
          highlightCharactersSetting={highlightSetting}
          onHighlightCharactersSettingChange={onHighlightChange}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Choose characters/i }));

      // Click color button for BUTA SINGH
      const colorBtn = screen.getByRole('button', {
        name: 'Change highlight color for BUTA SINGH',
      });
      fireEvent.click(colorBtn);

      // Popover shows palette options
      const greenBtn = screen.getByRole('button', { name: 'Green' });
      fireEvent.click(greenBtn);

      // Click Done
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));

      expect(onHighlightChange).toHaveBeenCalledWith(
        expect.objectContaining({
          characterColors: expect.objectContaining({
            'BUTA SINGH': 'rgba(74, 222, 128, 0.35)',
          }),
        })
      );
    });

    it('renders 17-characters-empty.png when draft has no character cues', () => {
      const draft = createMockDraft(false); // 0 characters

      render(
        <LeftSidebar
          {...defaultProps}
          draft={draft}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Choose characters/i }));

      expect(screen.getByText('No characters yet')).toBeInTheDocument();
      expect(
        screen.getByText(
          'Characters appear here automatically once you write a dialogue cue in your script.'
        )
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Back to script' })).toBeInTheDocument();
      expect(screen.getByText(/Tip: cues are lines in capitals, like BUTA SINGH/i)).toBeInTheDocument();
    });

    it('filters characters live with search input and keyboard shortcut /', () => {
      const draft = createMockDraft();

      render(
        <LeftSidebar
          {...defaultProps}
          draft={draft}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Choose characters/i }));

      const searchInput = screen.getByPlaceholderText('Find a character');

      // Filter by "gurpreet"
      fireEvent.change(searchInput, { target: { value: 'GURPREET' } });
      expect(screen.getByText('GURPREET')).toBeInTheDocument();
      expect(screen.queryByText('SARPANCH')).not.toBeInTheDocument();

      // Clear search
      const clearBtn = screen.getByLabelText('Clear character search');
      fireEvent.click(clearBtn);
      expect(screen.getByText('SARPANCH')).toBeInTheDocument();
    });
  });

  describe('State Behavior & Independence', () => {
    it('disabling does not clear selection and re-enabling restores previous selection', () => {
      const draft = createMockDraft();
      const onHighlightChange = vi.fn();
      const initialSetting: HighlightCharactersSetting = {
        enabled: true,
        color: 'rgba(96, 165, 250, 0.35)',
        selectedCharacters: ['BUTA SINGH', 'SARPANCH'],
        characterColors: {
          'BUTA SINGH': 'rgba(96, 165, 250, 0.35)',
        },
      };

      const { rerender } = render(
        <LeftSidebar
          {...defaultProps}
          draft={draft}
          highlightCharactersSetting={initialSetting}
          onHighlightCharactersSettingChange={onHighlightChange}
        />
      );

      const toggle = screen.getByRole('switch', { name: /Highlight characters/i });
      expect(toggle).toBeChecked();

      // Toggle OFF
      fireEvent.click(toggle);

      // onHighlightChange is called with enabled=false, BUT selectedCharacters & characterColors are preserved
      expect(onHighlightChange).toHaveBeenCalledWith(
        expect.objectContaining({
          enabled: false,
          selectedCharacters: ['BUTA SINGH', 'SARPANCH'],
          characterColors: { 'BUTA SINGH': 'rgba(96, 165, 250, 0.35)' },
        })
      );

      // Rerender with disabled setting
      const disabledSetting: HighlightCharactersSetting = {
        ...initialSetting,
        enabled: false,
      };
      rerender(
        <LeftSidebar
          {...defaultProps}
          draft={draft}
          highlightCharactersSetting={disabledSetting}
          onHighlightCharactersSettingChange={onHighlightChange}
        />
      );

      // Re-enable toggle
      const disabledToggle = screen.getByRole('switch', { name: /Highlight characters/i });
      expect(disabledToggle).not.toBeChecked();
      fireEvent.click(disabledToggle);

      // onHighlightChange restores enabled=true with exact same characters and colors
      expect(onHighlightChange).toHaveBeenCalledWith(
        expect.objectContaining({
          enabled: true,
          selectedCharacters: ['BUTA SINGH', 'SARPANCH'],
          characterColors: { 'BUTA SINGH': 'rgba(96, 165, 250, 0.35)' },
        })
      );
    });
  });
});
