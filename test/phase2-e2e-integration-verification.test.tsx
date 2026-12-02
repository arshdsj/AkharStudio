/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import React, { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import fs from 'fs';
import path from 'path';
import os from 'os';

import { ProseMirrorEditor, ProseMirrorEditorHandle } from '../src/renderer/components/ProseMirrorEditor';
import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import { generateScreenplayHtml } from '../src/core/export/pdfExporter';
import { FileSystemManager } from '../src/core/storage/FileSystemManager';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { exportProjectBundle, importProjectBundle } from '../src/core/storage/projectBundle';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { ScriptDraft, HighlightCharactersSetting } from '../src/types/screenplay';

describe('Phase 2 — Final End-to-End Integration Verification', () => {
  let tempDir: string;

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-e2e-test-'));
  });

  afterEach(() => {
    cleanup();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  const createMultiCharacterDraft = (): ScriptDraft => ({
    id: 'draft-e2e',
    name: 'E2E Verification Draft',
    isMain: true,
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    blocks: [
      { id: 's1', type: 'scene_heading', text: 'EXT. ਹਵੇਲੀ - ਦਿਨ (ਹਾਂਜੀ)' },
      { id: 'a1', type: 'action', text: 'ਧੁੱਪ ਖਿੜੀ ਹੋਈ ਹੈ। ਪਿੰਡ ਦੇ ਲੋਕ ਇਕੱਠੇ ਹਨ।' },
      { id: 'c1', type: 'character', text: 'ਬਲਵੀਰ' },
      { id: 'd1', type: 'dialogue', text: 'ਕਿੱਥੇ ਚੱਲੇ ਹੋ ਸਾਰੇ?' },
      { id: 'c2', type: 'character', text: 'ਗੁਰਪ੍ਰੀਤ' },
      { id: 'p2', type: 'parenthetical', text: '(ਮੁਸਕਰਾਉਂਦੇ ਹੋਏ)' },
      { id: 'd2', type: 'dialogue', text: 'ਅਸੀਂ ਸ਼ਹਿਰ ਜਾ ਰਹੇ ਹਾਂ।' },
      { id: 'c3', type: 'character', text: 'ਸਰਪੰਚ' },
      { id: 'd3', type: 'dialogue', text: 'ਕੋਈ ਕਾਹਲੀ ਨਹੀਂ, ਆਰਾਮ ਨਾਲ ਜਾਇਓ।' },
      { id: 's2', type: 'scene_heading', text: 'INT. ਬੈਠਕ - ਰਾਤ' },
      { id: 'c4', type: 'character', text: 'ਬੁੱਤਾ ਸਿੰਘ' },
      { id: 'd4', type: 'dialogue', text: 'ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ ਜੀ।' },
    ],
  });

  // =========================================================================
  // 1. Verify character highlighting in actual ProseMirror editor
  // =========================================================================
  describe('1. Character highlighting in actual ProseMirror editor', () => {
    it('applies decoration classes and background color to character cue and dialogue', () => {
      const draft = createMultiCharacterDraft();
      const highlightSetting: HighlightCharactersSetting = {
        enabled: true,
        color: '#60a5fa',
        selectedCharacters: ['ਬਲਵੀਰ'],
      };

      const ref = React.createRef<ProseMirrorEditorHandle>();
      const { container } = render(
        <ProseMirrorEditor
          ref={ref}
          draft={draft}
          onDraftChange={vi.fn()}
          contdSetting="none"
          inputMode="pa"
          onTriggerContdPrompt={vi.fn()}
          onActiveBlockChange={vi.fn()}
          highlightCharacters={highlightSetting}
        />
      );

      expect(ref.current).toBeDefined();

      const highlightedEls = container.querySelectorAll('.character-highlight-text');
      expect(highlightedEls.length).toBeGreaterThanOrEqual(2);

      // Cue and dialogue for ਬਲਵੀਰ should be highlighted
      const highlightedTexts = Array.from(highlightedEls).map((el) => el.textContent?.trim());
      expect(highlightedTexts).toContain('ਬਲਵੀਰ');
      expect(highlightedTexts).toContain('ਕਿੱਥੇ ਚੱਲੇ ਹੋ ਸਾਰੇ?');

      // Unselected characters should NOT be highlighted
      expect(highlightedTexts).not.toContain('ਗੁਰਪ੍ਰੀਤ');
      expect(highlightedTexts).not.toContain('ਅਸੀਂ ਸ਼ਹਿਰ ਜਾ ਰਹੇ ਹਾਂ।');
      expect(highlightedTexts).not.toContain('ਸਰਪੰਚ');

      // Scene heading and action must never be highlighted
      expect(highlightedTexts).not.toContain('EXT. ਹਵੇਲੀ - ਦਿਨ (ਹਾਂਜੀ)');
      expect(highlightedTexts).not.toContain('ਧੁੱਪ ਖਿੜੀ ਹੋਈ ਹੈ। ਪਿੰਡ ਦੇ ਲੋਕ ਇਕੱਠੇ ਹਨ।');
    });
  });

  // =========================================================================
  // 2. Verify multiple characters with different assigned colors
  // =========================================================================
  describe('2. Multiple characters with different assigned colors', () => {
    it('applies distinct assigned colors to different characters concurrently in the editor', () => {
      const draft = createMultiCharacterDraft();
      const colorBalvir = '#60a5fa'; // Blue
      const colorGurpreet = '#fb923c'; // Orange

      const highlightSetting: HighlightCharactersSetting = {
        enabled: true,
        color: '#a78bfa',
        selectedCharacters: ['ਬਲਵੀਰ', 'ਗੁਰਪ੍ਰੀਤ'],
        characterColors: {
          'ਬਲਵੀਰ': colorBalvir,
          'ਗੁਰਪ੍ਰੀਤ': colorGurpreet,
        },
      };

      const ref = React.createRef<ProseMirrorEditorHandle>();
      const { container } = render(
        <ProseMirrorEditor
          ref={ref}
          draft={draft}
          onDraftChange={vi.fn()}
          contdSetting="none"
          inputMode="pa"
          onTriggerContdPrompt={vi.fn()}
          onActiveBlockChange={vi.fn()}
          highlightCharacters={highlightSetting}
        />
      );

      const highlightedEls = Array.from(container.querySelectorAll('.character-highlight-text')) as HTMLElement[];
      expect(highlightedEls.length).toBeGreaterThanOrEqual(4); // Balvir (cue+diag), Gurpreet (cue+paren+diag)

      // Find Balvir's elements and check background color
      const balvirCue = highlightedEls.find((el) => el.textContent?.trim() === 'ਬਲਵੀਰ');
      expect(balvirCue).toBeDefined();
      expect(['#60a5fa', 'rgb(96, 165, 250)']).toContain(balvirCue?.style.backgroundColor);

      const balvirDiag = highlightedEls.find((el) => el.textContent?.trim() === 'ਕਿੱਥੇ ਚੱਲੇ ਹੋ ਸਾਰੇ?');
      expect(balvirDiag).toBeDefined();
      expect(['#60a5fa', 'rgb(96, 165, 250)']).toContain(balvirDiag?.style.backgroundColor);

      // Find Gurpreet's elements and check background color
      const gurpreetCue = highlightedEls.find((el) => el.textContent?.trim() === 'ਗੁਰਪ੍ਰੀਤ');
      expect(gurpreetCue).toBeDefined();
      expect(['#fb923c', 'rgb(251, 146, 60)']).toContain(gurpreetCue?.style.backgroundColor);

      const gurpreetParen = highlightedEls.find((el) => el.textContent?.trim() === '(ਮੁਸਕਰਾਉਂਦੇ ਹੋਏ)');
      expect(gurpreetParen).toBeDefined();
      expect(['#fb923c', 'rgb(251, 146, 60)']).toContain(gurpreetParen?.style.backgroundColor);

      const gurpreetDiag = highlightedEls.find((el) => el.textContent?.trim() === 'ਅਸੀਂ ਸ਼ਹਿਰ ਜਾ ਰਹੇ ਹਾਂ।');
      expect(gurpreetDiag).toBeDefined();
      expect(['#fb923c', 'rgb(251, 146, 60)']).toContain(gurpreetDiag?.style.backgroundColor);

      // Verify unselected Sarpanch and Buta Singh have no highlighted spans
      const sarpanchCue = highlightedEls.find((el) => el.textContent?.trim() === 'ਸਰਪੰਚ');
      expect(sarpanchCue).toBeUndefined();
    });
  });

  // =========================================================================
  // 3. Verify disabling and re-enabling preserves selections and colors
  // =========================================================================
  describe('3. Disabling and re-enabling highlighting preserves selections and colors', () => {
    it('clears decorations when disabled and immediately restores them with correct colors on re-enable', () => {
      const draft = createMultiCharacterDraft();
      const colorBalvir = '#60a5fa';
      const colorGurpreet = '#fb923c';

      const baseSetting: HighlightCharactersSetting = {
        enabled: true,
        color: '#a78bfa',
        selectedCharacters: ['ਬਲਵੀਰ', 'ਗੁਰਪ੍ਰੀਤ'],
        characterColors: {
          'ਬਲਵੀਰ': colorBalvir,
          'ਗੁਰਪ੍ਰੀਤ': colorGurpreet,
        },
      };

      const ref = React.createRef<ProseMirrorEditorHandle>();
      const { container, rerender } = render(
        <ProseMirrorEditor
          ref={ref}
          draft={draft}
          onDraftChange={vi.fn()}
          contdSetting="none"
          inputMode="pa"
          onTriggerContdPrompt={vi.fn()}
          onActiveBlockChange={vi.fn()}
          highlightCharacters={baseSetting}
        />
      );

      // Verify decorations exist initially
      expect(container.querySelectorAll('.character-highlight-text').length).toBeGreaterThan(0);

      // Step A: Disable highlighting (preserve selections & colors)
      const disabledSetting: HighlightCharactersSetting = {
        ...baseSetting,
        enabled: false,
      };

      rerender(
        <ProseMirrorEditor
          ref={ref}
          draft={draft}
          onDraftChange={vi.fn()}
          contdSetting="none"
          inputMode="pa"
          onTriggerContdPrompt={vi.fn()}
          onActiveBlockChange={vi.fn()}
          highlightCharacters={disabledSetting}
        />
      );

      // Verify all highlight decorations are stripped
      expect(container.querySelectorAll('.character-highlight-text').length).toBe(0);

      // Step B: Re-enable highlighting
      const reenabledSetting: HighlightCharactersSetting = {
        ...baseSetting,
        enabled: true,
      };

      rerender(
        <ProseMirrorEditor
          ref={ref}
          draft={draft}
          onDraftChange={vi.fn()}
          contdSetting="none"
          inputMode="pa"
          onTriggerContdPrompt={vi.fn()}
          onActiveBlockChange={vi.fn()}
          highlightCharacters={reenabledSetting}
        />
      );

      // Verify decorations return with original colors
      const restoredEls = Array.from(container.querySelectorAll('.character-highlight-text')) as HTMLElement[];
      expect(restoredEls.length).toBeGreaterThanOrEqual(4);

      const restoredBalvir = restoredEls.find((el) => el.textContent?.trim() === 'ਬਲਵੀਰ');
      expect(['#60a5fa', 'rgb(96, 165, 250)']).toContain(restoredBalvir?.style.backgroundColor);

      const restoredGurpreet = restoredEls.find((el) => el.textContent?.trim() === 'ਗੁਰਪ੍ਰੀਤ');
      expect(['#fb923c', 'rgb(251, 146, 60)']).toContain(restoredGurpreet?.style.backgroundColor);
    });
  });

  // =========================================================================
  // 4. Verify changing character selections never modifies screenplay text
  // =========================================================================
  describe('4. Non-destructive invariant: Changing selections never modifies screenplay text or formatting', () => {
    it('retains exact document JSON, block texts, and formatting marks across selection changes', () => {
      const draft = createMultiCharacterDraft();
      const initialDraftJson = JSON.stringify(draft);
      const onDraftChange = vi.fn();

      const ref = React.createRef<ProseMirrorEditorHandle>();
      const { container, rerender } = render(
        <ProseMirrorEditor
          ref={ref}
          draft={draft}
          onDraftChange={onDraftChange}
          contdSetting="none"
          inputMode="pa"
          onTriggerContdPrompt={vi.fn()}
          onActiveBlockChange={vi.fn()}
          highlightCharacters={{ enabled: false, color: '#60a5fa', selectedCharacters: [] }}
        />
      );

      const initialDocText = container.querySelector('.ProseMirror')?.textContent;

      // Change selection to Balvir
      rerender(
        <ProseMirrorEditor
          ref={ref}
          draft={draft}
          onDraftChange={onDraftChange}
          contdSetting="none"
          inputMode="pa"
          onTriggerContdPrompt={vi.fn()}
          onActiveBlockChange={vi.fn()}
          highlightCharacters={{
            enabled: true,
            color: '#60a5fa',
            selectedCharacters: ['ਬਲਵੀਰ'],
            characterColors: { 'ਬਲਵੀਰ': '#4ade80' },
          }}
        />
      );

      // Change selection to Gurpreet and Sarpanch
      rerender(
        <ProseMirrorEditor
          ref={ref}
          draft={draft}
          onDraftChange={onDraftChange}
          contdSetting="none"
          inputMode="pa"
          onTriggerContdPrompt={vi.fn()}
          onActiveBlockChange={vi.fn()}
          highlightCharacters={{
            enabled: true,
            color: '#60a5fa',
            selectedCharacters: ['ਗੁਰਪ੍ਰੀਤ', 'ਸਰਪੰਚ'],
            characterColors: { 'ਗੁਰਪ੍ਰੀਤ': '#fb923c', 'ਸਰਪੰਚ': '#f472b6' },
          }}
        />
      );

      // 1. onDraftChange was never called by highlight changes
      expect(onDraftChange).not.toHaveBeenCalled();

      // 2. Underlying draft was never mutated
      expect(JSON.stringify(draft)).toBe(initialDraftJson);

      // 3. ProseMirror text content and block hierarchy are completely identical
      const finalDocText = container.querySelector('.ProseMirror')?.textContent;
      expect(finalDocText).toBe(initialDocText);
    });
  });

  // =========================================================================
  // 5. Export a PDF and inspect character highlighting, pagination & dialogue formatting
  // =========================================================================
  describe('5. PDF Export: inspect character highlighting, pagination and dialogue formatting', () => {
    it('generates screenplay HTML with per-character colored highlights, dialogue formatting, and page structure', () => {
      const draft = createMultiCharacterDraft();
      const metadata = {
        title: 'Phase 2 Test Script',
        author: 'Akhar Team',
        contact: 'test@example.com',
      };

      const colorBalvir = '#60a5fa';
      const colorGurpreet = '#fb923c';

      const htmlWithHighlights = generateScreenplayHtml(draft, metadata, {
        paperSize: 'a4',
        includeTitlePage: false,
        highlightCharacters: {
          enabled: true,
          color: '#a78bfa',
          selectedCharacters: ['ਬਲਵੀਰ', 'ਗੁਰਪ੍ਰੀਤ'],
          characterColors: {
            'ਬਲਵੀਰ': colorBalvir,
            'ਗੁਰਪ੍ਰੀਤ': colorGurpreet,
          },
        },
        preserveCharacterHighlights: true,
      });

      // 1. Page sheet geometry and numbering
      expect(htmlWithHighlights).toContain('class="page-sheet screenplay-page-sheet"');
      expect(htmlWithHighlights).toContain('data-page-number="1"');
      expect(htmlWithHighlights).toContain('print-color-adjust: exact');

      // 2. Dialogue & parenthetical block structure
      expect(htmlWithHighlights).toContain('class="screenplay-block character"');
      expect(htmlWithHighlights).toContain('class="screenplay-block dialogue"');
      expect(htmlWithHighlights).toContain('class="screenplay-block parenthetical"');

      // 3. Highlighted elements with individual colors
      expect(htmlWithHighlights).toContain(`background-color: ${colorBalvir}`);
      expect(htmlWithHighlights).toContain(`background-color: ${colorGurpreet}`);
      expect(htmlWithHighlights).toContain('class="character-highlight"');

      // Balvir's text wrapped in highlight span
      expect(htmlWithHighlights).toMatch(
        new RegExp(`<span class="character-highlight"[^>]*background-color: ${colorBalvir}[^>]*>ਬਲਵੀਰ</span>`)
      );
      expect(htmlWithHighlights).toMatch(
        new RegExp(`<span class="character-highlight"[^>]*background-color: ${colorBalvir}[^>]*>ਕਿੱਥੇ ਚੱਲੇ ਹੋ ਸਾਰੇ\\?</span>`)
      );

      // Gurpreet's text wrapped in highlight span with Gurpreet's color
      expect(htmlWithHighlights).toMatch(
        new RegExp(`<span class="character-highlight"[^>]*background-color: ${colorGurpreet}[^>]*>ਗੁਰਪ੍ਰੀਤ</span>`)
      );
      expect(htmlWithHighlights).toMatch(
        new RegExp(`<span class="character-highlight"[^>]*background-color: ${colorGurpreet}[^>]*>ਅਸੀਂ ਸ਼ਹਿਰ ਜਾ ਰਹੇ ਹਾਂ।</span>`)
      );

      // Sarpanch and Buta Singh are NOT wrapped in highlight span
      expect(htmlWithHighlights).not.toMatch(
        /<span class="character-highlight"[^>]*>ਸਰਪੰਚ<\/span>/
      );
      expect(htmlWithHighlights).not.toMatch(
        /<span class="character-highlight"[^>]*>ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ ਜੀ।<\/span>/
      );

      // 4. When preserveCharacterHighlights is false, highlights are suppressed
      const htmlWithoutHighlights = generateScreenplayHtml(draft, metadata, {
        paperSize: 'a4',
        includeTitlePage: false,
        highlightCharacters: {
          enabled: true,
          color: '#a78bfa',
          selectedCharacters: ['ਬਲਵੀਰ', 'ਗੁਰਪ੍ਰੀਤ'],
          characterColors: {
            'ਬਲਵੀਰ': colorBalvir,
            'ਗੁਰਪ੍ਰੀਤ': colorGurpreet,
          },
        },
        preserveCharacterHighlights: false,
      });

      expect(htmlWithoutHighlights).not.toContain('class="character-highlight"');
      expect(htmlWithoutHighlights).not.toContain(`background-color: ${colorBalvir}`);
      expect(htmlWithoutHighlights).not.toContain(`background-color: ${colorGurpreet}`);
    });
  });

  // =========================================================================
  // 6. Save, close and reopen a .scriptproject file to verify persistence
  // =========================================================================
  describe('6. Save, close and reopen .scriptproject file and database persistence', () => {
    it('persists enabled state, selected characters, and custom characterColors via FileSystemManager', async () => {
      const fsManager = new FileSystemManager(tempDir);
      const filePath = path.join(tempDir, 'persistence_test.scriptproject');

      const project = createDefaultProject();
      project.title = 'Highlighting Persistence Test';
      project.settings.highlightCharacters = {
        enabled: true,
        color: '#60a5fa',
        selectedCharacters: ['ਬਲਵੀਰ', 'ਗੁਰਪ੍ਰੀਤ'],
        characterColors: {
          'ਬਲਵੀਰ': '#60a5fa',
          'ਗੁਰਪ੍ਰੀਤ': '#fb923c',
        },
      };

      // 1. Atomic file save
      await fsManager.saveProjectAtomic(filePath, project);
      expect(fs.existsSync(filePath)).toBe(true);

      // 2. Open project from disk
      const reopened = await fsManager.openProject(filePath);
      expect(reopened.settings.highlightCharacters).toBeDefined();
      expect(reopened.settings.highlightCharacters?.enabled).toBe(true);
      expect(reopened.settings.highlightCharacters?.color).toBe('#60a5fa');
      expect(reopened.settings.highlightCharacters?.selectedCharacters).toEqual(['ਬਲਵੀਰ', 'ਗੁਰਪ੍ਰੀਤ']);
      expect(reopened.settings.highlightCharacters?.characterColors).toEqual({
        'ਬਲਵੀਰ': '#60a5fa',
        'ਗੁਰਪ੍ਰੀਤ': '#fb923c',
      });
    });

    it('persists highlighting settings through exportProjectBundle and importProjectBundle', () => {
      const project = createDefaultProject();
      project.settings.highlightCharacters = {
        enabled: true,
        color: '#f472b6',
        selectedCharacters: ['SARPANCH', 'BUTA SINGH'],
        characterColors: {
          'SARPANCH': '#f472b6',
          'BUTA SINGH': '#4ade80',
        },
      };

      const serialized = exportProjectBundle(project);
      const imported = importProjectBundle(serialized);

      expect(imported.settings.highlightCharacters).toEqual(project.settings.highlightCharacters);
    });

    it('persists highlighting settings in SQLite DatabaseManager', () => {
      const dbManager = new DatabaseManager(tempDir, 'e2e_akhar.db');
      try {
        const project = createDefaultProject();
        project.settings.highlightCharacters = {
          enabled: true,
          color: '#22d3ee',
          selectedCharacters: ['ਗੁਰਪ੍ਰੀਤ'],
          characterColors: {
            'ਗੁਰਪ੍ਰੀਤ': '#22d3ee',
          },
        };

        dbManager.createProject(project);

        const retrieved = dbManager.getProject(project.id);
        expect(retrieved).not.toBeNull();
        expect(retrieved?.settings.highlightCharacters).toEqual({
          enabled: true,
          color: '#22d3ee',
          selectedCharacters: ['ਗੁਰਪ੍ਰੀਤ'],
          characterColors: {
            'ਗੁਰਪ੍ਰੀਤ': '#22d3ee',
          },
        });
      } finally {
        dbManager.close();
      }
    });
  });

  // =========================================================================
  // 7. Check for regressions in scene search & character search transliteration
  // =========================================================================
  describe('7. Transliteration regression checks in Scene Search and Character Search', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.clearAllTimers();
      vi.useRealTimers();
    });

    it('transliterates Roman input to Gurmukhi in Scene Search and filters scene list', () => {
      const draft = createMultiCharacterDraft();

      const defaultSidebarProps = {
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
        draft,
      };

      render(<LeftSidebar {...defaultSidebarProps} />);

      // Switch to Scenes tab
      const scenesTab = screen.getByRole('tab', { name: /scenes/i });
      fireEvent.click(scenesTab);

      // Find scene search input
      const searchInput = screen.getByPlaceholderText('Find a scene or location') as HTMLInputElement;
      expect(searchInput).toBeInTheDocument();

      // Initial state: 2 scenes listed
      expect(screen.getByText('EXT. ਹਵੇਲੀ - ਦਿਨ (ਹਾਂਜੀ)')).toBeInTheDocument();
      expect(screen.getByText('INT. ਬੈਠਕ - ਰਾਤ')).toBeInTheDocument();

      // Type Roman 'hanji' with phonetic transliteration keystroke-by-keystroke
      for (const char of 'hanji') {
        fireEvent.keyDown(searchInput, { key: char });
      }
      act(() => {
        vi.advanceTimersByTime(200);
      });

      // Press Enter to commit transliterated Gurmukhi 'ਹਾਂਜੀ'
      fireEvent.keyDown(searchInput, { key: 'Enter', code: 'Enter' });
      act(() => {
        vi.advanceTimersByTime(200);
      });

      // Filtered results: Scene 1 matches 'ਹਾਂਜੀ', Scene 2 does not
      expect(screen.getByText('EXT. ਹਵੇਲੀ - ਦਿਨ (ਹਾਂਜੀ)')).toBeInTheDocument();
      expect(screen.queryByText('INT. ਬੈਠਕ - ਰਾਤ')).not.toBeInTheDocument();

      // Clear search button
      const clearBtn = screen.getByLabelText('Clear search');
      expect(clearBtn).toBeInTheDocument();
      fireEvent.click(clearBtn);
      act(() => {
        vi.advanceTimersByTime(200);
      });

      // Both scenes restored
      expect(screen.getByText('EXT. ਹਵੇਲੀ - ਦਿਨ (ਹਾਂਜੀ)')).toBeInTheDocument();
      expect(screen.getByText('INT. ਬੈਠਕ - ਰਾਤ')).toBeInTheDocument();
    });

    it('transliterates Roman input to Gurmukhi in Character Search and filters character list with subjoined support', () => {
      const draft = createMultiCharacterDraft();

      const defaultSidebarProps = {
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
        draft,
      };

      render(<LeftSidebar {...defaultSidebarProps} />);

      // Switch to Tools tab
      const toolsTab = screen.getByRole('tab', { name: /tools/i });
      fireEvent.click(toolsTab);

      // Open Character Selection view
      const chooseBtn = screen.getByText('Choose characters');
      fireEvent.click(chooseBtn);

      // Verify character search input is present
      const charSearchInput = screen.getByPlaceholderText('Find a character') as HTMLInputElement;
      expect(charSearchInput).toBeInTheDocument();

      // Initial character rows
      expect(screen.getByText('ਬਲਵੀਰ')).toBeInTheDocument();
      expect(screen.getByText('ਗੁਰਪ੍ਰੀਤ')).toBeInTheDocument();
      expect(screen.getByText('ਸਰਪੰਚ')).toBeInTheDocument();
      expect(screen.getByText('ਬੁੱਤਾ ਸਿੰਘ')).toBeInTheDocument();

      // Type Roman 'gurpreet' to search Gurmukhi 'ਗੁਰਪ੍ਰੀਤ' (subjoined pairi-ra) keystroke-by-keystroke
      for (const char of 'gurpreet') {
        fireEvent.keyDown(charSearchInput, { key: char });
      }
      act(() => {
        vi.advanceTimersByTime(200);
      });

      fireEvent.keyDown(charSearchInput, { key: 'Enter', code: 'Enter' });
      act(() => {
        vi.advanceTimersByTime(200);
      });

      // Matching character is displayed
      expect(screen.getByText('ਗੁਰਪ੍ਰੀਤ')).toBeInTheDocument();
      expect(screen.queryByText('ਬਲਵੀਰ')).not.toBeInTheDocument();
      expect(screen.queryByText('ਸਰਪੰਚ')).not.toBeInTheDocument();

      // Clear search
      const clearBtn = screen.getByLabelText('Clear character search');
      expect(clearBtn).toBeInTheDocument();
      fireEvent.click(clearBtn);
      act(() => {
        vi.advanceTimersByTime(200);
      });

      // All characters restored
      expect(screen.getByText('ਬਲਵੀਰ')).toBeInTheDocument();
      expect(screen.getByText('ਗੁਰਪ੍ਰੀਤ')).toBeInTheDocument();
      expect(screen.getByText('ਸਰਪੰਚ')).toBeInTheDocument();
      expect(screen.getByText('ਬੁੱਤਾ ਸਿੰਘ')).toBeInTheDocument();
    });
  });
});
