/**
 * avatarDescriptor.ts - Compact, validated DiceBear avatar descriptor model.
 *
 * Stores only style identifier, stable seed, and validated appearance options
 * rather than raw SVG strings.
 */

import {
  CURATED_AVATAR_STYLE_IDS,
  CuratedAvatarStyleId,
  isSupportedAvatarStyle,
} from './avatarRegistry';

export const AVATAR_DESCRIPTOR_VERSION = 1 as const;
export const DEFAULT_AVATAR_STYLE: CuratedAvatarStyleId = 'notionists';

const MAX_SEED_LENGTH = 128;
const HEX_COLOR_RE = /^[0-9a-fA-F]{6}$/;

export interface AvatarOptions {
  /** Optional 6-digit hex color (without '#') or 'transparent'. */
  backgroundColor?: string;
}

export interface AvatarDescriptor {
  version: typeof AVATAR_DESCRIPTOR_VERSION;
  style: CuratedAvatarStyleId;
  seed: string;
  options?: AvatarOptions;
}

/**
 * Deterministic 32-bit FNV-1a hash (returns unsigned 32-bit integer).
 * Used to derive stable default seeds from opaque account IDs (never emails).
 */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function sanitizeSeed(rawSeed: unknown): string | null {
  if (typeof rawSeed !== 'string') return null;
  const trimmed = rawSeed.trim();
  if (!trimmed || trimmed.length > MAX_SEED_LENGTH) return null;
  // Strip control characters
  const cleaned = trimmed.replace(/[\u0000-\u001F\u007F]/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

function sanitizeOptions(rawOptions: unknown): AvatarOptions | undefined {
  if (!rawOptions || typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
    return undefined;
  }
  const obj = rawOptions as Record<string, unknown>;
  const out: AvatarOptions = {};

  if (typeof obj.backgroundColor === 'string') {
    const bg = obj.backgroundColor.trim().replace(/^#/, '');
    if (bg === 'transparent' || HEX_COLOR_RE.test(bg)) {
      out.backgroundColor = bg.toLowerCase();
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Produces a deterministic default avatar descriptor bound to an opaque account ID
 * (or 'local' when signed out). Never uses email addresses as seeds.
 */
export function getDefaultAvatarDescriptor(accountId?: string | null): AvatarDescriptor {
  const scope = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : 'local';
  const h1 = fnv1a32(`akhar-avatar-v1:${scope}`);
  const h2 = fnv1a32(`akhar-avatar-style:${scope}`);
  const style =
    scope === 'local'
      ? DEFAULT_AVATAR_STYLE
      : CURATED_AVATAR_STYLE_IDS[h2 % CURATED_AVATAR_STYLE_IDS.length];

  return {
    version: AVATAR_DESCRIPTOR_VERSION,
    style,
    seed: `akhar-${h1.toString(16).padStart(8, '0')}`,
  };
}

/**
 * Generates a new stable random seed for the Randomise action.
 */
export function createRandomAvatarSeed(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `akhar-${hex}`;
  }
  const part1 = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  const part2 = Date.now().toString(16).slice(-8);
  return `akhar-${part1}${part2}`;
}

/**
 * Strict type guard for a valid AvatarDescriptor.
 */
export function isValidAvatarDescriptor(raw: unknown): raw is AvatarDescriptor {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== AVATAR_DESCRIPTOR_VERSION) return false;
  if (!isSupportedAvatarStyle(obj.style)) return false;
  if (!sanitizeSeed(obj.seed)) return false;
  if (obj.options !== undefined) {
    if (typeof obj.options !== 'object' || obj.options === null || Array.isArray(obj.options)) {
      return false;
    }
    const optObj = obj.options as Record<string, unknown>;
    for (const key of Object.keys(optObj)) {
      if (key !== 'backgroundColor') return false;
      if (optObj.backgroundColor !== undefined) {
        if (typeof optObj.backgroundColor !== 'string') return false;
        const bg = optObj.backgroundColor.trim().replace(/^#/, '');
        if (bg !== 'transparent' && !HEX_COLOR_RE.test(bg)) return false;
      }
    }
  }
  return true;
}

/**
 * Gracefully normalizes any persisted, legacy, or malformed avatar value
 * into a valid AvatarDescriptor.
 */
export function normalizeAvatarDescriptor(
  raw: unknown,
  fallbackAccountId?: string | null
): AvatarDescriptor {
  const fallback = getDefaultAvatarDescriptor(fallbackAccountId);

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fallback;
  }

  const obj = raw as Record<string, unknown>;
  const style = isSupportedAvatarStyle(obj.style) ? obj.style : fallback.style;
  const seed = sanitizeSeed(obj.seed) ?? fallback.seed;
  const options = sanitizeOptions(obj.options);

  const normalized: AvatarDescriptor = {
    version: AVATAR_DESCRIPTOR_VERSION,
    style,
    seed,
  };
  if (options) {
    normalized.options = options;
  }
  return normalized;
}

export function areAvatarDescriptorsEqual(
  a: AvatarDescriptor | null | undefined,
  b: AvatarDescriptor | null | undefined
): boolean {
  if (!a || !b) return false;
  return (
    a.version === b.version &&
    a.style === b.style &&
    a.seed === b.seed &&
    (a.options?.backgroundColor ?? '') === (b.options?.backgroundColor ?? '')
  );
}

/**
 * Generates a deterministic set of gallery seeds for a given style so users
 * can browse a consistent, visually distinct gallery of avatars.
 */
export function getGallerySeedsForStyle(
  style: CuratedAvatarStyleId,
  count = 12
): string[] {
  const seeds: string[] = [];
  for (let i = 1; i <= count; i++) {
    seeds.push(`akhar-gallery-${style}-${String(i).padStart(2, '0')}`);
  }
  return seeds;
}
