/**
 * lastPageStorage.ts - Per-project last-opened page & block position persistence.
 * Stores stable blockId + pageNumber keyed by projectId in localStorage so each
 * project independently restores the page the user was working on across restarts.
 */

import { ScreenplayBlock } from '../../types/screenplay';
import { PaginationResult } from '../../core/layout/paginationEngine';

const STORAGE_KEY = 'akhar_last_page_per_project';

export interface ProjectPagePosition {
  blockId: string;
  pageNumber: number;
  draftId?: string;
  updatedAt: number;
}

function readAllPositions(): Record<string, ProjectPagePosition> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getProjectPagePosition(projectId: string): ProjectPagePosition | null {
  if (!projectId) return null;
  const all = readAllPositions();
  const entry = all[projectId];
  if (!entry || typeof entry.blockId !== 'string' || typeof entry.pageNumber !== 'number') {
    return null;
  }
  return entry;
}

export function saveProjectPagePosition(
  projectId: string,
  pos: { blockId: string; pageNumber: number; draftId?: string }
): void {
  if (!projectId || !pos.blockId || typeof localStorage === 'undefined') return;
  try {
    const all = readAllPositions();
    all[projectId] = {
      blockId: pos.blockId,
      pageNumber: Math.max(1, Math.floor(pos.pageNumber)),
      draftId: pos.draftId,
      updatedAt: Date.now(),
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function clearProjectPagePosition(projectId: string): void {
  if (!projectId || typeof localStorage === 'undefined') return;
  try {
    const all = readAllPositions();
    if (projectId in all) {
      delete all[projectId];
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    }
  } catch {
    // Ignore
  }
}

/**
 * Resolves the best valid block to restore for a project:
 * 1. Exact saved blockId if it still exists in the draft.
 * 2. First block on the clamped saved pageNumber (via paginationResult or line estimation) if the saved block was deleted.
 * 3. First block in the draft as final fallback, or null if the draft has no blocks.
 */
export function resolveTargetBlockForRestoration(
  blocks: ScreenplayBlock[],
  saved: ProjectPagePosition | null,
  paginationResult?: PaginationResult | null
): ScreenplayBlock | null {
  if (!Array.isArray(blocks) || blocks.length === 0) return null;
  if (!saved) return null;

  // 1. Exact blockId match (stable identifier)
  const exact = blocks.find((b) => b.id === saved.blockId);
  if (exact) return exact;

  // 2. Fallback to saved pageNumber using PaginationResult if available
  const targetPage = Math.max(1, saved.pageNumber);
  if (paginationResult && Array.isArray(paginationResult.pages) && paginationResult.pages.length > 0) {
    const clampedIdx = Math.min(paginationResult.pages.length - 1, targetPage - 1);
    const pageObj = paginationResult.pages[clampedIdx];
    const firstSlot = pageObj?.slots?.find((s) => !s.isPresentationOnly) ?? pageObj?.slots?.[0];
    const firstBlockId = firstSlot?.blockId;
    if (firstBlockId) {
      const found = blocks.find((b) => b.id === firstBlockId);
      if (found) return found;
    }
  }

  // 3. Fallback to line-count estimation (54 lines/page)
  let linesSoFar = 0;
  for (const b of blocks) {
    const pageOfBlock = Math.floor(linesSoFar / 54) + 1;
    if (pageOfBlock >= targetPage) {
      return b;
    }
    const text = (b.text || '').trim();
    let charsPerLine = 60;
    if (b.type === 'dialogue') charsPerLine = 35;
    else if (b.type === 'character' || b.type === 'parenthetical') charsPerLine = 25;
    const lines = text.length > 0 ? Math.max(1, Math.ceil(text.length / charsPerLine)) : 1;
    linesSoFar += lines + 1;
  }

  return blocks[blocks.length - 1] || blocks[0];
}
