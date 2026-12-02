/**
 * local-first-sync-safeguards.test.ts
 * Release-blocking verification suite for Akhar Studio v1.9 local-first architecture,
 * initial sign-in reconciliation, account isolation, crash recovery, and offline sync.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import Database from 'better-sqlite3';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (str: string) => Buffer.from(`MOCK_ENC:${str}`, 'utf8'),
    decryptString: (buf: Buffer) => {
      const text = buf.toString('utf8');
      if (!text.startsWith('MOCK_ENC:')) throw new Error('Corrupted');
      return text.replace('MOCK_ENC:', '');
    },
  },
  app: { getPath: () => os.tmpdir() },
}));

import { DatabaseManager, getMatchingNativeBinding } from '../src/main/database/DatabaseManager';
import { AppwriteCloudManager, CloudUser } from '../src/main/cloud/AppwriteCloudManager';
import { AppwriteSyncManager } from '../src/main/cloud/AppwriteSyncManager';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { createProjectSnapshot, chunkSnapshot } from '../src/main/cloud/ProjectSnapshotManager';

function createInMemoryCloudStore() {
  const projects = new Map<string, any>();
  const chunks = new Map<string, any[]>();

  const tablesDB = {
    getRow: async (_dbId: string, tableId: string, rowId: string) => {
      if (tableId === 'projects') {
        const row = projects.get(rowId);
        if (!row) throw { code: 404, message: 'Not found' };
        return row;
      }
      throw { code: 404, message: 'Not found' };
    },
    listRows: async (_dbId: string, tableId: string, queries?: string[]) => {
      const parsed = (queries || []).map((q) => {
        try {
          return JSON.parse(q);
        } catch {
          return {};
        }
      });
      if (tableId === 'projects') {
        let rows = Array.from(projects.values());
        const ownerQ = parsed.find((q) => q.method === 'equal' && q.attribute === 'ownerId');
        if (ownerQ?.values?.[0]) {
          rows = rows.filter((r) => r.ownerId === ownerQ.values[0]);
        }
        return { rows };
      }
      if (tableId === 'project_chunks') {
        const projQ = parsed.find((q) => q.method === 'equal' && q.attribute === 'projectId');
        const revQ = parsed.find((q) => q.method === 'equal' && q.attribute === 'cloudRevision');
        const projectId = projQ?.values?.[0];
        const rev = revQ?.values?.[0] !== undefined ? Number(revQ.values[0]) : undefined;
        let list = projectId ? chunks.get(projectId) || [] : [];
        if (rev !== undefined) {
          list = list.filter((c) => c.cloudRevision === rev);
        }
        return { rows: list };
      }
      return { rows: [] };
    },
    createRow: async (_dbId: string, tableId: string, rowId: string, data: any) => {
      if (tableId === 'project_chunks') {
        const list = chunks.get(data.projectId) || [];
        list.push({ $id: rowId, ...data });
        chunks.set(data.projectId, list);
        return { $id: rowId, ...data };
      }
      return { $id: rowId, ...data };
    },
    upsertRow: async (_dbId: string, tableId: string, rowId: string, data: any) => {
      if (tableId === 'project_chunks') {
        const list = (chunks.get(data.projectId) || []).filter((c) => c.$id !== rowId);
        list.push({ $id: rowId, ...data });
        chunks.set(data.projectId, list);
        return { $id: rowId, ...data };
      }
      return { $id: rowId, ...data };
    },
  };

  return { projects, chunks, tablesDB };
}

function createGatekeeper(
  store: ReturnType<typeof createInMemoryCloudStore>,
  getUserId: () => string | null,
  options?: { failAfterPublishCount?: number }
) {
  let publishCalls = 0;
  let fenceEpoch = 0;

  return {
    execute: async (payload: any) => {
      const userId = getUserId();
      if (!userId) {
        return { statusCode: 401, body: { success: false, error: 'Unauthorized' } };
      }
      if (payload.action === 'acquire_lease') {
        fenceEpoch++;
        return { statusCode: 200, body: { success: true, fenceEpoch } };
      }
      if (payload.action === 'publish') {
        publishCalls++;
        if (options?.failAfterPublishCount !== undefined && publishCalls > options.failAfterPublishCount) {
          throw new Error('Simulated network failure mid-sync');
        }
        const existing = store.projects.get(payload.projectId);
        if (existing && existing.ownerId !== userId) {
          return { statusCode: 403, body: { success: false, error: 'Forbidden' } };
        }
        if (existing && existing.cloudRevision !== payload.expectedBaseRevision) {
          return { statusCode: 409, body: { success: false, code: 'stale_base_revision', error: 'Conflict' } };
        }
        store.projects.set(payload.projectId, {
          $id: payload.projectId,
          ownerId: userId,
          cloudRevision: payload.targetRevision,
          headChecksum: payload.headChecksum,
          totalChunks: payload.totalChunks,
          title: payload.title,
          description: payload.description || '',
          contentUpdatedAt: new Date().toISOString(),
          isArchived: false,
        });
        return { statusCode: 200, body: { success: true, cloudRevision: payload.targetRevision } };
      }
      if (payload.action === 'delete_project') {
        const existing = store.projects.get(payload.projectId);
        if (existing && existing.ownerId === userId) {
          store.projects.set(payload.projectId, {
            ...existing,
            isArchived: true,
            description: '[DELETED]',
          });
        }
        return { statusCode: 200, body: { success: true } };
      }
      return { statusCode: 200, body: { success: true } };
    },
  };
}

function mockAuth(cloud: AppwriteCloudManager, user: CloudUser) {
  const originalFetch = global.fetch;
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: { get: (h: string) => (h.toLowerCase() === 'x-fallback-cookies' ? `{"a_session":"${user.id}"}` : null) },
    json: async () => ({}),
  }) as any;
  (cloud as any).account.get = vi.fn().mockResolvedValue({
    $id: user.id,
    email: user.email,
    name: user.name,
    emailVerification: user.emailVerification,
  });
  vi.spyOn(cloud, 'ping').mockResolvedValue({ success: true, durationMs: 1 });
  return () => {
    global.fetch = originalFetch;
  };
}

describe('v1.9 Local-First Sync & Database Preservation Safeguards', () => {
  let tempDir: string;
  let dbDir: string;
  let userDataDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-v19-sync-'));
    dbDir = path.join(tempDir, 'db');
    userDataDir = path.join(tempDir, 'ud');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('TEST 1: 20 local documents created while signed out are preserved, uploaded on sign-in, and survive restart', async () => {
    const db1 = new DatabaseManager(dbDir);
    db1.setCloudSyncEnabled(true);

    const createdIds: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const p = createDefaultProject();
      p.title = `Offline Screenplay ${i}`;
      p.metadata.author = `Author ${i}`;
      db1.createProject(p, null);
      db1.saveProject(p, null);
      createdIds.push(p.id);
    }
    expect(db1.listProjects(null)).toHaveLength(20);

    const store = createInMemoryCloudStore();
    const cloud1 = new AppwriteCloudManager(userDataDir);
    mockAuth(cloud1, { id: 'user_new', email: 'new@akhar.test', name: 'New User', emailVerification: true });
    await cloud1.login({ email: 'new@akhar.test', password: 'Password123!' });

    const sync1 = new AppwriteSyncManager({
      dbManager: db1,
      cloudManager: cloud1,
      customTablesDB: store.tablesDB as any,
      customGatekeeper: createGatekeeper(store, () => cloud1.getCurrentUser()?.id ?? null),
    });

    const syncRes = await sync1.triggerStartupOrAuthSync();
    expect(syncRes.errors).toHaveLength(0);
    expect(syncRes.processed).toBe(20);
    expect(store.projects.size).toBe(20);

    for (const id of createdIds) {
      expect(store.projects.has(id)).toBe(true);
      expect(db1.getProject(id, 'user_new')?.title).toMatch(/^Offline Screenplay /);
      expect(db1.getProjectOwner(id)).toBe('user_new');
      expect(db1.getSyncState(id)?.syncStatus).toBe('clean');
    }
    expect(db1.getPreference('initial_sync_completed:user_new')).toBeTruthy();

    sync1.dispose();
    db1.close();

    // Simulate application restart
    const db2 = new DatabaseManager(dbDir);
    const cloud2 = new AppwriteCloudManager(userDataDir);
    mockAuth(cloud2, { id: 'user_new', email: 'new@akhar.test', name: 'New User', emailVerification: true });
    await cloud2.restoreSession();

    const listedAfterRestart = db2.listProjects(cloud2.getLocalActorId());
    expect(listedAfterRestart).toHaveLength(20);
    for (const id of createdIds) {
      expect(db2.getProject(id, 'user_new')).not.toBeNull();
    }
    db2.close();
  });

  it('TEST 2: Cloud documents download locally on a fresh device/database', async () => {
    const store = createInMemoryCloudStore();
    for (let i = 1; i <= 3; i++) {
      const p = createDefaultProject();
      p.title = `Cloud Script ${i}`;
      p.revision = 1;
      const snap = createProjectSnapshot(p);
      const chunks = chunkSnapshot(snap);
      store.projects.set(p.id, {
        $id: p.id,
        ownerId: 'user_a',
        cloudRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: chunks.length,
        title: p.title,
        description: '',
        contentUpdatedAt: new Date().toISOString(),
        isArchived: false,
      });
      store.chunks.set(
        p.id,
        chunks.map((c) => ({
          $id: `${p.id}_r1_c${c.chunkIndex}`,
          projectId: p.id,
          ownerId: 'user_a',
          cloudRevision: 1,
          chunkIndex: c.chunkIndex,
          totalChunks: c.totalChunks,
          chunkData: c.chunkData,
          checksum: c.checksum,
        }))
      );
    }

    const freshDb = new DatabaseManager(dbDir);
    freshDb.setCloudSyncEnabled(true);
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuth(cloud, { id: 'user_a', email: 'a@akhar.test', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@akhar.test', password: 'Password123!' });

    const sync = new AppwriteSyncManager({
      dbManager: freshDb,
      cloudManager: cloud,
      customTablesDB: store.tablesDB as any,
      customGatekeeper: createGatekeeper(store, () => cloud.getCurrentUser()?.id ?? null),
    });

    const res = await sync.triggerStartupOrAuthSync();
    expect(res.errors).toHaveLength(0);
    expect(res.processed).toBe(3);
    expect(freshDb.listProjects('user_a')).toHaveLength(3);

    sync.dispose();
    freshDb.close();
  });

  it('TEST 3: Modifying a document offline queues edit and synchronises upon reconnect', async () => {
    const store = createInMemoryCloudStore();
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuth(cloud, { id: 'user_a', email: 'a@akhar.test', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@akhar.test', password: 'Password123!' });

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: store.tablesDB as any,
      customGatekeeper: createGatekeeper(store, () => cloud.getCurrentUser()?.id ?? null),
    });

    const proj = createDefaultProject();
    proj.title = 'Initial Title';
    db.createProject(proj, 'user_a');
    db.saveProject(proj, 'user_a');
    await sync.triggerStartupOrAuthSync();
    expect(store.projects.get(proj.id).title).toBe('Initial Title');

    // Go offline and modify locally
    sync.handleConnectivityChange(false);
    db.saveProject({ ...proj, title: 'Edited Offline', revision: 2 }, 'user_a');
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('pending_upload');

    // Reconnect and sync
    sync.handleConnectivityChange(true);
    const res = await sync.processSyncQueue();
    expect(res.errors).toHaveLength(0);
    expect(store.projects.get(proj.id).title).toBe('Edited Offline');
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');

    sync.dispose();
    db.close();
  });

  it('TEST 4: Network failure halfway through initial sync resumes cleanly without data loss or duplication', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    const ids: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const p = createDefaultProject();
      p.title = `Batch Script ${i}`;
      db.createProject(p, null);
      ids.push(p.id);
    }

    const store = createInMemoryCloudStore();
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuth(cloud, { id: 'user_a', email: 'a@akhar.test', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@akhar.test', password: 'Password123!' });

    // First pass: fail after 10 publishes
    const syncFlaky = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: store.tablesDB as any,
      customGatekeeper: createGatekeeper(store, () => cloud.getCurrentUser()?.id ?? null, { failAfterPublishCount: 10 }),
    });

    const firstRes = await syncFlaky.triggerStartupOrAuthSync();
    expect(firstRes.processed).toBe(10);
    expect(firstRes.errors.length).toBe(10);
    expect(store.projects.size).toBe(10);
    expect(db.getPreference('initial_sync_completed:user_a')).toBeNull();
    syncFlaky.dispose();

    // Second pass: network recovered, resume remaining 10
    const syncRecovered = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: store.tablesDB as any,
      customGatekeeper: createGatekeeper(store, () => cloud.getCurrentUser()?.id ?? null),
    });

    const secondRes = await syncRecovered.triggerStartupOrAuthSync();
    expect(secondRes.errors).toHaveLength(0);
    expect(secondRes.processed).toBe(10);
    expect(store.projects.size).toBe(20);
    expect(db.listProjects('user_a')).toHaveLength(20);
    expect(db.getPreference('initial_sync_completed:user_a')).toBeTruthy();

    syncRecovered.dispose();
    db.close();
  });

  it('TEST 5: Concurrent edits on two devices detect conflict and preserve both versions for resolution', async () => {
    const store = createInMemoryCloudStore();

    // Device 1 creates and syncs revision 1
    const db1 = new DatabaseManager(path.join(tempDir, 'd1'));
    db1.setCloudSyncEnabled(true);
    const cloud1 = new AppwriteCloudManager(path.join(tempDir, 'u1'));
    mockAuth(cloud1, { id: 'user_a', email: 'a@akhar.test', name: 'A', emailVerification: true });
    await cloud1.login({ email: 'a@akhar.test', password: 'Password123!' });
    const sync1 = new AppwriteSyncManager({
      dbManager: db1,
      cloudManager: cloud1,
      customTablesDB: store.tablesDB as any,
      customGatekeeper: createGatekeeper(store, () => cloud1.getCurrentUser()?.id ?? null),
    });

    const proj = createDefaultProject();
    proj.title = 'Shared Script v1';
    db1.createProject(proj, 'user_a');
    db1.saveProject(proj, 'user_a');
    await sync1.triggerStartupOrAuthSync();

    // Device 2 downloads revision 1
    const db2 = new DatabaseManager(path.join(tempDir, 'd2'));
    db2.setCloudSyncEnabled(true);
    const cloud2 = new AppwriteCloudManager(path.join(tempDir, 'u2'));
    mockAuth(cloud2, { id: 'user_a', email: 'a@akhar.test', name: 'A', emailVerification: true });
    await cloud2.login({ email: 'a@akhar.test', password: 'Password123!' });
    const sync2 = new AppwriteSyncManager({
      dbManager: db2,
      cloudManager: cloud2,
      customTablesDB: store.tablesDB as any,
      customGatekeeper: createGatekeeper(store, () => cloud2.getCurrentUser()?.id ?? null),
    });
    await sync2.triggerStartupOrAuthSync();

    // Device 1 edits and syncs revision 2
    db1.saveProject({ ...proj, title: 'Device 1 Edit', revision: 2 }, 'user_a');
    await sync1.processSyncQueue();
    expect(store.projects.get(proj.id).cloudRevision).toBe(2);

    // Device 2 edits offline and tries to sync -> conflict detected!
    db2.saveProject({ ...proj, title: 'Device 2 Edit', revision: 2 }, 'user_a');
    await sync2.processSyncQueue();
    const conflicts = db2.getConflicts(proj.id, 'user_a');
    expect(conflicts.length).toBeGreaterThanOrEqual(1);
    expect(db2.getProject(proj.id, 'user_a')?.title).toBe('Device 2 Edit');

    sync1.dispose();
    sync2.dispose();
    db1.close();
    db2.close();
  });

  it('TEST 6 & TEST 7: Logout preserves local DB and switching accounts enforces strict isolation', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);

    const localOnly = createDefaultProject();
    localOnly.title = 'Local Only Draft';
    db.createProject(localOnly, null);

    const projA = createDefaultProject();
    projA.title = 'Account A Private';
    db.createProject(projA, 'user_a');

    const projB = createDefaultProject();
    projB.title = 'Account B Private';
    db.createProject(projB, 'user_b');

    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuth(cloud, { id: 'user_a', email: 'a@akhar.test', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@akhar.test', password: 'Password123!' });
    expect(db.listProjects(cloud.getLocalActorId()).map((p) => p.id)).toContain(projA.id);
    expect(db.listProjects(cloud.getLocalActorId()).map((p) => p.id)).not.toContain(projB.id);

    // Sign out: local DB rows remain intact; signed-out actor sees only unowned local-only docs
    await cloud.logout();
    expect(cloud.getLocalActorId()).toBeNull();
    expect(db.listProjects(cloud.getLocalActorId()).map((p) => p.id)).toEqual([localOnly.id]);
    expect(db.getProject(projA.id, 'user_a')?.title).toBe('Account A Private');

    // Switch to Account B: sees B + unowned local-only, never A
    mockAuth(cloud, { id: 'user_b', email: 'b@akhar.test', name: 'B', emailVerification: true });
    await cloud.login({ email: 'b@akhar.test', password: 'Password123!' });
    const listB = db.listProjects(cloud.getLocalActorId()).map((p) => p.id);
    expect(listB).toContain(projB.id);
    expect(listB).toContain(localOnly.id);
    expect(listB).not.toContain(projA.id);

    db.close();
  });

  it('TEST 8: Appwrite authentication and sync failures never reset or corrupt local database', async () => {
    const db = new DatabaseManager(dbDir);
    db.setCloudSyncEnabled(true);
    const proj = createDefaultProject();
    proj.title = 'Precious Local Script';
    db.createProject(proj, null);

    const cloud = new AppwriteCloudManager(userDataDir);
    global.fetch = vi.fn().mockRejectedValue(new Error('500 Appwrite outage')) as any;
    const loginRes = await cloud.login({ email: 'a@akhar.test', password: 'Password123!' });
    expect(loginRes.success).toBe(false);

    // Local DB remains completely intact
    expect(db.listProjects(null)).toHaveLength(1);
    expect(db.getProject(proj.id, null)?.title).toBe('Precious Local Script');
    db.close();
  });

  it('TEST 9: Upgrading from a pre-v1.9 (pre-Migration 7) database preserves all existing local data', () => {
    const legacyDir = path.join(tempDir, 'legacy-db');
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyDbPath = path.join(legacyDir, 'akharstudio.db');
    const binding = getMatchingNativeBinding();
    const rawDb = new Database(legacyDbPath, binding ? { nativeBinding: binding } : {});

    // Create v1-style schema without owner_id columns
    rawDb.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, description TEXT NOT NULL);
      CREATE TABLE app_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, schema_version INTEGER NOT NULL DEFAULT 1,
        active_draft_id TEXT NOT NULL, settings_json TEXT NOT NULL, metadata_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, is_archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE drafts (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, is_main INTEGER NOT NULL DEFAULT 0,
        source_draft_id TEXT, sort_order INTEGER NOT NULL DEFAULT 0, blocks_json TEXT NOT NULL,
        word_count INTEGER NOT NULL DEFAULT 0, page_count INTEGER NOT NULL DEFAULT 1,
        scene_count INTEGER NOT NULL DEFAULT 0, character_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE project_assets (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, asset_type TEXT NOT NULL, mime_type TEXT NOT NULL, filename TEXT NOT NULL, data BLOB NOT NULL, byte_size INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE recent_external_files (file_path TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, last_opened_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (1, '2025-01-01T00:00:00.000Z', 'Initial');
    `);

    const now = new Date().toISOString();
    const legacyProj = createDefaultProject();
    legacyProj.title = 'Legacy v1.8 Screenplay';
    rawDb
      .prepare('INSERT INTO projects VALUES (?, ?, 1, ?, ?, ?, 3, ?, ?, 0)')
      .run(
        legacyProj.id,
        legacyProj.title,
        legacyProj.activeDraftId,
        JSON.stringify(legacyProj.settings),
        JSON.stringify(legacyProj.metadata),
        now,
        now
      );
    rawDb
      .prepare('INSERT INTO drafts VALUES (?, ?, ?, 1, NULL, 0, ?, 0, 1, 0, 0, ?, ?)')
      .run(
        legacyProj.drafts[0].id,
        legacyProj.id,
        legacyProj.drafts[0].name,
        JSON.stringify(legacyProj.drafts[0].blocks),
        now,
        now
      );
    rawDb.close();

    // Open with v1.9 DatabaseManager -> runs Migrations 2..8 cleanly
    const upgradedDb = new DatabaseManager(legacyDir);
    const loaded = upgradedDb.getProject(legacyProj.id, null);
    expect(loaded).not.toBeNull();
    expect(loaded?.title).toBe('Legacy v1.8 Screenplay');
    expect(upgradedDb.listProjects(null)).toHaveLength(1);
    upgradedDb.close();
  });

  it('TEST 10: Crash during sync (stale processing queue item) recovers safely on restart', async () => {
    const db1 = new DatabaseManager(dbDir);
    db1.setCloudSyncEnabled(true);
    const proj = createDefaultProject();
    proj.title = 'Crash Recovery Script';
    db1.createProject(proj, 'user_a');
    db1.saveProject(proj, 'user_a');
    const [qItem] = db1.getPendingSyncQueue(10, 'user_a');
    db1.updateSyncQueueItem(qItem.id, { status: 'processing' });
    db1.close();

    // Restart: stale processing item should be recovered and synced
    const db2 = new DatabaseManager(dbDir);
    const store = createInMemoryCloudStore();
    const cloud = new AppwriteCloudManager(userDataDir);
    mockAuth(cloud, { id: 'user_a', email: 'a@akhar.test', name: 'A', emailVerification: true });
    await cloud.login({ email: 'a@akhar.test', password: 'Password123!' });

    const sync = new AppwriteSyncManager({
      dbManager: db2,
      cloudManager: cloud,
      customTablesDB: store.tablesDB as any,
      customGatekeeper: createGatekeeper(store, () => cloud.getCurrentUser()?.id ?? null),
    });
    const res = await sync.triggerStartupOrAuthSync();
    expect(res.errors).toHaveLength(0);
    expect(store.projects.has(proj.id)).toBe(true);
    expect(db2.getSyncState(proj.id)?.syncStatus).toBe('clean');

    sync.dispose();
    db2.close();
  });
});
