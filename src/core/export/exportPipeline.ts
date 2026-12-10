/**
 * exportPipeline.ts - Shared Renderer-Side Export Document Resolution & Pagination Pipeline
 *
 * Single source of truth consumed by both the Export Preview (ExportModal) and
 * the final PDF Export IPC flow (App -> Electron main -> printToPDF).
 *
 * Architectural Guarantees:
 * 1. Never falls back to heuristic character-width approximations.
 * 2. Validates Canvas 2D + bundled canonical fonts (Noto Sans Gurmukhi, Noto Sans Devanagari,
 *    Courier Prime) before paginating, throwing ExportFontMetricsError if unavailable.
 * 3. Resolves the exact same draft, paper geometry, contdSetting, and PaginationResult
 *    for both preview and final PDF across all export entry points.
 */

import {
  ContdSetting,
  HighlightCharactersSetting,
  PaperSize,
  ScreenplayBlock,
  ScriptDraft,
  ScriptProject,
} from '../../types/screenplay';
import { filterDraftBySceneIds } from '../model/sceneManager';
import {
  EXPECTED_COURIER_PRIME,
  EXPECTED_NOTO_SANS_DEVANAGARI,
  EXPECTED_NOTO_SANS_GURMUKHI,
  FontIdentityInfo,
  FontMetricsProvider,
  getGurmukhiFontMetricsProvider,
  IFontMetricsProvider,
} from '../layout/fontMetrics';
import { draftToLayoutBlocks } from '../layout/paginationAdapter';
import {
  createPageProfile,
  createPaginationEngine,
  IPaginationEngine,
  PaginationResult,
} from '../layout/paginationEngine';
import { PAPER_GEOMETRIES, PaperGeometry } from '../layout/screenplayGeometry';
import { createTextLayoutService } from '../layout/textLayoutService';
import { extractCharacterSheetData } from './pdfExporter';

export type ExportArea =
  | 'entire_script'
  | 'selected_pages'
  | 'selected_scenes'
  | 'highlighted_text'
  | 'character_sheet';

export class ExportFontMetricsError extends Error {
  public readonly code = 'FONT_METRICS_UNAVAILABLE';

  constructor(message: string) {
    super(message);
    this.name = 'ExportFontMetricsError';
  }
}

export interface ExportDocumentResolutionInput {
  project: ScriptProject;
  paperSize: PaperSize;
  exportArea: ExportArea;
  includeTitlePage: boolean;
  preserveCharacterHighlights?: boolean;
  selectedSceneIds?: string[];
  highlightedBlocks?: ScreenplayBlock[];
  customDraft?: ScriptDraft;
  pageRange?: { from: number; to: number };
  fontMetricsProvider?: IFontMetricsProvider;
  paginationEngine?: IPaginationEngine;
}

export interface ResolvedExportDocument {
  project: ScriptProject;
  draft: ScriptDraft;
  exportArea: ExportArea;
  paperSize: PaperSize;
  geometry: PaperGeometry;
  contdSetting: ContdSetting;
  includeTitlePage: boolean;
  highlightCharacters?: HighlightCharactersSetting;
  preserveCharacterHighlights: boolean;
  pageRanges?: string;
  paginationResult: PaginationResult | null;
  totalPages: number;
  selectedSceneCount?: number;
}

export function getActiveDraftFromProject(project: ScriptProject): ScriptDraft {
  return (
    project.drafts?.find((d) => d.id === project.activeDraftId) ||
    project.drafts?.[0] || {
      id: 'draft_empty',
      name: 'Main Draft',
      isMain: true,
      createdAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString(),
      blocks: [],
    }
  );
}

/**
 * Resolves the exact ScriptDraft to be paginated and exported for any export area.
 */
export function resolveExportDraft(input: {
  project: ScriptProject;
  exportArea: ExportArea;
  selectedSceneIds?: string[];
  highlightedBlocks?: ScreenplayBlock[];
  customDraft?: ScriptDraft;
}): { draft: ScriptDraft; selectedSceneCount?: number } {
  if (input.customDraft) {
    return { draft: input.customDraft };
  }

  if (input.exportArea === 'highlighted_text') {
    const blocks = input.highlightedBlocks || [];
    return {
      draft: {
        id: 'draft_selection',
        name: 'Selected Excerpt',
        isMain: false,
        createdAt: new Date().toISOString(),
        modifiedAt: new Date().toISOString(),
        blocks,
      },
    };
  }

  const activeDraft = getActiveDraftFromProject(input.project);

  if (input.exportArea === 'selected_scenes') {
    const filtered = filterDraftBySceneIds(activeDraft, input.selectedSceneIds || []);
    return {
      draft: filtered.draft,
      selectedSceneCount: filtered.selectedSceneCount,
    };
  }

  return { draft: activeDraft };
}

function hasCanvas2DContext(): boolean {
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas');
      if (canvas && typeof canvas.getContext === 'function' && canvas.getContext('2d')) {
        return true;
      }
    } catch {
      // ignore and try OffscreenCanvas
    }
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const offscreen = new OffscreenCanvas(100, 100);
      if (offscreen.getContext('2d')) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

const REQUIRED_CANONICAL_FONTS: FontIdentityInfo[] = [
  EXPECTED_NOTO_SANS_GURMUKHI,
  EXPECTED_NOTO_SANS_DEVANAGARI,
  EXPECTED_COURIER_PRIME,
];

/**
 * Verifies that real Canvas 2D measurement and all canonical bundled fonts are loaded
 * without fallback. Throws ExportFontMetricsError rather than falling back to heuristics.
 */
export async function ensureExportFontMetricsReady(
  customProvider?: IFontMetricsProvider
): Promise<IFontMetricsProvider> {
  if (customProvider) {
    const status = await customProvider.ensureLoaded();
    if (status.status !== 'ready' || status.isFallback) {
      throw new ExportFontMetricsError(
        status.error ||
          `Font metrics provider is not ready for accurate PDF pagination (status: ${status.status}).`
      );
    }
    try {
      const probe = customProvider.measureWidth('ਕ੍ਰਿੱਪਾ Test');
      if (!Number.isFinite(probe) || probe <= 0) {
        throw new Error(`Invalid probe width: ${probe}`);
      }
    } catch (err) {
      throw new ExportFontMetricsError(
        `Font measurement probe failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    return customProvider;
  }

  if (!hasCanvas2DContext()) {
    throw new ExportFontMetricsError(
      'Canvas 2D context is unavailable in this environment. Cannot calculate accurate font metrics for PDF export.'
    );
  }

  // Validate all three canonical fonts in document.fonts and detect fallback rendering
  for (const fontIdentity of REQUIRED_CANONICAL_FONTS) {
    const provider = new FontMetricsProvider({
      family: fontIdentity.family,
      expectedIdentity: fontIdentity,
    });
    const status = await provider.ensureLoaded();
    if (status.status !== 'ready' || status.isFallback) {
      throw new ExportFontMetricsError(
        status.error ||
          `Required font "${fontIdentity.family}" failed readiness or fallback verification (status: ${status.status}).`
      );
    }
  }

  const primaryProvider = getGurmukhiFontMetricsProvider();
  const primaryStatus = await primaryProvider.ensureLoaded();
  if (primaryStatus.status !== 'ready' || primaryStatus.isFallback) {
    throw new ExportFontMetricsError(
      primaryStatus.error ||
        `Primary font "${EXPECTED_NOTO_SANS_GURMUKHI.family}" is not ready for PDF pagination.`
    );
  }

  // Verify Canvas measurement works with CANONICAL_FONT_STACK
  try {
    const probe = primaryProvider.measureWidth('ਕ੍ਰਿੱਪਾ क़्रिप्पा Test');
    if (!Number.isFinite(probe) || probe <= 0) {
      throw new Error(`Invalid probe width: ${probe}`);
    }
  } catch (err) {
    throw new ExportFontMetricsError(
      `Font measurement failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  return primaryProvider;
}

/**
 * Resolves the export document and calculates its exact PaginationResult using
 * real, validated font metrics. Shared by both ExportModal preview and PDF export.
 */
export async function resolveAndPaginateExportDocument(
  input: ExportDocumentResolutionInput
): Promise<ResolvedExportDocument> {
  const {
    project,
    paperSize,
    exportArea,
    preserveCharacterHighlights = true,
    pageRange,
    fontMetricsProvider,
    paginationEngine,
  } = input;

  const geometry = PAPER_GEOMETRIES[paperSize];
  const contdSetting: ContdSetting = project.settings?.contdSetting ?? 'none';
  const includeTitlePage = exportArea === 'entire_script' ? input.includeTitlePage : false;
  const pageRanges =
    exportArea === 'selected_pages' && pageRange
      ? `${pageRange.from}-${pageRange.to}`
      : undefined;

  const { draft, selectedSceneCount } = resolveExportDraft({
    project,
    exportArea,
    selectedSceneIds: input.selectedSceneIds,
    highlightedBlocks: input.highlightedBlocks,
    customDraft: input.customDraft,
  });

  if (exportArea === 'character_sheet') {
    const entries = extractCharacterSheetData(draft);
    const totalPages = Math.max(1, Math.ceil(Math.max(1, entries.length) / 30));
    return {
      project,
      draft,
      exportArea,
      paperSize,
      geometry,
      contdSetting,
      includeTitlePage: false,
      highlightCharacters: project.settings?.highlightCharacters,
      preserveCharacterHighlights,
      paginationResult: null,
      totalPages,
    };
  }

  const verifiedProvider = await ensureExportFontMetricsReady(fontMetricsProvider);
  const textLayoutService = createTextLayoutService(verifiedProvider);
  const engine = paginationEngine ?? createPaginationEngine();
  const profile = createPageProfile(paperSize);
  const layoutBlocks = draftToLayoutBlocks(draft);

  const paginationResult = engine.paginate(layoutBlocks, {
    profile,
    paperSize,
    contdSetting,
    textLayoutService,
  });

  return {
    project,
    draft,
    exportArea,
    paperSize,
    geometry,
    contdSetting,
    includeTitlePage,
    highlightCharacters: project.settings?.highlightCharacters,
    preserveCharacterHighlights,
    pageRanges,
    paginationResult,
    totalPages: Math.max(1, paginationResult.totalPages),
    selectedSceneCount,
  };
}
