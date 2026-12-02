/**
 * ownership-isolation.test.ts - Phase 5.2.4C / 5.2.4C.1 SQLite Ownership Foundation Tests
 *
 * Each security invariant and edge case is tested in its own isolated it() block
 * against temporary SQLite databases.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import Database from 'better-sqlite3';
import { DatabaseManager, getMatchingNativeBinding } from '../src/main/database/DatabaseManager';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { AppwriteSyncManager } from '../src/main/cloud/AppwriteSyncManager';
import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import { exportProjectBundle, importProjectBundle } from '../src/core/storage/projectBundle';

function createPreV7Database(dbDir: string, dbName = 'akharstudio.db'): Database.Database {
  fs.mkdirSync(dbDir, { recursive: true });
  const dbPath = path.join(dbDir, dbName);
  const nativeBinding = getMatchingNativeBinding();
  const raw = new Database(dbPath, nativeBinding ? { nativeBinding } : {});

  raw.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL,
      description TEXT NOT NULL
    );
    CREATE TABLE app_preferences (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      schema_version INTEGER NOT NULL DEFAULT 1,
      active_draft_id TEXT NOT NULL,
      settings_json TEXT NOT NULL DEFAULT '{}',
      metadata_json TEXT NOT NULL DEFAULT '{}',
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
      blocks_json TEXT NOT NULL DEFAULT '[]',
      word_count INTEGER NOT NULL DEFAULT 0,
      page_count INTEGER NOT NULL DEFAULT 0,
      scene_count INTEGER NOT NULL DEFAULT 0,
      character_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE TABLE project_assets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      data_blob BLOB NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE TABLE recent_external_files (
      file_path TEXT PRIMARY KEY,
      project_id TEXT,
      title TEXT NOT NULL,
      last_opened_at TEXT NOT NULL
    );
    CREATE TABLE custom_dictionary (
      id TEXT PRIMARY KEY,
      gurmukhi TEXT NOT NULL UNIQUE,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE cloud_sync_state (
      project_id TEXT PRIMARY KEY,
      cloud_revision INTEGER NOT NULL DEFAULT 0,
      base_revision INTEGER NOT NULL DEFAULT 0,
      last_synced_at TEXT,
      sync_status TEXT NOT NULL DEFAULT 'clean',
      last_error TEXT,
      remote_revision INTEGER,
      remote_updated_at TEXT,
      remote_checksum TEXT,
      local_edit_version INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE TABLE cloud_sync_queue (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      retry_count INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      last_error TEXT,
      edit_version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE cloud_tombstones (
      project_id TEXT PRIMARY KEY,
      deleted_at TEXT NOT NULL,
      deleted_by_device TEXT NOT NULL,
      synced_to_cloud INTEGER NOT NULL DEFAULT 0,
      base_revision INTEGER,
      owner_id TEXT,
      sync_status TEXT NOT NULL DEFAULT 'pending'
    );
    CREATE TABLE cloud_conflicts (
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
  `);

  const now = new Date().toISOString();
  const insMig = raw.prepare('INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)');
  for (let v = 1; v <= 6; v++) {
    insMig.run(v, now, `Pre-V7 migration ${v}`);
  }
  return raw;
}

describe('Phase 5.2.4C.1 — SQLite Ownership Foundation & Invariants', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-ownership-test-'));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('1. Migration 7 preserves all existing project content and is idempotent on reopen', () => {
    const dbDir = path.join(tempDir, 'mig-content');
    const raw = createPreV7Database(dbDir);
    const now = new Date().toISOString();
    raw.prepare(`
      INSERT INTO projects (id, title, schema_version, active_draft_id, settings_json, metadata_json, revision, created_at, updated_at, is_archived)
      VALUES ('proj_leg', 'Legacy Gurmukhi', 1, 'd_leg', '{}', '{}', 4, ?, ?, 0)
    `).run(now, now);
    raw.prepare(`
      INSERT INTO drafts (id, project_id, name, is_main, sort_order, blocks_json, created_at, updated_at)
      VALUES ('d_leg', 'proj_leg', 'Master Draft', 1, 0, '[{"id":"b1","type":"dialogue","text":"ਸਤ ਸ੍ਰੀ ਅਕਾਲ"}]', ?, ?)
    `).run(now, now);
    raw.close();

    const db1 = new DatabaseManager(dbDir);
    expect(db1.getProject('proj_leg')?.title).toBe('Legacy Gurmukhi');
    expect(db1.getProject('proj_leg')?.drafts[0].blocks[0].text).toBe('ਸਤ ਸ੍ਰੀ ਅਕਾਲ');
    db1.close();

    // Reopen must not repeat or corrupt anything
    const db2 = new DatabaseManager(dbDir);
    expect(db2.getProject('proj_leg')?.title).toBe('Legacy Gurmukhi');
    expect(db2.getProject('proj_leg')?.drafts[0].blocks[0].text).toBe('ਸਤ ਸ੍ਰੀ ਅਕਾਲ');
    db2.close();
  });

  it('2. Legacy projects and cloud_sync_state remain owner_id NULL after Migration 7', () => {
    const dbDir = path.join(tempDir, 'mig-null');
    const raw = createPreV7Database(dbDir);
    const now = new Date().toISOString();
    raw.prepare(`
      INSERT INTO projects (id, title, schema_version, active_draft_id, settings_json, metadata_json, revision, created_at, updated_at, is_archived)
      VALUES ('proj_leg', 'Legacy', 1, 'd_leg', '{}', '{}', 1, ?, ?, 0)
    `).run(now, now);
    raw.prepare(`
      INSERT INTO cloud_sync_state (project_id, cloud_revision, base_revision, sync_status, local_edit_version)
      VALUES ('proj_leg', 1, 1, 'clean', 0)
    `).run();
    raw.close();

    const db = new DatabaseManager(dbDir);
    expect(db.getProjectOwner('proj_leg')).toBeNull();
    expect(db.getSyncState('proj_leg')?.ownerId).toBeNull();
    db.close();
  });

  it('3. Legacy upload queue entries are quarantined with distinct status and never deleted', () => {
    const dbDir = path.join(tempDir, 'mig-quarantine-up');
    const raw = createPreV7Database(dbDir);
    const now = new Date().toISOString();
    raw.prepare(`
      INSERT INTO cloud_sync_queue (id, project_id, operation, status, retry_count, created_at, updated_at)
      VALUES ('sq_up_1', 'proj_leg', 'upload', 'pending', 0, ?, ?)
    `).run(now, now);
    raw.close();

    const db = new DatabaseManager(dbDir);
    const all = db.getAllSyncQueueItems();
    expect(all).toHaveLength(1);
    expect(all[0].status).toBe('quarantined');
    expect(all[0].ownerId).toBeNull();
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(0);
    db.close();
  });

  it('4. Unambiguous tombstone ownership is preserved on legacy delete queue entries', () => {
    const dbDir = path.join(tempDir, 'mig-tomb-unambig');
    const raw = createPreV7Database(dbDir);
    const now = new Date().toISOString();
    raw.prepare(`
      INSERT INTO cloud_tombstones (project_id, deleted_at, deleted_by_device, synced_to_cloud, base_revision, owner_id, sync_status)
      VALUES ('proj_del_1', ?, 'dev1', 0, 2, 'user_a', 'pending')
    `).run(now);
    raw.prepare(`
      INSERT INTO cloud_sync_queue (id, project_id, operation, status, retry_count, created_at, updated_at)
      VALUES ('sq_del_1', 'proj_del_1', 'delete', 'pending', 0, ?, ?)
    `).run(now, now);
    raw.close();

    const db = new DatabaseManager(dbDir);
    const qA = db.getPendingSyncQueue(20, 'user_a');
    expect(qA.map((q) => q.id)).toEqual(['sq_del_1']);
    expect(qA[0].ownerId).toBe('user_a');
    expect(db.getPendingSyncQueue(20, 'user_b')).toHaveLength(0);
    db.close();
  });

  it('5. Ambiguous tombstone ownership (NULL or quarantined) remains quarantined', () => {
    const dbDir = path.join(tempDir, 'mig-tomb-ambig');
    const raw = createPreV7Database(dbDir);
    const now = new Date().toISOString();
    raw.prepare(`
      INSERT INTO cloud_tombstones (project_id, deleted_at, deleted_by_device, synced_to_cloud, base_revision, owner_id, sync_status)
      VALUES ('proj_del_ambig', ?, 'dev1', 0, 1, NULL, 'quarantined')
    `).run(now);
    raw.prepare(`
      INSERT INTO cloud_sync_queue (id, project_id, operation, status, retry_count, created_at, updated_at)
      VALUES ('sq_del_ambig', 'proj_del_ambig', 'delete', 'pending', 0, ?, ?)
    `).run(now, now);
    raw.close();

    const db = new DatabaseManager(dbDir);
    const item = db.getAllSyncQueueItems().find((q) => q.id === 'sq_del_ambig');
    expect(item?.status).toBe('quarantined');
    expect(item?.ownerId).toBeNull();
    expect(db.getPendingSyncQueue(20, 'user_a')).toHaveLength(0);
    db.close();
  });

  it('6. Account A can enqueue its own project', () => {
    const db = new DatabaseManager(path.join(tempDir, 'enqueue-a'));
    db.setCloudSyncEnabled(true);
    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.saveProject({ ...projA, title: 'A Edit' }, 'user_a');

    const qA = db.getPendingSyncQueue(20, 'user_a');
    expect(qA).toHaveLength(1);
    expect(qA[0].projectId).toBe(projA.id);
    expect(qA[0].ownerId).toBe('user_a');
    db.close();
  });

  it('7. Account B cannot enqueue Account A project via markProjectPendingUpload or enqueueSync', () => {
    const db = new DatabaseManager(path.join(tempDir, 'enqueue-b-blocked'));
    db.setCloudSyncEnabled(true);
    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');

    expect(() => db.markProjectPendingUpload(projA.id, 'user_b')).toThrow(/Ownership mismatch/);
    expect(() => db.enqueueSync(projA.id, 'upload', 1, 'user_b')).toThrow(/Ownership mismatch/);
    expect(db.getAllSyncQueueItems()).toHaveLength(0);
    db.close();
  });

  it('8. Account B cannot retrieve Account A queue items and NULL/missing owner fails closed', () => {
    const db = new DatabaseManager(path.join(tempDir, 'queue-retrieve'));
    db.setCloudSyncEnabled(true);
    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.saveProject(projA, 'user_a');

    expect(db.getPendingSyncQueue(20, 'user_b')).toHaveLength(0);
    expect(db.getPendingSyncQueue(20, null)).toHaveLength(0);
    expect(db.getPendingSyncQueue(20, undefined)).toHaveLength(0);
    expect(db.getPendingSyncQueue(20, '')).toHaveLength(0);
    db.close();
  });

  it('9. Save from another account or signed-out session cannot overwrite project content or reassign queue coalescing', () => {
    const db = new DatabaseManager(path.join(tempDir, 'save-immutable'));
    db.setCloudSyncEnabled(true);
    const projA = createDefaultProject();
    projA.title = 'Account A Original';
    db.createProject(projA, 'user_a');
    db.saveProject(projA, 'user_a');

    // Foreign account and signed-out overwrites must be rejected
    expect(() => db.saveProject({ ...projA, title: 'Hijacked by B' }, 'user_b')).toThrow(/Ownership mismatch/);
    expect(() => db.saveProject({ ...projA, title: 'Hijacked Signed Out' }, null)).toThrow(/Ownership mismatch/);
    expect(db.getProject(projA.id)?.title).toBe('Account A Original');
    expect(db.getProjectOwner(projA.id)).toBe('user_a');

    // Coalescing subsequent save by A preserves owner_id = 'user_a'
    db.saveProject({ ...projA, title: 'Account A Edit 2' }, 'user_a');
    const qA = db.getPendingSyncQueue(20, 'user_a');
    expect(qA).toHaveLength(1);
    expect(qA[0].ownerId).toBe('user_a');
    db.close();
  });

  it('10. Delete queue isolation works and Account B cannot delete Account A project', () => {
    const db = new DatabaseManager(path.join(tempDir, 'delete-iso'));
    db.setCloudSyncEnabled(true);
    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');

    expect(() => db.deleteProject(projA.id, 'user_b')).toThrow(/Ownership mismatch/);
    expect(db.getProject(projA.id)).not.toBeNull();

    db.deleteProject(projA.id, 'user_a');
    expect(db.getProject(projA.id)).toBeNull();
    expect(db.getPendingSyncQueue(20, 'user_b')).toHaveLength(0);
    expect(db.getPendingSyncQueue(20, 'user_a').map((q) => q.projectId)).toEqual([projA.id]);
    db.close();
  });

  it('11. Stale processing recovery preserves owner_id and excludes NULL-owned rows', () => {
    const db = new DatabaseManager(path.join(tempDir, 'stale-proc'));
    db.setCloudSyncEnabled(true);
    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    db.saveProject(projA, 'user_a');
    const item = db.getPendingSyncQueue(20, 'user_a')[0];
    db.updateSyncQueueItem(item.id, { status: 'processing' });

    const recovered = db.resetStaleProcessingSyncQueue();
    expect(recovered).toBe(1);
    const qA = db.getPendingSyncQueue(20, 'user_a');
    expect(qA).toHaveLength(1);
    expect(qA[0].ownerId).toBe('user_a');
    expect(db.getPendingSyncQueue(20, 'user_b')).toHaveLength(0);
    db.close();
  });

  it('12. NULL-owned projects never enter any account upload queue', () => {
    const db = new DatabaseManager(path.join(tempDir, 'null-never-queued'));
    db.setCloudSyncEnabled(true);
    const legacy = createDefaultProject();
    db.createProject(legacy, null);
    db.saveProject({ ...legacy, title: 'Local Edit While B Signed In' }, 'user_b');

    expect(db.getProjectOwner(legacy.id)).toBeNull();
    expect(db.getAllSyncQueueItems()).toHaveLength(0);
    expect(db.getPendingSyncQueue(20, 'user_b')).toHaveLength(0);
    db.close();
  });

  it('13. Remote snapshot application rejects mismatched ownership', () => {
    const db = new DatabaseManager(path.join(tempDir, 'remote-mismatch'));
    const projA = createDefaultProject();
    projA.title = 'Account A Local';
    db.createProject(projA, 'user_a');

    const res = db.applyRemoteProjectSnapshot(
      { ...projA, title: 'Account B Remote', revision: 2 },
      {
        projectId: projA.id,
        ownerId: 'user_b',
        cloudRevision: 2,
        baseRevision: 2,
        lastSyncedAt: new Date().toISOString(),
        syncStatus: 'clean',
      }
    );
    expect(res).toEqual({ applied: false, reason: 'owner_mismatch' });
    expect(db.getProject(projA.id)?.title).toBe('Account A Local');
    db.close();
  });

  it('14. Conflicts cannot be resolved by another account and getConflicts(undefined, null) fails closed', () => {
    const db = new DatabaseManager(path.join(tempDir, 'conflict-iso'));
    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');
    const cfId = db.recordConflict({
      projectId: projA.id,
      ownerId: 'user_a',
      localRevision: 1,
      remoteRevision: 2,
      localSnapshotJson: JSON.stringify(projA),
      remoteSnapshotJson: JSON.stringify(projA),
    });

    expect(db.getConflicts(undefined, null)).toHaveLength(0);
    expect(db.getConflicts(undefined, 'user_b')).toHaveLength(0);
    expect(db.resolveConflict(cfId, 'keep_local', 'user_b')).toBe(false);
    expect(db.resolveConflict(cfId, 'keep_local', null)).toBe(false);
    expect(db.getConflict(cfId)?.resolvedAt).toBeNull();

    expect(db.resolveConflict(cfId, 'keep_local', 'user_a')).toBe(true);
    expect(db.getConflict(cfId)?.resolution).toBe('keep_local');
    db.close();
  });

  it('15. Import ID collisions across bundle/file/db:create-project routes fork fresh IDs and never overwrite foreign projects', () => {
    const db = new DatabaseManager(path.join(tempDir, 'import-collision'));
    db.setCloudSyncEnabled(true);
    const projA = createDefaultProject();
    projA.title = 'Account A Original';
    db.createProject(projA, 'user_a');

    // Simulate bundle export from A and renderer import without fresh ID (or forced colliding ID)
    const bundleJson = exportProjectBundle(projA);
    const parsedFromBundle = importProjectBundle(bundleJson, false);
    const importedByB = db.importProject({ ...parsedFromBundle, title: 'Imported by B' }, 'user_b');

    expect(importedByB.id).not.toBe(projA.id);
    expect(importedByB.drafts[0].id).not.toBe(projA.drafts[0].id);
    expect(db.getProject(projA.id)?.title).toBe('Account A Original');
    expect(db.getProjectOwner(projA.id)).toBe('user_a');
    expect(db.getProject(importedByB.id)?.title).toBe('Imported by B');
    expect(db.getProjectOwner(importedByB.id)).toBe('user_b');

    // Direct createProject with colliding foreign ID must also reject
    expect(() => db.createProject({ ...projA, title: 'Direct Collision' }, 'user_b')).toThrow(/Ownership mismatch/);
    db.close();
  });

  it('16. Backup merge preserves untrusted provenance, handles pre-V7 backups, and never auto-enqueues', async () => {
    // Backup from V7 DB owned by user_a
    const srcDir = path.join(tempDir, 'backup-src');
    const srcDb = new DatabaseManager(srcDir);
    const projA = createDefaultProject();
    projA.title = 'Backup A';
    srcDb.createProject(projA, 'user_a');
    const backupV7 = path.join(tempDir, 'v7.akharbackup');
    await srcDb.exportDatabaseBackup(backupV7);
    srcDb.close();

    // Target DB has colliding ID owned by user_b
    const targetDb = new DatabaseManager(path.join(tempDir, 'merge-target'));
    targetDb.setCloudSyncEnabled(true);
    targetDb.createProject({ ...projA, title: 'Existing B' }, 'user_b');

    await targetDb.importDatabaseBackup(backupV7, 'merge');
    expect(targetDb.getProject(projA.id)?.title).toBe('Existing B');
    expect(targetDb.getProjectOwner(projA.id)).toBe('user_b');
    const forked = targetDb.listProjects().find((p) => p.id !== projA.id)!;
    expect(targetDb.getProjectOwner(forked.id)).toBe('user_a');
    expect(targetDb.getAllSyncQueueItems()).toHaveLength(0);
    targetDb.close();

    // Also verify pre-V7 backup (no owner_id column) merges safely as NULL without overwriting foreign project
    const preV7Dir = path.join(tempDir, 'pre-v7-src');
    const raw = createPreV7Database(preV7Dir, 'legacy.akharbackup');
    const now = new Date().toISOString();
    raw.prepare(`
      INSERT INTO projects (id, title, schema_version, active_draft_id, settings_json, metadata_json, revision, created_at, updated_at, is_archived)
      VALUES (?, 'Legacy Pre-V7', 1, 'd1', '{}', '{}', 1, ?, ?, 0)
    `).run(projA.id, now, now);
    raw.close();

    const targetDb2 = new DatabaseManager(path.join(tempDir, 'merge-target-2'));
    targetDb2.setCloudSyncEnabled(true);
    targetDb2.createProject({ ...projA, title: 'Existing B 2' }, 'user_b');
    await targetDb2.importDatabaseBackup(path.join(preV7Dir, 'legacy.akharbackup'), 'merge');
    expect(targetDb2.getProject(projA.id)?.title).toBe('Existing B 2');
    const forkedPreV7 = targetDb2.listProjects().find((p) => p.id !== projA.id)!;
    expect(targetDb2.getProjectOwner(forkedPreV7.id)).toBeNull();
    expect(targetDb2.getAllSyncQueueItems()).toHaveLength(0);
    targetDb2.close();
  });

  it('17. Backup replace clears stale queue items and cannot enqueue restored foreign records', async () => {
    const srcDb = new DatabaseManager(path.join(tempDir, 'replace-src'));
    const projA = createDefaultProject();
    projA.title = 'Restored Foreign A';
    srcDb.createProject(projA, 'user_a');
    const backupFile = path.join(tempDir, 'replace.akharbackup');
    await srcDb.exportDatabaseBackup(backupFile);
    srcDb.close();

    const targetDb = new DatabaseManager(path.join(tempDir, 'replace-target'));
    targetDb.setCloudSyncEnabled(true);
    const projB = createDefaultProject();
    targetDb.createProject(projB, 'user_b');
    targetDb.saveProject(projB, 'user_b');
    expect(targetDb.getPendingSyncQueue(20, 'user_b')).toHaveLength(1);

    await targetDb.importDatabaseBackup(backupFile, 'replace');
    expect(targetDb.getAllSyncQueueItems()).toHaveLength(0);
    expect(targetDb.getPendingSyncQueue(20, 'user_b')).toHaveLength(0);
    expect(targetDb.getProjectOwner(projA.id)).toBe('user_a');
    targetDb.close();
  });

  it('18. Terminal Access denied errors mark queue items failed without infinite retry', async () => {
    const db = new DatabaseManager(path.join(tempDir, 'terminal-err'));
    db.setCloudSyncEnabled(true);
    const proj = createDefaultProject();
    db.createProject(proj, 'user_b');
    db.saveProject(proj, 'user_b');

    const mockCloud = {
      getCurrentUser: () => ({ id: 'user_b', email: 'b@test.local', name: 'B', emailVerification: true }),
      ping: async () => ({ success: true, durationMs: 1 }),
    } as unknown as AppwriteCloudManager;

    const mockTables = {
      getRow: async () => ({
        $id: proj.id,
        ownerId: 'user_a',
        cloudRevision: 1,
        updatedAt: new Date().toISOString(),
      }),
      listRows: async () => ({ total: 0, rows: [] }),
    } as any;

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: mockCloud,
      customTablesDB: mockTables,
      customGatekeeper: {
        execute: async () => ({ statusCode: 403, body: { error: 'Access denied' } }),
      },
    });

    const res = await sync.processSyncQueue();
    expect(res.errors.length).toBeGreaterThan(0);

    const items = db.getAllSyncQueueItems();
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe('failed');
    expect(items[0].retryCount).toBe(0);
    expect(items[0].lastError).toContain('Access denied');
    expect(db.getPendingSyncQueue(20, 'user_b')).toHaveLength(0);
    db.close();
  });
});
