/**
 * avatarRegistry.ts - Curated DiceBear v11 avatar style registry and lazy loader.
 *
 * Every style is bundled locally via @dicebear/styles and loaded on demand
 * without any network requests.
 */

import { Style, type StyleDefinition } from '@dicebear/core';

export const CURATED_AVATAR_STYLE_IDS = [
  'notionists',
  'lorelei',
  'open-peeps',
  'adventurer',
  'micah',
  'personas',
  'croodles',
  'avataaars',
  'bottts',
  'thumbs',
] as const;

export type CuratedAvatarStyleId = (typeof CURATED_AVATAR_STYLE_IDS)[number];

export interface AvatarStyleMetadata {
  readonly id: CuratedAvatarStyleId;
  readonly label: string;
  readonly description: string;
  readonly creator: string;
  readonly licenseName: string;
  readonly licenseUrl: string;
  readonly sourceUrl: string;
}

export const AVATAR_STYLE_METADATA: readonly AvatarStyleMetadata[] = [
  {
    id: 'notionists',
    label: 'Notionists',
    description: 'Clean monochrome editorial portraits',
    creator: 'Zoish',
    licenseName: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://heyzoish.gumroad.com/l/notionists',
  },
  {
    id: 'lorelei',
    label: 'Lorelei',
    description: 'Expressive minimalist line-art faces',
    creator: 'Lisa Wischofsky',
    licenseName: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://www.figma.com/community/file/1198749693280469639',
  },
  {
    id: 'open-peeps',
    label: 'Open Peeps',
    description: 'Hand-drawn editorial character busts',
    creator: 'Pablo Stanley',
    licenseName: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://www.openpeeps.com/',
  },
  {
    id: 'adventurer',
    label: 'Adventurer',
    description: 'Warm illustrated character portraits',
    creator: 'Lisa Wischofsky',
    licenseName: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://www.figma.com/community/file/1184595184137881796',
  },
  {
    id: 'micah',
    label: 'Micah',
    description: 'Geometric modern studio portraits',
    creator: 'Micah Lanier',
    licenseName: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://www.figma.com/community/file/829741575478342595',
  },
  {
    id: 'personas',
    label: 'Personas',
    description: 'Soft-toned contemporary characters',
    creator: 'Draftbit',
    licenseName: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://personas.draftbit.com/',
  },
  {
    id: 'croodles',
    label: 'Croodles',
    description: 'Playful sketchbook doodle portraits',
    creator: 'vijay verma',
    licenseName: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://www.figma.com/community/file/966199982810283152',
  },
  {
    id: 'avataaars',
    label: 'Avataaars',
    description: 'Classic customizable vector avatars',
    creator: 'Pablo Stanley',
    licenseName: 'Free for personal and commercial use',
    licenseUrl: 'https://avataaars.com/',
    sourceUrl: 'https://avataaars.com/',
  },
  {
    id: 'bottts',
    label: 'Bottts',
    description: 'Friendly mechanical robot characters',
    creator: 'Pablo Stanley',
    licenseName: 'Free for personal and commercial use',
    licenseUrl: 'https://bottts.com/',
    sourceUrl: 'https://bottts.com/',
  },
  {
    id: 'thumbs',
    label: 'Thumbs',
    description: 'Bold abstract expressive shapes',
    creator: 'DiceBear',
    licenseName: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://www.dicebear.com',
  },
] as const;

const METADATA_BY_ID: ReadonlyMap<CuratedAvatarStyleId, AvatarStyleMetadata> = new Map(
  AVATAR_STYLE_METADATA.map((item) => [item.id, item])
);

const STYLE_LOADERS: Record<CuratedAvatarStyleId, () => Promise<{ default: unknown }>> = {
  notionists: () => import('@dicebear/styles/notionists.json'),
  lorelei: () => import('@dicebear/styles/lorelei.json'),
  'open-peeps': () => import('@dicebear/styles/open-peeps.json'),
  adventurer: () => import('@dicebear/styles/adventurer.json'),
  micah: () => import('@dicebear/styles/micah.json'),
  personas: () => import('@dicebear/styles/personas.json'),
  croodles: () => import('@dicebear/styles/croodles.json'),
  avataaars: () => import('@dicebear/styles/avataaars.json'),
  bottts: () => import('@dicebear/styles/bottts.json'),
  thumbs: () => import('@dicebear/styles/thumbs.json'),
};

const styleCache = new Map<CuratedAvatarStyleId, Style<StyleDefinition>>();
const inflightLoads = new Map<CuratedAvatarStyleId, Promise<Style<StyleDefinition>>>();

export function isSupportedAvatarStyle(value: unknown): value is CuratedAvatarStyleId {
  return typeof value === 'string' && METADATA_BY_ID.has(value as CuratedAvatarStyleId);
}

export function getAvatarStyleMetadata(styleId: CuratedAvatarStyleId): AvatarStyleMetadata {
  return METADATA_BY_ID.get(styleId) ?? AVATAR_STYLE_METADATA[0];
}

export function getCachedAvatarStyle(styleId: CuratedAvatarStyleId): Style<StyleDefinition> | null {
  return styleCache.get(styleId) ?? null;
}

export async function loadAvatarStyle(styleId: CuratedAvatarStyleId): Promise<Style<StyleDefinition>> {
  const cached = styleCache.get(styleId);
  if (cached) return cached;

  const inflight = inflightLoads.get(styleId);
  if (inflight) return inflight;

  const loader = STYLE_LOADERS[styleId];
  const promise = loader()
    .then((mod) => {
      const parsed = new Style(mod.default as StyleDefinition);
      styleCache.set(styleId, parsed);
      inflightLoads.delete(styleId);
      return parsed;
    })
    .catch((err) => {
      inflightLoads.delete(styleId);
      throw err;
    });

  inflightLoads.set(styleId, promise);
  return promise;
}
