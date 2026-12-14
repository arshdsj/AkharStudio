/**
 * avatarRenderer.ts - Offline, deterministic, memoized DiceBear v11 renderer.
 *
 * Generates SVG data URIs locally using @dicebear/core and cached Style instances.
 * Never makes network requests and never injects raw SVG strings into the DOM.
 */

import { Avatar, type Style, type StyleDefinition } from '@dicebear/core';
import {
  AvatarDescriptor,
  normalizeAvatarDescriptor,
} from './avatarDescriptor';
import {
  getCachedAvatarStyle,
  loadAvatarStyle,
} from './avatarRegistry';

const MAX_CACHE_ENTRIES = 400;
const dataUriCache = new Map<string, string>();
const svgCache = new Map<string, string>();

function buildCacheKey(descriptor: AvatarDescriptor, size: number): string {
  const bg = descriptor.options?.backgroundColor ?? '';
  return `${descriptor.version}:${descriptor.style}:${descriptor.seed}:${bg}:${size}`;
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function buildDiceBearOptions(descriptor: AvatarDescriptor, size: number): Record<string, unknown> {
  const opts: Record<string, unknown> = {
    seed: descriptor.seed,
    size,
  };
  if (descriptor.options?.backgroundColor) {
    opts.backgroundColor = [descriptor.options.backgroundColor];
  }
  return opts;
}

function renderWithStyle(
  styleInstance: Style<StyleDefinition>,
  descriptor: AvatarDescriptor,
  size: number
): { dataUri: string; svg: string } {
  const key = buildCacheKey(descriptor, size);
  const cachedUri = dataUriCache.get(key);
  const cachedSvg = svgCache.get(key);
  if (cachedUri && cachedSvg) {
    return { dataUri: cachedUri, svg: cachedSvg };
  }

  const avatar = new Avatar(styleInstance, buildDiceBearOptions(descriptor, size));
  const svg = avatar.toString();
  const dataUri = avatar.toDataUri();

  setBounded(svgCache, key, svg);
  setBounded(dataUriCache, key, dataUri);
  return { dataUri, svg };
}

/**
 * Synchronously returns a cached or immediately-renderable Data URI if the
 * style definition is already loaded in memory; otherwise returns null.
 */
export function getAvatarDataUriSync(
  rawDescriptor: AvatarDescriptor | unknown,
  size = 64
): string | null {
  const descriptor = normalizeAvatarDescriptor(rawDescriptor);
  const key = buildCacheKey(descriptor, size);
  const cached = dataUriCache.get(key);
  if (cached) return cached;

  const styleInstance = getCachedAvatarStyle(descriptor.style);
  if (!styleInstance) return null;

  try {
    return renderWithStyle(styleInstance, descriptor, size).dataUri;
  } catch {
    return null;
  }
}

/**
 * Asynchronously loads the style definition (from local bundle) if needed
 * and returns a deterministic `data:image/svg+xml` URI.
 */
export async function renderAvatarDataUri(
  rawDescriptor: AvatarDescriptor | unknown,
  size = 64
): Promise<string> {
  const descriptor = normalizeAvatarDescriptor(rawDescriptor);
  const key = buildCacheKey(descriptor, size);
  const cached = dataUriCache.get(key);
  if (cached) return cached;

  const styleInstance = await loadAvatarStyle(descriptor.style);
  return renderWithStyle(styleInstance, descriptor, size).dataUri;
}

/**
 * Asynchronously renders and returns the raw SVG markup (primarily for
 * unit testing and validation; UI components use Data URIs via <img>).
 */
export async function renderAvatarSvg(
  rawDescriptor: AvatarDescriptor | unknown,
  size = 64
): Promise<string> {
  const descriptor = normalizeAvatarDescriptor(rawDescriptor);
  const key = buildCacheKey(descriptor, size);
  const cached = svgCache.get(key);
  if (cached) return cached;

  const styleInstance = await loadAvatarStyle(descriptor.style);
  return renderWithStyle(styleInstance, descriptor, size).svg;
}

export function clearAvatarRenderCache(): void {
  dataUriCache.clear();
  svgCache.clear();
}
