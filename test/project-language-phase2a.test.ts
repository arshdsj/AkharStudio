/**
 * project-language-phase2a.test.ts - Phase 2A Project Language & Default Language Persistence Tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  DEFAULT_PROJECT_LANGUAGE,
  isValidProjectLanguage,
  normalizeProjectLanguage,
  createDefaultProject,
  validateScriptProject,
} from '../src/core/model/ProjectModel';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import {
  createProjectSnapshot,
  chunkSnapshot,
  assembleSnapshotFromChunks,
  verifySnapshotIntegrity,
} from '../src/main/cloud/ProjectSnapshotManager';
import { ScriptProject, ProjectLanguage } from '../src/types/screenplay';
import { FileSystemManager } from '../src/core/storage/FileSystemManager';
import { exportProjectBundle, importProjectBundle } from '../src/core/storage/projectBundle';

describe('Phase 2A: Project Language Domain, Normalization, & Persistence', () => {
  let tempDir: string;
  let dbManager: DatabaseManager;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-lang-p2a-'));
    dbManager = new DatabaseManager(tempDir, 'test_lang.db');
  });

  afterEach(() => {
    if (dbManager) {
      dbManager.close();
    }
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe('1. Language Type Guard & Normalization Helper', () => {
    it('validates canonical BCP-47 ProjectLanguage values strictly', () => {
      expect(isValidProjectLanguage('pa-Guru')).toBe(true);
      expect(isValidProjectLanguage('hi-Deva')).toBe(true);
      expect(isValidProjectLanguage('en')).toBe(true);

      expect(isValidProjectLanguage('pa')).toBe(false);
      expect(isValidProjectLanguage('hi')).toBe(false);
      expect(isValidProjectLanguage('mixed')).toBe(false);
      expect(isValidProjectLanguage('')).toBe(false);
      expect(isValidProjectLanguage(null)).toBe(false);
      expect(isValidProjectLanguage(undefined)).toBe(false);
    });

    it('maps every legacy and canonical language identifier accurately', () => {
      expect(normalizeProjectLanguage('pa')).toBe('pa-Guru');
      expect(normalizeProjectLanguage('pa-Guru')).toBe('pa-Guru');
      expect(normalizeProjectLanguage('hi')).toBe('hi-Deva');
      expect(normalizeProjectLanguage('hi-Deva')).toBe('hi-Deva');
      expect(normalizeProjectLanguage('en')).toBe('en');
    });

    it('handles missing, null, undefined, and invalid values safely with fallback', () => {
      expect(normalizeProjectLanguage(undefined)).toBe(DEFAULT_PROJECT_LANGUAGE);
      expect(normalizeProjectLanguage(null)).toBe(DEFAULT_PROJECT_LANGUAGE);
      expect(normalizeProjectLanguage('')).toBe(DEFAULT_PROJECT_LANGUAGE);
      expect(normalizeProjectLanguage('fr-FR')).toBe(DEFAULT_PROJECT_LANGUAGE);
      expect(normalizeProjectLanguage(123)).toBe(DEFAULT_PROJECT_LANGUAGE);
      expect(normalizeProjectLanguage('invalid', 'hi-Deva')).toBe('hi-Deva');
    });
  });

  describe('2. Legacy Project Validation & "mixed" Handling', () => {
    it('migrates legacy short codes ("pa", "hi", "en") during validateScriptProject()', () => {
      const makeLegacy = (lang: unknown, text: string) => ({
        ...createDefaultProject(),
        settings: {
          paperSize: 'a4',
          contdSetting: 'none',
          language: lang,
          spellcheck: false,
        },
        drafts: [
          {
            id: 'd1',
            name: 'Master Draft',
            isMain: true,
            createdAt: '2026-01-01T00:00:00.000Z',
            modifiedAt: '2026-01-01T00:00:00.000Z',
            blocks: [{ id: 'b1', type: 'dialogue', text }],
          },
        ],
      });

      const paProj = validateScriptProject(makeLegacy('pa', 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ'));
      expect(paProj.settings.language).toBe('pa-Guru');

      const hiProj = validateScriptProject(makeLegacy('hi', 'नमस्ते दुनिया'));
      expect(hiProj.settings.language).toBe('hi-Deva');

      const enProj = validateScriptProject(makeLegacy('en', 'Hello world'));
      expect(enProj.settings.language).toBe('en');
    });

    it('infers dominant script for legacy "mixed" projects and preserves legacyLanguage metadata', () => {
      const mixedDeva = {
        ...createDefaultProject(),
        settings: {
          paperSize: 'a4',
          contdSetting: 'none',
          language: 'mixed',
          spellcheck: false,
        },
        drafts: [
          {
            id: 'd1',
            name: 'Master Draft',
            isMain: true,
            createdAt: '2026-01-01T00:00:00.000Z',
            modifiedAt: '2026-01-01T00:00:00.000Z',
            blocks: [{ id: 'b1', type: 'dialogue', text: 'यह पूरी तरह से हिन्दी संवाद है।' }],
          },
        ],
      };

      const validatedDeva = validateScriptProject(mixedDeva);
      expect(validatedDeva.settings.language).toBe('hi-Deva');
      expect(validatedDeva.settings.legacyLanguage).toBe('mixed');
      expect(validatedDeva.drafts[0].blocks[0].text).toBe('यह पूरी तरह से हिन्दी संवाद है।');

      const balancedMixed = {
        ...createDefaultProject(),
        settings: {
          paperSize: 'a4',
          contdSetting: 'none',
          language: 'mixed',
          spellcheck: false,
        },
        drafts: [
          {
            id: 'd1',
            name: 'Master Draft',
            isMain: true,
            createdAt: '2026-01-01T00:00:00.000Z',
            modifiedAt: '2026-01-01T00:00:00.000Z',
            blocks: [{ id: 'b1', type: 'dialogue', text: 'नमस्ते Hello ਪੰਜਾਬੀ' }],
          },
        ],
      };

      const validatedBalanced = validateScriptProject(balancedMixed);
      expect(validatedBalanced.settings.language).toBe('pa-Guru');
      expect(validatedBalanced.settings.legacyLanguage).toBe('mixed');
      expect(validatedBalanced.drafts[0].blocks[0].text).toBe('नमस्ते Hello ਪੰਜਾਬੀ');

      // Repeated validation of already-migrated projects must remain idempotent
      const revalidatedDeva = validateScriptProject(validatedDeva);
      expect(revalidatedDeva.settings.language).toBe('hi-Deva');
      expect(revalidatedDeva.settings.legacyLanguage).toBe('mixed');
      const revalidatedBalanced = validateScriptProject(validatedBalanced);
      expect(revalidatedBalanced.settings.language).toBe('pa-Guru');
      expect(revalidatedBalanced.settings.legacyLanguage).toBe('mixed');
    });

    it('leaves existing document blocks byte-for-byte unchanged during normalization', () => {
      const originalBlocks = [
        { id: 'b1', type: 'scene_heading' as const, text: 'INT. कमरे में - NIGHT' },
        { id: 'b2', type: 'action' as const, text: 'ਸਵੇਰ ਦਾ ਸਮਾਂ ਹੈ. Hello!' },
        { id: 'b3', type: 'dialogue' as const, text: 'क्या हाल है?' },
      ];
      const raw = {
        ...createDefaultProject(),
        settings: {
          paperSize: 'a4',
          contdSetting: 'none',
          language: 'hi',
          spellcheck: false,
        },
        drafts: [
          {
            id: 'd1',
            name: 'Master Draft',
            isMain: true,
            createdAt: '2026-01-01T00:00:00.000Z',
            modifiedAt: '2026-01-01T00:00:00.000Z',
            blocks: JSON.parse(JSON.stringify(originalBlocks)),
          },
        ],
      };

      const validated = validateScriptProject(raw);
      expect(validated.settings.language).toBe('hi-Deva');
      expect(validated.drafts[0].blocks).toEqual(originalBlocks);
    });
  });

  describe('3. Default Language Persistence & Project Inheritance', () => {
    it('falls back to pa-Guru initially when no preference is stored', () => {
      expect(dbManager.getDefaultProjectLanguage()).toBe('pa-Guru');
    });

    it('saves and retrieves all three Default Language values and rejects invalid values', () => {
      const langs: ProjectLanguage[] = ['pa-Guru', 'hi-Deva', 'en'];
      for (const lang of langs) {
        expect(dbManager.setDefaultProjectLanguage(lang)).toBe(lang);
        expect(dbManager.getDefaultProjectLanguage()).toBe(lang);
      }

      expect(() => dbManager.setDefaultProjectLanguage('fr' as unknown as ProjectLanguage)).toThrow();
      expect(() => dbManager.setDefaultProjectLanguage('pa' as unknown as ProjectLanguage)).toThrow();
      expect(dbManager.getDefaultProjectLanguage()).toBe('en');
    });

    it('creates new projects using the saved Default Language without modifying existing projects', () => {
      // 1. Create a Punjabi project under initial default
      const proj1 = dbManager.createProject();
      expect(proj1.settings.language).toBe('pa-Guru');

      // 2. Change default to Hindi and create a second project
      dbManager.setDefaultProjectLanguage('hi-Deva');
      const proj2 = dbManager.createProject();
      expect(proj2.settings.language).toBe('hi-Deva');

      // 3. Change default to English and create a third project
      dbManager.setDefaultProjectLanguage('en');
      const proj3 = dbManager.createProject();
      expect(proj3.settings.language).toBe('en');

      // 4. Existing projects must retain their own languages
      expect(dbManager.getProject(proj1.id)?.settings.language).toBe('pa-Guru');
      expect(dbManager.getProject(proj2.id)?.settings.language).toBe('hi-Deva');
      expect(dbManager.getProject(proj3.id)?.settings.language).toBe('en');
    });

    it('preserves original language on imported projects regardless of current Default Language', () => {
      dbManager.setDefaultProjectLanguage('en');

      const importedHindi: ScriptProject = {
        ...createDefaultProject('hi-Deva'),
        id: 'imported-hi-1',
        title: 'Imported Hindi Script',
      };
      const saved = dbManager.importProject(importedHindi);
      expect(saved.settings.language).toBe('hi-Deva');
      expect(dbManager.getProject('imported-hi-1')?.settings.language).toBe('hi-Deva');
    });

    it('preserves project language through save/load and Appwrite snapshot serialization', () => {
      const proj = dbManager.createProject(createDefaultProject('hi-Deva'));
      proj.settings.language = 'en';
      proj.revision += 1;
      dbManager.saveProject(proj);

      const reloaded = dbManager.getProject(proj.id);
      expect(reloaded).not.toBeNull();
      expect(reloaded!.settings.language).toBe('en');

      // Verify Appwrite snapshot serialization & chunk reassembly
      const snapshot = createProjectSnapshot(reloaded!);
      expect(snapshot.project.settings.language).toBe('en');
      const chunks = chunkSnapshot(snapshot);
      const reassembled = assembleSnapshotFromChunks(chunks);
      expect(verifySnapshotIntegrity(reassembled).valid).toBe(true);
      expect(reassembled.project.settings.language).toBe('en');
    });
  });

  describe('4. Fountain & .scriptproject Import Language Handling', () => {
    it('assigns persisted default language ("hi-Deva" / "en") when importing .fountain without language metadata', async () => {
      const fsManager = new FileSystemManager(tempDir);
      const fountainPath = path.join(tempDir, 'sample.fountain');
      fs.writeFileSync(
        fountainPath,
        'Title: Sample Script\nAuthor: Writer\n\nINT. ROOM - NIGHT\n\nAction line.\n',
        'utf-8'
      );

      dbManager.setDefaultProjectLanguage('hi-Deva');
      const openedHindi = await fsManager.openProject(
        fountainPath,
        dbManager.getDefaultProjectLanguage()
      );
      expect(openedHindi.settings.language).toBe('hi-Deva');

      dbManager.setDefaultProjectLanguage('en');
      const openedEnglish = await fsManager.openProject(
        fountainPath,
        dbManager.getDefaultProjectLanguage()
      );
      expect(openedEnglish.settings.language).toBe('en');
    });

    it('preserves explicit trustworthy language metadata in .fountain and ignores invalid values', async () => {
      const fsManager = new FileSystemManager(tempDir);
      const explicitPath = path.join(tempDir, 'explicit.fountain');
      fs.writeFileSync(
        explicitPath,
        'Title: Hindi Script\nLanguage: hi-Deva\n\nINT. STUDIO - DAY\n\nनमस्ते\n',
        'utf-8'
      );

      dbManager.setDefaultProjectLanguage('en');
      const openedExplicit = await fsManager.openProject(
        explicitPath,
        dbManager.getDefaultProjectLanguage()
      );
      expect(openedExplicit.settings.language).toBe('hi-Deva');

      const invalidPath = path.join(tempDir, 'invalid-lang.fountain');
      fs.writeFileSync(
        invalidPath,
        'Title: Unknown Lang\nLanguage: klingon\n\nINT. STUDIO - DAY\n\nHello\n',
        'utf-8'
      );
      const openedFallback = await fsManager.openProject(
        invalidPath,
        dbManager.getDefaultProjectLanguage()
      );
      expect(openedFallback.settings.language).toBe('en');
    });

    it('preserves original language when importing .scriptproject regardless of current default', async () => {
      const fsManager = new FileSystemManager(tempDir);
      const sourceProj = createDefaultProject('hi-Deva');
      sourceProj.title = 'Hindi Bundle';
      const bundlePath = path.join(tempDir, 'hindi.scriptproject');
      fs.writeFileSync(bundlePath, exportProjectBundle(sourceProj), 'utf-8');

      dbManager.setDefaultProjectLanguage('en');
      const opened = await fsManager.openProject(
        bundlePath,
        dbManager.getDefaultProjectLanguage()
      );
      expect(opened.settings.language).toBe('hi-Deva');

      const parsedBundle = importProjectBundle(exportProjectBundle(sourceProj), true);
      expect(parsedBundle.settings.language).toBe('hi-Deva');
      const imported = dbManager.importProject(parsedBundle);
      expect(imported.settings.language).toBe('hi-Deva');
    });
  });
});
