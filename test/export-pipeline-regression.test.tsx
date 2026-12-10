// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {
  ensureExportFontMetricsReady,
  ExportFontMetricsError,
  resolveAndPaginateExportDocument,
} from '../src/core/export/exportPipeline';
import { generateScreenplayHtml } from '../src/core/export/pdfExporter';
import {
  EXPECTED_COURIER_PRIME,
  EXPECTED_NOTO_SANS_DEVANAGARI,
  EXPECTED_NOTO_SANS_GURMUKHI,
  FontMetricsProvider,
  IFontMetricsProvider,
} from '../src/core/layout/fontMetrics';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { ScreenplayBlock, ScriptDraft, ScriptProject } from '../src/types/screenplay';
import { ExportModal } from '../src/renderer/components/ExportModal';

function createScriptAwareFontProvider(options?: {
  status?: 'ready' | 'failed' | 'degraded';
  isFallback?: boolean;
  error?: string;
}): IFontMetricsProvider {
  const statusVal = options?.status ?? 'ready';
  const isFallback = options?.isFallback ?? false;
  return {
    ensureLoaded: vi.fn().mockResolvedValue({
      loaded: statusVal === 'ready',
      isFallback,
      status: statusVal,
      error: options?.error,
    }),
    getStatus: () => ({
      loaded: statusVal === 'ready',
      isFallback,
      status: statusVal,
      error: options?.error,
    }),
    measureWidth: (text: string, fontSizePt = 12, bold = false) => {
      const scale = (fontSizePt / 12) * (bold ? 1.05 : 1.0);
      let width = 0;
      for (const ch of text) {
        if (/[\u0A00-\u0A7F]/.test(ch)) {
          width += 5.4 * scale; // Gurmukhi
        } else if (/[\u0900-\u097F]/.test(ch)) {
          width += 5.6 * scale; // Devanagari
        } else {
          width += 7.2 * scale; // Courier Prime Latin
        }
      }
      return Number(width.toFixed(4));
    },
    getLineBoxMetrics: (fontSizePt = 12) => ({
      fontSizePt,
      ascentPt: fontSizePt * 0.9,
      descentPt: fontSizePt * 0.3,
      lineBoxHeightPt: fontSizePt * 1.2,
    }),
  };
}

function makeMultiScriptProject(blocks: ScreenplayBlock[]): ScriptProject {
  const project = createDefaultProject();
  project.title = 'Multiscript Parity Test';
  project.settings.paperSize = 'a4';
  project.settings.contdSetting = 'on';
  project.drafts[0].blocks = blocks;
  return project;
}

describe('Shared Document-Rendering & Export Pipeline Regression Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  describe('1. Strict Font Metrics Validation (No Silent Fallback)', () => {
    it('throws ExportFontMetricsError when Canvas 2D is unavailable in JSDOM/Node', async () => {
      await expect(ensureExportFontMetricsReady()).rejects.toThrow(ExportFontMetricsError);
    });

    it('throws ExportFontMetricsError when injected provider reports failed font loading', async () => {
      const failingProvider = createScriptAwareFontProvider({
        status: 'failed',
        error: 'Noto Sans Gurmukhi failed to load',
      });
      await expect(ensureExportFontMetricsReady(failingProvider)).rejects.toThrow(
        /Noto Sans Gurmukhi failed to load/
      );
    });

    it('throws ExportFontMetricsError when injected provider reports fallback font substitution', async () => {
      const degradedProvider = createScriptAwareFontProvider({
        status: 'degraded',
        isFallback: true,
        error: 'Browser rendered fallback font instead of "Courier Prime"',
      });
      await expect(ensureExportFontMetricsReady(degradedProvider)).rejects.toThrow(
        /fallback font/i
      );
    });

    it('detects fallback rendering for Gurmukhi, Devanagari, and Courier Prime via Canvas', async () => {
      const makeMockCtx = (targetMatchesFallback: boolean) =>
        ({
          font: '',
          measureText: vi.fn().mockImplementation(function (this: { font: string }) {
            if (targetMatchesFallback) {
              return { width: 120 };
            }
            return { width: this.font.includes('__AkharNonExistentFallbackFont__') ? 95 : 120 };
          }),
        }) as unknown as CanvasRenderingContext2D;

      const mockFonts = {
        ready: Promise.resolve(),
        load: vi.fn().mockResolvedValue([]),
        check: vi.fn().mockReturnValue(true),
      };

      for (const identity of [
        EXPECTED_NOTO_SANS_GURMUKHI,
        EXPECTED_NOTO_SANS_DEVANAGARI,
        EXPECTED_COURIER_PRIME,
      ]) {
        const degraded = new FontMetricsProvider({
          family: identity.family,
          expectedIdentity: identity,
          canvasContext: makeMockCtx(true),
          fontsTarget: mockFonts,
        });
        const degradedStatus = await degraded.ensureLoaded();
        expect(degradedStatus.status).toBe('degraded');
        expect(degradedStatus.isFallback).toBe(true);

        const ready = new FontMetricsProvider({
          family: identity.family,
          expectedIdentity: identity,
          canvasContext: makeMockCtx(false),
          fontsTarget: mockFonts,
        });
        const readyStatus = await ready.ensureLoaded();
        expect(readyStatus.status).toBe('ready');
        expect(readyStatus.isFallback).toBe(false);
      }
    });
  });

  describe('2. Multi-Script Layout, Wrapping & Page-Boundary Behaviour', () => {
    it('paginates Gurmukhi, Devanagari, Latin, and mixed-script paragraphs losslessly across page boundaries', async () => {
      const longMixedDialogue =
        'ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ! यह एक मिश्रित स्क्रिप्ट संवाद है — mixed Latin English words with Gurmukhi ਕ੍ਰਿੱਪਾ ਗੁੰਝਲ਼ and Devanagari क़्रिप्पा श्री गुंझल repeating to force multi-line wrapping and a clean page split. '.repeat(
          16
        );

      const blocks: ScreenplayBlock[] = [
        { id: 'sh-1', type: 'scene_heading', text: 'INT. ਅੰਮ੍ਰਿਤਸਰ / अमृतसर STATION - NIGHT' },
        {
          id: 'ac-1',
          type: 'action',
          text: 'ਪਲੇਟਫਾਰਮ ’ਤੇ ਸੰਨਾਟਾ ਹੈ। प्लेटफ़ॉर्म पर सन्नाटा है। The train whistle echoes in the fog.',
        },
        { id: 'ch-1', type: 'character', text: 'ਜੱਸੀ / जस्सी (JASSI)' },
        { id: 'dl-1', type: 'dialogue', text: longMixedDialogue },
        { id: 'tr-1', type: 'transition', text: 'CUT TO:' },
      ];

      const project = makeMultiScriptProject(blocks);
      const provider = createScriptAwareFontProvider();

      const resolved = await resolveAndPaginateExportDocument({
        project,
        paperSize: 'a4',
        exportArea: 'entire_script',
        includeTitlePage: true,
        fontMetricsProvider: provider,
      });

      expect(resolved.paginationResult).not.toBeNull();
      const pages = resolved.paginationResult!.pages;
      expect(pages.length).toBeGreaterThan(1);

      // Page 1 suppresses running header; Page 2+ displays running header
      expect(pages[0].hasHeader).toBe(false);
      expect(pages[1].hasHeader).toBe(true);
      expect(pages[1].headerText).toBe('2.');

      // Dialogue split across page 1 -> page 2 emits (MORE) and (CONT'D)
      const p1More = pages[0].slots.find((s) => s.kind === 'more');
      const p2Contd = pages[1].slots.find((s) => s.kind === 'contd');
      expect(p1More?.presentationText).toBe('(MORE)');
      expect(p2Contd?.presentationText).toContain("(CONT'D)");

      // Lossless text reconstruction for the mixed-script dialogue block
      const reconstructedDialogue = pages
        .flatMap((p) => p.slots)
        .filter((s) => s.kind === 'text' && s.blockId === 'dl-1')
        .map((s) => s.line?.text ?? '')
        .join('');
      expect(reconstructedDialogue).toBe(longMixedDialogue);

      // HTML generated from the resolved PaginationResult preserves all three scripts
      const html = generateScreenplayHtml(resolved.draft, project.metadata, {
        paperSize: resolved.paperSize,
        includeTitlePage: resolved.includeTitlePage,
        paginationResult: resolved.paginationResult!,
        contdSetting: resolved.contdSetting,
        allowHeadlessFallback: false,
      });
      expect(html).toContain('ਅੰਮ੍ਰਿਤਸਰ');
      expect(html).toContain('अमृतसर');
      expect(html).toContain('STATION');
      expect(html).toContain('(MORE)');
    });

    it('recalculates page counts accurately when paperSize changes from A4 to Letter', async () => {
      const blocks: ScreenplayBlock[] = Array.from({ length: 40 }, (_, i) => ({
        id: `b-${i}`,
        type: i % 2 === 0 ? 'action' : 'dialogue',
        text: `Line ${i + 1}: ਪੰਜਾਬੀ ਤੇ हिन्दी mixed dialogue block for paper size boundary testing.`,
      }));
      const project = makeMultiScriptProject(blocks);
      const provider = createScriptAwareFontProvider();

      const a4 = await resolveAndPaginateExportDocument({
        project,
        paperSize: 'a4',
        exportArea: 'entire_script',
        includeTitlePage: false,
        fontMetricsProvider: provider,
      });

      const letter = await resolveAndPaginateExportDocument({
        project,
        paperSize: 'letter',
        exportArea: 'entire_script',
        includeTitlePage: false,
        fontMetricsProvider: provider,
      });

      // Letter has fewer slots per page (54 vs 58 on A4) -> >= pages than A4
      expect(letter.totalPages).toBeGreaterThanOrEqual(a4.totalPages);
      expect(letter.geometry.paperSize).toBe('letter');
      expect(a4.geometry.paperSize).toBe('a4');
    });

    it('supports selected_scenes, highlighted_text, and customDraft via the same pipeline', async () => {
      const blocks: ScreenplayBlock[] = [
        { id: 's1', type: 'scene_heading', text: 'INT. SCENE ONE - DAY' },
        { id: 's1-a', type: 'action', text: 'First scene action.' },
        { id: 's2', type: 'scene_heading', text: 'EXT. SCENE TWO - NIGHT' },
        { id: 's2-a', type: 'action', text: 'ਦੂਜੇ ਸੀਨ ਦਾ ਐਕਸ਼ਨ।' },
      ];
      const project = makeMultiScriptProject(blocks);
      const provider = createScriptAwareFontProvider();

      const scenesRes = await resolveAndPaginateExportDocument({
        project,
        paperSize: 'letter',
        exportArea: 'selected_scenes',
        includeTitlePage: true,
        selectedSceneIds: ['s2'],
        fontMetricsProvider: provider,
      });
      expect(scenesRes.includeTitlePage).toBe(false);
      expect(scenesRes.draft.blocks.map((b) => b.id)).toEqual(['s2', 's2-a']);
      expect(scenesRes.paginationResult?.pages[0].slots.some((s) => s.blockId === 's2')).toBe(true);

      const customDraft: ScriptDraft = {
        id: 'custom_1',
        name: 'Custom',
        isMain: false,
        createdAt: new Date().toISOString(),
        modifiedAt: new Date().toISOString(),
        blocks: [{ id: 'c1', type: 'dialogue', text: 'कस्टम ड्राफ़्ट संवाद' }],
      };
      const customRes = await resolveAndPaginateExportDocument({
        project,
        paperSize: 'a4',
        exportArea: 'highlighted_text',
        includeTitlePage: false,
        customDraft,
        fontMetricsProvider: provider,
      });
      expect(customRes.draft.id).toBe('custom_1');
      expect(customRes.paginationResult?.totalPages).toBe(1);
    });
  });

  describe('3. ExportModal Preview & Export Alignment + Failure Blocking', () => {
    it('passes the exact previewed PaginationResult and resolvedExport to onExportPdf', async () => {
      const project = makeMultiScriptProject([
        { id: 'b1', type: 'scene_heading', text: 'INT. STUDIO - DAY' },
        { id: 'b2', type: 'action', text: 'ਅੱਖਰ ਸਟੂਡੀਓ ਵਿੱਚ ਰੌਸ਼ਨੀ ਹੈ।' },
        { id: 'b3', type: 'character', text: 'ਕਬੀਰ' },
        { id: 'b4', type: 'dialogue', text: 'सब कुछ तैयार है।' },
      ]);
      const provider = createScriptAwareFontProvider();
      const onExportPdf = vi.fn().mockResolvedValue(undefined);

      render(
        <ExportModal
          isOpen={true}
          onClose={vi.fn()}
          project={project}
          currentPaperSize="a4"
          fontMetricsProvider={provider}
          onExportPdf={onExportPdf}
          onExportText={vi.fn()}
          onExportFountain={vi.fn()}
          onExportNativeProject={vi.fn()}
        />
      );

      // Wait for async renderer-side pagination to finish
      await waitFor(() => {
        const btn = screen.getByRole('button', { name: /Export PDF/i });
        expect(btn).toHaveAttribute('aria-disabled', 'false');
      });

      // Switch to Letter paper size and verify ExportModal repaginates & passes Letter resolvedExport
      fireEvent.click(screen.getByRole('radio', { name: /US Letter/i }));

      await waitFor(() => {
        const btn = screen.getByRole('button', { name: /Export PDF/i });
        expect(btn).toHaveAttribute('aria-disabled', 'false');
      });

      fireEvent.click(screen.getByRole('button', { name: /Export PDF/i }));

      await waitFor(() => {
        expect(onExportPdf).toHaveBeenCalledTimes(1);
      });

      const payload = onExportPdf.mock.calls[0][0];
      expect(payload.paperSize).toBe('letter');
      expect(payload.resolvedExport).toBeDefined();
      expect(payload.resolvedExport.paperSize).toBe('letter');
      expect(payload.resolvedExport.paginationResult).not.toBeNull();
      expect(payload.resolvedExport.paginationResult.pages.length).toBeGreaterThanOrEqual(1);
    });

    it('reports font metrics failure in ExportModal and prevents inaccurate PDF export', async () => {
      const project = makeMultiScriptProject([
        { id: 'b1', type: 'action', text: 'Test line.' },
      ]);
      const brokenProvider = createScriptAwareFontProvider({
        status: 'failed',
        error: 'Bundled Gurmukhi font missing',
      });
      const onExportPdf = vi.fn();

      render(
        <ExportModal
          isOpen={true}
          onClose={vi.fn()}
          project={project}
          currentPaperSize="a4"
          fontMetricsProvider={brokenProvider}
          onExportPdf={onExportPdf}
          onExportText={vi.fn()}
          onExportFountain={vi.fn()}
          onExportNativeProject={vi.fn()}
        />
      );

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/Bundled Gurmukhi font missing/i);
      });

      const exportBtn = screen.getByRole('button', { name: /Export PDF/i });
      expect(exportBtn).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(exportBtn);
      expect(onExportPdf).not.toHaveBeenCalled();
    });

    it('produces identical unified HTML regardless of deprecated useUnifiedPagination flag', async () => {
      const project = makeMultiScriptProject([
        { id: 'b1', type: 'scene_heading', text: 'INT. ROOM - NIGHT' },
        { id: 'b2', type: 'dialogue', text: 'Test line' },
      ]);
      const provider = createScriptAwareFontProvider();
      const resolved = await resolveAndPaginateExportDocument({
        project,
        paperSize: 'a4',
        exportArea: 'entire_script',
        includeTitlePage: false,
        fontMetricsProvider: provider,
      });

      const htmlFalse = generateScreenplayHtml(resolved.draft, project.metadata, {
        paperSize: 'a4',
        includeTitlePage: false,
        paginationResult: resolved.paginationResult!,
        useUnifiedPagination: false,
        allowHeadlessFallback: false,
      });
      const htmlTrue = generateScreenplayHtml(resolved.draft, project.metadata, {
        paperSize: 'a4',
        includeTitlePage: false,
        paginationResult: resolved.paginationResult!,
        useUnifiedPagination: true,
        allowHeadlessFallback: false,
      });
      expect(htmlFalse).toBe(htmlTrue);
    });

    it('renders custom title-page artwork in ExportModal preview when title page is enabled and hides it when disabled', async () => {
      const SAMPLE_PNG =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR42mP8z8BQz0AEYBxVSF8FABJADveWkH6oAAAAAElFTkSuQmCC';
      const project = makeMultiScriptProject([
        { id: 'b1', type: 'scene_heading', text: 'INT. STUDIO - DAY' },
        { id: 'b2', type: 'action', text: 'ਅੱਖਰ ਸਟੂਡੀਓ ਵਿੱਚ ਰੌਸ਼ਨੀ ਹੈ।' },
      ]);
      project.metadata = {
        title: 'Title Artwork Test',
        author: 'ਕਬੀਰ',
        basedOn: 'Story by Kabir',
        rights: 'Draft 2.0',
        contact: 'kabir@studio.local',
        titleImageUrl: SAMPLE_PNG,
      };
      const provider = createScriptAwareFontProvider();

      render(
        <ExportModal
          isOpen={true}
          onClose={vi.fn()}
          project={project}
          currentPaperSize="a4"
          fontMetricsProvider={provider}
          onExportPdf={vi.fn()}
          onExportText={vi.fn()}
          onExportFountain={vi.fn()}
          onExportNativeProject={vi.fn()}
        />
      );

      const titlePreview = await screen.findByTestId('export-title-page-preview');
      const img = titlePreview.querySelector('img') as HTMLImageElement;
      expect(img).not.toBeNull();
      expect(img.getAttribute('src')).toBe(SAMPLE_PNG);
      expect(titlePreview).toHaveTextContent('Title Artwork Test');
      expect(titlePreview).toHaveTextContent('Story by Kabir');
      expect(titlePreview).toHaveTextContent('ਕਬੀਰ');
      expect(titlePreview).toHaveTextContent('Draft 2.0');
      expect(titlePreview).toHaveTextContent('kabir@studio.local');

      // Disable Include title page -> preview switches to script page without title artwork
      const includeTitleCheckbox = screen.getByLabelText(/Include title page/i);
      fireEvent.click(includeTitleCheckbox);

      await waitFor(() => {
        expect(screen.queryByTestId('export-title-page-preview')).not.toBeInTheDocument();
      });

      // Verify final PDF HTML contains the exact same title-page artwork and metadata
      const resolved = await resolveAndPaginateExportDocument({
        project,
        paperSize: 'a4',
        exportArea: 'entire_script',
        includeTitlePage: true,
        fontMetricsProvider: provider,
      });
      const pdfHtml = generateScreenplayHtml(resolved.draft, project.metadata, {
        paperSize: 'a4',
        includeTitlePage: true,
        paginationResult: resolved.paginationResult!,
        allowHeadlessFallback: false,
      });
      expect(pdfHtml).toContain(SAMPLE_PNG);
      expect(pdfHtml).toContain('Title Artwork Test');
      expect(pdfHtml).toContain('Story by Kabir');
      expect(pdfHtml).toContain('Draft 2.0');
    });
  });
});
