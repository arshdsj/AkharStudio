/**
 * DatabaseManager.ts - Local Database-First Project Storage Engine for AkharStudio
 *
 * Implements persistent local SQLite database using better-sqlite3 with WAL mode,
 * foreign keys, transactional saves, versioned schema migrations, and SQLite Online Backup API.
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import {
  AvatarDescriptor,
  getDefaultAvatarDescriptor,
  normalizeAvatarDescriptor,
} from '../../core/avatar/avatarDescriptor';
import {
  ScriptProject,
  ScriptDraft,
  RecentProject,
  DatabaseProjectSummary,
  SessionRecoveryCheckpoint,
  ProjectLanguage,
} from '../../types/screenplay';
import {
  CustomDictionaryEntry,
  normalizeCustomDictLanguage,
} from '../../core/transliteration/customDictionary';
import {
  LocalSyncState,
  SyncQueueItem,
  SyncConflict,
  ConflictResolutionChoice,
  SyncStatus,
} from '../../types/sync';
import {
  createDefaultProject,
  calculateScreenplayStats,
  validateScriptProject,
  DEFAULT_PROJECT_LANGUAGE,
  isValidProjectLanguage,
  normalizeProjectLanguage,
} from '../../core/model/ProjectModel';
import { AppSettings } from '../../types/settings';
import {
  normalizeAppSettings,
  buildTitlePageMetadataFromWriter,
} from '../../core/settings/settingsDefaults';

/**
 * Locate matching native binding for better-sqlite3 across different
 * Node/Electron ABI versions (e.g. Electron ABI 130 vs Node 22 ABI 127).
 */
export function getMatchingNativeBinding(): string | undefined {
  const abi = process.versions.modules;
  const platform = process.platform;
  const arch = process.arch;
  const targetName = `node-v${abi}-${platform}-${arch}`;

  const candidates = [
    path.resolve(process.cwd(), `node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`),
    path.resolve(__dirname, `../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`),
    path.resolve(__dirname, `../../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`),
    path.resolve(__dirname, `../../../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`),
    path.resolve(__dirname, `../../../../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`),
    path.resolve(process.cwd(), 'node_modules/better-sqlite3/build/Release/better_sqlite3.node'),
    path.resolve(__dirname, '../node_modules/better-sqlite3/build/Release/better_sqlite3.node'),
    path.resolve(__dirname, '../../node_modules/better-sqlite3/build/Release/better_sqlite3.node'),
    path.resolve(__dirname, '../../../node_modules/better-sqlite3/build/Release/better_sqlite3.node'),
    path.resolve(__dirname, '../../../../node_modules/better-sqlite3/build/Release/better_sqlite3.node'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

export class DatabaseManager {
  private db: Database.Database;
  private dbPath: string;

  constructor(dbDir: string, dbName: string = 'akharstudio.db') {
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }
    this.dbPath = path.join(dbDir, dbName);

    // Open database with ABI-matched native binding
    const nativeBinding = getMatchingNativeBinding();
    this.db = new Database(this.dbPath, nativeBinding ? { nativeBinding } : {});

    // Apply baseline pragmas
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('synchronous = NORMAL');

    // Run schema migrations
    this.runMigrations();
  }

  /**
   * Run versioned schema migrations
   */
  private runMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL,
        description TEXT NOT NULL
      );
    `);

    const applied = this.db
      .prepare('SELECT version FROM schema_migrations')
      .all() as { version: number }[];
    const appliedVersions = new Set(applied.map((r) => r.version));

    // Migration 1: Initial Database-First Schema
    if (!appliedVersions.has(1)) {
      const migrateV1 = this.db.transaction(() => {
        this.db.exec(`
          -- Persistent Application Preferences & Alternate Launch Settings
          CREATE TABLE IF NOT EXISTS app_preferences (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          -- Core Screenplay Projects
          CREATE TABLE IF NOT EXISTS projects (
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

          -- Screenplay Drafts (Multi-Draft support DRAFT-01)
          CREATE TABLE IF NOT EXISTS drafts (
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
            updated_at TEXT NOT NULL,
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
          );

          -- Associated Project Media / Title Card Artwork
          CREATE TABLE IF NOT EXISTS project_assets (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            asset_type TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            filename TEXT NOT NULL,
            data BLOB NOT NULL,
            byte_size INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
          );

          -- Externally Opened Recent Files
          CREATE TABLE IF NOT EXISTS recent_external_files (
            file_path TEXT PRIMARY KEY,
            project_id TEXT,
            title TEXT NOT NULL,
            last_opened_at TEXT NOT NULL
          );

          -- Fast Indexing
          CREATE INDEX IF NOT EXISTS idx_projects_updated_at ON projects(updated_at DESC);
          CREATE INDEX IF NOT EXISTS idx_drafts_project_id ON drafts(project_id);
          CREATE INDEX IF NOT EXISTS idx_assets_project_id ON project_assets(project_id);
        `);

        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)'
          )
          .run(1, new Date().toISOString(), 'Initial database-first schema');
      });

      migrateV1();
    }

    // Migration 2: Custom Dictionary Persistence (Phase 3 Persistence Hardening)
    if (!appliedVersions.has(2)) {
      const migrateV2 = this.db.transaction(() => {
        this.db.exec(`
          -- Persistent Global Custom Dictionary for Transliteration
          CREATE TABLE IF NOT EXISTS custom_dictionary (
            id TEXT PRIMARY KEY,
            gurmukhi TEXT NOT NULL,
            aliases_json TEXT NOT NULL,
            notes TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_custom_dict_gurmukhi ON custom_dictionary(gurmukhi);
          CREATE INDEX IF NOT EXISTS idx_custom_dict_created_at ON custom_dictionary(created_at);
        `);

        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)'
          )
          .run(
            2,
            new Date().toISOString(),
            'Add custom_dictionary table for global transliteration persistence'
          );
      });

      migrateV2();
    }

    // Migration 3: Single-User Cloud Synchronisation (Phase 4)
    if (!appliedVersions.has(3)) {
      const migrateV3 = this.db.transaction(() => {
        this.db.exec(`
          -- Per-project cloud sync tracking
          CREATE TABLE IF NOT EXISTS cloud_sync_state (
            project_id TEXT PRIMARY KEY,
            cloud_revision INTEGER NOT NULL DEFAULT 0,
            base_revision INTEGER NOT NULL DEFAULT 0,
            last_synced_at TEXT,
            sync_status TEXT NOT NULL DEFAULT 'clean',
            last_error TEXT,
            remote_revision INTEGER,
            remote_updated_at TEXT,
            remote_checksum TEXT,
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
          );

          -- Durable offline sync queue surviving crashes and restarts
          CREATE TABLE IF NOT EXISTS cloud_sync_queue (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            operation TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            retry_count INTEGER NOT NULL DEFAULT 0,
            next_retry_at TEXT,
            last_error TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          -- Tombstones to prevent resurrection of deleted projects by offline devices
          CREATE TABLE IF NOT EXISTS cloud_tombstones (
            project_id TEXT PRIMARY KEY,
            deleted_at TEXT NOT NULL,
            deleted_by_device TEXT NOT NULL,
            synced_to_cloud INTEGER NOT NULL DEFAULT 0
          );

          -- Concurrency conflict snapshots preserved for manual or duplicate resolution
          -- Note: No FOREIGN KEY ON DELETE CASCADE so conflicts and recovery snapshots
          -- are never accidentally destroyed when a local project row is deleted.
          CREATE TABLE IF NOT EXISTS cloud_conflicts (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            local_revision INTEGER NOT NULL,
            remote_revision INTEGER NOT NULL,
            local_snapshot_json TEXT NOT NULL,
            remote_snapshot_json TEXT NOT NULL,
            detected_at TEXT NOT NULL,
            resolved_at TEXT,
            resolution TEXT
          );

          CREATE INDEX IF NOT EXISTS idx_sync_queue_status ON cloud_sync_queue(status, next_retry_at);
          CREATE INDEX IF NOT EXISTS idx_conflicts_project_id ON cloud_conflicts(project_id);
          CREATE INDEX IF NOT EXISTS idx_sync_state_status ON cloud_sync_state(sync_status);
        `);

        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)'
          )
          .run(
            3,
            new Date().toISOString(),
            'Add cloud_sync_state, cloud_sync_queue, cloud_tombstones, and cloud_conflicts for Phase 4 sync'
          );
      });

      migrateV3();
    }

    // Migration 4: Upload edit-generation tracking (Phase 5.1)
    if (!appliedVersions.has(4)) {
      const migrateV4 = this.db.transaction(() => {
        const stateCols = this.db.prepare("PRAGMA table_info('cloud_sync_state')").all() as Array<{ name: string }>;
        if (!stateCols.some((c) => c.name === 'local_edit_version')) {
          this.db.exec('ALTER TABLE cloud_sync_state ADD COLUMN local_edit_version INTEGER NOT NULL DEFAULT 0');
        }

        const queueCols = this.db.prepare("PRAGMA table_info('cloud_sync_queue')").all() as Array<{ name: string }>;
        if (!queueCols.some((c) => c.name === 'edit_version')) {
          this.db.exec('ALTER TABLE cloud_sync_queue ADD COLUMN edit_version INTEGER NOT NULL DEFAULT 0');
        }

        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)'
          )
          .run(
            4,
            new Date().toISOString(),
            'Add local_edit_version and edit_version columns for concurrent upload edit tracking'
          );
      });

      migrateV4();
    }

    // Migration 5: Tombstone base_revision & owner_id tracking (Phase 5.2.2B)
    if (!appliedVersions.has(5)) {
      const migrateV5 = this.db.transaction(() => {
        const tombCols = this.db.prepare("PRAGMA table_info('cloud_tombstones')").all() as Array<{ name: string }>;
        if (!tombCols.some((c) => c.name === 'base_revision')) {
          this.db.exec('ALTER TABLE cloud_tombstones ADD COLUMN base_revision INTEGER');
        }
        if (!tombCols.some((c) => c.name === 'owner_id')) {
          this.db.exec('ALTER TABLE cloud_tombstones ADD COLUMN owner_id TEXT');
        }

        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)'
          )
          .run(
            5,
            new Date().toISOString(),
            'Add base_revision and owner_id columns to cloud_tombstones for fenced remote deletion'
          );
      });

      migrateV5();
    }

    // Migration 6: Explicit tombstone lifecycle state (Phase 5.2.2B.1)
    if (!appliedVersions.has(6)) {
      const migrateV6 = this.db.transaction(() => {
        const tombCols = this.db.prepare("PRAGMA table_info('cloud_tombstones')").all() as Array<{ name: string }>;
        if (!tombCols.some((c) => c.name === 'sync_status')) {
          this.db.exec("ALTER TABLE cloud_tombstones ADD COLUMN sync_status TEXT NOT NULL DEFAULT 'pending'");
        }
        this.db.exec(`
          UPDATE cloud_tombstones
          SET sync_status = CASE
            WHEN synced_to_cloud = 1 THEN 'synced'
            WHEN owner_id IS NULL THEN 'quarantined'
            ELSE 'pending'
          END
        `);

        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)'
          )
          .run(
            6,
            new Date().toISOString(),
            'Add sync_status lifecycle column to cloud_tombstones and quarantine unowned legacy tombstones'
          );
      });

      migrateV6();
    }

    // Migration 7: Account Ownership Isolation (Phase 5.2.4C)
    if (!appliedVersions.has(7)) {
      const hasColumn = (tableName: string, columnName: string): boolean => {
        const cols = this.db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
        return cols.some((c) => c.name === columnName);
      };

      const migrateV7 = this.db.transaction(() => {
        if (!hasColumn('projects', 'owner_id')) {
          this.db.exec('ALTER TABLE projects ADD COLUMN owner_id TEXT;');
        }
        if (!hasColumn('cloud_sync_state', 'owner_id')) {
          this.db.exec('ALTER TABLE cloud_sync_state ADD COLUMN owner_id TEXT;');
        }
        if (!hasColumn('cloud_sync_queue', 'owner_id')) {
          this.db.exec('ALTER TABLE cloud_sync_queue ADD COLUMN owner_id TEXT;');
        }
        if (!hasColumn('cloud_conflicts', 'owner_id')) {
          this.db.exec('ALTER TABLE cloud_conflicts ADD COLUMN owner_id TEXT;');
        }

        this.db.exec(`
          CREATE INDEX IF NOT EXISTS idx_projects_owner
            ON projects(owner_id);
          CREATE INDEX IF NOT EXISTS idx_cloud_sync_state_owner
            ON cloud_sync_state(owner_id);
          CREATE INDEX IF NOT EXISTS idx_cloud_sync_queue_owner_status_retry
            ON cloud_sync_queue(owner_id, status, next_retry_at);
          CREATE INDEX IF NOT EXISTS idx_cloud_conflicts_owner_status
            ON cloud_conflicts(owner_id, resolved_at);
        `);

        // Delete queue entries may inherit owner_id only from an unambiguous, non-quarantined
        // matching tombstone with a non-NULL owner_id and no conflicting project owner.
        this.db.exec(`
          UPDATE cloud_sync_queue
          SET owner_id = (
            SELECT t.owner_id
            FROM cloud_tombstones t
            WHERE t.project_id = cloud_sync_queue.project_id
              AND t.owner_id IS NOT NULL
              AND t.sync_status != 'quarantined'
              AND (
                SELECT COUNT(*)
                FROM cloud_tombstones t2
                WHERE t2.project_id = cloud_sync_queue.project_id
                  AND t2.owner_id IS NOT NULL
              ) = 1
              AND NOT EXISTS (
                SELECT 1
                FROM projects p
                WHERE p.id = cloud_sync_queue.project_id
                  AND p.owner_id IS NOT NULL
                  AND p.owner_id != t.owner_id
              )
          )
          WHERE operation = 'delete'
            AND owner_id IS NULL;
        `);

        // Quarantine all remaining unowned pending/processing queue entries without deleting rows.
        this.db.exec(`
          UPDATE cloud_sync_queue
          SET status = 'quarantined',
              last_error = COALESCE(
                NULLIF(last_error, ''),
                'Quarantined during Migration 7: missing or ambiguous owner_id'
              )
          WHERE owner_id IS NULL
            AND status IN ('pending', 'processing');
        `);

        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)'
          )
          .run(
            7,
            new Date().toISOString(),
            'Add nullable owner_id columns, owner indexes, and quarantine unowned legacy sync queue entries'
          );
      });

      migrateV7();
    }

    // Migration 8: Account-Scoped External Recent Files Visibility (Phase 5.2.4E)
    if (!appliedVersions.has(8)) {
      const hasColumn = (tableName: string, columnName: string): boolean => {
        const cols = this.db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
        return cols.some((c) => c.name === columnName);
      };

      const migrateV8 = this.db.transaction(() => {
        if (!hasColumn('recent_external_files', 'owner_id')) {
          this.db.exec('ALTER TABLE recent_external_files ADD COLUMN owner_id TEXT;');
        }
        this.db.exec(`
          CREATE INDEX IF NOT EXISTS idx_recent_external_files_owner
            ON recent_external_files(owner_id);
        `);
        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)'
          )
          .run(
            8,
            new Date().toISOString(),
            'Add nullable owner_id column and index to recent_external_files for account-scoped recent list visibility'
          );
      });

      migrateV8();
    }

    // Migration 9: Language-Scoped Custom Dictionary (Phase 2B Custom Dictionary Isolation)
    if (!appliedVersions.has(9)) {
      const hasColumn = (tableName: string, columnName: string): boolean => {
        const cols = this.db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
        return cols.some((c) => c.name === columnName);
      };

      const migrateV9 = this.db.transaction(() => {
        if (!hasColumn('custom_dictionary', 'language')) {
          this.db.exec(
            "ALTER TABLE custom_dictionary ADD COLUMN language TEXT NOT NULL DEFAULT 'pa-Guru';"
          );
        }
        this.db.exec(`
          CREATE INDEX IF NOT EXISTS idx_custom_dict_language
            ON custom_dictionary(language);
        `);
        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)'
          )
          .run(
            9,
            new Date().toISOString(),
            'Add language column and index to custom_dictionary for Punjabi/Hindi isolation'
          );
      });

      migrateV9();
    }
  }

  // -------------------------------------------------------------
  // Preferences & Alternating Logo Management
  // -------------------------------------------------------------

  getPreference(key: string, defaultValue?: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM app_preferences WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row ? row.value : defaultValue ?? null;
  }

  setPreference(key: string, value: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO app_preferences (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `)
      .run(key, value, now);
  }

  getDefaultProjectLanguage(): ProjectLanguage {
    const raw = this.getPreference('default_project_language', DEFAULT_PROJECT_LANGUAGE);
    return normalizeProjectLanguage(raw, DEFAULT_PROJECT_LANGUAGE);
  }

  setDefaultProjectLanguage(language: ProjectLanguage): ProjectLanguage {
    if (!isValidProjectLanguage(language)) {
      throw new Error(
        `Invalid default project language: "${String(language)}". Expected 'pa-Guru', 'hi-Deva', or 'en'.`
      );
    }
    this.setPreference('default_project_language', language);
    return language;
  }

  getAppSettings(): AppSettings {
    const raw = this.getPreference('app_settings', '');
    let parsed: unknown = {};
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = {};
      }
    }
    const normalized = normalizeAppSettings(parsed);
    // Keep defaultLanguage aligned with authoritative default_project_language preference
    normalized.general.defaultLanguage = this.getDefaultProjectLanguage();
    return normalized;
  }

  setAppSettings(nextSettings: unknown): AppSettings {
    const normalized = normalizeAppSettings(nextSettings);
    this.setPreference('app_settings', JSON.stringify(normalized));
    this.setPreference('default_project_language', normalized.general.defaultLanguage);
    return normalized;
  }

  private getAvatarPreferenceKey(accountId?: string | null): string {
    const scope = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : 'local';
    return `account_avatar:${scope}`;
  }

  getAccountAvatar(accountId?: string | null): AvatarDescriptor {
    const key = this.getAvatarPreferenceKey(accountId);
    const raw = this.getPreference(key, '');
    if (!raw) {
      return getDefaultAvatarDescriptor(accountId);
    }
    try {
      const parsed = JSON.parse(raw);
      return normalizeAvatarDescriptor(parsed, accountId);
    } catch {
      return getDefaultAvatarDescriptor(accountId);
    }
  }

  setAccountAvatar(descriptor: unknown, accountId?: string | null): AvatarDescriptor {
    const key = this.getAvatarPreferenceKey(accountId);
    const normalized = normalizeAvatarDescriptor(descriptor, accountId);
    this.setPreference(key, JSON.stringify(normalized));
    return normalized;
  }

  /**
   * Cycles logo script mode on application launch:
   * Alternates between 'en' (AkharStudio) and 'pa' (ਅੱਖਰStudio).
   */
  getNextLogoScriptMode(): 'en' | 'pa' {
    const current = this.getPreference('logo_script_mode', 'pa') as 'en' | 'pa';
    const next: 'en' | 'pa' = current === 'en' ? 'pa' : 'en';
    this.setPreference('logo_script_mode', next);
    return next;
  }

  // -------------------------------------------------------------
  // Clean Shutdown & Session Recovery (REL-01, Stage 1)
  // -------------------------------------------------------------

  setCleanShutdown(clean: boolean): void {
    this.setPreference('last_session_clean_shutdown', clean ? 'true' : 'false');
  }

  isCleanShutdown(): boolean {
    const val = this.getPreference('last_session_clean_shutdown', 'true');
    return val === 'true';
  }

  saveSessionRecovery(checkpoint: SessionRecoveryCheckpoint): void {
    this.setPreference('session_recovery_checkpoint', JSON.stringify(checkpoint));
  }

  getSessionRecovery(): SessionRecoveryCheckpoint | null {
    const json = this.getPreference('session_recovery_checkpoint');
    if (!json) return null;
    try {
      const parsed = JSON.parse(json) as SessionRecoveryCheckpoint;
      if (parsed && parsed.projectId && parsed.projectSnapshot) {
        validateScriptProject(parsed.projectSnapshot);
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  clearSessionRecovery(): void {
    this.setPreference('session_recovery_checkpoint', '');
  }

  // -------------------------------------------------------------
  // Project CRUD Operations
  // -------------------------------------------------------------

  /**
   * Return the canonical local owner_id for a project, or null if unowned / missing.
   */
  getProjectOwner(projectId: string): string | null {
    const row = this.db
      .prepare('SELECT owner_id FROM projects WHERE id = ?')
      .get(projectId) as { owner_id: string | null } | undefined;
    return row?.owner_id ?? null;
  }

  /**
   * Atomically claim ownership of an unowned (owner_id IS NULL) local project
   * for an authenticated account during explicit initial sign-in reconciliation.
   * Never overwrites an existing non-NULL owner_id.
   */
  claimProjectOwnership(projectId: string, newOwnerId: string): boolean {
    if (!newOwnerId) return false;
    const claimTx = this.db.transaction((): boolean => {
      const existing = this.db
        .prepare('SELECT owner_id FROM projects WHERE id = ?')
        .get(projectId) as { owner_id: string | null } | undefined;
      if (!existing) return false;
      if (existing.owner_id === newOwnerId) return true;
      if (existing.owner_id !== null) return false;

      this.db
        .prepare('UPDATE projects SET owner_id = ? WHERE id = ? AND owner_id IS NULL')
        .run(newOwnerId, projectId);
      this.db
        .prepare('UPDATE cloud_sync_state SET owner_id = ? WHERE project_id = ? AND owner_id IS NULL')
        .run(newOwnerId, projectId);
      this.db
        .prepare('UPDATE cloud_conflicts SET owner_id = ? WHERE project_id = ? AND owner_id IS NULL')
        .run(newOwnerId, projectId);
      return true;
    });
    return claimTx();
  }

  /**
   * Create a new project in the database.
   */
  createProject(initialProject?: ScriptProject, ownerId?: string | null): ScriptProject {
    let project: ScriptProject;
    if (initialProject) {
      project = initialProject;
    } else {
      const appSettings = this.getAppSettings();
      project = createDefaultProject(appSettings.general.defaultLanguage);
      project.settings.paperSize = appSettings.general.paperSize;
      project.settings.showWordCount = appSettings.general.showWordCount;
      const writerMeta = buildTitlePageMetadataFromWriter(appSettings.writer);
      project.metadata = {
        ...project.metadata,
        ...writerMeta,
      };
    }
    const now = new Date().toISOString();
    const normalizedOwnerId = ownerId ?? null;

    const insertTx = this.db.transaction(() => {
      const existing = this.db
        .prepare('SELECT id, owner_id FROM projects WHERE id = ?')
        .get(project.id) as { id: string; owner_id: string | null } | undefined;
      if (existing && existing.owner_id !== normalizedOwnerId) {
        throw new Error(
          `Ownership mismatch: cannot create project ${project.id} owned by ${existing.owner_id}.`
        );
      }

      this.db
        .prepare(`
          INSERT INTO projects (
            id, title, schema_version, active_draft_id,
            settings_json, metadata_json, revision,
            created_at, updated_at, is_archived, owner_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
        `)
        .run(
          project.id,
          project.title,
          project.schemaVersion || 1,
          project.activeDraftId,
          JSON.stringify(project.settings),
          JSON.stringify(project.metadata),
          project.revision,
          now,
          now,
          normalizedOwnerId
        );

      const insertDraftStmt = this.db.prepare(`
        INSERT INTO drafts (
          id, project_id, name, is_main, source_draft_id,
          sort_order, blocks_json, word_count, page_count,
          scene_count, character_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      project.drafts.forEach((draft, index) => {
        const stats = calculateScreenplayStats(draft);
        insertDraftStmt.run(
          draft.id,
          project.id,
          draft.name,
          draft.isMain ? 1 : 0,
          draft.sourceDraftId || null,
          index,
          JSON.stringify(draft.blocks),
          stats.wordCount,
          stats.pageCount,
          stats.sceneCount,
          stats.characterCount,
          draft.createdAt || now,
          draft.modifiedAt || now
        );
      });
    });

    insertTx();
    return project;
  }

  /**
   * Core project and draft persistence helper (must be called inside a transaction or save method).
   */
  private upsertProjectRows(project: ScriptProject, ownerId?: string | null): void {
    const now = new Date().toISOString();

    // 1. Check if project exists; if not, insert it
    const existing = this.db
      .prepare('SELECT id, created_at, owner_id FROM projects WHERE id = ?')
      .get(project.id) as { id: string; created_at: string; owner_id: string | null } | undefined;

    if (!existing) {
      this.createProject(project, ownerId);
      return;
    }

    // 2. Update projects table without altering existing owner_id (canonical ownership is immutable)
    this.db
      .prepare(`
        UPDATE projects
        SET title = ?,
            schema_version = ?,
            active_draft_id = ?,
            settings_json = ?,
            metadata_json = ?,
            revision = ?,
            updated_at = ?
        WHERE id = ?
      `)
      .run(
        project.title,
        project.schemaVersion,
        project.activeDraftId,
        JSON.stringify(project.settings),
        JSON.stringify(project.metadata),
        project.revision,
        now,
        project.id
      );

    // 3. Sync drafts
    const existingDraftIds = (
      this.db
        .prepare('SELECT id FROM drafts WHERE project_id = ?')
        .all(project.id) as { id: string }[]
    ).map((r) => r.id);

    const incomingDraftIds = new Set(project.drafts.map((d) => d.id));

    // Remove removed drafts
    const deleteDraftStmt = this.db.prepare('DELETE FROM drafts WHERE id = ?');
    for (const existingId of existingDraftIds) {
      if (!incomingDraftIds.has(existingId)) {
        deleteDraftStmt.run(existingId);
      }
    }

    // Upsert drafts
    const upsertDraftStmt = this.db.prepare(`
      INSERT INTO drafts (
        id, project_id, name, is_main, source_draft_id,
        sort_order, blocks_json, word_count, page_count,
        scene_count, character_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        is_main = excluded.is_main,
        source_draft_id = excluded.source_draft_id,
        sort_order = excluded.sort_order,
        blocks_json = excluded.blocks_json,
        word_count = excluded.word_count,
        page_count = excluded.page_count,
        scene_count = excluded.scene_count,
        character_count = excluded.character_count,
        updated_at = excluded.updated_at
    `);

    project.drafts.forEach((draft, index) => {
      const stats = calculateScreenplayStats(draft);
      upsertDraftStmt.run(
        draft.id,
        project.id,
        draft.name,
        draft.isMain ? 1 : 0,
        draft.sourceDraftId || null,
        index,
        JSON.stringify(draft.blocks),
        stats.wordCount,
        stats.pageCount,
        stats.sceneCount,
        stats.characterCount,
        draft.createdAt || now,
        draft.modifiedAt || now
      );
    });
  }

  /**
   * Transactional project save / update for local user edits.
   */
  saveProject(project: ScriptProject, ownerId?: string | null): void {
    validateScriptProject(project);

    const saveTx = this.db.transaction(() => {
      const existing = this.db
        .prepare('SELECT id, owner_id FROM projects WHERE id = ?')
        .get(project.id) as { id: string; owner_id: string | null } | undefined;

      if (existing && existing.owner_id !== null && ownerId !== undefined && ownerId !== existing.owner_id) {
        throw new Error(
          `Ownership mismatch: cannot overwrite project ${project.id} owned by ${existing.owner_id}.`
        );
      }

      this.upsertProjectRows(project, ownerId);

      const canonicalOwner = existing ? (existing.owner_id ?? null) : (ownerId ?? null);

      // Mark project for background cloud sync only if enabled, project has an explicit owner,
      // and the caller is not saving under a different account.
      if (this.isCloudSyncEnabled() && canonicalOwner !== null) {
        const callerMatches = ownerId === undefined || ownerId === null || ownerId === canonicalOwner;
        if (callerMatches) {
          this.markProjectPendingUpload(project.id, canonicalOwner);
        }
      }
    });

    saveTx();
  }

  /**
   * Import an external project into local SQLite safely.
   * If the incoming project ID collides with an existing project owned by another account
   * (or a non-NULL owner when importing as a different/signed-out user), forks a fresh project ID
   * and draft IDs so the existing project is never overwritten or re-attributed.
   */
  importProject(project: ScriptProject, ownerId?: string | null): ScriptProject {
    validateScriptProject(project);
    const normalizedOwnerId = ownerId ?? null;

    const importTx = this.db.transaction((): ScriptProject => {
      const existing = this.db
        .prepare('SELECT id, owner_id FROM projects WHERE id = ?')
        .get(project.id) as { id: string; owner_id: string | null } | undefined;

      let targetProject = project;

      if (existing && existing.owner_id !== normalizedOwnerId) {
        const newProjectId = 'proj_' + crypto.randomUUID();
        const draftIdMap = new Map<string, string>();
        const now = new Date().toISOString();
        const forkedDrafts = project.drafts.map((d) => {
          const newDraftId = 'draft_' + crypto.randomUUID();
          draftIdMap.set(d.id, newDraftId);
          return {
            ...d,
            id: newDraftId,
            createdAt: d.createdAt || now,
            modifiedAt: now,
          };
        });
        targetProject = {
          ...project,
          id: newProjectId,
          drafts: forkedDrafts,
          activeDraftId: draftIdMap.get(project.activeDraftId) || forkedDrafts[0]?.id || 'main',
        };
      }

      this.upsertProjectRows(targetProject, normalizedOwnerId);

      const finalOwner = this.getProjectOwner(targetProject.id);
      if (this.isCloudSyncEnabled() && finalOwner !== null) {
        const callerMatches = normalizedOwnerId === finalOwner;
        if (callerMatches) {
          this.markProjectPendingUpload(targetProject.id, finalOwner);
        }
      }

      return targetProject;
    });

    return importTx();
  }

  /**
   * Atomically applies a downloaded or conflict-resolved remote project snapshot
   * and its clean cloud_sync_state in a single SQLite transaction without enqueuing an upload.
   * Aborts with 'stale_local_version' if local_edit_version changed or a pending local upload exists,
   * or 'owner_mismatch' if the local project is owned by a different account.
   */
  applyRemoteProjectSnapshot(
    project: ScriptProject,
    syncState: LocalSyncState,
    options?: {
      expectedLocalEditVersion?: number;
      rejectPendingUpload?: boolean;
      expectedOwnerId?: string | null;
    }
  ): { applied: true } | { applied: false; reason: 'stale_local_version' | 'owner_mismatch' } {
    validateScriptProject(project);

    const applyTx = this.db.transaction((): { applied: true } | { applied: false; reason: 'stale_local_version' | 'owner_mismatch' } => {
      const existingProject = this.db
        .prepare('SELECT id, owner_id FROM projects WHERE id = ?')
        .get(project.id) as { id: string; owner_id: string | null } | undefined;
      const existingOwner = existingProject?.owner_id ?? null;
      const incomingOwner = syncState.ownerId ?? options?.expectedOwnerId ?? null;

      if (options?.expectedOwnerId !== undefined && incomingOwner !== options.expectedOwnerId) {
        return { applied: false, reason: 'owner_mismatch' };
      }
      if (existingProject && existingOwner !== null && existingOwner !== incomingOwner) {
        return { applied: false, reason: 'owner_mismatch' };
      }

      const currentSyncState = this.getSyncState(project.id);
      const currentEditVersion = currentSyncState?.localEditVersion ?? 0;

      if (
        options?.expectedLocalEditVersion !== undefined &&
        currentEditVersion !== options.expectedLocalEditVersion
      ) {
        return { applied: false, reason: 'stale_local_version' };
      }

      const rejectPending = options?.rejectPendingUpload ?? true;
      if (rejectPending) {
        if (currentSyncState?.syncStatus === 'pending_upload') {
          return { applied: false, reason: 'stale_local_version' };
        }
        const pendingUpload = this.db
          .prepare("SELECT id FROM cloud_sync_queue WHERE project_id = ? AND operation = 'upload' AND status IN ('pending', 'processing') LIMIT 1")
          .get(project.id);
        if (pendingUpload) {
          return { applied: false, reason: 'stale_local_version' };
        }
      }

      const effectiveOwner = existingProject ? existingOwner : incomingOwner;
      this.upsertProjectRows(project, effectiveOwner);
      if (effectiveOwner !== null) {
        this.db
          .prepare("DELETE FROM cloud_sync_queue WHERE project_id = ? AND operation = 'upload' AND status IN ('pending', 'processing') AND owner_id = ?")
          .run(project.id, effectiveOwner);
      } else {
        this.db
          .prepare("DELETE FROM cloud_sync_queue WHERE project_id = ? AND operation = 'upload' AND status IN ('pending', 'processing') AND owner_id IS NULL")
          .run(project.id);
      }
      this.setSyncState({
        ...syncState,
        ownerId: effectiveOwner,
        localEditVersion: currentEditVersion,
      });

      return { applied: true };
    });

    return applyTx();
  }

  /**
   * Load a full project by ID, optionally enforcing account visibility.
   * - expectedOwnerId === undefined: internal unscoped lookup (sync/migration callers)
   * - expectedOwnerId === null: signed-out lookup (only NULL-owned local-only projects)
   * - expectedOwnerId === string: account-scoped lookup (only projects owned by that account)
   */
  getProject(id: string, expectedOwnerId?: string | null): ScriptProject | null {
    const projRow = this.db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(id) as any;

    if (!projRow) return null;

    if (expectedOwnerId !== undefined) {
      const rowOwner: string | null = projRow.owner_id ?? null;
      if (expectedOwnerId === null) {
        if (rowOwner !== null) return null;
      } else if (rowOwner !== null && rowOwner !== expectedOwnerId) {
        return null;
      }
    }

    const draftRows = this.db
      .prepare('SELECT * FROM drafts WHERE project_id = ? ORDER BY sort_order ASC')
      .all(id) as any[];

    const drafts: ScriptDraft[] = draftRows.map((d) => ({
      id: d.id,
      name: d.name === 'Main Draft' && d.is_main ? 'Master Draft' : d.name,
      isMain: Boolean(d.is_main),
      sourceDraftId: d.source_draft_id || undefined,
      createdAt: d.created_at,
      modifiedAt: d.updated_at,
      blocks: JSON.parse(d.blocks_json),
    }));

    const project: ScriptProject = {
      schemaVersion: projRow.schema_version,
      id: projRow.id,
      title: projRow.title,
      metadata: JSON.parse(projRow.metadata_json),
      settings: JSON.parse(projRow.settings_json),
      activeDraftId: projRow.active_draft_id,
      drafts,
      revision: projRow.revision,
      lastSavedRevision: projRow.revision,
    };

    return validateScriptProject(project);
  }

  /**
   * List all projects with aggregated summary metadata.
   */
  listProjects(ownerId?: string | null): DatabaseProjectSummary[] {
    let ownerClause = '';
    if (ownerId === null) {
      ownerClause = 'AND p.owner_id IS NULL';
    } else if (ownerId !== undefined) {
      ownerClause = 'AND (p.owner_id = ? OR p.owner_id IS NULL)';
    }
    const sql = `
        SELECT 
          p.id,
          p.title,
          p.schema_version,
          p.active_draft_id,
          p.metadata_json,
          p.revision,
          p.created_at,
          p.updated_at,
          p.is_archived,
          COUNT(d.id) as draft_count,
          COALESCE(SUM(d.word_count), 0) as total_word_count,
          COALESCE(MAX(d.page_count), 1) as max_page_count,
          COALESCE(SUM(d.scene_count), 0) as total_scene_count,
          COALESCE(SUM(d.character_count), 0) as total_character_count
        FROM projects p
        LEFT JOIN drafts d ON p.id = d.project_id
        WHERE p.is_archived = 0 ${ownerClause}
        GROUP BY p.id
        ORDER BY p.updated_at DESC
      `;
    const rows = (
      typeof ownerId === 'string'
        ? this.db.prepare(sql).all(ownerId)
        : this.db.prepare(sql).all()
    ) as any[];

    return rows.map((r) => {
      let author = '';
      try {
        const meta = JSON.parse(r.metadata_json);
        author = meta.author || '';
      } catch {
        // ignore parse error
      }

      return {
        id: r.id,
        title: r.title,
        author,
        schemaVersion: r.schema_version,
        activeDraftId: r.active_draft_id,
        draftCount: r.draft_count,
        wordCount: r.total_word_count,
        pageCount: r.max_page_count,
        sceneCount: r.total_scene_count,
        characterCount: r.total_character_count,
        revision: r.revision,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        isArchived: Boolean(r.is_archived),
      };
    });
  }

  /**
   * Delete a project from the database.
   * Records a tombstone if cloud sync is enabled to prevent resurrection by offline devices.
   * Preserves unsynchronised local edits in cloud_conflicts before deletion so work is never lost.
   * Repeated deletion operations are idempotent.
   */
  deleteProject(id: string, ownerId?: string | null): void {
    const deleteTx = this.db.transaction(() => {
      const existingProject = this.getProject(id);
      const existingOwner = this.getProjectOwner(id);

      if (existingProject && existingOwner !== null && ownerId !== undefined && ownerId !== existingOwner) {
        throw new Error(
          `Ownership mismatch: cannot delete project ${id} owned by ${existingOwner}.`
        );
      }

      if (this.isCloudSyncEnabled()) {
        // Idempotent repeat deletion: if project is already gone and tombstoned, do not overwrite base_revision or duplicate queue work
        if (!existingProject && this.isTombstoned(id)) {
          return;
        }

        const effectiveOwner = existingProject ? existingOwner : (ownerId ?? null);
        const syncState = this.getSyncState(id);
        const capturedBaseRevision: number | null =
          syncState && syncState.baseRevision > 0
            ? syncState.baseRevision
            : syncState && syncState.cloudRevision > 0
              ? syncState.cloudRevision
              : null;

        if (existingProject) {
          const hasUnsyncedEdits =
            (syncState && syncState.cloudRevision < existingProject.revision) ||
            syncState?.syncStatus === 'pending_upload';

          if (hasUnsyncedEdits) {
            // Preserve local snapshot as a pre-deletion recovery record in cloud_conflicts
            try {
              this.recordConflict({
                id: 'recovery_' + id + '_' + Date.now(),
                projectId: id,
                ownerId: effectiveOwner,
                localRevision: existingProject.revision,
                remoteRevision: syncState?.cloudRevision ?? 0,
                localSnapshotJson: JSON.stringify(existingProject),
                remoteSnapshotJson: JSON.stringify({ note: 'Pre-deletion local edit recovery snapshot' }),
              });
            } catch (recErr) {
              console.warn('[DatabaseManager] Notice: Could not preserve pre-deletion recovery snapshot:', recErr);
            }
          }
        }

        const deviceId = this.getOrCreateDeviceId();
        this.recordTombstone(id, deviceId, capturedBaseRevision, effectiveOwner);

        // Clear any pending upload queue items for this project and enqueue delete if owned
        this.db
          .prepare("DELETE FROM cloud_sync_queue WHERE project_id = ? AND operation = 'upload'")
          .run(id);
        if (effectiveOwner !== null) {
          this.enqueueSync(id, 'delete', undefined, effectiveOwner);
        }
      }

      this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    });

    deleteTx();
  }

  // -------------------------------------------------------------
  // Recent Projects (Unified: Internal DB + External Files)
  // -------------------------------------------------------------

  recordExternalFile(filePath: string, title: string, projectId?: string, ownerId?: string | null): void {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO recent_external_files (file_path, project_id, title, last_opened_at, owner_id)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(file_path) DO UPDATE SET
          title = excluded.title,
          project_id = excluded.project_id,
          last_opened_at = excluded.last_opened_at,
          owner_id = COALESCE(excluded.owner_id, recent_external_files.owner_id)
      `)
      .run(filePath, projectId || null, title, now, ownerId ?? null);
  }

  removeRecentExternalFile(filePath: string): void {
    this.db.prepare('DELETE FROM recent_external_files WHERE file_path = ?').run(filePath);
  }

  /**
   * Checks whether an individual project or external file is visible to the given local actor.
   */
  canAccessProjectOrExternalFile(id: string, filePath: string | undefined, actorId: string | null): boolean {
    if (id) {
      const projRow = this.db
        .prepare('SELECT owner_id FROM projects WHERE id = ?')
        .get(id) as { owner_id: string | null } | undefined;
      if (projRow) {
        const projOwner = projRow.owner_id ?? null;
        if (actorId === null && projOwner !== null) return false;
        if (actorId !== null && projOwner !== null && projOwner !== actorId) return false;
      }
    }
    if (filePath) {
      const extRow = this.db
        .prepare('SELECT owner_id, project_id FROM recent_external_files WHERE file_path = ?')
        .get(filePath) as { owner_id: string | null; project_id: string | null } | undefined;
      if (extRow) {
        const extOwner = extRow.owner_id ?? null;
        if (extOwner !== null && extOwner !== actorId) return false;
        if (extRow.project_id) {
          const linkedOwner = this.getProjectOwner(extRow.project_id);
          if (linkedOwner !== null && linkedOwner !== actorId) return false;
        }
      }
    }
    return true;
  }

  /**
   * Get unified recent projects list, strictly scoped to the active account (or NULL-owned when signed out).
   */
  getRecentProjects(ownerId?: string | null): RecentProject[] {
    const list: RecentProject[] = [];

    // 1. Fetch internal database projects scoped to ownerId
    const dbProjects = this.listProjects(ownerId);
    for (const p of dbProjects) {
      list.push({
        id: p.id,
        source: 'database',
        title: p.title,
        modifiedAt: p.updatedAt,
        lastOpenedAt: p.updatedAt,
        wordCount: p.wordCount,
        pageCount: p.pageCount,
        sceneCount: p.sceneCount,
      });
    }

    // 2. Fetch external files scoped to ownerId (never leak foreign-owned external entries)
    let extRows: any[];
    if (ownerId === undefined) {
      extRows = this.db
        .prepare('SELECT * FROM recent_external_files ORDER BY last_opened_at DESC')
        .all() as any[];
    } else if (ownerId === null) {
      extRows = this.db
        .prepare(`
          SELECT ref.* FROM recent_external_files ref
          LEFT JOIN projects p ON ref.project_id = p.id
          WHERE ref.owner_id IS NULL
            AND (p.id IS NULL OR p.owner_id IS NULL)
          ORDER BY ref.last_opened_at DESC
        `)
        .all() as any[];
    } else {
      extRows = this.db
        .prepare(`
          SELECT ref.* FROM recent_external_files ref
          LEFT JOIN projects p ON ref.project_id = p.id
          WHERE (
            ref.owner_id = ?
            OR (ref.owner_id IS NULL AND (p.id IS NULL OR p.owner_id = ? OR p.owner_id IS NULL))
          )
          ORDER BY ref.last_opened_at DESC
        `)
        .all(ownerId, ownerId) as any[];
    }

    for (const row of extRows) {
      if (fs.existsSync(row.file_path)) {
        list.push({
          id: row.project_id || row.file_path,
          source: 'external',
          title: row.title,
          filePath: row.file_path,
          modifiedAt: row.last_opened_at,
          lastOpenedAt: row.last_opened_at,
        });
      }
    }

    // Sort by lastOpenedAt descending
    list.sort((a, b) => new Date(b.lastOpenedAt).getTime() - new Date(a.lastOpenedAt).getTime());

    // Limit to top 30
    return list.slice(0, 30);
  }

  // -------------------------------------------------------------
  // Full Database Backup & Restore (SQLite Online Backup API)
  // -------------------------------------------------------------

  /**
   * Export the entire database as a clean, consistent backup file.
   * Uses SQLite's native online backup API (db.backup).
   */
  async exportDatabaseBackup(destinationFilePath: string): Promise<{ success: boolean; filePath: string }> {
    const tempBackupPath = `${destinationFilePath}.tmp_${Date.now()}`;
    try {
      // 1. Perform live online backup using better-sqlite3 API
      await this.db.backup(tempBackupPath);

      // 2. Atomically rename to final destination
      await fs.promises.rename(tempBackupPath, destinationFilePath);
      return { success: true, filePath: destinationFilePath };
    } catch (err) {
      if (fs.existsSync(tempBackupPath)) {
        try {
          await fs.promises.unlink(tempBackupPath);
        } catch {
          // ignore
        }
      }
      throw err;
    }
  }

  /**
   * Restore database from a backup file.
   * Mode: 'replace' replaces existing database (with pre-restore backup),
   *       'merge' imports projects from the backup into the current database.
   */
  async importDatabaseBackup(
    backupFilePath: string,
    mode: 'merge' | 'replace' = 'merge'
  ): Promise<{ success: boolean; restoredProjectCount: number }> {
    if (!fs.existsSync(backupFilePath)) {
      throw new Error(`Backup file does not exist: ${backupFilePath}`);
    }

    // Open backup database in read-only mode to inspect and validate
    const nativeBinding = getMatchingNativeBinding();
    const backupDb = new Database(backupFilePath, {
      readonly: true,
      ...(nativeBinding ? { nativeBinding } : {}),
    });
    let restoredCount = 0;

    try {
      const backupProjects = backupDb
        .prepare('SELECT * FROM projects')
        .all() as any[];

      const backupProjectCols = backupDb
        .prepare('PRAGMA table_info(projects)')
        .all() as Array<{ name: string }>;
      const backupHasOwnerId = backupProjectCols.some((c) => c.name === 'owner_id');

      if (mode === 'replace') {
        // Create emergency pre-restore snapshot of current database
        const preRestoreBackup = `${this.dbPath}.pre_restore_${Date.now()}`;
        await this.db.backup(preRestoreBackup);

        // Replace all records in current database and clear sync queues/states so no stale
        // queue entries can upload restored records under another account.
        const replaceTx = this.db.transaction(() => {
          this.db.exec(`
            DELETE FROM cloud_sync_queue;
            DELETE FROM cloud_sync_state;
            DELETE FROM cloud_tombstones;
            DELETE FROM cloud_conflicts;
            DELETE FROM drafts;
            DELETE FROM project_assets;
            DELETE FROM projects;
          `);

          const insertProj = this.db.prepare(`
            INSERT INTO projects (
              id, title, schema_version, active_draft_id,
              settings_json, metadata_json, revision,
              created_at, updated_at, is_archived, owner_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);

          const insertDraft = this.db.prepare(`
            INSERT INTO drafts (
              id, project_id, name, is_main, source_draft_id,
              sort_order, blocks_json, word_count, page_count,
              scene_count, character_count, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);

          for (const p of backupProjects) {
            const restoredOwnerId: string | null = backupHasOwnerId ? (p.owner_id ?? null) : null;
            insertProj.run(
              p.id,
              p.title,
              p.schema_version,
              p.active_draft_id,
              p.settings_json,
              p.metadata_json,
              p.revision,
              p.created_at,
              p.updated_at,
              p.is_archived,
              restoredOwnerId
            );

            const drafts = backupDb
              .prepare('SELECT * FROM drafts WHERE project_id = ?')
              .all(p.id) as any[];

            for (const d of drafts) {
              insertDraft.run(
                d.id,
                d.project_id,
                d.name,
                d.is_main,
                d.source_draft_id,
                d.sort_order,
                d.blocks_json,
                d.word_count,
                d.page_count,
                d.scene_count,
                d.character_count,
                d.created_at,
                d.updated_at
              );
            }
            restoredCount++;
          }

          // Restore custom_dictionary in replace mode if present in backup (backwards compatible)
          const hasDictTable = backupDb
            .prepare(
              "SELECT count(*) as count FROM sqlite_master WHERE type='table' AND name='custom_dictionary'"
            )
            .get() as { count: number };

          if (hasDictTable && hasDictTable.count > 0) {
            this.db.exec('DELETE FROM custom_dictionary;');
            const backupDictEntries = backupDb
              .prepare('SELECT * FROM custom_dictionary')
              .all() as any[];

            const insertDict = this.db.prepare(`
              INSERT INTO custom_dictionary (id, gurmukhi, aliases_json, language, notes, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
            `);

            for (const entry of backupDictEntries) {
              insertDict.run(
                entry.id,
                entry.gurmukhi,
                entry.aliases_json,
                normalizeCustomDictLanguage(entry.language),
                entry.notes || null,
                entry.created_at,
                entry.updated_at
              );
            }
          }
        });

        replaceTx();
      } else {
        // Mode === 'merge': add or update projects
        const mergeTx = this.db.transaction(() => {
          for (const p of backupProjects) {
            const drafts = backupDb
              .prepare('SELECT * FROM drafts WHERE project_id = ?')
              .all(p.id) as any[];
            const backupOwnerId: string | null = backupHasOwnerId ? (p.owner_id ?? null) : null;

            const existingLocal = this.db
              .prepare('SELECT id, owner_id FROM projects WHERE id = ?')
              .get(p.id) as { id: string; owner_id: string | null } | undefined;

            let targetProjectId = p.id;
            let mappedDrafts = drafts.map((d) => ({
              id: d.id,
              name: d.name,
              isMain: Boolean(d.is_main),
              sourceDraftId: d.source_draft_id || undefined,
              createdAt: d.created_at,
              modifiedAt: d.updated_at,
              blocks: JSON.parse(d.blocks_json),
            }));
            let targetActiveDraftId = p.active_draft_id;

            // Never overwrite a foreign-owned existing project on ID collision
            if (existingLocal && existingLocal.owner_id !== null && existingLocal.owner_id !== backupOwnerId) {
              targetProjectId = 'proj_' + crypto.randomUUID();
              const draftIdMap = new Map<string, string>();
              mappedDrafts = mappedDrafts.map((d) => {
                const newDraftId = 'draft_' + crypto.randomUUID();
                draftIdMap.set(d.id, newDraftId);
                return { ...d, id: newDraftId };
              });
              targetActiveDraftId = draftIdMap.get(p.active_draft_id) || mappedDrafts[0]?.id || 'main';
            }

            const projectToImport: ScriptProject = {
              schemaVersion: p.schema_version,
              id: targetProjectId,
              title: p.title,
              metadata: JSON.parse(p.metadata_json),
              settings: JSON.parse(p.settings_json),
              activeDraftId: targetActiveDraftId,
              drafts: mappedDrafts,
              revision: p.revision,
              lastSavedRevision: p.revision,
            };

            // Persist without enqueuing cloud upload; preserve backup owner_id as untrusted provenance
            this.upsertProjectRows(projectToImport, backupOwnerId);
            restoredCount++;
          }

          // Merge custom_dictionary if present in backup (backwards compatible)
          const hasDictTable = backupDb
            .prepare(
              "SELECT count(*) as count FROM sqlite_master WHERE type='table' AND name='custom_dictionary'"
            )
            .get() as { count: number };

          if (hasDictTable && hasDictTable.count > 0) {
            const backupDictEntries = backupDb
              .prepare('SELECT * FROM custom_dictionary')
              .all() as any[];

            const upsertDict = this.db.prepare(`
              INSERT INTO custom_dictionary (id, gurmukhi, aliases_json, language, notes, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                gurmukhi = excluded.gurmukhi,
                aliases_json = excluded.aliases_json,
                language = excluded.language,
                notes = excluded.notes,
                updated_at = excluded.updated_at
            `);

            for (const entry of backupDictEntries) {
              upsertDict.run(
                entry.id,
                entry.gurmukhi,
                entry.aliases_json,
                normalizeCustomDictLanguage(entry.language),
                entry.notes || null,
                entry.created_at,
                entry.updated_at
              );
            }
          }
        });

        mergeTx();
      }

      return { success: true, restoredProjectCount: restoredCount };
    } finally {
      backupDb.close();
    }
  }

  // -------------------------------------------------------------
  // Custom Dictionary Persistence (Phase 3 Persistence Hardening)
  // -------------------------------------------------------------

  getCustomDictionaryEntries(): CustomDictionaryEntry[] {
    const rows = this.db
      .prepare(
        'SELECT id, gurmukhi, aliases_json, language, notes, created_at, updated_at FROM custom_dictionary ORDER BY gurmukhi COLLATE NOCASE ASC'
      )
      .all() as Array<{
        id: string;
        gurmukhi: string;
        aliases_json: string;
        language?: string | null;
        notes: string | null;
        created_at: number;
        updated_at: number;
      }>;

    return rows.map((r) => {
      let aliases: string[] = [];
      try {
        aliases = JSON.parse(r.aliases_json);
      } catch {
        aliases = [];
      }
      return {
        id: r.id,
        gurmukhi: r.gurmukhi,
        aliases: Array.isArray(aliases) ? aliases : [],
        language: normalizeCustomDictLanguage(r.language),
        notes: r.notes || undefined,
        createdAt: Number(r.created_at) || Date.now(),
        updatedAt: Number(r.updated_at) || Date.now(),
      };
    });
  }

  getCustomDictionaryEntry(id: string): CustomDictionaryEntry | null {
    const row = this.db
      .prepare(
        'SELECT id, gurmukhi, aliases_json, language, notes, created_at, updated_at FROM custom_dictionary WHERE id = ?'
      )
      .get(id) as
      | {
          id: string;
          gurmukhi: string;
          aliases_json: string;
          language?: string | null;
          notes: string | null;
          created_at: number;
          updated_at: number;
        }
      | undefined;

    if (!row) return null;

    let aliases: string[] = [];
    try {
      aliases = JSON.parse(row.aliases_json);
    } catch {
      aliases = [];
    }

    return {
      id: row.id,
      gurmukhi: row.gurmukhi,
      aliases: Array.isArray(aliases) ? aliases : [],
      language: normalizeCustomDictLanguage(row.language),
      notes: row.notes || undefined,
      createdAt: Number(row.created_at) || Date.now(),
      updatedAt: Number(row.updated_at) || Date.now(),
    };
  }

  saveCustomDictionaryEntry(entry: CustomDictionaryEntry): void {
    const aliasesJson = JSON.stringify(entry.aliases || []);
    const language = normalizeCustomDictLanguage(entry.language);
    const notes = entry.notes?.trim() || null;
    const now = Date.now();
    const createdAt = entry.createdAt || now;
    const updatedAt = entry.updatedAt || now;

    this.db
      .prepare(`
        INSERT INTO custom_dictionary (id, gurmukhi, aliases_json, language, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          gurmukhi = excluded.gurmukhi,
          aliases_json = excluded.aliases_json,
          language = excluded.language,
          notes = excluded.notes,
          updated_at = excluded.updated_at
      `)
      .run(entry.id, entry.gurmukhi, aliasesJson, language, notes, createdAt, updatedAt);
  }

  deleteCustomDictionaryEntry(id: string): boolean {
    const info = this.db
      .prepare('DELETE FROM custom_dictionary WHERE id = ?')
      .run(id);
    return info.changes > 0;
  }

  saveCustomDictionaryEntriesBatch(entries: CustomDictionaryEntry[]): {
    inserted: number;
    updated: number;
    failed: number;
  } {
    let inserted = 0;
    let updated = 0;
    let failed = 0;

    const upsertStmt = this.db.prepare(`
      INSERT INTO custom_dictionary (id, gurmukhi, aliases_json, language, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        gurmukhi = excluded.gurmukhi,
        aliases_json = excluded.aliases_json,
        language = excluded.language,
        notes = excluded.notes,
        updated_at = excluded.updated_at
    `);

    const checkStmt = this.db.prepare('SELECT id FROM custom_dictionary WHERE id = ?');

    const tx = this.db.transaction((items: CustomDictionaryEntry[]) => {
      for (const item of items) {
        try {
          if (
            !item.id ||
            !item.gurmukhi ||
            !Array.isArray(item.aliases) ||
            item.aliases.length === 0
          ) {
            failed++;
            continue;
          }
          const exists = checkStmt.get(item.id);
          const aliasesJson = JSON.stringify(item.aliases);
          const language = normalizeCustomDictLanguage(item.language);
          const notes = item.notes?.trim() || null;
          const now = Date.now();
          const createdAt = item.createdAt || now;
          const updatedAt = item.updatedAt || now;

          upsertStmt.run(
            item.id,
            item.gurmukhi,
            aliasesJson,
            language,
            notes,
            createdAt,
            updatedAt
          );
          if (exists) {
            updated++;
          } else {
            inserted++;
          }
        } catch {
          failed++;
        }
      }
    });

    tx(entries);
    return { inserted, updated, failed };
  }

  clearCustomDictionary(): void {
    this.db.exec('DELETE FROM custom_dictionary;');
  }

  // -------------------------------------------------------------
  // Legacy File Migration Assistant
  // -------------------------------------------------------------

  /**
   * Migrates legacy recent-projects.json to recent_external_files table.
   * Leaves existing files on disk untouched.
   */
  async migrateLegacyFiles(recentProjectsJsonPath: string): Promise<number> {
    if (!fs.existsSync(recentProjectsJsonPath)) {
      return 0;
    }

    try {
      const content = await fs.promises.readFile(recentProjectsJsonPath, 'utf-8');
      const list = JSON.parse(content) as Array<{
        filePath: string;
        id?: string;
        title?: string;
        lastOpenedAt?: string;
      }>;

      let count = 0;
      for (const item of list) {
        if (item.filePath && fs.existsSync(item.filePath)) {
          this.recordExternalFile(
            item.filePath,
            item.title || path.basename(item.filePath),
            item.id
          );
          count++;
        }
      }
      return count;
    } catch {
      return 0;
    }
  }

  // -------------------------------------------------------------
  // Single-User Cloud Synchronisation (Phase 4)
  // -------------------------------------------------------------

  isCloudSyncEnabled(): boolean {
    return this.getPreference('cloud_sync_enabled', 'false') === 'true';
  }

  setCloudSyncEnabled(enabled: boolean): void {
    this.setPreference('cloud_sync_enabled', enabled ? 'true' : 'false');
  }

  getOrCreateDeviceId(): string {
    let deviceId = this.getPreference('device_id');
    if (!deviceId) {
      deviceId = crypto.randomUUID();
      this.setPreference('device_id', deviceId);
    }
    return deviceId;
  }

  getSyncState(projectId: string): LocalSyncState | null {
    const row = this.db
      .prepare('SELECT * FROM cloud_sync_state WHERE project_id = ?')
      .get(projectId) as any;
    if (!row) return null;
    return {
      projectId: row.project_id,
      ownerId: row.owner_id || null,
      cloudRevision: Number(row.cloud_revision) || 0,
      baseRevision: Number(row.base_revision) || 0,
      lastSyncedAt: row.last_synced_at || null,
      syncStatus: row.sync_status as SyncStatus,
      lastError: row.last_error || null,
      remoteRevision: row.remote_revision !== null ? Number(row.remote_revision) : null,
      remoteUpdatedAt: row.remote_updated_at || null,
      remoteChecksum: row.remote_checksum || null,
      localEditVersion: Number(row.local_edit_version) || 0,
    };
  }

  setSyncState(state: LocalSyncState): void {
    const existing =
      state.localEditVersion === undefined || state.ownerId === undefined
        ? this.getSyncState(state.projectId)
        : null;
    const localEditVersion = state.localEditVersion ?? existing?.localEditVersion ?? 0;
    const projectOwner = this.getProjectOwner(state.projectId);
    const resolvedOwnerId =
      state.ownerId !== undefined
        ? state.ownerId
        : (existing?.ownerId ?? projectOwner ?? null);

    this.db
      .prepare(`
        INSERT INTO cloud_sync_state (
          project_id, owner_id, cloud_revision, base_revision, last_synced_at,
          sync_status, last_error, remote_revision, remote_updated_at, remote_checksum, local_edit_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          owner_id = COALESCE(cloud_sync_state.owner_id, excluded.owner_id),
          cloud_revision = excluded.cloud_revision,
          base_revision = excluded.base_revision,
          last_synced_at = excluded.last_synced_at,
          sync_status = excluded.sync_status,
          last_error = excluded.last_error,
          remote_revision = excluded.remote_revision,
          remote_updated_at = excluded.remote_updated_at,
          remote_checksum = excluded.remote_checksum,
          local_edit_version = excluded.local_edit_version
      `)
      .run(
        state.projectId,
        resolvedOwnerId,
        state.cloudRevision,
        state.baseRevision,
        state.lastSyncedAt || null,
        state.syncStatus,
        state.lastError || null,
        state.remoteRevision !== undefined ? state.remoteRevision : null,
        state.remoteUpdatedAt || null,
        state.remoteChecksum || null,
        localEditVersion
      );
  }

  markProjectPendingUpload(projectId: string, ownerId?: string | null): void {
    const projectOwner = this.getProjectOwner(projectId);
    if (projectOwner === null) {
      if (ownerId !== undefined && ownerId !== null) {
        throw new Error(`Ownership error: cannot enqueue NULL-owned project ${projectId} for account ${ownerId}.`);
      }
      return;
    }
    if (ownerId !== undefined && ownerId !== null && ownerId !== projectOwner) {
      throw new Error(
        `Ownership mismatch: account ${ownerId} cannot enqueue project ${projectId} owned by ${projectOwner}.`
      );
    }

    const existing = this.getSyncState(projectId);
    const cloudRev = existing?.cloudRevision || 0;
    const baseRev = existing?.baseRevision || 0;
    const nextEditVersion = (existing?.localEditVersion || 0) + 1;

    this.setSyncState({
      projectId,
      ownerId: projectOwner,
      cloudRevision: cloudRev,
      baseRevision: baseRev,
      lastSyncedAt: existing?.lastSyncedAt || null,
      syncStatus: 'pending_upload',
      lastError: null,
      localEditVersion: nextEditVersion,
    });
    this.enqueueSync(projectId, 'upload', nextEditVersion, projectOwner);
  }

  /**
   * Finalizes a committed upload in cloud_sync_state without clobbering newer local edits
   * made while the upload was in flight.
   */
  markUploadCommitted(
    projectId: string,
    committedRevision: number,
    syncedAt: string,
    capturedEditVersion: number
  ): { keptPending: boolean } {
    const tx = this.db.transaction(() => {
      const current = this.getSyncState(projectId);
      const currentEditVersion = current?.localEditVersion || 0;
      const hasNewerEdit = currentEditVersion > capturedEditVersion;

      this.setSyncState({
        projectId,
        ownerId: current?.ownerId ?? this.getProjectOwner(projectId),
        cloudRevision: committedRevision,
        baseRevision: committedRevision,
        lastSyncedAt: syncedAt,
        syncStatus: hasNewerEdit ? 'pending_upload' : 'clean',
        lastError: null,
        localEditVersion: currentEditVersion,
      });

      return { keptPending: hasNewerEdit };
    });

    return tx();
  }

  listAllSyncStates(): LocalSyncState[] {
    const rows = this.db
      .prepare('SELECT * FROM cloud_sync_state')
      .all() as any[];
    return rows.map((row) => ({
      projectId: row.project_id,
      ownerId: row.owner_id || null,
      cloudRevision: Number(row.cloud_revision) || 0,
      baseRevision: Number(row.base_revision) || 0,
      lastSyncedAt: row.last_synced_at || null,
      syncStatus: row.sync_status as SyncStatus,
      lastError: row.last_error || null,
      remoteRevision: row.remote_revision !== null ? Number(row.remote_revision) : null,
      remoteUpdatedAt: row.remote_updated_at || null,
      remoteChecksum: row.remote_checksum || null,
      localEditVersion: Number(row.local_edit_version) || 0,
    }));
  }

  enqueueSync(
    projectId: string,
    operation: 'upload' | 'delete' | 'archive',
    editVersion?: number,
    ownerId?: string | null
  ): string {
    const now = new Date().toISOString();
    const resolvedEditVersion =
      typeof editVersion === 'number' ? editVersion : (this.getSyncState(projectId)?.localEditVersion || 0);

    let canonicalOwner: string | null = null;
    if (operation === 'delete') {
      const tomb = this.getTombstone(projectId);
      canonicalOwner = tomb?.ownerId ?? null;
      if (ownerId !== undefined && ownerId !== null && canonicalOwner !== null && ownerId !== canonicalOwner) {
        throw new Error(
          `Ownership mismatch: account ${ownerId} cannot enqueue delete for project ${projectId} owned by ${canonicalOwner}.`
        );
      }
      if (!canonicalOwner) {
        throw new Error(`Ownership error: cannot enqueue delete for NULL-owned or untombstoned project ${projectId}.`);
      }
    } else {
      canonicalOwner = this.getProjectOwner(projectId);
      if (!canonicalOwner) {
        throw new Error(`Ownership error: cannot enqueue ${operation} for NULL-owned project ${projectId}.`);
      }
      if (ownerId !== undefined && ownerId !== null && ownerId !== canonicalOwner) {
        throw new Error(
          `Ownership mismatch: account ${ownerId} cannot enqueue ${operation} for project ${projectId} owned by ${canonicalOwner}.`
        );
      }
    }

    // Ownership-aware coalescing: only coalesce with an existing 'pending' row for the SAME owner_id.
    // Never mutate an in-flight 'processing' row or another account's row.
    const existingPending = this.db
      .prepare(`
        SELECT id FROM cloud_sync_queue
        WHERE project_id = ? AND owner_id = ? AND status = 'pending'
      `)
      .get(projectId, canonicalOwner) as { id: string } | undefined;

    if (existingPending) {
      this.db
        .prepare(`
          UPDATE cloud_sync_queue
          SET operation = ?, edit_version = ?, updated_at = ?
          WHERE id = ? AND owner_id = ?
        `)
        .run(operation, resolvedEditVersion, now, existingPending.id, canonicalOwner);
      return existingPending.id;
    }

    const id = 'sq_' + crypto.randomUUID();
    this.db
      .prepare(`
        INSERT INTO cloud_sync_queue (id, project_id, owner_id, operation, status, retry_count, next_retry_at, last_error, edit_version, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'pending', 0, NULL, NULL, ?, ?, ?)
      `)
      .run(id, projectId, canonicalOwner, operation, resolvedEditVersion, now, now);
    return id;
  }

  getPendingSyncQueue(limit: number = 20, ownerId?: string | null): SyncQueueItem[] {
    if (!ownerId) {
      return [];
    }
    const now = new Date().toISOString();
    const rows = this.db
      .prepare(`
        SELECT q.* FROM cloud_sync_queue q
        LEFT JOIN projects p
          ON q.operation IN ('upload', 'archive') AND p.id = q.project_id
        LEFT JOIN cloud_tombstones t
          ON q.operation = 'delete' AND t.project_id = q.project_id
        WHERE q.status = 'pending'
          AND q.owner_id = ?
          AND (q.next_retry_at IS NULL OR q.next_retry_at <= ?)
          AND (
            (q.operation IN ('upload', 'archive') AND (p.id IS NULL OR p.owner_id = ?))
            OR
            (q.operation = 'delete' AND t.project_id IS NOT NULL AND t.sync_status != 'quarantined' AND t.owner_id = ?)
          )
        ORDER BY q.created_at ASC
        LIMIT ?
      `)
      .all(ownerId, now, ownerId, ownerId, limit) as any[];

    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      ownerId: r.owner_id || null,
      operation: r.operation as 'upload' | 'delete' | 'archive',
      status: r.status as 'pending' | 'processing' | 'failed' | 'completed' | 'quarantined',
      retryCount: Number(r.retry_count) || 0,
      nextRetryAt: r.next_retry_at || null,
      lastError: r.last_error || null,
      editVersion: Number(r.edit_version) || 0,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  getAllSyncQueueItems(): SyncQueueItem[] {
    const rows = this.db
      .prepare('SELECT * FROM cloud_sync_queue ORDER BY created_at ASC')
      .all() as any[];

    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      ownerId: r.owner_id || null,
      operation: r.operation as 'upload' | 'delete' | 'archive',
      status: r.status as 'pending' | 'processing' | 'failed' | 'completed' | 'quarantined',
      retryCount: Number(r.retry_count) || 0,
      nextRetryAt: r.next_retry_at || null,
      lastError: r.last_error || null,
      editVersion: Number(r.edit_version) || 0,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  updateSyncQueueItem(id: string, updates: Partial<SyncQueueItem>): void {
    const now = new Date().toISOString();
    const fields: string[] = ['updated_at = ?'];
    const values: any[] = [now];

    if (updates.status) {
      fields.push('status = ?');
      values.push(updates.status);
    }
    if (typeof updates.retryCount === 'number') {
      fields.push('retry_count = ?');
      values.push(updates.retryCount);
    }
    if (updates.nextRetryAt !== undefined) {
      fields.push('next_retry_at = ?');
      values.push(updates.nextRetryAt);
    }
    if (updates.lastError !== undefined) {
      fields.push('last_error = ?');
      values.push(updates.lastError);
    }

    values.push(id);
    this.db.prepare(`UPDATE cloud_sync_queue SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }

  removeSyncQueueItem(id: string): void {
    this.db.prepare('DELETE FROM cloud_sync_queue WHERE id = ?').run(id);
  }

  markQueueItemFailedTerminal(id: string, lastError: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE cloud_sync_queue SET status = 'failed', next_retry_at = NULL, last_error = ?, updated_at = ? WHERE id = ?")
      .run(lastError, now, id);
  }

  /**
   * Re-queues a failed in-flight item with backoff, or drops it if a newer pending
   * entry for the same project and owner was already enqueued during the in-flight attempt.
   */
  requeueSyncItemWithBackoff(
    id: string,
    projectId: string,
    retryCount: number,
    nextRetryAt: string,
    lastError: string
  ): void {
    const tx = this.db.transaction(() => {
      const currentItem = this.db
        .prepare('SELECT owner_id FROM cloud_sync_queue WHERE id = ?')
        .get(id) as { owner_id: string | null } | undefined;

      const newerPending = currentItem?.owner_id
        ? (this.db
            .prepare("SELECT id FROM cloud_sync_queue WHERE project_id = ? AND owner_id = ? AND status = 'pending' AND id != ?")
            .get(projectId, currentItem.owner_id, id) as { id: string } | undefined)
        : undefined;

      if (newerPending) {
        this.db.prepare('DELETE FROM cloud_sync_queue WHERE id = ?').run(id);
        this.updateSyncQueueItem(newerPending.id, {
          retryCount,
          nextRetryAt,
          lastError,
        });
      } else {
        this.updateSyncQueueItem(id, {
          status: 'pending',
          retryCount,
          nextRetryAt,
          lastError,
        });
      }
    });
    tx();
  }

  clearCompletedSyncQueue(): void {
    this.db.prepare("DELETE FROM cloud_sync_queue WHERE status = 'completed'").run();
  }

  resetStaleProcessingSyncQueue(ownerId?: string | null): number {
    if (ownerId) {
      const info = this.db
        .prepare("UPDATE cloud_sync_queue SET status = 'pending' WHERE status = 'processing' AND owner_id = ?")
        .run(ownerId);
      return info.changes;
    }
    const info = this.db
      .prepare("UPDATE cloud_sync_queue SET status = 'pending' WHERE status = 'processing' AND owner_id IS NOT NULL")
      .run();
    return info.changes;
  }

  getNextPendingRetryDelayMs(ownerId?: string | null): number | null {
    if (!ownerId) return null;
    const row = this.db
      .prepare(`
        SELECT MIN(next_retry_at) AS next_retry
        FROM cloud_sync_queue
        WHERE status = 'pending'
          AND owner_id = ?
          AND next_retry_at IS NOT NULL
      `)
      .get(ownerId) as { next_retry: string | null } | undefined;
    if (!row?.next_retry) return null;
    const targetMs = Date.parse(row.next_retry);
    if (!Number.isFinite(targetMs)) return null;
    return Math.max(0, targetMs - Date.now());
  }

  getFailedSyncQueueCount(ownerId?: string | null): number {
    if (!ownerId) return 0;
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM cloud_sync_queue WHERE status = 'failed' AND owner_id = ?")
      .get(ownerId) as { cnt: number } | undefined;
    return Number(row?.cnt) || 0;
  }

  recordTombstone(
    projectId: string,
    deviceId: string,
    baseRevision: number | null = null,
    ownerId: string | null = null
  ): void {
    const now = new Date().toISOString();
    const initialStatus = ownerId ? 'pending' : 'quarantined';
    this.db
      .prepare(`
        INSERT INTO cloud_tombstones (project_id, deleted_at, deleted_by_device, synced_to_cloud, base_revision, owner_id, sync_status)
        VALUES (?, ?, ?, 0, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          deleted_at = excluded.deleted_at,
          deleted_by_device = excluded.deleted_by_device,
          synced_to_cloud = 0,
          base_revision = COALESCE(cloud_tombstones.base_revision, excluded.base_revision),
          owner_id = COALESCE(cloud_tombstones.owner_id, excluded.owner_id),
          sync_status = CASE
            WHEN COALESCE(cloud_tombstones.owner_id, excluded.owner_id) IS NULL THEN 'quarantined'
            WHEN cloud_tombstones.sync_status = 'conflict_blocked' THEN 'conflict_blocked'
            ELSE 'pending'
          END
      `)
      .run(projectId, now, deviceId, baseRevision, ownerId, initialStatus);
  }

  getTombstone(projectId: string): {
    projectId: string;
    deletedAt: string;
    deletedByDevice: string;
    syncedToCloud: boolean;
    baseRevision: number | null;
    ownerId: string | null;
    syncStatus: 'pending' | 'synced' | 'conflict_blocked' | 'quarantined';
  } | null {
    const r = this.db
      .prepare('SELECT project_id, deleted_at, deleted_by_device, synced_to_cloud, base_revision, owner_id, sync_status FROM cloud_tombstones WHERE project_id = ?')
      .get(projectId) as any;
    if (!r) return null;
    return {
      projectId: r.project_id,
      deletedAt: r.deleted_at,
      deletedByDevice: r.deleted_by_device,
      syncedToCloud: Boolean(r.synced_to_cloud),
      baseRevision: r.base_revision !== null && r.base_revision !== undefined ? Number(r.base_revision) : null,
      ownerId: r.owner_id || null,
      syncStatus: (r.sync_status as 'pending' | 'synced' | 'conflict_blocked' | 'quarantined') || 'pending',
    };
  }

  isTombstoned(projectId: string): boolean {
    const row = this.db
      .prepare('SELECT project_id FROM cloud_tombstones WHERE project_id = ?')
      .get(projectId);
    return Boolean(row);
  }

  getUnsyncedTombstones(ownerId?: string): Array<{
    projectId: string;
    deletedAt: string;
    deletedByDevice: string;
    baseRevision: number | null;
    ownerId: string | null;
    syncStatus: 'pending' | 'synced' | 'conflict_blocked' | 'quarantined';
  }> {
    if (!ownerId) {
      return [];
    }
    const rows = this.db
      .prepare(
        "SELECT project_id, deleted_at, deleted_by_device, base_revision, owner_id, sync_status FROM cloud_tombstones WHERE synced_to_cloud = 0 AND sync_status = 'pending' AND owner_id = ?"
      )
      .all(ownerId) as any[];
    return rows.map((r) => ({
      projectId: r.project_id,
      deletedAt: r.deleted_at,
      deletedByDevice: r.deleted_by_device,
      baseRevision: r.base_revision !== null && r.base_revision !== undefined ? Number(r.base_revision) : null,
      ownerId: r.owner_id || null,
      syncStatus: (r.sync_status as 'pending' | 'synced' | 'conflict_blocked' | 'quarantined') || 'pending',
    }));
  }

  markTombstoneSynced(projectId: string): void {
    this.db
      .prepare("UPDATE cloud_tombstones SET synced_to_cloud = 1, sync_status = 'synced' WHERE project_id = ?")
      .run(projectId);
  }

  markTombstoneConflictBlocked(projectId: string): void {
    this.db
      .prepare("UPDATE cloud_tombstones SET synced_to_cloud = 0, sync_status = 'conflict_blocked' WHERE project_id = ?")
      .run(projectId);
  }

  /**
   * Atomically resolves a tombstone conflict via keep_remote:
   * restores the verified remote project, clears the tombstone and delete queue items,
   * sets clean cloud_sync_state, and marks the conflict resolved in one SQLite transaction.
   */
  resolveTombstoneKeepRemote(
    conflictId: string,
    project: ScriptProject,
    syncState: LocalSyncState
  ): void {
    validateScriptProject(project);
    const tx = this.db.transaction(() => {
      const resolvedOwner = syncState.ownerId ?? this.getTombstone(project.id)?.ownerId ?? null;
      this.upsertProjectRows(project, resolvedOwner);
      this.db
        .prepare("DELETE FROM cloud_sync_queue WHERE project_id = ? AND status IN ('pending', 'processing')")
        .run(project.id);
      this.db.prepare('DELETE FROM cloud_tombstones WHERE project_id = ?').run(project.id);
      this.setSyncState({ ...syncState, ownerId: resolvedOwner });
      this.resolveConflict(conflictId, 'keep_remote', resolvedOwner ?? undefined);
    });
    tx();
  }

  /**
   * Atomically resolves a tombstone conflict via keep_local:
   * updates tombstone base_revision to the verified remoteRevision, unblocks it to 'pending'
   * while preserving original owner_id, resolves the conflict, and enqueues exactly one delete operation.
   */
  resolveTombstoneKeepLocal(
    conflictId: string,
    projectId: string,
    verifiedRemoteRevision: number
  ): void {
    const tx = this.db.transaction(() => {
      const tomb = this.getTombstone(projectId);
      const tombOwner = tomb?.ownerId ?? null;
      this.db
        .prepare(`
          UPDATE cloud_tombstones
          SET base_revision = ?,
              synced_to_cloud = 0,
              sync_status = CASE WHEN owner_id IS NULL THEN 'quarantined' ELSE 'pending' END
          WHERE project_id = ?
        `)
        .run(verifiedRemoteRevision, projectId);
      this.db
        .prepare("DELETE FROM cloud_sync_queue WHERE project_id = ? AND operation = 'delete'")
        .run(projectId);
      if (tombOwner !== null) {
        this.enqueueSync(projectId, 'delete', undefined, tombOwner);
      }
      this.resolveConflict(conflictId, 'keep_local', tombOwner ?? undefined);
    });
    tx();
  }

  recordConflict(conflict: {
    id?: string;
    projectId: string;
    ownerId?: string | null;
    localRevision: number;
    remoteRevision: number;
    localSnapshotJson: string;
    remoteSnapshotJson: string;
  }): string {
    const id = conflict.id || 'cf_' + crypto.randomUUID();
    const now = new Date().toISOString();
    const resolvedOwnerId =
      conflict.ownerId !== undefined
        ? conflict.ownerId
        : (this.getProjectOwner(conflict.projectId) ?? this.getTombstone(conflict.projectId)?.ownerId ?? null);

    this.db
      .prepare(`
        INSERT INTO cloud_conflicts (
          id, project_id, owner_id, local_revision, remote_revision,
          local_snapshot_json, remote_snapshot_json, detected_at, resolved_at, resolution
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
        ON CONFLICT(id) DO UPDATE SET
          owner_id = COALESCE(cloud_conflicts.owner_id, excluded.owner_id),
          local_revision = excluded.local_revision,
          remote_revision = excluded.remote_revision,
          local_snapshot_json = excluded.local_snapshot_json,
          remote_snapshot_json = excluded.remote_snapshot_json,
          detected_at = excluded.detected_at,
          resolved_at = NULL,
          resolution = NULL
      `)
      .run(
        id,
        conflict.projectId,
        resolvedOwnerId,
        conflict.localRevision,
        conflict.remoteRevision,
        conflict.localSnapshotJson,
        conflict.remoteSnapshotJson,
        now
      );
    return id;
  }

  getConflicts(projectId?: string, ownerId?: string | null): SyncConflict[] {
    if (ownerId === null) {
      return [];
    }
    let rows: any[];
    if (projectId && ownerId) {
      rows = this.db
        .prepare('SELECT * FROM cloud_conflicts WHERE project_id = ? AND owner_id = ? AND resolved_at IS NULL ORDER BY detected_at DESC')
        .all(projectId, ownerId) as any[];
    } else if (projectId) {
      rows = this.db
        .prepare('SELECT * FROM cloud_conflicts WHERE project_id = ? AND resolved_at IS NULL ORDER BY detected_at DESC')
        .all(projectId) as any[];
    } else if (ownerId) {
      rows = this.db
        .prepare('SELECT * FROM cloud_conflicts WHERE owner_id = ? AND resolved_at IS NULL ORDER BY detected_at DESC')
        .all(ownerId) as any[];
    } else {
      rows = this.db
        .prepare('SELECT * FROM cloud_conflicts WHERE resolved_at IS NULL ORDER BY detected_at DESC')
        .all() as any[];
    }

    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      ownerId: r.owner_id || null,
      localRevision: Number(r.local_revision),
      remoteRevision: Number(r.remote_revision),
      localSnapshotJson: r.local_snapshot_json,
      remoteSnapshotJson: r.remote_snapshot_json,
      detectedAt: r.detected_at,
      resolvedAt: r.resolved_at || null,
      resolution: (r.resolution as ConflictResolutionChoice) || null,
    }));
  }

  getConflict(id: string): SyncConflict | null {
    const row = this.db
      .prepare('SELECT * FROM cloud_conflicts WHERE id = ?')
      .get(id) as any;
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      ownerId: row.owner_id || null,
      localRevision: Number(row.local_revision),
      remoteRevision: Number(row.remote_revision),
      localSnapshotJson: row.local_snapshot_json,
      remoteSnapshotJson: row.remote_snapshot_json,
      detectedAt: row.detected_at,
      resolvedAt: row.resolved_at || null,
      resolution: (row.resolution as ConflictResolutionChoice) || null,
    };
  }

  resolveConflict(
    conflictId: string,
    resolution: ConflictResolutionChoice,
    ownerId?: string | null
  ): boolean {
    if (ownerId !== undefined) {
      const existing = this.getConflict(conflictId);
      if (!existing) return false;
      if (existing.ownerId !== null && existing.ownerId !== ownerId) {
        return false;
      }
      if (ownerId === null && existing.ownerId !== null) {
        return false;
      }
    }
    const now = new Date().toISOString();
    const info = this.db
      .prepare('UPDATE cloud_conflicts SET resolved_at = ?, resolution = ? WHERE id = ?')
      .run(now, resolution, conflictId);
    return info.changes > 0;
  }

  /**
   * Atomically resolves a project conflict via keep_local in a single SQLite transaction:
   * saves the updated project, advances cloudRevision/baseRevision to remoteRevision,
   * sets syncStatus to 'pending_upload', enqueues the upload, and marks the conflict resolved.
   */
  resolveConflictKeepLocalAtomic(params: {
    conflictId: string;
    project: ScriptProject;
    remoteRevision: number;
    ownerId?: string | null;
    fallbackLastSyncedAt?: string | null;
  }): { localEditVersion: number } {
    validateScriptProject(params.project);

    const tx = this.db.transaction((): { localEditVersion: number } => {
      const existing = this.db
        .prepare('SELECT id, owner_id FROM projects WHERE id = ?')
        .get(params.project.id) as { id: string; owner_id: string | null } | undefined;

      if (existing && existing.owner_id !== null && params.ownerId !== undefined && params.ownerId !== existing.owner_id) {
        throw new Error(
          `Ownership mismatch: cannot overwrite project ${params.project.id} owned by ${existing.owner_id}.`
        );
      }

      const canonicalOwner = existing ? (existing.owner_id ?? null) : (params.ownerId ?? null);
      const preState = this.getSyncState(params.project.id);
      const nextEditVersion = (preState?.localEditVersion || 0) + 1;

      this.upsertProjectRows(params.project, params.ownerId);

      // If restoring from a pre-deletion recovery conflict, clear any local tombstone/pending delete
      this.db.prepare('DELETE FROM cloud_tombstones WHERE project_id = ?').run(params.project.id);
      this.db
        .prepare("DELETE FROM cloud_sync_queue WHERE project_id = ? AND operation = 'delete'")
        .run(params.project.id);

      this.setSyncState({
        projectId: params.project.id,
        ownerId: canonicalOwner,
        cloudRevision: params.remoteRevision,
        baseRevision: params.remoteRevision,
        lastSyncedAt: preState?.lastSyncedAt || params.fallbackLastSyncedAt || null,
        syncStatus: 'pending_upload',
        lastError: null,
        localEditVersion: nextEditVersion,
      });

      if (this.isCloudSyncEnabled() && canonicalOwner !== null) {
        const callerMatches =
          params.ownerId === undefined || params.ownerId === null || params.ownerId === canonicalOwner;
        if (callerMatches) {
          this.enqueueSync(params.project.id, 'upload', nextEditVersion, canonicalOwner);
        }
      }

      const resolved = this.resolveConflict(params.conflictId, 'keep_local', canonicalOwner);
      if (!resolved) {
        throw new Error(
          `Failed to mark conflict ${params.conflictId} resolved for project ${params.project.id}.`
        );
      }

      return { localEditVersion: nextEditVersion };
    });

    return tx();
  }

  /**
   * Atomically resolves a project conflict via keep_remote in a single SQLite transaction.
   * Ensures conflict resolution state and project replacement commit together.
   */
  resolveConflictKeepRemoteAtomic(params: {
    conflictId: string;
    remoteProject: ScriptProject;
    syncState: LocalSyncState;
    expectedLocalEditVersion?: number;
    expectedOwnerId?: string | null;
  }): { applied: true; alreadyResolved?: boolean } | { applied: false; reason: 'stale_local_version' | 'owner_mismatch' } {
    validateScriptProject(params.remoteProject);

    const tx = this.db.transaction((): { applied: true; alreadyResolved?: boolean } | { applied: false; reason: 'stale_local_version' | 'owner_mismatch' } => {
      const existingConflict = this.getConflict(params.conflictId);
      if (existingConflict?.resolvedAt) {
        return { applied: true, alreadyResolved: true };
      }

      const existingProject = this.db
        .prepare('SELECT id, owner_id FROM projects WHERE id = ?')
        .get(params.remoteProject.id) as { id: string; owner_id: string | null } | undefined;
      const existingOwner = existingProject?.owner_id ?? null;
      const incomingOwner = params.syncState.ownerId ?? params.expectedOwnerId ?? null;

      if (params.expectedOwnerId !== undefined && incomingOwner !== params.expectedOwnerId) {
        return { applied: false, reason: 'owner_mismatch' };
      }
      if (existingProject && existingOwner !== null && existingOwner !== incomingOwner) {
        return { applied: false, reason: 'owner_mismatch' };
      }

      const currentSyncState = this.getSyncState(params.remoteProject.id);
      const currentEditVersion = currentSyncState?.localEditVersion ?? 0;
      if (
        params.expectedLocalEditVersion !== undefined &&
        currentEditVersion !== params.expectedLocalEditVersion
      ) {
        return { applied: false, reason: 'stale_local_version' };
      }

      const effectiveOwner = existingProject ? existingOwner : incomingOwner;
      this.upsertProjectRows(params.remoteProject, effectiveOwner);

      if (effectiveOwner !== null) {
        this.db
          .prepare("DELETE FROM cloud_sync_queue WHERE project_id = ? AND operation = 'upload' AND status IN ('pending', 'processing') AND owner_id = ?")
          .run(params.remoteProject.id, effectiveOwner);
      } else {
        this.db
          .prepare("DELETE FROM cloud_sync_queue WHERE project_id = ? AND operation = 'upload' AND status IN ('pending', 'processing') AND owner_id IS NULL")
          .run(params.remoteProject.id);
      }

      this.setSyncState({
        ...params.syncState,
        ownerId: effectiveOwner,
        localEditVersion: currentEditVersion,
      });

      const resolved = this.resolveConflict(params.conflictId, 'keep_remote', effectiveOwner);
      if (!resolved) {
        throw new Error(`Failed to mark conflict ${params.conflictId} resolved.`);
      }

      return { applied: true };
    });

    return tx();
  }

  /**
   * Atomically resolves a project conflict via save_duplicate in a single SQLite transaction:
   * 1. Creates the deterministic forked duplicate project (with assets) BEFORE overwriting original.
   * 2. Overwrites the original project with the verified remote snapshot and marks it clean.
   * 3. Marks the conflict resolved.
   * Idempotent on retry when called with the same deterministic duplicate project ID.
   */
  resolveConflictSaveDuplicateAtomic(params: {
    conflictId: string;
    forkedProject: ScriptProject;
    remoteProject?: ScriptProject | null;
    originalProjectId?: string;
    skipOriginalUpdate?: boolean;
    syncState: LocalSyncState;
    expectedLocalEditVersion?: number;
    expectedOwnerId?: string | null;
  }): { applied: true; alreadyResolved?: boolean; duplicateProjectId: string } | { applied: false; reason: 'stale_local_version' | 'owner_mismatch' } {
    validateScriptProject(params.forkedProject);
    if (!params.skipOriginalUpdate) {
      if (!params.remoteProject) {
        throw new Error('Remote project snapshot is required when updating the original project.');
      }
      validateScriptProject(params.remoteProject);
    }

    const targetOriginalId = params.remoteProject?.id ?? params.originalProjectId ?? params.syncState.projectId;

    const tx = this.db.transaction((): { applied: true; alreadyResolved?: boolean; duplicateProjectId: string } | { applied: false; reason: 'stale_local_version' | 'owner_mismatch' } => {
      const existingConflict = this.getConflict(params.conflictId);
      if (existingConflict?.resolvedAt) {
        return { applied: true, alreadyResolved: true, duplicateProjectId: params.forkedProject.id };
      }

      const existingProject = this.db
        .prepare('SELECT id, owner_id FROM projects WHERE id = ?')
        .get(targetOriginalId) as { id: string; owner_id: string | null } | undefined;
      const existingOwner = existingProject?.owner_id ?? null;
      const incomingOwner = params.syncState.ownerId ?? params.expectedOwnerId ?? null;

      if (params.expectedOwnerId !== undefined && incomingOwner !== params.expectedOwnerId) {
        return { applied: false, reason: 'owner_mismatch' };
      }
      if (existingProject && existingOwner !== null && existingOwner !== incomingOwner) {
        return { applied: false, reason: 'owner_mismatch' };
      }

      const currentSyncState = this.getSyncState(targetOriginalId);
      const currentEditVersion = currentSyncState?.localEditVersion ?? 0;
      if (
        params.expectedLocalEditVersion !== undefined &&
        currentEditVersion !== params.expectedLocalEditVersion
      ) {
        return { applied: false, reason: 'stale_local_version' };
      }

      const effectiveOwner = existingProject ? existingOwner : incomingOwner;

      // 1. Safely create duplicate project (idempotent check by deterministic ID)
      const existingDup = this.db
        .prepare('SELECT id FROM projects WHERE id = ?')
        .get(params.forkedProject.id) as { id: string } | undefined;

      if (!existingDup) {
        this.upsertProjectRows(params.forkedProject, effectiveOwner);

        // Copy project_assets from original project to duplicate project
        const assets = this.db
          .prepare('SELECT * FROM project_assets WHERE project_id = ?')
          .all(targetOriginalId) as any[];
        if (assets.length > 0) {
          const insertAsset = this.db.prepare(`
            INSERT OR IGNORE INTO project_assets (
              id, project_id, asset_type, mime_type, filename, data, byte_size, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `);
          const nowIso = new Date().toISOString();
          for (const a of assets) {
            const dupAssetId = `asset_dup_${crypto
              .createHash('sha256')
              .update(`${params.conflictId}:${a.id}`)
              .digest('hex')
              .slice(0, 16)}`;
            insertAsset.run(
              dupAssetId,
              params.forkedProject.id,
              a.asset_type,
              a.mime_type,
              a.filename,
              a.data,
              a.byte_size,
              nowIso
            );
          }
        }

        if (this.isCloudSyncEnabled() && effectiveOwner !== null) {
          this.markProjectPendingUpload(params.forkedProject.id, effectiveOwner);
        }
      }

      // 2. Reconcile original project to cloud state
      if (!params.skipOriginalUpdate && params.remoteProject) {
        this.upsertProjectRows(params.remoteProject, effectiveOwner);
        if (effectiveOwner !== null) {
          this.db
            .prepare("DELETE FROM cloud_sync_queue WHERE project_id = ? AND operation = 'upload' AND owner_id = ?")
            .run(targetOriginalId, effectiveOwner);
        } else {
          this.db
            .prepare("DELETE FROM cloud_sync_queue WHERE project_id = ? AND operation = 'upload' AND owner_id IS NULL")
            .run(targetOriginalId);
        }

        this.setSyncState({
          ...params.syncState,
          ownerId: effectiveOwner,
          localEditVersion: currentEditVersion,
        });
      } else if (params.skipOriginalUpdate) {
        // Original project is deleted/tombstoned in cloud: remove stale local project & queue entries
        // and ensure a synced tombstone exists so background sync never resurrects or re-conflicts on it.
        this.db.prepare('DELETE FROM cloud_sync_queue WHERE project_id = ?').run(targetOriginalId);
        this.db.prepare('DELETE FROM cloud_sync_state WHERE project_id = ?').run(targetOriginalId);
        this.db.prepare('DELETE FROM projects WHERE id = ?').run(targetOriginalId);
        const deviceId = this.getOrCreateDeviceId();
        this.recordTombstone(
          targetOriginalId,
          deviceId,
          params.syncState.cloudRevision || null,
          effectiveOwner
        );
        this.markTombstoneSynced(targetOriginalId);
      }

      // 3. Mark conflict resolved
      const resolved = this.resolveConflict(params.conflictId, 'save_duplicate', effectiveOwner);
      if (!resolved) {
        throw new Error(`Failed to mark conflict ${params.conflictId} resolved.`);
      }

      return { applied: true, duplicateProjectId: params.forkedProject.id };
    });

    return tx();
  }

  deleteConflict(conflictId: string): boolean {
    const info = this.db.prepare('DELETE FROM cloud_conflicts WHERE id = ?').run(conflictId);
    return info.changes > 0;
  }

  // -------------------------------------------------------------
  // Offline Backup & Transactional Recovery Helpers
  // -------------------------------------------------------------

  getDbPath(): string {
    return this.dbPath;
  }

  getSchemaVersion(): number {
    const row = this.db
      .prepare('SELECT MAX(version) as maxVer FROM schema_migrations')
      .get() as { maxVer: number | null } | undefined;
    return row?.maxVer ?? 1;
  }

  getBackupSummaryCounts(): {
    projects: number;
    drafts: number;
    assets: number;
    customDictionaryEntries: number;
  } {
    const projects = (this.db.prepare('SELECT COUNT(*) as c FROM projects').get() as { c: number }).c;
    const drafts = (this.db.prepare('SELECT COUNT(*) as c FROM drafts').get() as { c: number }).c;
    const assets = (this.db.prepare('SELECT COUNT(*) as c FROM project_assets').get() as { c: number }).c;
    const customDictionaryEntries = (
      this.db.prepare('SELECT COUNT(*) as c FROM custom_dictionary').get() as { c: number }
    ).c;
    return { projects, drafts, assets, customDictionaryEntries };
  }

  /**
   * Computes a lightweight fingerprint of all user-relevant database state
   * (excluding transient backup scheduler metadata) so automatic scheduled backups
   * can skip redundant snapshots when nothing has changed.
   */
  getBackupDataFingerprint(): string {
    const projStats = this.db
      .prepare(
        "SELECT COUNT(*) as c, COALESCE(MAX(updated_at), '') as maxUpd, COALESCE(SUM(revision), 0) as sumRev FROM projects"
      )
      .get() as { c: number; maxUpd: string; sumRev: number };
    const draftStats = this.db
      .prepare("SELECT COUNT(*) as c, COALESCE(MAX(updated_at), '') as maxUpd FROM drafts")
      .get() as { c: number; maxUpd: string };
    const assetStats = this.db
      .prepare('SELECT COUNT(*) as c, COALESCE(SUM(byte_size), 0) as sumBytes FROM project_assets')
      .get() as { c: number; sumBytes: number };
    const dictStats = this.db
      .prepare('SELECT COUNT(*) as c, COALESCE(MAX(updated_at), 0) as maxUpd FROM custom_dictionary')
      .get() as { c: number; maxUpd: number };
    const syncQueueCount = (
      this.db.prepare('SELECT COUNT(*) as c FROM cloud_sync_queue').get() as { c: number }
    ).c;
    const prefStats = this.db
      .prepare(
        "SELECT COUNT(*) as c, COALESCE(MAX(updated_at), '') as maxUpd FROM app_preferences WHERE key NOT LIKE 'backup_%' AND key != 'last_backup_at' AND key != 'last_session_clean_shutdown'"
      )
      .get() as { c: number; maxUpd: string };

    return crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          projStats,
          draftStats,
          assetStats,
          dictStats,
          syncQueueCount,
          prefStats,
        })
      )
      .digest('hex');
  }

  /**
   * Creates a transactionally consistent snapshot of the live SQLite database
   * using SQLite's native Online Backup API without interrupting normal writes.
   */
  async backupToFile(destinationSqlitePath: string): Promise<void> {
    await this.db.backup(destinationSqlitePath);
  }

  /**
   * Transactionally replaces local user data from a pre-validated, schema-migrated SQLite file.
   * Preserves local backup scheduler/destination preferences so destination config isn't lost.
   * Rolls back completely if any error occurs during the transaction.
   */
  restoreFromVerifiedSqlite(verifiedSqlitePath: string): { restoredProjectCount: number } {
    if (!fs.existsSync(verifiedSqlitePath)) {
      throw new Error(`Verified SQLite snapshot not found: ${verifiedSqlitePath}`);
    }

    const nativeBinding = getMatchingNativeBinding();
    const sourceDb = new Database(verifiedSqlitePath, {
      readonly: true,
      ...(nativeBinding ? { nativeBinding } : {}),
    });

    try {
      const integrity = sourceDb.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') {
        throw new Error(`Backup SQLite integrity check failed: ${String(integrity)}`);
      }

      const tableRows = sourceDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;
      const tables = new Set(tableRows.map((r) => r.name));
      if (!tables.has('projects') || !tables.has('drafts')) {
        throw new Error('Backup database is missing required screenplay tables.');
      }

      const projects = sourceDb.prepare('SELECT * FROM projects').all() as any[];
      const drafts = sourceDb.prepare('SELECT * FROM drafts').all() as any[];
      const assets = tables.has('project_assets')
        ? (sourceDb.prepare('SELECT * FROM project_assets').all() as any[])
        : [];
      const dictEntries = tables.has('custom_dictionary')
        ? (sourceDb.prepare('SELECT * FROM custom_dictionary').all() as any[])
        : [];
      const recentFiles = tables.has('recent_external_files')
        ? (sourceDb.prepare('SELECT * FROM recent_external_files').all() as any[])
        : [];
      const syncStates = tables.has('cloud_sync_state')
        ? (sourceDb.prepare('SELECT * FROM cloud_sync_state').all() as any[])
        : [];
      const syncQueue = tables.has('cloud_sync_queue')
        ? (sourceDb.prepare('SELECT * FROM cloud_sync_queue').all() as any[])
        : [];
      const tombstones = tables.has('cloud_tombstones')
        ? (sourceDb.prepare('SELECT * FROM cloud_tombstones').all() as any[])
        : [];
      const conflicts = tables.has('cloud_conflicts')
        ? (sourceDb.prepare('SELECT * FROM cloud_conflicts').all() as any[])
        : [];
      const preferences = tables.has('app_preferences')
        ? (sourceDb
            .prepare(
              "SELECT * FROM app_preferences WHERE key NOT LIKE 'backup_%' AND key != 'last_backup_at' AND key != 'last_session_clean_shutdown' AND key != 'session_recovery_checkpoint'"
            )
            .all() as any[])
        : [];

      const restoreTx = this.db.transaction(() => {
        this.db.exec(`
          DELETE FROM cloud_sync_queue;
          DELETE FROM cloud_sync_state;
          DELETE FROM cloud_tombstones;
          DELETE FROM cloud_conflicts;
          DELETE FROM recent_external_files;
          DELETE FROM custom_dictionary;
          DELETE FROM project_assets;
          DELETE FROM drafts;
          DELETE FROM projects;
          DELETE FROM app_preferences WHERE key NOT LIKE 'backup_%' AND key != 'last_backup_at' AND key != 'last_session_clean_shutdown' AND key != 'session_recovery_checkpoint';
        `);

        const insertProj = this.db.prepare(`
          INSERT INTO projects (
            id, title, schema_version, active_draft_id,
            settings_json, metadata_json, revision,
            created_at, updated_at, is_archived, owner_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const p of projects) {
          insertProj.run(
            p.id,
            p.title,
            p.schema_version ?? 1,
            p.active_draft_id,
            p.settings_json,
            p.metadata_json,
            p.revision ?? 1,
            p.created_at,
            p.updated_at,
            p.is_archived ?? 0,
            p.owner_id ?? null
          );
        }

        const insertDraft = this.db.prepare(`
          INSERT INTO drafts (
            id, project_id, name, is_main, source_draft_id,
            sort_order, blocks_json, word_count, page_count,
            scene_count, character_count, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const d of drafts) {
          insertDraft.run(
            d.id,
            d.project_id,
            d.name,
            d.is_main ?? 0,
            d.source_draft_id ?? null,
            d.sort_order ?? 0,
            d.blocks_json,
            d.word_count ?? 0,
            d.page_count ?? 1,
            d.scene_count ?? 0,
            d.character_count ?? 0,
            d.created_at,
            d.updated_at
          );
        }

        const insertAsset = this.db.prepare(`
          INSERT INTO project_assets (
            id, project_id, asset_type, mime_type, filename, data, byte_size, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const a of assets) {
          insertAsset.run(
            a.id,
            a.project_id,
            a.asset_type,
            a.mime_type,
            a.filename,
            a.data,
            a.byte_size,
            a.created_at
          );
        }

        const insertDict = this.db.prepare(`
          INSERT INTO custom_dictionary (id, gurmukhi, aliases_json, language, notes, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        for (const entry of dictEntries) {
          insertDict.run(
            entry.id,
            entry.gurmukhi,
            entry.aliases_json,
            normalizeCustomDictLanguage(entry.language),
            entry.notes ?? null,
            entry.created_at,
            entry.updated_at
          );
        }

        const insertRecent = this.db.prepare(`
          INSERT INTO recent_external_files (file_path, project_id, title, last_opened_at, owner_id)
          VALUES (?, ?, ?, ?, ?)
        `);
        for (const r of recentFiles) {
          insertRecent.run(r.file_path, r.project_id ?? null, r.title, r.last_opened_at, r.owner_id ?? null);
        }

        const insertSyncState = this.db.prepare(`
          INSERT INTO cloud_sync_state (
            project_id, cloud_revision, base_revision, last_synced_at, sync_status,
            last_error, remote_revision, remote_updated_at, remote_checksum,
            local_edit_version, owner_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const s of syncStates) {
          insertSyncState.run(
            s.project_id,
            s.cloud_revision ?? 0,
            s.base_revision ?? 0,
            s.last_synced_at ?? null,
            s.sync_status ?? 'clean',
            s.last_error ?? null,
            s.remote_revision ?? null,
            s.remote_updated_at ?? null,
            s.remote_checksum ?? null,
            s.local_edit_version ?? 0,
            s.owner_id ?? null
          );
        }

        const insertSyncQueue = this.db.prepare(`
          INSERT INTO cloud_sync_queue (
            id, project_id, operation, status, retry_count, next_retry_at,
            last_error, created_at, updated_at, edit_version, owner_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const q of syncQueue) {
          insertSyncQueue.run(
            q.id,
            q.project_id,
            q.operation,
            q.status ?? 'pending',
            q.retry_count ?? 0,
            q.next_retry_at ?? null,
            q.last_error ?? null,
            q.created_at,
            q.updated_at,
            q.edit_version ?? 0,
            q.owner_id ?? null
          );
        }

        const insertTombstone = this.db.prepare(`
          INSERT INTO cloud_tombstones (
            project_id, deleted_at, deleted_by_device, synced_to_cloud,
            base_revision, owner_id, sync_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        for (const t of tombstones) {
          insertTombstone.run(
            t.project_id,
            t.deleted_at,
            t.deleted_by_device,
            t.synced_to_cloud ?? 0,
            t.base_revision ?? null,
            t.owner_id ?? null,
            t.sync_status ?? 'pending'
          );
        }

        const insertConflict = this.db.prepare(`
          INSERT INTO cloud_conflicts (
            id, project_id, local_revision, remote_revision,
            local_snapshot_json, remote_snapshot_json, detected_at,
            resolved_at, resolution, owner_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const c of conflicts) {
          insertConflict.run(
            c.id,
            c.project_id,
            c.local_revision,
            c.remote_revision,
            c.local_snapshot_json,
            c.remote_snapshot_json,
            c.detected_at,
            c.resolved_at ?? null,
            c.resolution ?? null,
            c.owner_id ?? null
          );
        }

        const insertPref = this.db.prepare(`
          INSERT INTO app_preferences (key, value, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        `);
        for (const pref of preferences) {
          insertPref.run(pref.key, pref.value, pref.updated_at);
        }
      });

      restoreTx();
      return { restoredProjectCount: projects.length };
    } finally {
      sourceDb.close();
    }
  }

  /**
   * Close database connection safely.
   */
  close(): void {
    if (this.db && this.db.open) {
      this.db.close();
    }
  }
}
