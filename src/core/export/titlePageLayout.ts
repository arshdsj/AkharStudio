/**
 * titlePageLayout.ts - Single Source of Truth for Title Page Model & Geometry
 *
 * Shared by:
 * 1. Welcome Screen project previews (welcomeThumbnail.ts / WelcomeScreen.tsx)
 * 2. Export Preview (ExportModal.tsx)
 * 3. Final PDF generation (pdfExporter.ts / main.ts)
 */

import { PaperSize, TitleMetadata } from '../../types/screenplay';

export interface TitlePageModel {
  title: string;
  creditLine: string;
  author: string;
  rights: string;
  contact: string;
  titleImageUrl?: string;
  paperSize: PaperSize;
  topSpacerIn: number;
  imageMaxWidthIn: number;
  imageMaxHeightIn: number;
}

export const DEFAULT_CREDIT_LINE = 'ਵੱਲੋਂ / by';
export const TITLE_ARTWORK_MAX_WIDTH_IN = 5.5;
export const TITLE_ARTWORK_MAX_HEIGHT_IN = 2.5;

/**
 * Resolves the canonical TitlePageModel from project TitleMetadata without
 * fabricating placeholder author names.
 */
export function resolveTitlePageModel(
  metadata: Partial<TitleMetadata> | undefined,
  options?: {
    fallbackTitle?: string;
    paperSize?: PaperSize;
  }
): TitlePageModel {
  const paperSize: PaperSize = options?.paperSize ?? 'a4';
  const rawTitle = (metadata?.title ?? '').trim() || (options?.fallbackTitle ?? '').trim();
  const title = rawTitle || 'UNTITLED';
  const creditLine = (metadata?.basedOn ?? '').trim() || DEFAULT_CREDIT_LINE;
  const author = (metadata?.author ?? '').trim();
  const rights = (metadata?.rights ?? '').trim();
  const contact = (metadata?.contact ?? '').trim();
  const rawImage = (metadata?.titleImageUrl ?? '').trim();
  const titleImageUrl = rawImage.length > 0 ? rawImage : undefined;

  return {
    title,
    creditLine,
    author,
    rights,
    contact,
    titleImageUrl,
    paperSize,
    topSpacerIn: titleImageUrl ? 1.5 : 2.5,
    imageMaxWidthIn: TITLE_ARTWORK_MAX_WIDTH_IN,
    imageMaxHeightIn: TITLE_ARTWORK_MAX_HEIGHT_IN,
  };
}

/**
 * Validates that a title-page image URL is structurally valid (data URL, http(s), or file/path).
 */
export function isValidTitleImageSource(src: string | undefined): boolean {
  if (!src || typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('data:')) {
    // Must be data:image/...;base64,... or data:image/svg+xml...
    return /^data:image\/[a-zA-Z0-9.+-]+(;charset=[^;,]+)?(;base64)?,.+/i.test(trimmed);
  }
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('/') ||
    /^[a-zA-Z]:[\\/]/.test(trimmed)
  );
}

/**
 * Computes proportional CSS layout percentages for scaled preview sheets (.lc-paper / .ex__paper)
 * matching pdfExporter.ts physical inch dimensions.
 */
export function getTitlePagePreviewMetrics(paperSize: PaperSize, hasImage: boolean): {
  aspectRatio: string;
  topSpacerCqw: string;
  imageMaxWidthPct: string;
  imageMaxHeightCqw: string;
} {
  const sheetWidthIn = paperSize === 'letter' ? 8.5 : 210 / 25.4; // ~8.2677in for A4
  const printableWidthIn = sheetWidthIn - 2.5; // 1.5in left + 1.0in right
  const topSpacerIn = hasImage ? 1.5 : 2.5;

  const topSpacerCqw = `${((topSpacerIn / sheetWidthIn) * 100).toFixed(2)}cqw`;
  const imageMaxWidthPct = `${Math.min(100, (TITLE_ARTWORK_MAX_WIDTH_IN / printableWidthIn) * 100).toFixed(2)}%`;
  const imageMaxHeightCqw = `${((TITLE_ARTWORK_MAX_HEIGHT_IN / sheetWidthIn) * 100).toFixed(2)}cqw`;

  return {
    aspectRatio: paperSize === 'letter' ? '8.5 / 11' : '210 / 297',
    topSpacerCqw,
    imageMaxWidthPct,
    imageMaxHeightCqw,
  };
}
