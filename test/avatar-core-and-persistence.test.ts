import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  AVATAR_DESCRIPTOR_VERSION,
  AvatarDescriptor,
  createRandomAvatarSeed,
  getDefaultAvatarDescriptor,
  isValidAvatarDescriptor,
  normalizeAvatarDescriptor,
} from '../src/core/avatar/avatarDescriptor';
import {
  AVATAR_STYLE_METADATA,
  CURATED_AVATAR_STYLE_IDS,
  isSupportedAvatarStyle,
} from '../src/core/avatar/avatarRegistry';
import {
  clearAvatarRenderCache,
  getAvatarDataUriSync,
  renderAvatarDataUri,
  renderAvatarSvg,
} from '../src/core/avatar/avatarRenderer';
import { DatabaseManager } from '../src/main/database/DatabaseManager';

describe('DiceBear Avatar Core & Persistence', () => {
  let tempDir: string;

  beforeEach(() => {
    clearAvatarRenderCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-avatar-test-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('renders deterministic SVGs and Data URIs for all curated styles offline', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('Network access is forbidden during offline avatar rendering');
    });

    expect(CURATED_AVATAR_STYLE_IDS.length).toBeGreaterThanOrEqual(8);
    expect(CURATED_AVATAR_STYLE_IDS.length).toBeLessThanOrEqual(12);

    for (const style of CURATED_AVATAR_STYLE_IDS) {
      const descriptor: AvatarDescriptor = {
        version: AVATAR_DESCRIPTOR_VERSION,
        style,
        seed: 'akhar-deterministic-seed-42',
      };

      const svg1 = await renderAvatarSvg(descriptor, 64);
      const svg2 = await renderAvatarSvg(descriptor, 64);
      const uri1 = await renderAvatarDataUri(descriptor, 64);
      const uri2 = await renderAvatarDataUri(descriptor, 64);

      expect(svg1).toContain('<svg');
      expect(svg1).toBe(svg2);
      expect(uri1.startsWith('data:image/svg+xml')).toBe(true);
      expect(uri1).toBe(uri2);

      // Once loaded, synchronous cache lookup succeeds immediately
      expect(getAvatarDataUriSync(descriptor, 64)).toBe(uri1);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('records verified license and creator metadata for every curated style', () => {
    expect(AVATAR_STYLE_METADATA).toHaveLength(CURATED_AVATAR_STYLE_IDS.length);
    for (const meta of AVATAR_STYLE_METADATA) {
      expect(isSupportedAvatarStyle(meta.id)).toBe(true);
      expect(meta.label.trim().length).toBeGreaterThan(0);
      expect(meta.creator.trim().length).toBeGreaterThan(0);
      expect(meta.licenseName.trim().length).toBeGreaterThan(0);
      expect(meta.licenseUrl).toMatch(/^https:\/\//);
    }
  });

  it('validates and safely normalizes invalid style identifiers, malformed descriptors, and legacy letter avatars', () => {
    expect(isValidAvatarDescriptor(null)).toBe(false);
    expect(isValidAvatarDescriptor('A')).toBe(false);
    expect(isValidAvatarDescriptor({ style: 'unknown-style', seed: 'abc', version: 1 })).toBe(false);
    expect(
      isValidAvatarDescriptor({
        version: 1,
        style: 'notionists',
        seed: 'abc',
        options: { backgroundColor: 'javascript:alert(1)' },
      })
    ).toBe(false);

    // Legacy letter-based avatar object or raw initial string falls back gracefully
    const fromLetter = normalizeAvatarDescriptor('A', 'user-123');
    const fromLegacyObj = normalizeAvatarDescriptor({ type: 'letter', initial: 'A' }, 'user-123');
    const fromInvalidStyle = normalizeAvatarDescriptor({ version: 1, style: 'not-real', seed: 'x' }, 'user-123');

    expect(isValidAvatarDescriptor(fromLetter)).toBe(true);
    expect(isValidAvatarDescriptor(fromLegacyObj)).toBe(true);
    expect(isValidAvatarDescriptor(fromInvalidStyle)).toBe(true);
    expect(fromLetter).toEqual(getDefaultAvatarDescriptor('user-123'));
    expect(fromInvalidStyle.seed).toBe('x');
    expect(isSupportedAvatarStyle(fromInvalidStyle.style)).toBe(true);
  });

  it('generates deterministic account-bound default avatars without using email addresses', () => {
    const defA1 = getDefaultAvatarDescriptor('user-abc-123');
    const defA2 = getDefaultAvatarDescriptor('user-abc-123');
    const defB = getDefaultAvatarDescriptor('user-xyz-789');
    const defLocal = getDefaultAvatarDescriptor(null);

    expect(defA1).toEqual(defA2);
    expect(defA1.seed).not.toBe(defB.seed);
    expect(defA1.seed).not.toContain('@');
    expect(defLocal.seed).not.toContain('@');
  });

  it('generates distinct stable random seeds when randomising', () => {
    const seeds = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const seed = createRandomAvatarSeed();
      expect(seed).toMatch(/^akhar-[a-f0-9]+$/);
      seeds.add(seed);
    }
    expect(seeds.size).toBe(20);
  });

  it('persists avatar selection across DatabaseManager restarts and isolates accounts', () => {
    const db1 = new DatabaseManager(tempDir);

    // Existing users without a saved avatar receive a deterministic default
    const defaultA = db1.getAccountAvatar('account-A');
    expect(defaultA).toEqual(getDefaultAvatarDescriptor('account-A'));

    // Save custom avatar for account-A
    const chosenA: AvatarDescriptor = {
      version: AVATAR_DESCRIPTOR_VERSION,
      style: 'lorelei',
      seed: 'akhar-custom-a-001',
    };
    const savedA = db1.setAccountAvatar(chosenA, 'account-A');
    expect(savedA).toEqual(chosenA);

    // Account-B and signed-out ('local') remain completely isolated
    expect(db1.getAccountAvatar('account-B')).toEqual(getDefaultAvatarDescriptor('account-B'));
    expect(db1.getAccountAvatar(null)).toEqual(getDefaultAvatarDescriptor(null));

    // Save different avatar for account-B
    const chosenB: AvatarDescriptor = {
      version: AVATAR_DESCRIPTOR_VERSION,
      style: 'bottts',
      seed: 'akhar-custom-b-002',
    };
    db1.setAccountAvatar(chosenB, 'account-B');
    db1.close();

    // Simulate application restart by reopening DatabaseManager on the same directory
    const db2 = new DatabaseManager(tempDir);
    expect(db2.getAccountAvatar('account-A')).toEqual(chosenA);
    expect(db2.getAccountAvatar('account-B')).toEqual(chosenB);
    expect(db2.getAccountAvatar(null)).toEqual(getDefaultAvatarDescriptor(null));
    db2.close();
  });
});
