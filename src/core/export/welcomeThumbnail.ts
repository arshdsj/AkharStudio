/**
 * welcomeThumbnail.ts - Canonical Title-Page Thumbnail Generator & Persistent Cache (v2)
 *
 * Generates Welcome Screen project previews from the project's actual title page
 * (including custom title-page artwork, title, credit/basedOn, author, rights, contact,
 * and paper geometry) using the shared titlePageLayout model.
 *
 * Cache key bumped to v2 ('akhar_welcome_title_thumbnails_v2') so legacy v1
 * first-screenplay-page thumbnails cannot be mistaken for title-page thumbnails.
 */

import { PaperSize, RecentProject, ScriptProject } from '../../types/screenplay';
import {
  isValidTitleImageSource,
  resolveTitlePageModel,
  TitlePageModel,
} from './titlePageLayout';

export interface FirstPageThumbnail {
  projectId: string;
  revisionKey: string;
  metaKey: string;
  paperSize: PaperSize;
  titlePage: TitlePageModel;
  updatedAt: string;
}

const THUMBNAIL_STORAGE_KEY = 'akhar_welcome_title_thumbnails_v2';
const MAX_CACHED_THUMBNAILS = 50;

const memoryThumbnailCache = new Map<string, FirstPageThumbnail>();

function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function buildRecentMetaKey(
  rec: Pick<RecentProject, 'id' | 'title' | 'modifiedAt' | 'wordCount' | 'pageCount'>
): string {
  return `v2|${rec.id}|${rec.title || ''}|${rec.modifiedAt || ''}|${rec.wordCount ?? ''}|${rec.pageCount ?? ''}`;
}

export function buildProjectRevisionKey(project: ScriptProject): string {
  const m = project.metadata || {};
  const paperSize = project.settings?.paperSize || 'a4';
  const signature = [
    project.id,
    project.title || '',
    paperSize,
    m.title || '',
    m.author || '',
    m.basedOn || '',
    m.rights || '',
    m.contact || '',
    m.titleImageUrl || '',
  ].join('\n');
  return `v2|${project.id}|${paperSize}|${fnv1aHash(signature)}`;
}

function isValidTitlePageModel(tp: unknown): tp is TitlePageModel {
  if (!tp || typeof tp !== 'object') return false;
  const t = tp as Record<string, unknown>;
  if (typeof t.title !== 'string') return false;
  if (typeof t.creditLine !== 'string') return false;
  if (typeof t.author !== 'string') return false;
  if (typeof t.rights !== 'string') return false;
  if (typeof t.contact !== 'string') return false;
  if (t.paperSize !== 'a4' && t.paperSize !== 'letter') return false;
  if (t.titleImageUrl !== undefined && !isValidTitleImageSource(String(t.titleImageUrl))) {
    return false;
  }
  return true;
}

function isValidThumbnailEntry(entry: unknown): entry is FirstPageThumbnail {
  if (!entry || typeof entry !== 'object') return false;
  const e = entry as Record<string, unknown>;
  if (typeof e.projectId !== 'string' || !e.projectId) return false;
  if (typeof e.revisionKey !== 'string' || !e.revisionKey.startsWith('v2|')) return false;
  if (typeof e.metaKey !== 'string' || !e.metaKey.startsWith('v2|')) return false;
  if (e.paperSize !== 'a4' && e.paperSize !== 'letter') return false;
  if (!isValidTitlePageModel(e.titlePage)) return false;
  return true;
}

function readStorageMap(): Record<string, unknown> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(THUMBNAIL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      localStorage.removeItem(THUMBNAIL_STORAGE_KEY);
      return {};
    }
    return parsed as Record<string, unknown>;
  } catch {
    try {
      localStorage.removeItem(THUMBNAIL_STORAGE_KEY);
    } catch {
      // ignore
    }
    return {};
  }
}

function writeStorageMap(map: Record<string, FirstPageThumbnail>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const entries = Object.entries(map);
    if (entries.length > MAX_CACHED_THUMBNAILS) {
      entries.sort((a, b) => (b[1].updatedAt || '').localeCompare(a[1].updatedAt || ''));
      const trimmed: Record<string, FirstPageThumbnail> = {};
      for (const [k, v] of entries.slice(0, MAX_CACHED_THUMBNAILS)) {
        trimmed[k] = v;
      }
      localStorage.setItem(THUMBNAIL_STORAGE_KEY, JSON.stringify(trimmed));
    } else {
      localStorage.setItem(THUMBNAIL_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Reads a cached v2 title-page thumbnail if present, valid, and matching the RecentProject's metadata key.
 * Corrupted, legacy v1, or stale entries are automatically evicted.
 */
export function getCachedThumbnail(rec: RecentProject): FirstPageThumbnail | null {
  const expectedMetaKey = buildRecentMetaKey(rec);
  const mem = memoryThumbnailCache.get(rec.id);
  if (mem) {
    if (isValidThumbnailEntry(mem) && mem.metaKey === expectedMetaKey) {
      return mem;
    }
    memoryThumbnailCache.delete(rec.id);
  }

  const rawMap = readStorageMap();
  const candidate = rawMap[rec.id];
  if (!candidate) return null;

  if (!isValidThumbnailEntry(candidate) || candidate.metaKey !== expectedMetaKey) {
    delete rawMap[rec.id];
    const cleanMap: Record<string, FirstPageThumbnail> = {};
    for (const [k, v] of Object.entries(rawMap)) {
      if (isValidThumbnailEntry(v)) cleanMap[k] = v;
    }
    writeStorageMap(cleanMap);
    return null;
  }

  memoryThumbnailCache.set(rec.id, candidate);
  return candidate;
}

export function saveCachedThumbnail(thumbnail: FirstPageThumbnail): void {
  if (!isValidThumbnailEntry(thumbnail)) return;
  memoryThumbnailCache.set(thumbnail.projectId, thumbnail);
  const rawMap = readStorageMap();
  const cleanMap: Record<string, FirstPageThumbnail> = {};
  for (const [k, v] of Object.entries(rawMap)) {
    if (isValidThumbnailEntry(v)) cleanMap[k] = v;
  }
  cleanMap[thumbnail.projectId] = thumbnail;
  writeStorageMap(cleanMap);
}

/**
 * Invalidates cached thumbnail for a specific project (or all projects if omitted).
 */
export function invalidateProjectThumbnailCache(projectId?: string): void {
  if (!projectId) {
    memoryThumbnailCache.clear();
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(THUMBNAIL_STORAGE_KEY);
      } catch {
        // ignore
      }
    }
    return;
  }

  memoryThumbnailCache.delete(projectId);
  const rawMap = readStorageMap();
  if (projectId in rawMap) {
    delete rawMap[projectId];
    const cleanMap: Record<string, FirstPageThumbnail> = {};
    for (const [k, v] of Object.entries(rawMap)) {
      if (isValidThumbnailEntry(v)) cleanMap[k] = v;
    }
    writeStorageMap(cleanMap);
  }
}

/**
 * Generates a canonical title-page thumbnail from a full ScriptProject using the
 * shared TitlePageModel and paper geometry.
 */
export async function generateFirstPageThumbnail(
  project: ScriptProject,
  options?: {
    recentMeta?: RecentProject;
  }
): Promise<FirstPageThumbnail> {
  const paperSize: PaperSize = project.settings?.paperSize || 'a4';
  const revisionKey = buildProjectRevisionKey(project);
  const activeDraft =
    project.drafts?.find((d) => d.id === project.activeDraftId) || project.drafts?.[0];
  const metaKey = options?.recentMeta
    ? buildRecentMetaKey(options.recentMeta)
    : `v2|${project.id}|${project.title || ''}|${activeDraft?.modifiedAt || ''}|${options?.recentMeta?.wordCount ?? ''}|${options?.recentMeta?.pageCount ?? ''}`;

  const titlePage = resolveTitlePageModel(project.metadata, {
    fallbackTitle: project.title,
    paperSize,
  });

  const thumbnail: FirstPageThumbnail = {
    projectId: project.id,
    revisionKey,
    metaKey,
    paperSize,
    titlePage,
    updatedAt: new Date().toISOString(),
  };

  saveCachedThumbnail(thumbnail);
  return thumbnail;
}
