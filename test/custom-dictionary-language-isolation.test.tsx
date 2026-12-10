/**
 * custom-dictionary-language-isolation.test.tsx
 * Tests language-scoped Custom Dictionary isolation (pa-Guru vs hi-Deva)
 */

// @vitest-environment jsdom

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import fs from 'fs';
import path from 'path';
import os from 'os';
import Database from 'better-sqlite3';
import { DatabaseManager, getMatchingNativeBinding } from '../src/main/database/DatabaseManager';
import { CustomDictionary } from '../src/core/transliteration/customDictionary';
import { GurmukhiLexicon } from '../src/core/transliteration/lexicon';
import { GurmukhiTransliterator } from '../src/core/transliteration/engine';
import { HindiTransliterator } from '../src/core/hindi/transliterator';
import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import { I18nProvider } from '../src/renderer/context/I18nContext';
import { CloudAuthProvider } from '../src/renderer/context/CloudAuthContext';
import { ScriptDraft } from '../src/types/screenplay';

describe('Custom Dictionary Language Isolation (pa-Guru & hi-Deva)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-cdict-iso-'));
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
  });

  afterEach(() => {
    cleanup();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('migrates pre-V9 custom_dictionary rows to pa-Guru idempotently without losing entries', () => {
    const dbPath = path.join(tempDir, 'legacy_dict.db');
    const nativeBinding = getMatchingNativeBinding();
    const rawDb = new Database(dbPath, nativeBinding ? { nativeBinding } : undefined);
    rawDb.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, description TEXT);
      CREATE TABLE app_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE projects (id TEXT PRIMARY KEY, title TEXT NOT NULL, schema_version INTEGER NOT NULL DEFAULT 1, active_draft_id TEXT NOT NULL, settings_json TEXT NOT NULL, metadata_json TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, is_archived INTEGER NOT NULL DEFAULT 0, owner_id TEXT);
      CREATE TABLE drafts (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, is_main INTEGER NOT NULL DEFAULT 0, source_draft_id TEXT, sort_order INTEGER NOT NULL DEFAULT 0, blocks_json TEXT NOT NULL, word_count INTEGER NOT NULL DEFAULT 0, page_count INTEGER NOT NULL DEFAULT 1, scene_count INTEGER NOT NULL DEFAULT 0, character_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE project_assets (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, asset_type TEXT NOT NULL, mime_type TEXT NOT NULL, data_base64 TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE recent_external_files (file_path TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT, last_opened_at TEXT NOT NULL, owner_id TEXT);
      CREATE TABLE custom_dictionary (id TEXT PRIMARY KEY, gurmukhi TEXT NOT NULL, aliases_json TEXT NOT NULL, notes TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE cloud_sync_state (project_id TEXT PRIMARY KEY, owner_id TEXT, cloud_revision INTEGER NOT NULL DEFAULT 0, base_revision INTEGER NOT NULL DEFAULT 0, last_synced_at TEXT, sync_status TEXT NOT NULL DEFAULT 'idle', last_error TEXT, remote_revision INTEGER, remote_updated_at TEXT, remote_checksum TEXT, local_edit_version INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE cloud_sync_queue (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, owner_id TEXT, operation TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', retry_count INTEGER NOT NULL DEFAULT 0, next_retry_at TEXT, last_error TEXT, edit_version INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE cloud_tombstones (project_id TEXT PRIMARY KEY, owner_id TEXT, deleted_at TEXT NOT NULL, base_revision INTEGER, sync_status TEXT NOT NULL DEFAULT 'pending');
      CREATE TABLE cloud_conflicts (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, owner_id TEXT, local_revision INTEGER NOT NULL, remote_revision INTEGER NOT NULL, local_snapshot_json TEXT NOT NULL, remote_snapshot_json TEXT NOT NULL, detected_at TEXT NOT NULL, resolved_at TEXT, resolution TEXT);
      INSERT INTO schema_migrations (version, applied_at, description) VALUES (1,'2026-01-01','v1'),(2,'2026-01-01','v2'),(3,'2026-01-01','v3'),(4,'2026-01-01','v4'),(5,'2026-01-01','v5'),(6,'2026-01-01','v6'),(7,'2026-01-01','v7'),(8,'2026-01-01','v8');
      INSERT INTO custom_dictionary (id, gurmukhi, aliases_json, notes, created_at, updated_at)
      VALUES ('legacy-1', 'ਅੱਖਰ', '["akhar"]', 'legacy note', 1000, 1000);
    `);
    rawDb.close();

    // Open with DatabaseManager -> applies Migration 9
    const db1 = new DatabaseManager(tempDir, 'legacy_dict.db');
    const entries1 = db1.getCustomDictionaryEntries();
    expect(entries1).toHaveLength(1);
    expect(entries1[0].gurmukhi).toBe('ਅੱਖਰ');
    expect(entries1[0].language).toBe('pa-Guru');
    db1.close();

    // Re-open -> idempotent
    const db2 = new DatabaseManager(tempDir, 'legacy_dict.db');
    const entries2 = db2.getCustomDictionaryEntries();
    expect(entries2).toHaveLength(1);
    expect(entries2[0].language).toBe('pa-Guru');
    db2.close();
  });

  it('persists, updates, and deletes Hindi entries in SQLite while preserving language', () => {
    const db = new DatabaseManager(tempDir, 'dict_crud.db');
    db.saveCustomDictionaryEntry({
      id: 'hi-1',
      gurmukhi: 'सफ़रनामा',
      aliases: ['safarnama'],
      language: 'hi-Deva',
      createdAt: 100,
      updatedAt: 100,
    });

    const loaded = db.getCustomDictionaryEntry('hi-1');
    expect(loaded).not.toBeNull();
    expect(loaded!.gurmukhi).toBe('सफ़रनामा');
    expect(loaded!.language).toBe('hi-Deva');

    db.saveCustomDictionaryEntry({
      ...loaded!,
      gurmukhi: 'सफरनामा',
      updatedAt: 200,
    });
    expect(db.getCustomDictionaryEntry('hi-1')?.language).toBe('hi-Deva');
    expect(db.deleteCustomDictionaryEntry('hi-1')).toBe(true);
    expect(db.getCustomDictionaryEntry('hi-1')).toBeNull();
    db.close();
  });

  it('isolates Punjabi, Hindi, and English lookups even for identical Roman keys', () => {
    const dict = new CustomDictionary();
    const paEntry = dict.addEntry('ਅੱਖਰ', ['akhar'], undefined, false, 'pa-Guru');
    const hiEntry = dict.addEntry('अक्षर', ['akhar'], undefined, false, 'hi-Deva');

    expect(paEntry.language).toBe('pa-Guru');
    expect(hiEntry.language).toBe('hi-Deva');

    expect(dict.getExactMatches('akhar', 'pa-Guru')).toEqual(['ਅੱਖਰ']);
    expect(dict.getExactMatches('akhar', 'hi-Deva')).toEqual(['अक्षर']);
    expect(dict.getExactMatches('akhar', 'en')).toEqual([]);

    // Transliterator isolation
    const paLex = new GurmukhiLexicon();
    const hiLex = new GurmukhiLexicon();
    const paTrans = new GurmukhiTransliterator(paLex, undefined, dict);
    const hiTrans = new HindiTransliterator(hiLex, dict);

    expect(paTrans.suggest('akhar', 5)).toContain('ਅੱਖਰ');
    expect(paTrans.suggest('akhar', 5)).not.toContain('अक्षर');

    expect(hiTrans.suggest('akhar', 5)).toContain('अक्षर');
    expect(hiTrans.suggest('akhar', 5)).not.toContain('ਅੱਖਰ');

    // Editing preserves language
    dict.updateEntry(hiEntry.id, 'अक्षरम', ['akhar']);
    expect(dict.getExactMatches('akhar', 'hi-Deva')).toEqual(['अक्षरम']);
    expect(dict.getExactMatches('akhar', 'pa-Guru')).toEqual(['ਅੱਖਰ']);

    // Deleting Hindi entry does not affect Punjabi entry
    dict.deleteEntry(hiEntry.id);
    expect(dict.getExactMatches('akhar', 'hi-Deva')).toEqual([]);
    expect(dict.getExactMatches('akhar', 'pa-Guru')).toEqual(['ਅੱਖਰ']);
  });

  it('switches displayed and added Custom Dictionary entries in LeftSidebar when project language changes', () => {
    const dict = new CustomDictionary();
    dict.addEntry('ਪੰਜਾਬੀਸ਼ਬਦ', ['punjword'], undefined, false, 'pa-Guru');
    dict.addEntry('हिन्दीशब्द', ['hindiword'], undefined, false, 'hi-Deva');

    const sampleDraft: ScriptDraft = {
      id: 'd1',
      name: 'Master Draft',
      isMain: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      modifiedAt: '2026-01-01T00:00:00.000Z',
      blocks: [{ id: 'b1', type: 'action', text: '' }],
    };

    const { rerender } = render(
      <CloudAuthProvider>
        <I18nProvider>
          <LeftSidebar
            isOpen={true}
            onClose={() => {}}
            inputMode="pa"
            onToggleInputMode={() => {}}
            paperSize="a4"
            onPaperSizeChange={() => {}}
            contdSetting="none"
            onContdSettingChange={() => {}}
            onOpenHelp={() => {}}
            onOpenDiagnostics={() => {}}
            onOpenLibrary={() => {}}
            draft={sampleDraft}
            customDict={dict}
          />
        </I18nProvider>
      </CloudAuthProvider>
    );

    // Open Custom dictionary subview
    fireEvent.click(screen.getByText('Custom dictionary'));
    expect(document.body.textContent).toContain('ਪੰਜਾਬੀਸ਼ਬਦ');
    expect(document.body.textContent).not.toContain('हिन्दीशब्द');

    // Switch project language to Hindi -> shows Hindi entries only and adds as hi-Deva
    rerender(
      <CloudAuthProvider>
        <I18nProvider>
          <LeftSidebar
            isOpen={true}
            onClose={() => {}}
            inputMode="hi"
            onToggleInputMode={() => {}}
            paperSize="a4"
            onPaperSizeChange={() => {}}
            contdSetting="none"
            onContdSettingChange={() => {}}
            onOpenHelp={() => {}}
            onOpenDiagnostics={() => {}}
            onOpenLibrary={() => {}}
            draft={sampleDraft}
            customDict={dict}
          />
        </I18nProvider>
      </CloudAuthProvider>
    );

    expect(document.body.textContent).toContain('हिन्दीशब्द');
    expect(document.body.textContent).not.toContain('ਪੰਜਾਬੀਸ਼ਬਦ');

    const romanInput = screen.getByLabelText('Roman trigger') as HTMLInputElement;
    const targetInput = screen.getByLabelText('Devanagari word') as HTMLInputElement;
    fireEvent.change(romanInput, { target: { value: 'naya' } });
    fireEvent.change(targetInput, { target: { value: 'नया' } });
    fireEvent.submit(romanInput.closest('form')!);

    expect(dict.getExactMatches('naya', 'hi-Deva')).toEqual(['नया']);
    expect(dict.getExactMatches('naya', 'pa-Guru')).toEqual([]);
  });
});
