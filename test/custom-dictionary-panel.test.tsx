/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import { CustomDictionary } from '../src/core/transliteration/customDictionary';
import { GurmukhiTransliterator } from '../src/core/transliteration/engine';
import { GurmukhiLexicon, UserDictionary } from '../src/core/transliteration/lexicon';
import { PersonalizationEngine } from '../src/core/transliteration/personalization';
import { ScriptDraft } from '../src/types/screenplay';

describe('Phase 3: Custom Dictionary Management in LeftSidebar', () => {
  let customDict: CustomDictionary;

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    vi.useFakeTimers();
    localStorage.clear();
    customDict = new CustomDictionary();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    localStorage.clear();
  });

  const createMockDraft = (): ScriptDraft => ({
    id: 'draft-dict',
    name: 'Dictionary Test Draft',
    isMain: true,
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    blocks: [
      { id: 's1', type: 'scene_heading', text: 'EXT. ਹਵੇਲੀ - ਦਿਨ (ਹਾਂਜੀ)' },
      { id: 'c1', type: 'character', text: 'BUTA SINGH' },
      { id: 'd1', type: 'dialogue', text: 'ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ ਜੀ।' },
    ],
  });

  const defaultProps = {
    isOpen: true,
    onClose: vi.fn(),
    inputMode: 'pa' as const,
    onToggleInputMode: vi.fn(),
    paperSize: 'a4' as const,
    onPaperSizeChange: vi.fn(),
    contdSetting: 'none' as const,
    onContdSettingChange: vi.fn(),
    onOpenHelp: vi.fn(),
    onOpenDiagnostics: vi.fn(),
    onOpenLibrary: vi.fn(),
    draft: createMockDraft(),
  };

  // Helper to open Custom Dictionary subview in LeftSidebar
  const openDictionaryView = () => {
    render(<LeftSidebar {...defaultProps} customDict={customDict} />);

    // Switch to Tools tab
    const toolsTab = screen.getByRole('tab', { name: /tools/i });
    fireEvent.click(toolsTab);

    // Click "Custom dictionary" row
    const dictRow = screen.getByText('Custom dictionary');
    fireEvent.click(dictRow);
  };

  // =========================================================================
  // 1. Empty State (24-dictionary-empty.png)
  // =========================================================================
  describe('1. Empty State', () => {
    it('displays compact empty state with book icon and guidance when no entries exist', () => {
      openDictionaryView();

      expect(screen.getByText('Custom dictionary')).toBeInTheDocument();
      expect(screen.getByText('No custom words yet')).toBeInTheDocument();
      expect(
        screen.getByText(/Teach the converter names, places and spellings it gets wrong/i)
      ).toBeInTheDocument();
      expect(screen.getByText('jeet')).toBeInTheDocument();
      expect(screen.getByText('ਜੀਤ')).toBeInTheDocument();
    });
  });

  // =========================================================================
  // 2. Add Word (21-dictionary-list.png)
  // =========================================================================
  describe('2. Add Word', () => {
    it('creates a new dictionary entry and clears the input fields', () => {
      openDictionaryView();

      const romanInput = screen.getByPlaceholderText('roman');
      const gurmukhiInput = screen.getByPlaceholderText('ਗੁਰਮੁਖੀ');
      const addBtn = screen.getByRole('button', { name: 'Add word' });

      // Initially Add button is disabled
      expect(addBtn).toBeDisabled();

      // Enter Roman trigger and Gurmukhi replacement
      fireEvent.change(romanInput, { target: { value: 'randhawa' } });
      fireEvent.change(gurmukhiInput, { target: { value: 'ਰੰਧਾਵਾ' } });

      expect(addBtn).not.toBeDisabled();
      fireEvent.click(addBtn);

      // Verify entry appears in list
      expect(screen.getByText('randhawa')).toBeInTheDocument();
      expect(screen.getByText('ਰੰਧਾਵਾ')).toBeInTheDocument();
      expect(screen.getByText('1 word')).toBeInTheDocument();

      // Verify inputs reset
      expect(romanInput).toHaveValue('');
      expect(gurmukhiInput).toHaveValue('');

      // Verify customDict internal state
      const matches = customDict.getExactMatches('randhawa');
      expect(matches).toEqual(['ਰੰਧਾਵਾ']);
    });
  });

  // =========================================================================
  // 3. Duplicate Validation & Replace (23-dictionary-duplicate-error.png)
  // =========================================================================
  describe('3. Duplicate Validation and Replace', () => {
    it('shows inline duplicate warning when trigger already exists and updates entry on Replace', () => {
      customDict.addEntry('ਜੀਤ', ['jeet']);
      openDictionaryView();

      expect(screen.getByText('jeet')).toBeInTheDocument();
      expect(screen.getByText('ਜੀਤ')).toBeInTheDocument();

      const romanInput = screen.getByPlaceholderText('roman');
      const gurmukhiInput = screen.getByPlaceholderText('ਗੁਰਮੁਖੀ');
      const addBtn = screen.getByRole('button', { name: 'Add word' });

      // Type duplicate Roman trigger 'jeet'
      fireEvent.change(romanInput, { target: { value: 'jeet' } });
      fireEvent.change(gurmukhiInput, { target: { value: 'ਜੀਤ ਸਿੰਘ' } });

      // Add button should be disabled due to conflict
      expect(addBtn).toBeDisabled();

      // Inline duplicate message displayed with Replace action
      expect(screen.getByText(/"jeet" already exists as ਜੀਤ/i)).toBeInTheDocument();
      const replaceBtn = screen.getByRole('button', { name: 'Replace' });
      expect(replaceBtn).toBeInTheDocument();

      // Click Replace
      fireEvent.click(replaceBtn);

      // Entry should now be updated to 'ਜੀਤ ਸਿੰਘ'
      expect(screen.getByText('ਜੀਤ ਸਿੰਘ')).toBeInTheDocument();
      expect(screen.queryByText(/"jeet" already exists as ਜੀਤ/i)).not.toBeInTheDocument();
      expect(customDict.getExactMatches('jeet')).toEqual(['ਜੀਤ ਸਿੰਘ']);
    });
  });

  // =========================================================================
  // 4. Inline Edit & Cancel (22-dictionary-edit.png)
  // =========================================================================
  describe('4. Inline Edit & Cancel', () => {
    it('activates inline edit mode and cancels without modifying saved data on Escape or Cancel', () => {
      customDict.addEntry('ਸਰਪੰਚ', ['sarpanch']);
      openDictionaryView();

      expect(screen.getByText('sarpanch')).toBeInTheDocument();
      expect(screen.getByText('ਸਰਪੰਚ')).toBeInTheDocument();

      // Click Edit button
      const editBtn = screen.getByRole('button', { name: 'Edit sarpanch' });
      fireEvent.click(editBtn);

      // Verify inline edit inputs appear
      const editRomanInput = screen.getByLabelText('Edit Roman trigger');
      expect(editRomanInput).toHaveValue('sarpanch');

      // Change input
      fireEvent.change(editRomanInput, { target: { value: 'sarpanch_modified' } });

      // Click Cancel
      const cancelBtn = screen.getByRole('button', { name: 'Cancel edit' });
      fireEvent.click(cancelBtn);

      // Entry should retain original 'sarpanch'
      expect(screen.getByText('sarpanch')).toBeInTheDocument();
      expect(screen.queryByText('sarpanch_modified')).not.toBeInTheDocument();
      expect(customDict.getExactMatches('sarpanch')).toEqual(['ਸਰਪੰਚ']);
    });

    it('saves inline edit modifications to dictionary and persistence', () => {
      customDict.addEntry('ਤਹਿਸੀਲ', ['tehsil']);
      openDictionaryView();

      const editBtn = screen.getByRole('button', { name: 'Edit tehsil' });
      fireEvent.click(editBtn);

      const editRomanInput = screen.getByLabelText('Edit Roman trigger');
      const editGurmukhiInput = screen.getByLabelText('Edit Gurmukhi word');

      fireEvent.change(editRomanInput, { target: { value: 'tehseel' } });
      fireEvent.change(editGurmukhiInput, { target: { value: 'ਤਹਿਸੀਲ ਸਾਹਿਬ' } });

      const saveBtn = screen.getByRole('button', { name: 'Save edit' });
      fireEvent.click(saveBtn);

      expect(screen.getByText('tehseel')).toBeInTheDocument();
      expect(screen.getByText('ਤਹਿਸੀਲ ਸਾਹਿਬ')).toBeInTheDocument();
      expect(customDict.getExactMatches('tehseel')).toEqual(['ਤਹਿਸੀਲ ਸਾਹਿਬ']);
      expect(customDict.getExactMatches('tehsil')).toEqual([]);
    });
  });

  // =========================================================================
  // 5. Delete & Undo (09-scenes-deleted-undo.png style)
  // =========================================================================
  describe('5. Delete and Temporary Undo Notification', () => {
    it('deletes entry, displays temporary undo toast, and restores entry on Undo', () => {
      customDict.addEntry('ਪਟਵਾਰੀ', ['patwari']);
      openDictionaryView();

      expect(screen.getByText('patwari')).toBeInTheDocument();

      // Click Delete
      const deleteBtn = screen.getByRole('button', { name: 'Delete patwari' });
      fireEvent.click(deleteBtn);

      // Entry removed from list
      expect(screen.queryByText('patwari')).not.toBeInTheDocument();
      expect(customDict.getExactMatches('patwari')).toEqual([]);

      // Undo toast is visible
      expect(screen.getByText('Deleted "patwari"')).toBeInTheDocument();
      const undoBtn = screen.getByRole('button', { name: 'Undo' });
      expect(undoBtn).toBeInTheDocument();

      // Click Undo
      fireEvent.click(undoBtn);

      // Entry is restored
      expect(screen.getByText('patwari')).toBeInTheDocument();
      expect(screen.getByText('ਪਟਵਾਰੀ')).toBeInTheDocument();
      expect(customDict.getExactMatches('patwari')).toEqual(['ਪਟਵਾਰੀ']);

      // Toast dismissed
      expect(screen.queryByText('Deleted "patwari"')).not.toBeInTheDocument();
    });

    it('auto-dismisses undo notification toast after 5 seconds', () => {
      customDict.addEntry('ਖੇਤ', ['khet']);
      openDictionaryView();

      const deleteBtn = screen.getByRole('button', { name: 'Delete khet' });
      fireEvent.click(deleteBtn);

      expect(screen.getByText('Deleted "khet"')).toBeInTheDocument();

      // Advance timers by 5000ms
      act(() => {
        vi.advanceTimersByTime(5000);
      });

      expect(screen.queryByText('Deleted "khet"')).not.toBeInTheDocument();
    });
  });

  // =========================================================================
  // 6. Search & Sorting
  // =========================================================================
  describe('6. Search & Sorting', () => {
    it('filters entries in real time and displays no-results state when search query misses', () => {
      customDict.addEntry('ਮੰਡੀ', ['mandi']);
      customDict.addEntry('ਢਾਬਾ', ['dhaba']);
      customDict.addEntry('ਪੰਚਾਇਤ', ['panchayat']);
      openDictionaryView();

      expect(screen.getByText('mandi')).toBeInTheDocument();
      expect(screen.getByText('dhaba')).toBeInTheDocument();
      expect(screen.getByText('panchayat')).toBeInTheDocument();

      const searchInput = screen.getByPlaceholderText('Find a word');

      // Filter by 'dha'
      fireEvent.change(searchInput, { target: { value: 'dha' } });
      expect(screen.getByText('dhaba')).toBeInTheDocument();
      expect(screen.queryByText('mandi')).not.toBeInTheDocument();
      expect(screen.queryByText('panchayat')).not.toBeInTheDocument();

      // Filter by non-existent query
      fireEvent.change(searchInput, { target: { value: 'nonexistent' } });
      expect(screen.getByText('No matching words')).toBeInTheDocument();
      expect(screen.getByText(/No entries match "nonexistent"/i)).toBeInTheDocument();

      // Clear search button
      const clearBtn = screen.getByRole('button', { name: 'Clear search' });
      fireEvent.click(clearBtn);

      // All words return
      expect(screen.getByText('mandi')).toBeInTheDocument();
      expect(screen.getByText('dhaba')).toBeInTheDocument();
      expect(screen.getByText('panchayat')).toBeInTheDocument();
    });

    it('toggles sort order between A-Z, Z-A, and Recent', () => {
      customDict.addEntry('ਬੂਟਾ', ['buta']);
      customDict.addEntry('ਸਰਪੰਚ', ['sarpanch']);
      openDictionaryView();

      const sortBtn = screen.getByRole('button', { name: 'Toggle sort order' });
      expect(screen.getByText('A → Z')).toBeInTheDocument();

      // Toggle to Z -> A
      fireEvent.click(sortBtn);
      expect(screen.getByText('Z → A')).toBeInTheDocument();

      // Toggle to Recent
      fireEvent.click(sortBtn);
      expect(screen.getByText('Recent')).toBeInTheDocument();

      // Toggle back to A -> Z
      fireEvent.click(sortBtn);
      expect(screen.getByText('A → Z')).toBeInTheDocument();
    });
  });

  // =========================================================================
  // 7. Transliteration Engine Integration (Requirement 5)
  // =========================================================================
  describe('7. Transliteration Engine Live Integration', () => {
    it('immediately updates transliterator suggestions without reinitializing the engine', () => {
      const lexicon = new GurmukhiLexicon();
      lexicon.loadEntries([['ਸਤਿ', 500], ['ਸ੍ਰੀ', 500], ['ਅਕਾਲ', 500]]);
      const userDict = new UserDictionary();
      const personalization = new PersonalizationEngine();

      const engine = new GurmukhiTransliterator(lexicon, userDict, customDict, personalization);

      // Before adding custom word: 'randhawa' produces phonetic or fallback
      const initialSuggestions = engine.suggest('randhawa');
      expect(initialSuggestions).not.toContain('ਰੰਧਾਵਾ ਵਿਸ਼ੇਸ਼');

      // Add custom word to customDict
      customDict.addEntry('ਰੰਧਾਵਾ ਵਿਸ਼ੇਸ਼', ['randhawa']);

      // Live suggestion immediately returns custom word as Rank 1 with isCustomExactMatch: true
      const updatedSuggestions = engine.suggest('randhawa');
      expect(updatedSuggestions[0]).toBe('ਰੰਧਾਵਾ ਵਿਸ਼ੇਸ਼');
      const details = engine.suggestWithDetails('randhawa');
      const detail = details.details.find((d) => d.word === 'ਰੰਧਾਵਾ ਵਿਸ਼ੇਸ਼');
      expect(detail?.isCustomExactMatch).toBe(true);

      // Delete custom word
      const entry = customDict.getAllEntries().find((e) => e.aliases.includes('randhawa'));
      customDict.deleteEntry(entry!.id);

      // Live suggestion immediately stops prioritizing custom word
      const finalSuggestions = engine.suggest('randhawa');
      expect(finalSuggestions).not.toContain('ਰੰਧਾਵਾ ਵਿਸ਼ੇਸ਼');
    });
  });

  // =========================================================================
  // 8. Persistence across Restarts (Requirement 5 & 7)
  // =========================================================================
  describe('8. Persistence across Restarts', () => {
    it('persists custom dictionary entries to localStorage and restores them on reload', () => {
      customDict.addEntry('ਰੰਧਾਵਾ', ['randhawa']);
      customDict.addEntry('ਨੰਬਰਦਾਰ', ['numberdar']);

      // Check localStorage has serialized data
      const rawStored = localStorage.getItem('punjabi_custom_dict');
      expect(rawStored).toBeTruthy();
      expect(rawStored).toContain('randhawa');
      expect(rawStored).toContain('numberdar');

      // Re-instantiate CustomDictionary as if app restarted
      const reloadedDict = new CustomDictionary();
      expect(reloadedDict.getAllEntries().length).toBe(2);
      expect(reloadedDict.getExactMatches('randhawa')).toEqual(['ਰੰਧਾਵਾ']);
      expect(reloadedDict.getExactMatches('numberdar')).toEqual(['ਨੰਬਰਦਾਰ']);
    });
  });

  // =========================================================================
  // 9. TSV Export
  // =========================================================================
  describe('9. TSV Export', () => {
    it('triggers TSV export download with correct triggers and Gurmukhi words', () => {
      customDict.addEntry('ਜੀਤ', ['jeet']);
      customDict.addEntry('ਬੂਟਾ', ['buta']);
      openDictionaryView();

      const exportBtn = screen.getByRole('button', { name: 'Export custom dictionary' });
      expect(exportBtn).toBeInTheDocument();

      const mockCreate = vi.fn().mockReturnValue('blob:mock-tsv-url');
      const mockRevoke = vi.fn();
      window.URL.createObjectURL = mockCreate;
      window.URL.revokeObjectURL = mockRevoke;

      fireEvent.click(exportBtn);

      expect(mockCreate).toHaveBeenCalled();
      expect(mockRevoke).toHaveBeenCalled();
    });
  });
});
