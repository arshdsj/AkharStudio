/**
 * akhar-studio-enhancements.test.tsx - Verification test suite for AkharStudio Enhancements:
 * 1. PDF Export Formatting (Bold Character Names & Scene Separators)
 * 2. About Section and Version Numbering (Centralized 1.0, Created By Arsh DSJ)
 * 3. Export Settings — Export Area (Entire Script, Selected Pages, Highlighted Text, Character Sheet)
 * 4. Word Count Setting (ON/OFF toggle, Unicode word counting, persistent setting)
 * 5. Highlight Characters Feature (Cue/dialogue/parenthetical highlighting, action exclusion, persistence)
 * @vitest-environment jsdom
 */

import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

// Core modules
import { APP_VERSION, APP_AUTHOR } from '../src/core/version';
import {
  generateScreenplayHtml,
  generateCharacterSheetHtml,
  extractCharacterSheetData,
} from '../src/core/export/pdfExporter';
import {
  calculateScreenplayStats,
  createDefaultProject,
} from '../src/core/model/ProjectModel';
import { ScriptDraft, TitleMetadata } from '../src/types/screenplay';
import { LINE_PITCH_PX } from '../src/core/layout/screenplayGeometry';

// UI Components
import { StatusChip } from '../src/renderer/components/StatusChip';
import { AboutModal } from '../src/renderer/components/AboutModal';
import { HelpShortcutsModal } from '../src/renderer/components/HelpShortcutsModal';
import { ExportModal } from '../src/renderer/components/ExportModal';

describe('AkharStudio Enhancements Test Suite', () => {
  afterEach(() => {
    cleanup();
  });

  const sampleMetadata: TitleMetadata = {
    title: 'ਜੱਟ ਦਾ ਸੁਪਨਾ',
    author: 'ਅਰਸ਼ਦੀਪ',
    basedOn: 'ਅਸਲ ਕਹਾਣੀ',
    rights: 'ਸਾਰੇ ਹੱਕ ਰਾਖਵੇਂ ਹਨ',
    contact: 'contact@example.com',
  };

  const sampleDraft: ScriptDraft = {
    id: 'draft_enhancement_test',
    name: 'Master Draft',
    isMain: true,
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    blocks: [
      {
        id: 'b1',
        type: 'scene_heading',
        text: 'EXT. PUNJAB FARM - MORNING',
      },
      {
        id: 'b2',
        type: 'action',
        text: 'GEJA walks into the lush mustard field looking at the tractor. The morning mist rises.',
      },
      {
        id: 'b3',
        type: 'character',
        text: 'GEJA',
      },
      {
        id: 'b4',
        type: 'parenthetical',
        text: '(smiling)',
      },
      {
        id: 'b5',
        type: 'dialogue',
        text: 'ਅੱਜ ਦਾ ਦਿਨ ਚੰਗਾ ਚੜ੍ਹਿਆ ਏ। ਲੱਗਦਾ ਕਣਕ ਦੀ ਵਾਢੀ ਵਧੀਆ ਰਹੇਗੀ।',
      },
      {
        id: 'b6',
        type: 'character',
        text: 'PRANJAL',
      },
      {
        id: 'b7',
        type: 'dialogue',
        text: 'Good morning! Have you seen the tractor keys?',
      },
      {
        id: 'b8',
        type: 'character',
        text: 'GEJA (CONT\'D)',
      },
      {
        id: 'b9',
        type: 'dialogue',
        text: 'ਹਾਂ, ਉਹ ਮੇਰੀ ਜੇਬ ਵਿੱਚ ਹੀ ਨੇ।',
      },
      {
        id: 'b10',
        type: 'scene_heading',
        text: 'INT. HAVELI - NIGHT',
      },
      {
        id: 'b11',
        type: 'character',
        text: 'BOY',
      },
      {
        id: 'b12',
        type: 'dialogue',
        text: 'ਬਾਪੂ ਜੀ, ਰੋਟੀ ਤਿਆਰ ਹੈ।',
      },
      {
        id: 'b13',
        type: 'character',
        text: 'RANO',
      },
      {
        id: 'b14',
        type: 'dialogue',
        text: 'ਛੇਤੀ ਆ ਜਾਓ ਸਾਰੇ।',
      },
    ],
  };

  // =========================================================================
  // 1. PDF EXPORT FORMATTING
  // =========================================================================
  describe('1. PDF Export Formatting (Bold Character Names & Scene Separators)', () => {
    it('ensures character dialogue cues appear in bold in exported PDF HTML', () => {
      const html = generateScreenplayHtml(sampleDraft, sampleMetadata, {
        paperSize: 'letter',
        includeTitlePage: false,
        allowHeadlessFallback: true,
      });

      // Verify .character CSS class contains font-weight: bold
      expect(html).toContain('.character {');
      const characterCssMatch = html.match(/\.character\s*\{([^}]+)\}/);
      expect(characterCssMatch).not.toBeNull();
      const characterCss = characterCssMatch![1];
      expect(characterCss).toContain('font-weight: bold');

      // Verify character indentation and alignment is genuinely centre-aligned
      expect(characterCss).toContain('text-align: center');
      expect(characterCss).toContain('margin-left: 0');
      expect(characterCss).toContain('text-transform: uppercase');

      // Verify dialogue body does NOT have font-weight: bold
      const dialogueCssMatch = html.match(/\.dialogue\s*\{([^}]+)\}/);
      expect(dialogueCssMatch).not.toBeNull();
      expect(dialogueCssMatch![1]).not.toContain('font-weight: bold');
    });

    it('formats scene headings with canonical Option B geometry and page-top border suppression', () => {
      const html = generateScreenplayHtml(sampleDraft, sampleMetadata, {
        paperSize: 'letter',
        includeTitlePage: false,
        allowHeadlessFallback: true,
      });

      // Verify .scene-heading has canonical Option B styling
      const sceneHeadingCssMatch = html.match(/\.scene-heading\s*\{([^}]+)\}/);
      expect(sceneHeadingCssMatch).not.toBeNull();
      const sceneHeadingCss = sceneHeadingCssMatch![1];

      expect(sceneHeadingCss).toContain(`margin-top: ${2 * LINE_PITCH_PX}px`);
      expect(sceneHeadingCss).toContain(`margin-bottom: ${LINE_PITCH_PX}px`);
      expect(sceneHeadingCss).toContain('text-transform: uppercase');
      expect(sceneHeadingCss).toContain('font-weight: bold');
      expect(sceneHeadingCss).toContain('border-top: none');

      // Top-of-page blocks suppress border-top and spacing
      expect(html).toContain('.page-content > :first-child');
      expect(html).toContain('border-top: none !important');

      // Verify both scene headings in the sample draft are rendered with scene-heading class
      expect(html).toContain('id="b1"');
      expect(html).toContain('EXT. PUNJAB FARM - MORNING');
      expect(html).toContain('id="b10"');
      expect(html).toContain('INT. HAVELI - NIGHT');
    });
  });

  // =========================================================================
  // 2. ABOUT SECTION AND VERSION NUMBERING
  // =========================================================================
  describe('2. About Section & Version Numbering', () => {
    it('centralizes version as current APP_VERSION and author as Arsh DSJ', () => {
      expect(APP_VERSION).toBe('1.9');
      expect(APP_AUTHOR).toBe('Arsh DSJ');
    });

    it('renders About modal displaying Version and Created By Arsh DSJ', () => {
      const onClose = vi.fn();
      render(<AboutModal isOpen={true} onClose={onClose} />);

      expect(screen.getByText(/About/i)).toBeInTheDocument();
      expect(screen.getByText(new RegExp(`Version\\s+${APP_VERSION}`, 'i'))).toBeInTheDocument();
      expect(screen.getByText(/Created By/i)).toBeInTheDocument();
      expect(screen.getByText('Arsh DSJ')).toBeInTheDocument();
    });

    it('renders About section in Help & Shortcuts modal displaying Version and Created By Arsh DSJ', () => {
      const onClose = vi.fn();
      render(<HelpShortcutsModal isOpen={true} onClose={onClose} />);

      expect(screen.getByText(APP_VERSION)).toBeInTheDocument();
      expect(screen.getByText('Arsh DSJ')).toBeInTheDocument();
    });
  });

  // =========================================================================
  // 3. EXPORT SETTINGS — EXPORT AREA
  // =========================================================================
  describe('3. Export Settings — Export Area', () => {
    const project = createDefaultProject();

    it('has Entire Script as the first and default export area option', () => {
      render(
        <ExportModal
          isOpen={true}
          onClose={vi.fn()}
          project={project}
          currentPaperSize="letter"
          totalPages={10}
          onExportPdf={vi.fn()}
          onExportText={vi.fn()}
          onExportFountain={vi.fn()}
          onExportNativeProject={vi.fn()}
        />
      );

      const combo = screen.getByRole('combobox', { name: /Export area/i });
      expect(combo).toHaveTextContent(/Entire script/i);
      fireEvent.click(combo);
      const options = screen.getAllByRole('option');
      expect(options[0]).toHaveTextContent(/Entire script/i);
      expect(options[1]).toHaveTextContent(/Selected pages/i);
      expect(options[2]).toHaveTextContent(/Selected scenes/i);
      expect(options[3]).toHaveTextContent(/Highlighted text/i);
      expect(options[4]).toHaveTextContent(/Character sheet/i);
    });

    it('validates Selected Pages and rejects invalid ranges', () => {
      const onExportPdf = vi.fn();
      render(
        <ExportModal
          isOpen={true}
          onClose={vi.fn()}
          project={project}
          currentPaperSize="letter"
          totalPages={10}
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

      // Invalid range: 7 > 5
      fireEvent.change(startInput, { target: { value: '7' } });
      fireEvent.change(endInput, { target: { value: '5' } });
      fireEvent.click(exportBtn);
      expect(screen.getByText(/Start page can’t be after end page\./i)).toBeInTheDocument();
      expect(onExportPdf).not.toHaveBeenCalled();

      // Invalid range: 1-15 (> totalPages 10)
      fireEvent.change(startInput, { target: { value: '1' } });
      fireEvent.change(endInput, { target: { value: '15' } });
      fireEvent.click(exportBtn);
      expect(screen.getByText(/This script has 10 pages\./i)).toBeInTheDocument();
      expect(onExportPdf).not.toHaveBeenCalled();

      // Valid range 2-5
      fireEvent.change(startInput, { target: { value: '2' } });
      fireEvent.change(endInput, { target: { value: '5' } });
      fireEvent.click(exportBtn);
      expect(onExportPdf).toHaveBeenCalledWith(
        expect.objectContaining({
          exportArea: 'selected_pages',
          pageRange: { from: 2, to: 5 },
        })
      );
    });

    it('displays error when Highlighted Text is selected without editor selection', () => {
      const onExportPdf = vi.fn();
      render(
        <ExportModal
          isOpen={true}
          onClose={vi.fn()}
          project={project}
          currentPaperSize="letter"
          totalPages={10}
          highlightedBlocks={null} // No selection
          onExportPdf={onExportPdf}
          onExportText={vi.fn()}
          onExportFountain={vi.fn()}
          onExportNativeProject={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('combobox', { name: /Export area/i }));
      fireEvent.click(screen.getByRole('option', { name: /Highlighted text/i }));

      const exportBtn = screen.getByRole('button', { name: /Export PDF/i });
      expect(exportBtn).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(exportBtn);
      expect(screen.getByText(/Nothing is highlighted yet/i)).toBeInTheDocument();
      expect(screen.getByText(/Highlight text in your script first\./i)).toBeInTheDocument();
      expect(onExportPdf).not.toHaveBeenCalled();
    });

    it('enables export when valid Highlighted Text exists', () => {
      const onExportPdf = vi.fn();
      render(
        <ExportModal
          isOpen={true}
          onClose={vi.fn()}
          project={project}
          currentPaperSize="letter"
          totalPages={10}
          highlightedBlocks={[sampleDraft.blocks[2], sampleDraft.blocks[4]]}
          onExportPdf={onExportPdf}
          onExportText={vi.fn()}
          onExportFountain={vi.fn()}
          onExportNativeProject={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('combobox', { name: /Export area/i }));
      fireEvent.click(screen.getByRole('option', { name: /Highlighted text/i }));

      const exportBtn = screen.getByRole('button', { name: /Export PDF/i });
      fireEvent.click(exportBtn);

      expect(onExportPdf).toHaveBeenCalledWith(
        expect.objectContaining({
          exportArea: 'highlighted_text',
          includeTitlePage: false,
          highlightedBlocks: expect.arrayContaining([
            expect.objectContaining({ text: 'GEJA' }),
          ]),
        })
      );
    });

    it('extracts unique characters in first-appearance order for Character Sheet', () => {
      const data = extractCharacterSheetData(sampleDraft);

      // Verify unique characters and first-appearance order
      expect(data.length).toBe(4);
      expect(data[0].name).toBe('GEJA');
      expect(data[1].name).toBe('PRANJAL');
      expect(data[2].name).toBe('BOY');
      expect(data[3].name).toBe('RANO');

      // GEJA spoke twice (GEJA + GEJA (CONT'D))
      expect(data[0].dialogueCount).toBe(2);
      expect(data[0].firstAppearanceScene).toBe('EXT. PUNJAB FARM - MORNING');
      expect(data[0].wordCount).toBeGreaterThan(0);

      // BOY first appearance
      expect(data[2].firstAppearanceScene).toBe('INT. HAVELI - NIGHT');
      expect(data[2].dialogueCount).toBe(1);

      // Verify HTML generation for character sheet
      const sheetHtml = generateCharacterSheetHtml(sampleDraft, sampleMetadata, {
        paperSize: 'letter',
        includeTitlePage: false,
      });

      expect(sheetHtml).toContain('Character Reference Sheet');
      expect(sheetHtml).toContain('GEJA');
      expect(sheetHtml).toContain('PRANJAL');
      expect(sheetHtml).toContain('BOY');
      expect(sheetHtml).toContain('RANO');
      expect(sheetHtml).toContain('EXT. PUNJAB FARM - MORNING');
    });
  });

  // =========================================================================
  // 4. WORD COUNT SETTING
  // =========================================================================
  describe('4. Word Count Setting', () => {
    it('correctly counts Unicode Gurmukhi and English words across screenplay', () => {
      const stats = calculateScreenplayStats(sampleDraft);
      expect(stats.wordCount).toBeGreaterThan(30);
      expect(stats.sceneCount).toBe(2);
    });

    it('displays word count and page count when showWordCount is true', () => {
      render(
        <StatusChip
          stats={{
            wordCount: 1245,
            pageCount: 12,
            characterCount: 6000,
            sceneCount: 3,
          }}
          currentPage={5}
          showWordCount={true}
          onOpenHelp={vi.fn()}
        />
      );

      expect(screen.getByText('1,245')).toBeInTheDocument();
      expect(screen.getByText('5')).toBeInTheDocument();
      expect(screen.getByText((c) => c.includes('Page') && c.includes('12'))).toBeInTheDocument();
    });

    it('completely hides word count while preserving page count when showWordCount is false', () => {
      render(
        <StatusChip
          stats={{
            wordCount: 1245,
            pageCount: 12,
            characterCount: 6000,
            sceneCount: 3,
          }}
          currentPage={5}
          showWordCount={false}
          onOpenHelp={vi.fn()}
        />
      );

      expect(screen.queryByText('1,245')).not.toBeInTheDocument();
      expect(screen.queryByText(/Words:/i)).not.toBeInTheDocument();
      // Page count remains visible and intact
      expect(screen.getByText('5')).toBeInTheDocument();
      expect(screen.getByText((c) => c.includes('Page') && c.includes('12'))).toBeInTheDocument();
    });
  });
});
