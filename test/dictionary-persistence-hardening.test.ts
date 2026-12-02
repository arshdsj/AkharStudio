// @vitest-environment jsdom
/**
 * dictionary-persistence-hardening.test.ts
 *
 * Comprehensive verification for Phase 3 Dictionary Persistence Hardening:
 * 1. DatabaseManager SQLite schema migrations & CRUD
 * 2. Idempotent legacy localStorage migration & malformed data protection
 * 3. Persistence across application restart & immediate engine lookup
 * 4. .akharbackup export & restore (including backwards compatibility with older backups)
 * 5. .scriptproject isolation (guarantee global dictionary is not in project bundles)
 * 6. Subscription & change notifications
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import Database from 'better-sqlite3';
import { DatabaseManager, getMatchingNativeBinding } from '../src/main/database/DatabaseManager';
import { CustomDictionary, CustomDictionaryEntry } from '../src/core/transliteration/customDictionary';
import { GurmukhiTransliterator } from '../src/core/transliteration/engine';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { exportProjectBundle, importProjectBundle } from '../src/core/storage/projectBundle';

function openRawDb(dbPath: string): Database.Database {
  const nativeBinding = getMatchingNativeBinding();
  return new Database(dbPath, nativeBinding ? { nativeBinding } : {});
}

describe('Phase 3 — Dictionary Persistence Hardening', () => {
  let tempDir: string;
  let dbManager: DatabaseManager;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar_dict_test_'));
    dbManager = new DatabaseManager(tempDir, 'test_akhar.db');
  });

  afterEach(() => {
    try {
      dbManager.close();
    } catch {
      // ignore
    }
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // 1. DatabaseManager SQLite Schema & CRUD
  // =========================================================================
  describe('1. SQLite Schema Migration & CRUD Operations', () => {
    it('applies Migration 2 and creates custom_dictionary table and indexes', () => {
      const rawDb = openRawDb(path.join(tempDir, 'test_akhar.db'));
      try {
        const migrations = rawDb
          .prepare('SELECT version, description FROM schema_migrations ORDER BY version ASC')
          .all() as Array<{ version: number; description: string }>;

        expect(migrations.some((m) => m.version === 2)).toBe(true);

        const tableInfo = rawDb
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='custom_dictionary'")
          .get() as { name: string } | undefined;
        expect(tableInfo?.name).toBe('custom_dictionary');

        const indexes = rawDb
          .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='custom_dictionary'")
          .all() as Array<{ name: string }>;
        const indexNames = indexes.map((i) => i.name);
        expect(indexNames).toContain('idx_custom_dict_gurmukhi');
        expect(indexNames).toContain('idx_custom_dict_created_at');
      } finally {
        rawDb.close();
      }
    });

    it('performs CRUD operations correctly', () => {
      const entry: CustomDictionaryEntry = {
        id: 'dict_test_001',
        gurmukhi: 'ਸਤਿ ਸ਼੍ਰੀ ਅਕਾਲ',
        aliases: ['satshriakal', 'ssa'],
        notes: 'Traditional greeting',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      };

      // Create
      dbManager.saveCustomDictionaryEntry(entry);

      // Read
      const retrieved = dbManager.getCustomDictionaryEntry('dict_test_001');
      expect(retrieved).not.toBeNull();
      expect(retrieved?.gurmukhi).toBe('ਸਤਿ ਸ਼੍ਰੀ ਅਕਾਲ');
      expect(retrieved?.aliases).toEqual(['satshriakal', 'ssa']);
      expect(retrieved?.notes).toBe('Traditional greeting');

      // Update
      const updatedEntry: CustomDictionaryEntry = {
        ...entry,
        gurmukhi: 'ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ',
        aliases: ['satshriakal', 'ssa', 'sat'],
        notes: 'Updated spelling',
        updatedAt: 1700000050000,
      };
      dbManager.saveCustomDictionaryEntry(updatedEntry);

      const retrievedUpdated = dbManager.getCustomDictionaryEntry('dict_test_001');
      expect(retrievedUpdated?.gurmukhi).toBe('ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ');
      expect(retrievedUpdated?.aliases).toEqual(['satshriakal', 'ssa', 'sat']);
      expect(retrievedUpdated?.notes).toBe('Updated spelling');

      // List all
      const all = dbManager.getCustomDictionaryEntries();
      expect(all.length).toBe(1);
      expect(all[0].id).toBe('dict_test_001');

      // Delete
      const deleted = dbManager.deleteCustomDictionaryEntry('dict_test_001');
      expect(deleted).toBe(true);
      expect(dbManager.getCustomDictionaryEntry('dict_test_001')).toBeNull();
      expect(dbManager.getCustomDictionaryEntries().length).toBe(0);
    });

    it('saves batch entries transactionally and reports metrics', () => {
      const entries: CustomDictionaryEntry[] = [
        {
          id: 'b1',
          gurmukhi: 'ਕਿੱਦਾਂ',
          aliases: ['kiddan', 'kidaan'],
          notes: 'Slang greeting',
          createdAt: 100,
          updatedAt: 100,
        },
        {
          id: 'b2',
          gurmukhi: 'ਜੀਤ',
          aliases: ['jeet'],
          createdAt: 200,
          updatedAt: 200,
        },
        // Malformed entry (missing aliases)
        {
          id: 'b3_invalid',
          gurmukhi: 'ਗਲਤ',
          aliases: [],
          createdAt: 300,
          updatedAt: 300,
        },
      ];

      const res = dbManager.saveCustomDictionaryEntriesBatch(entries);
      expect(res.inserted).toBe(2);
      expect(res.failed).toBe(1);

      const all = dbManager.getCustomDictionaryEntries();
      expect(all.length).toBe(2);
    });
  });

  // =========================================================================
  // 2. Legacy Migration & Idempotency
  // =========================================================================
  describe('2. Legacy localStorage Migration & Idempotency', () => {
    let mockStorage: Record<string, string>;

    beforeEach(() => {
      mockStorage = {};
      vi.stubGlobal('localStorage', {
        getItem: vi.fn((key: string) => mockStorage[key] || null),
        setItem: vi.fn((key: string, val: string) => {
          mockStorage[key] = String(val);
        }),
        removeItem: vi.fn((key: string) => {
          delete mockStorage[key];
        }),
        clear: vi.fn(() => {
          mockStorage = {};
        }),
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('sanitizes legacy entries and rejects malformed records', () => {
      // Valid entry
      const valid = CustomDictionary.sanitizeLegacyEntry({
        id: 'legacy_1',
        gurmukhi: 'ਰੰਧਾਵਾ',
        aliases: ['Randhawa ', 'randhawa'],
        notes: 'Family name',
      });
      expect(valid).not.toBeNull();
      expect(valid?.gurmukhi).toBe('ਰੰਧਾਵਾ');
      expect(valid?.aliases).toEqual(['randhawa']); // deduplicated and lowercased
      expect(valid?.notes).toBe('Family name');

      // Malformed entries
      expect(CustomDictionary.sanitizeLegacyEntry(null)).toBeNull();
      expect(CustomDictionary.sanitizeLegacyEntry({})).toBeNull();
      expect(CustomDictionary.sanitizeLegacyEntry({ gurmukhi: '' })).toBeNull();
      expect(CustomDictionary.sanitizeLegacyEntry({ gurmukhi: 'ਕੋਈ', aliases: [] })).toBeNull();
      expect(CustomDictionary.sanitizeLegacyEntry({ gurmukhi: 'ਕੋਈ', aliases: [''] })).toBeNull();
      expect(CustomDictionary.sanitizeLegacyEntry({ gurmukhi: 123, aliases: ['test'] })).toBeNull();
    });

    it('performs idempotent first-run migration from localStorage into SQLite', async () => {
      // Setup legacy localStorage data with valid and mixed malformed records
      const legacyData = [
        { id: 'leg_1', gurmukhi: 'ਹਾਂਜੀ', aliases: ['hanji'], notes: 'Affirmation' },
        { id: 'leg_2', gurmukhi: 'ਚੰਗਾ', aliases: ['changa'] },
        { id: 'bad_1', gurmukhi: '', aliases: ['bad'] }, // malformed: empty gurmukhi
        { id: 'bad_2', gurmukhi: 'ਗਲਤ', aliases: [] }, // malformed: no alias
      ];
      mockStorage[CustomDictionary.STORAGE_KEY] = JSON.stringify(legacyData);

      // Create mock Electron API that bridges to test dbManager
      const mockElectronAPI = {
        getCustomDictionaryEntries: vi.fn(async () => dbManager.getCustomDictionaryEntries()),
        saveCustomDictionaryBatch: vi.fn(async (entries: CustomDictionaryEntry[]) => {
          return dbManager.saveCustomDictionaryEntriesBatch(entries);
        }),
      };
      (window as any).electronAPI = mockElectronAPI;

      const dict = new CustomDictionary();
      await dict.syncWithDatabase();

      // Verify data in SQLite
      const inDb = dbManager.getCustomDictionaryEntries();
      expect(inDb.length).toBe(2);
      expect(inDb.map((e) => e.gurmukhi)).toContain('ਹਾਂਜੀ');
      expect(inDb.map((e) => e.gurmukhi)).toContain('ਚੰਗਾ');

      // Verify migration flag set
      expect(mockStorage[CustomDictionary.MIGRATION_FLAG_KEY]).toBe('true');

      // Idempotency check: run sync again
      await dict.syncWithDatabase();
      const inDbAfterSecondSync = dbManager.getCustomDictionaryEntries();
      expect(inDbAfterSecondSync.length).toBe(2); // no duplicates created!
    });
  });

  // =========================================================================
  // 3. Immediate Transliteration Engine Lookup & Restart Survival
  // =========================================================================
  describe('3. Engine Integration & Persistence Across Restarts', () => {
    it('immediately reflects additions/edits/deletions in transliteration suggestions', () => {
      const dict = new CustomDictionary();
      const engine = new GurmukhiTransliterator(undefined, undefined, dict);

      // Initial lookup: no custom entry
      const initialMatches = dict.getExactMatches('sidhu');
      expect(initialMatches).toEqual([]);

      // Add custom entry
      dict.addEntry('ਸਿੱਧੂ', ['sidhu']);

      // Immediate lookup reflects addition (0ms delay)
      expect(dict.getExactMatches('sidhu')).toEqual(['ਸਿੱਧੂ']);
      const suggestions = engine.suggest('sidhu');
      expect(suggestions[0]).toBe('ਸਿੱਧੂ'); // Ranked first as custom dictionary entry

      // Update entry
      const entry = dict.findConflict('sidhu');
      expect(entry).not.toBeNull();
      dict.updateEntry(entry!.id, 'ਸਿਧੂ', ['sidhu']);
      expect(dict.getExactMatches('sidhu')).toEqual(['ਸਿਧੂ']);
      expect(engine.suggest('sidhu')[0]).toBe('ਸਿਧੂ');

      // Delete entry
      dict.deleteEntry(entry!.id);
      expect(dict.getExactMatches('sidhu')).toEqual([]);
    });

    it('survives simulated application restart through SQLite database persistence', () => {
      // Session 1: save entries to SQLite
      dbManager.saveCustomDictionaryEntry({
        id: 'session1_entry',
        gurmukhi: 'ਗੁਰਮੁਖੀ',
        aliases: ['gurmukhi', 'gurumukhi'],
        notes: 'Persisted word',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      // Session 1 closes
      dbManager.close();

      // Session 2: Fresh launch with new DatabaseManager instance opening the same db file
      const restoredDbManager = new DatabaseManager(tempDir, 'test_akhar.db');
      try {
        const entries = restoredDbManager.getCustomDictionaryEntries();
        expect(entries.length).toBe(1);
        expect(entries[0].gurmukhi).toBe('ਗੁਰਮੁਖੀ');
        expect(entries[0].aliases).toEqual(['gurmukhi', 'gurumukhi']);
        expect(entries[0].notes).toBe('Persisted word');
      } finally {
        restoredDbManager.close();
      }
    });
  });

  // =========================================================================
  // 4. Backup & Restore (.akharbackup)
  // =========================================================================
  describe('4. .akharbackup Export & Restore Compatibility', () => {
    it('includes custom dictionary in backup export and restores all entries in replace mode', async () => {
      dbManager.saveCustomDictionaryEntry({
        id: 'backup_entry_1',
        gurmukhi: 'ਅੰਮ੍ਰਿਤਸਰ',
        aliases: ['amritsar'],
        notes: 'Holy city',
        createdAt: 1000,
        updatedAt: 1000,
      });

      // Export backup to temporary file
      const backupFile = path.join(tempDir, 'test_export.akharbackup');
      const exportRes = await dbManager.exportDatabaseBackup(backupFile);
      expect(exportRes.success).toBe(true);
      expect(fs.existsSync(backupFile)).toBe(true);

      // Now clear the database
      dbManager.clearCustomDictionary();
      expect(dbManager.getCustomDictionaryEntries().length).toBe(0);

      // Restore from backup in replace mode
      const restoreRes = await dbManager.importDatabaseBackup(backupFile, 'replace');
      expect(restoreRes.success).toBe(true);

      // Verify custom dictionary restored completely
      const restored = dbManager.getCustomDictionaryEntries();
      expect(restored.length).toBe(1);
      expect(restored[0].id).toBe('backup_entry_1');
      expect(restored[0].gurmukhi).toBe('ਅੰਮ੍ਰਿਤਸਰ');
      expect(restored[0].aliases).toEqual(['amritsar']);
      expect(restored[0].notes).toBe('Holy city');
    });

    it('merges custom dictionary entries when restoring in merge mode', async () => {
      // Current DB has Entry A
      dbManager.saveCustomDictionaryEntry({
        id: 'entry_a',
        gurmukhi: 'ਸ਼ੁਕਰੀਆ',
        aliases: ['shukriya'],
        createdAt: 1000,
        updatedAt: 1000,
      });

      // Create backup containing Entry B
      const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar_backup_merge_'));
      const backupManager = new DatabaseManager(backupDir, 'backup.db');
      backupManager.saveCustomDictionaryEntry({
        id: 'entry_b',
        gurmukhi: 'ਧੰਨਵਾਦ',
        aliases: ['dhannwad', 'thx'],
        notes: 'Thank you',
        createdAt: 2000,
        updatedAt: 2000,
      });

      const backupFilePath = path.join(backupDir, 'merge_test.akharbackup');
      await backupManager.exportDatabaseBackup(backupFilePath);
      backupManager.close();

      // Merge backup into current DB
      const mergeRes = await dbManager.importDatabaseBackup(backupFilePath, 'merge');
      expect(mergeRes.success).toBe(true);

      // Verify both Entry A and Entry B are present
      const all = dbManager.getCustomDictionaryEntries();
      expect(all.length).toBe(2);
      expect(all.map((e) => e.id)).toContain('entry_a');
      expect(all.map((e) => e.id)).toContain('entry_b');

      fs.rmSync(backupDir, { recursive: true, force: true });
    });

    it('gracefully handles older backups that lack the custom_dictionary table (backwards compatibility)', async () => {
      // Simulate an older v1 backup with only projects and drafts
      const legacyBackupPath = path.join(tempDir, 'legacy_v1.akharbackup');
      const legacyDb = openRawDb(legacyBackupPath);
      legacyDb.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          schema_version INTEGER NOT NULL DEFAULT 1,
          active_draft_id TEXT NOT NULL,
          settings_json TEXT NOT NULL,
          metadata_json TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          is_archived INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE drafts (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          name TEXT NOT NULL,
          is_main INTEGER NOT NULL DEFAULT 0,
          source_draft_id TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0,
          blocks_json TEXT NOT NULL,
          word_count INTEGER NOT NULL DEFAULT 0,
          page_count INTEGER NOT NULL DEFAULT 1,
          scene_count INTEGER NOT NULL DEFAULT 0,
          character_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        -- Note: NO custom_dictionary table!
      `);
      legacyDb.close();

      // Restore older backup in replace mode: must succeed without throwing SQLite table missing error
      const restoreRes = await dbManager.importDatabaseBackup(legacyBackupPath, 'replace');
      expect(restoreRes.success).toBe(true);

      // Restore older backup in merge mode: must succeed without error
      const mergeRes = await dbManager.importDatabaseBackup(legacyBackupPath, 'merge');
      expect(mergeRes.success).toBe(true);
    });
  });

  // =========================================================================
  // 5. Isolation from .scriptproject Bundles
  // =========================================================================
  describe('5. Project Isolation (.scriptproject)', () => {
    it('guarantees that exportProjectBundle does NOT include global custom dictionary', () => {
      const project = createDefaultProject();
      project.title = 'Test Global Dict Isolation';
      const exportedJson = exportProjectBundle(project);

      const parsed = JSON.parse(exportedJson);
      expect(parsed.settings).toBeDefined();
      expect(parsed.settings.customDictionary).toBeUndefined();
      expect(parsed.customDictionary).toBeUndefined();
      expect(exportedJson.includes('punjabi_custom_dict')).toBe(false);
    });

    it('guarantees that importProjectBundle does NOT touch or overwrite custom dictionary', () => {
      const dict = new CustomDictionary();
      dict.addEntry('ਕਿਰਪਾ', ['kirpa']);

      const project = createDefaultProject();
      project.title = 'Import Screenplay';
      const jsonStr = exportProjectBundle(project);

      const imported = importProjectBundle(jsonStr);
      expect(imported.title).toBe('Import Screenplay');

      // Custom dictionary remains intact
      expect(dict.getExactMatches('kirpa')).toEqual(['ਕਿਰਪਾ']);
    });
  });

  // =========================================================================
  // 6. Subscriptions & Change Notifications
  // =========================================================================
  describe('6. Subscriptions & Change Notifications', () => {
    it('notifies subscribers on add, update, delete and restore', () => {
      const dict = new CustomDictionary();
      const listener = vi.fn();

      const unsubscribe = dict.subscribe(listener);

      // Add
      const added = dict.addEntry('ਹਾਂਜੀ', ['hanji']);
      expect(listener).toHaveBeenCalled();
      const lastCall = listener.mock.calls[listener.mock.calls.length - 1][0];
      expect(lastCall.some((e: CustomDictionaryEntry) => e.gurmukhi === 'ਹਾਂਜੀ')).toBe(true);

      // Delete
      dict.deleteEntry(added.id);
      expect(listener).toHaveBeenCalledTimes(2);

      // Restore
      dict.restoreEntry(added);
      expect(listener).toHaveBeenCalledTimes(3);

      // Unsubscribe
      unsubscribe();
      dict.deleteEntry(added.id);
      expect(listener).toHaveBeenCalledTimes(3); // No more calls after unsubscribe
    });
  });
});
