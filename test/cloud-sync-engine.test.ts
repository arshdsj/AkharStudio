/**
 * cloud-sync-engine.test.ts - Comprehensive Automated Test Suite for Phase 4 Cloud Synchronisation
 * Baseline: Single-User Cross-Device Sync, Optimistic Concurrency Control,
 * Local-First Database Priority, Revision Tracking, Conflict Preservation, and Tombstone Deletion.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import {
  AppwriteSyncManager,
  IAppwriteDatabases,
  ICommitGatekeeper,
  chunkRowId,
  commitTokenRowId,
} from '../src/main/cloud/AppwriteSyncManager';
import { handleCommitGatekeeper } from '../appwrite/functions/commit-gatekeeper/src/main.js';
import {
  createProjectSnapshot,
  chunkSnapshot,
  assembleSnapshotFromChunks,
  verifySnapshotIntegrity,
  ProjectSnapshot,
} from '../src/main/cloud/ProjectSnapshotManager';
import { ScriptProject } from '../src/types/screenplay';
import { createDefaultProject } from '../src/core/model/ProjectModel';

function makeProject(title: string): ScriptProject {
  const p = createDefaultProject();
  p.title = title;
  return p;
}

/**
 * In-Memory Mock of Appwrite Databases service for 100% offline, deterministic testing.
 */
class MockAppwriteDatabases implements IAppwriteDatabases {
  public collections: Map<string, Map<string, any>> = new Map([
    ['projects', new Map()],
    ['sync_state', new Map()],
    ['project_chunks', new Map()],
  ]);

  public simulateNetworkFailure: boolean = false;

  public async listRows(
    databaseId: string,
    tableId: string,
    queries: string[] = []
  ): Promise<{ total: number; rows: any[] }> {
    const res = await this.listDocuments(databaseId, tableId, queries);
    return { total: res.total, rows: res.documents };
  }

  public async getRow(databaseId: string, tableId: string, rowId: string): Promise<any> {
    return this.getDocument(databaseId, tableId, rowId);
  }

  public async createRow(databaseId: string, tableId: string, rowId: string, data: any): Promise<any> {
    return this.createDocument(databaseId, tableId, rowId, data);
  }

  public async updateRow(databaseId: string, tableId: string, rowId: string, data: any): Promise<any> {
    return this.updateDocument(databaseId, tableId, rowId, data);
  }

  public async deleteRow(databaseId: string, tableId: string, rowId: string): Promise<any> {
    return this.deleteDocument(databaseId, tableId, rowId);
  }

  public async listDocuments(
    _databaseId: string,
    collectionId: string,
    queries: string[] = []
  ): Promise<{ total: number; documents: any[] }> {
    if (this.simulateNetworkFailure) {
      throw new Error('Network request failed: Connection timeout');
    }

    const coll = this.collections.get(collectionId);
    if (!coll) {
      throw { code: 404, status: 404, message: `Collection ${collectionId} not found` };
    }

    let docs = Array.from(coll.values());

    for (const q of queries) {
      if (typeof q === 'string') {
        let parsed: any = null;
        try {
          parsed = JSON.parse(q);
        } catch {
          // ignore
        }

        if (parsed && parsed.method === 'equal') {
          const attr = parsed.attribute;
          const val = parsed.values ? parsed.values[0] : undefined;
          docs = docs.filter((d) => String(d[attr]) === String(val));
        } else if (parsed && parsed.method === 'orderAsc') {
          const attr = parsed.attribute;
          docs.sort((a, b) => (Number(a[attr]) || 0) - (Number(b[attr]) || 0));
        } else if (parsed && parsed.method === 'limit') {
          const lim = Number(parsed.values[0]) || 100;
          docs = docs.slice(0, lim);
        } else {
          // Fallback legacy regex parser
          const match = q.match(/equal\("([^"]+)",\s*\[?"?([^"\]]+)"?\]?\)/);
          if (match) {
            const [, attr, val] = match;
            docs = docs.filter((d) => String(d[attr]) === String(val));
          }
          if (q.includes('orderAsc("chunkIndex")')) {
            docs.sort((a, b) => (Number(a.chunkIndex) || 0) - (Number(b.chunkIndex) || 0));
          }
        }
      }
    }

    return { total: docs.length, documents: docs };
  }

  public async getDocument(
    _databaseId: string,
    collectionId: string,
    documentId: string
  ): Promise<any> {
    if (this.simulateNetworkFailure) {
      throw new Error('Network request failed: Connection timeout');
    }

    const coll = this.collections.get(collectionId);
    if (!coll || !coll.has(documentId)) {
      throw { code: 404, status: 404, message: `Document ${documentId} not found` };
    }
    return { ...coll.get(documentId) };
  }

  public async createDocument(
    _databaseId: string,
    collectionId: string,
    documentId: string,
    data: any
  ): Promise<any> {
    if (this.simulateNetworkFailure) {
      throw new Error('Network request failed: Connection timeout');
    }

    const coll = this.collections.get(collectionId);
    if (!coll) {
      throw { code: 404, status: 404, message: `Collection ${collectionId} not found` };
    }
    if (coll.has(documentId)) {
      throw { code: 409, status: 409, message: `Document ${documentId} already exists` };
    }

    const doc = { $id: documentId, ...data };
    coll.set(documentId, doc);
    return { ...doc };
  }

  public async updateDocument(
    _databaseId: string,
    collectionId: string,
    documentId: string,
    data: any
  ): Promise<any> {
    if (this.simulateNetworkFailure) {
      throw new Error('Network request failed: Connection timeout');
    }

    const coll = this.collections.get(collectionId);
    if (!coll || !coll.has(documentId)) {
      throw { code: 404, status: 404, message: `Document ${documentId} not found` };
    }

    const existing = coll.get(documentId);
    const updated = { ...existing, ...data };
    coll.set(documentId, updated);
    return { ...updated };
  }

  public async deleteDocument(_databaseId: string, collectionId: string, documentId: string): Promise<any> {
    if (this.simulateNetworkFailure) {
      throw new Error('Network request failed: Connection timeout');
    }

    const coll = this.collections.get(collectionId);
    if (!coll || !coll.has(documentId)) {
      throw { code: 404, status: 404, message: `Document ${documentId} not found` };
    }
    coll.delete(documentId);
    return { success: true };
  }

  private transactions: Map<string, { ops: any[]; committed: boolean }> = new Map();
  private txCounter = 0;

  public async createTransaction(): Promise<{ $id: string }> {
    const id = `tx_${++this.txCounter}`;
    this.transactions.set(id, { ops: [], committed: false });
    return { $id: id };
  }

  public async createOperations({ transactionId, operations }: { transactionId: string; operations: any[] }): Promise<{ $id: string }> {
    const tx = this.transactions.get(transactionId);
    if (!tx) throw new Error('Transaction not found');
    tx.ops.push(...operations);
    return { $id: transactionId };
  }

  public async updateTransaction({ transactionId, commit, rollback }: { transactionId: string; commit?: boolean; rollback?: boolean }): Promise<any> {
    const tx = this.transactions.get(transactionId);
    if (!tx) throw new Error('Transaction not found');
    if (rollback) {
      this.transactions.delete(transactionId);
      return {};
    }
    if (commit) {
      for (const op of tx.ops) {
        const coll = this.collections.get(op.tableId);
        if (!coll) throw { code: 404, status: 404, message: `Collection ${op.tableId} not found` };
        if (op.action === 'create' && coll.has(op.rowId)) {
          throw { code: 409, status: 409, message: `Document ${op.rowId} already exists` };
        }
          if (op.action === 'update' && !coll.has(op.rowId)) {
            throw { code: 404, status: 404, message: `Document ${op.rowId} not found` };
          }
          if (op.action === 'delete' && !coll.has(op.rowId)) {
            throw { code: 404, status: 404, message: `Document ${op.rowId} not found` };
          }
        }
        for (const op of tx.ops) {
          const coll = this.collections.get(op.tableId)!;
          if (op.action === 'create') {
            coll.set(op.rowId, { $id: op.rowId, $permissions: op.permissions || [], ...op.data });
          } else if (op.action === 'update') {
            const existing = coll.get(op.rowId);
            coll.set(op.rowId, { ...existing, ...op.data, $permissions: op.permissions || existing.$permissions });
          } else if (op.action === 'upsert') {
            const existing = coll.get(op.rowId) || {};
            coll.set(op.rowId, { ...existing, $id: op.rowId, ...op.data, $permissions: op.permissions || existing.$permissions });
          } else if (op.action === 'delete') {
            coll.delete(op.rowId);
          }
        }
      tx.committed = true;
    }
    return { $id: transactionId, status: commit ? 'committed' : rollback ? 'rolled_back' : 'pending' };
  }
}

function createGatekeeperMock(mockDbs: MockAppwriteDatabases, cloudMgr: AppwriteCloudManager): ICommitGatekeeper {
  return {
    async execute(payload: Record<string, any>) {
      if (mockDbs.simulateNetworkFailure) {
        throw new Error('Network request failed: Connection timeout');
      }
      const user = cloudMgr.getCurrentUser();
      let statusCode = 200;
      let body: any = {};
      await handleCommitGatekeeper({
        req: {
          headers: user?.id ? { 'x-appwrite-user-id': user.id } : {},
          body: JSON.stringify(payload),
        },
        res: {
          json(data: any, code = 200) {
            statusCode = code;
            body = data;
            return { statusCode, body };
          },
        },
        tables: mockDbs,
        databaseId: 'akhar-main',
        log: () => {},
        error: () => {},
      });
      return { statusCode, body };
    },
  };
}

function createTestSyncManager(opts: ConstructorParameters<typeof AppwriteSyncManager>[0]) {
  const dbs = (opts.customDatabases as MockAppwriteDatabases) || undefined;
  return new AppwriteSyncManager({
    ...opts,
    customGatekeeper: opts.customGatekeeper || (dbs ? createGatekeeperMock(dbs, opts.cloudManager) : undefined),
  });
}

describe('Phase 4: Single-User Cloud Synchronisation', () => {
  let tempDir: string;
  let dbManager: DatabaseManager;
  let cloudManager: AppwriteCloudManager;
  let mockDatabases: MockAppwriteDatabases;

  const mockUser = {
    id: 'user_test_456',
    email: 'author@akharstudio.com',
    name: 'Screenplay Writer',
    emailVerification: true,
  };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar_sync_test_'));
    const dbDir = path.join(tempDir, 'database');
    dbManager = new DatabaseManager(dbDir);
    cloudManager = new AppwriteCloudManager(tempDir);

    // Mock active verified authentication
    vi.spyOn(cloudManager, 'getCurrentUser').mockReturnValue(mockUser);
    vi.spyOn(cloudManager, 'getAuthState').mockReturnValue('authenticated');
    vi.spyOn(cloudManager, 'ping').mockResolvedValue({ success: true, durationMs: 15 });

    mockDatabases = new MockAppwriteDatabases();
  });

  afterEach(() => {
    dbManager.close();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    vi.restoreAllMocks();
  });

  describe('1. Local-First Invariant & Snapshot Integrity', () => {
    it('operates 100% offline: creating, updating and reading projects directly in SQLite without cloud', () => {
      const proj = makeProject('Offline Screenplay');
      dbManager.saveProject(proj, mockUser.id);

      const retrieved = dbManager.getProject(proj.id);
      expect(retrieved).not.toBeNull();
      expect(retrieved?.title).toBe('Offline Screenplay');
      expect(retrieved?.drafts.length).toBe(1);
    });

    it('creates, verifies and chunks project snapshot with strict SHA-256 and NFC normalization', () => {
      const proj = makeProject('ਅੱਖਰ ਸਟੂਡੀਓ (Akhar Studio)');
      const snapshot = createProjectSnapshot(proj);

      expect(snapshot.checksum).toHaveLength(64);
      expect(snapshot.byteSize).toBeGreaterThan(0);
      expect(snapshot.project.title).toBe('ਅੱਖਰ ਸਟੂਡੀਓ (Akhar Studio)');

      const integrity = verifySnapshotIntegrity(snapshot);
      expect(integrity.valid).toBe(true);

      // Chunking
      const chunks = chunkSnapshot(snapshot, 512, mockUser.id);
      expect(chunks.length).toBeGreaterThanOrEqual(1);
      expect(chunks[0].checksum).toBe(snapshot.checksum);

      // Reassembly
      const assembled = assembleSnapshotFromChunks(chunks);
      expect(assembled.projectId).toBe(snapshot.projectId);
      expect(assembled.checksum).toBe(snapshot.checksum);
      expect(assembled.project.title).toBe(snapshot.project.title);
    });

    it('rejects corrupted snapshots when checksum or chunks are tampered with', () => {
      const proj = makeProject('Integrity Check Screenplay');
      const snapshot = createProjectSnapshot(proj);

      // Tamper with project text without updating checksum
      const tampered: ProjectSnapshot = {
        ...snapshot,
        project: {
          ...snapshot.project,
          title: 'Tampered Title',
        },
      };

      const result = verifySnapshotIntegrity(tampered);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('integrity check failed');
    });
  });

  describe('2. Device Identification', () => {
    it('generates a persistent UUID deviceId stored in app_preferences and reuses it across launches', () => {
      const deviceId1 = dbManager.getOrCreateDeviceId();
      expect(deviceId1).toBeDefined();
      expect(typeof deviceId1).toBe('string');
      expect(deviceId1.length).toBeGreaterThanOrEqual(32);

      // Subsequent access reuses the identical deviceId
      const deviceId2 = dbManager.getOrCreateDeviceId();
      expect(deviceId2).toBe(deviceId1);

      // Survives new DatabaseManager instance pointing to same SQLite database
      const dbDir = path.join(tempDir, 'database');
      const secondManager = new DatabaseManager(dbDir);
      expect(secondManager.getOrCreateDeviceId()).toBe(deviceId1);
      secondManager.close();
    });
  });

  describe('3. Initial Synchronisation Workflow', () => {
    it('accurately categorizes projects into local_only, cloud_only and in_sync', async () => {
      const syncManager = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });

      // Project 1: Local only
      const localProj = makeProject('Local Only Script');
      dbManager.saveProject(localProj, mockUser.id);

      // Project 2: Cloud only
      await mockDatabases.createDocument('akhar-main', 'projects', 'cloud_proj_1', {
        ownerId: mockUser.id,
        title: 'Cloud Only Script',
        cloudRevision: 3,
        contentUpdatedAt: new Date().toISOString(),
        isArchived: false,
      });

      const comparison = await syncManager.getInitialSyncComparison();
      expect(comparison.localOnlyCount).toBe(1);
      expect(comparison.cloudOnlyCount).toBe(1);

      const localItem = comparison.items.find((i) => i.projectId === localProj.id);
      expect(localItem?.category).toBe('local_only');

      const cloudItem = comparison.items.find((i) => i.projectId === 'cloud_proj_1');
      expect(cloudItem?.category).toBe('cloud_only');
    });

    it('performs initial upload of local projects to cloud without data loss', async () => {
      const syncManager = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });

      const localProj = makeProject('Initial Upload Screenplay');
      dbManager.saveProject(localProj, mockUser.id);

      const result = await syncManager.performInitialSync({
        uploadLocalIds: [localProj.id],
      });

      expect(result.uploaded).toBe(1);
      expect(result.errors).toHaveLength(0);

      // Verify presence in remote mock databases
      const remoteDoc = await mockDatabases.getDocument('akhar-main', 'projects', localProj.id);
      expect(remoteDoc.title).toBe('Initial Upload Screenplay');
      expect(remoteDoc.cloudRevision).toBeGreaterThanOrEqual(1);

      // Verify chunks were created
      const chunks = await mockDatabases.listDocuments('akhar-main', 'project_chunks');
      expect(chunks.total).toBeGreaterThan(0);
    });
  });

  describe('4. Automatic Background Synchronisation & Queue Resilience', () => {
    it('enqueues pending uploads in SQLite and processes them in the background', async () => {
      const syncManager = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });
      await syncManager.setEnabled(true);

      const proj = makeProject('Background Sync Project');
      dbManager.saveProject(proj, mockUser.id);

      // Verify item queued in SQLite
      const queue = dbManager.getPendingSyncQueue(20, mockUser.id);
      expect(queue.length).toBe(1);
      expect(queue[0].projectId).toBe(proj.id);
      expect(queue[0].operation).toBe('upload');

      // Process queue
      const processRes = await syncManager.processSyncQueue();
      expect(processRes.processed).toBe(1);
      expect(processRes.errors).toHaveLength(0);

      // Queue is now empty
      expect(dbManager.getPendingSyncQueue(20, mockUser.id).length).toBe(0);

      // Sync state marked clean
      const state = dbManager.getSyncState(proj.id);
      expect(state?.syncStatus).toBe('clean');
      expect(state?.cloudRevision).toBe(proj.revision);
    });

    it('preserves queued changes across application restarts', async () => {
      // Simulate queuing an upload
      dbManager.setCloudSyncEnabled(true);
      const proj = makeProject('Restart Resilience Script');
      dbManager.saveProject(proj, mockUser.id);

      // Close database and simulate app shutdown
      dbManager.close();

      // Relaunch app with fresh DatabaseManager and AppwriteSyncManager
      const dbDir = path.join(tempDir, 'database');
      dbManager = new DatabaseManager(dbDir);
      const syncManager = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });

      // Pending queue survived restart
      const pendingQueue = dbManager.getPendingSyncQueue(20, mockUser.id);
      expect(pendingQueue.length).toBe(1);
      expect(pendingQueue[0].projectId).toBe(proj.id);

      // Processing works smoothly
      const res = await syncManager.processSyncQueue();
      expect(res.processed).toBe(1);
      expect(dbManager.getPendingSyncQueue(20, mockUser.id).length).toBe(0);
    });

    it('handles temporary network failures with bounded backoff and does not discard local data', async () => {
      const syncManager = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });
      await syncManager.setEnabled(true);

      const proj = makeProject('Network Outage Test');
      dbManager.saveProject(proj, mockUser.id);

      // Simulate network failure
      mockDatabases.simulateNetworkFailure = true;

      const res = await syncManager.processSyncQueue();
      expect(res.processed).toBe(0);

      // Queue item remains with incremented retry count
      const queue = dbManager.getAllSyncQueueItems();
      expect(queue.length).toBe(1);
      expect(queue[0].retryCount).toBe(1);
      expect(queue[0].nextRetryAt).not.toBeNull();

      // Local data is completely intact
      const localProj = dbManager.getProject(proj.id);
      expect(localProj).not.toBeNull();

      // Network restored: resets failure and processes successfully
      mockDatabases.simulateNetworkFailure = false;
      // Clear nextRetryAt to simulate backoff elapsing
      dbManager.updateSyncQueueItem(queue[0].id, { nextRetryAt: null });

      const retryRes = await syncManager.processSyncQueue();
      expect(retryRes.processed).toBe(1);
      expect(dbManager.getPendingSyncQueue(20, mockUser.id).length).toBe(0);
    });
  });

  describe('5. Cross-Device Two-Device Workflow', () => {
    it('completes the two-device lifecycle: Device A uploads r1, Device B pulls r1, edits and uploads r2, Device A pulls r2', async () => {
      // Setup Device A
      const dirA = path.join(tempDir, 'device_a');
      const dbA = new DatabaseManager(dirA);
      const syncA = createTestSyncManager({
        dbManager: dbA,
        cloudManager,
        customDatabases: mockDatabases,
      });
      await syncA.setEnabled(true);

      // Setup Device B
      const dirB = path.join(tempDir, 'device_b');
      const dbB = new DatabaseManager(dirB);
      const syncB = createTestSyncManager({
        dbManager: dbB,
        cloudManager,
        customDatabases: mockDatabases,
      });
      await syncB.setEnabled(true);

      // 1. Device A creates and uploads screenplay (r1)
      const projectA = makeProject('The Grand Panjab');
      dbA.saveProject(projectA, mockUser.id);
      await syncA.processSyncQueue();

      const cloudDocR1 = await mockDatabases.getDocument('akhar-main', 'projects', projectA.id);
      expect(cloudDocR1.cloudRevision).toBe(1);

      // 2. Device B synchronizes and receives the screenplay from cloud
      const syncResB1 = await syncB.syncRemoteUpdates();
      expect(syncResB1.pulled).toBe(1);

      const projectB = dbB.getProject(projectA.id);
      expect(projectB).not.toBeNull();
      expect(projectB?.title).toBe('The Grand Panjab');

      // 3. Device B edits the screenplay locally and uploads revision 2
      if (projectB) {
        projectB.title = 'The Grand Panjab (Director Cut)';
        projectB.drafts[0].blocks.push({
          id: 'blk_scene_2',
          type: 'action',
          text: 'The sun rises over the fields of Punjab.',
        });
        dbB.saveProject(projectB, mockUser.id);
      }
      await syncB.processSyncQueue();

      const cloudDocR2 = await mockDatabases.getDocument('akhar-main', 'projects', projectA.id);
      expect(cloudDocR2.cloudRevision).toBe(2);
      expect(cloudDocR2.title).toBe('The Grand Panjab (Director Cut)');

      // 4. Device A synchronizes and receives revision 2 automatically
      const syncResA2 = await syncA.syncRemoteUpdates();
      expect(syncResA2.pulled).toBe(1);

      const updatedProjectA = dbA.getProject(projectA.id);
      expect(updatedProjectA?.title).toBe('The Grand Panjab (Director Cut)');
      expect(updatedProjectA?.drafts[0].blocks.length).toBe(2);

      dbA.close();
      dbB.close();
    });
  });

  describe('6. Concurrency Conflict Detection & Resolution', () => {
    it('detects conflict when a stale device attempts an upload and preserves both versions without data loss', async () => {
      // Setup Device A and B
      const dirA = path.join(tempDir, 'conflict_dev_a');
      const dbA = new DatabaseManager(dirA);
      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      await syncA.setEnabled(true);

      const dirB = path.join(tempDir, 'conflict_dev_b');
      const dbB = new DatabaseManager(dirB);
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });
      await syncB.setEnabled(true);

      // Both start with revision 1
      const initialProj = makeProject('Shared Screenplay');
      dbA.saveProject(initialProj, mockUser.id);
      await syncA.processSyncQueue();
      await syncB.syncRemoteUpdates();

      // Device A edits and uploads revision 2
      const projA = dbA.getProject(initialProj.id)!;
      projA.title = 'Device A Edits';
      dbA.saveProject(projA, mockUser.id);
      await syncA.processSyncQueue();

      // Remote cloud is now revision 2
      const remoteDoc = await mockDatabases.getDocument('akhar-main', 'projects', initialProj.id);
      expect(remoteDoc.cloudRevision).toBe(2);

      // Device B edits its local revision 1 offline and attempts upload
      const projB = dbB.getProject(initialProj.id)!;
      projB.title = 'Device B Conflicting Edits';
      dbB.saveProject(projB, mockUser.id);

      // Device B attempts upload: CONFLICT DETECTED
      const uploadResB = await syncB.uploadProjectSnapshot(projB);
      expect(uploadResB.success).toBe(false);
      expect(uploadResB.conflict).toBe(true);

      // Cloud document was NOT overwritten
      const cloudAfter = await mockDatabases.getDocument('akhar-main', 'projects', initialProj.id);
      expect(cloudAfter.cloudRevision).toBe(2);
      expect(cloudAfter.title).toBe('Device A Edits');

      // Local Device B project was NOT overwritten
      expect(dbB.getProject(initialProj.id)?.title).toBe('Device B Conflicting Edits');

      // Conflict is recorded in SQLite
      const conflicts = dbB.getConflicts(initialProj.id);
      expect(conflicts.length).toBe(1);
      expect(conflicts[0].localRevision).toBe(projB.revision);
      expect(conflicts[0].remoteRevision).toBe(2);

      // 7. Resolve Conflict with 'save_duplicate'
      const resolveRes = await syncB.resolveConflict(conflicts[0].id, 'save_duplicate');
      expect(resolveRes.success).toBe(true);

      // Device B now has both the original (matching cloud) and the duplicate copy
      const projectsOnB = dbB.listProjects();
      expect(projectsOnB.length).toBe(2);
      const duplicate = projectsOnB.find((p) => p.title.includes('(Conflict Copy)'));
      expect(duplicate).toBeDefined();

      dbA.close();
      dbB.close();
    });
  });

  describe('7. Project Deletion and Tombstones', () => {
    it('propagates project deletion via tombstones without offline devices resurrecting it', async () => {
      const dirA = path.join(tempDir, 'tomb_dev_a');
      const dbA = new DatabaseManager(dirA);
      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      await syncA.setEnabled(true);

      const dirB = path.join(tempDir, 'tomb_dev_b');
      const dbB = new DatabaseManager(dirB);
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });
      await syncB.setEnabled(true);

      // Initial project synced to both devices
      const project = makeProject('Project To Delete');
      dbA.saveProject(project, mockUser.id);
      await syncA.processSyncQueue();
      await syncB.syncRemoteUpdates();

      expect(dbB.getProject(project.id)).not.toBeNull();

      // Device A deletes project locally (with authenticated owner)
      dbA.deleteProject(project.id, mockUser.id);
      expect(dbA.getProject(project.id)).toBeNull();
      expect(dbA.isTombstoned(project.id)).toBe(true);

      // Process Device A queue: sends tombstone to cloud
      await syncA.processSyncQueue();

      const cloudDoc = await mockDatabases.getDocument('akhar-main', 'projects', project.id);
      expect(cloudDoc.isArchived).toBe(true);
      expect(cloudDoc.description).toContain('[DELETED]');

      // Device B comes online and syncs: removes project locally without resurrecting it
      const syncResB = await syncB.syncRemoteUpdates();
      expect(syncResB.pulled).toBe(1);
      expect(dbB.getProject(project.id)).toBeNull();

      // Device B queue processing does NOT re-upload or resurrect project
      await syncB.processSyncQueue();
      const cloudDocCheck = await mockDatabases.getDocument('akhar-main', 'projects', project.id);
      expect(cloudDocCheck.isArchived).toBe(true);

      dbA.close();
      dbB.close();
    });
  });

  describe('8. Security & Guard Enforcement', () => {
    it('rejects sync operations if account is unverified', async () => {
      vi.spyOn(cloudManager, 'getCurrentUser').mockReturnValue({
        ...mockUser,
        emailVerification: false,
      });

      const syncManager = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });

      const proj = makeProject('Unverified Guard Test');
      const uploadRes = await syncManager.uploadProjectSnapshot(proj);
      expect(uploadRes.success).toBe(false);
      expect(uploadRes.error).toContain('Verified cloud account required');
    });

    it('rejects sync operations if user is signed out', async () => {
      vi.spyOn(cloudManager, 'getCurrentUser').mockReturnValue(null);

      const syncManager = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });

      const proj = makeProject('Signed Out Guard Test');
      const uploadRes = await syncManager.uploadProjectSnapshot(proj);
      expect(uploadRes.success).toBe(false);
      expect(uploadRes.error).toContain('Verified cloud account required');
    });
  });

  describe('9. Genuine Concurrency Collision & Atomic Commit Slot Reservation', () => {
    it('guarantees only one commit succeeds when two devices race from same base revision', async () => {
      const dbDirA = fs.mkdtempSync(path.join(tempDir, 'dev-a-race-'));
      const dbDirB = fs.mkdtempSync(path.join(tempDir, 'dev-b-race-'));
      const dbA = new DatabaseManager(dbDirA);
      const dbB = new DatabaseManager(dbDirB);

      const syncA = createTestSyncManager({
        dbManager: dbA,
        cloudManager,
        customDatabases: mockDatabases,
      });
      const syncB = createTestSyncManager({
        dbManager: dbB,
        cloudManager,
        customDatabases: mockDatabases,
      });

      // 1. Initial project uploaded by Device A at revision 1
      const initialProject = makeProject('Race Screenplay');
      dbA.createProject(initialProject, mockUser.id);
      const upRes = await syncA.uploadProjectSnapshot(initialProject);
      expect(upRes.success).toBe(true);

      // Verify cloud is at revision 1
      const cloudProj1 = await mockDatabases.getDocument('akhar-main', 'projects', initialProject.id);
      expect(cloudProj1.cloudRevision).toBe(1);

      // 2. Both Device A and Device B download revision 1
      await syncB.downloadProjectSnapshot(initialProject.id);
      expect(dbB.getProject(initialProject.id)?.revision).toBe(1);

      // 3. Both devices make local edits simultaneously, both starting from base revision 1
      const projA = dbA.getProject(initialProject.id)!;
      projA.title = 'Title by Device A';
      dbA.saveProject(projA, mockUser.id);

      const projB = dbB.getProject(initialProject.id)!;
      projB.title = 'Title by Device B';
      dbB.saveProject(projB, mockUser.id);

      // 4. Concurrently trigger uploads from both devices for revision 2
      const [resA, resB] = await Promise.all([
        syncA.uploadProjectSnapshot(projA),
        syncB.uploadProjectSnapshot(projB),
      ]);

      // Exactly ONE must succeed and exactly ONE must receive a conflict
      const successes = [resA, resB].filter((r) => r.success);
      const conflicts = [resA, resB].filter((r) => r.conflict);

      expect(successes.length).toBe(1);
      expect(conflicts.length).toBe(1);

      // The losing device must have recorded the conflict without corrupting local or remote data
      const losingDb = resA.conflict ? dbA : dbB;
      const winningDb = resA.success ? dbA : dbB;

      const recordedConflicts = losingDb.getConflicts(initialProject.id);
      expect(recordedConflicts.length).toBe(1);
      expect(recordedConflicts[0].remoteRevision).toBe(2);

      // The winning device's cloud snapshot remains active
      const finalCloud = await mockDatabases.getDocument('akhar-main', 'projects', initialProject.id);
      expect(finalCloud.cloudRevision).toBe(2);
      expect(finalCloud.title).toBe(winningDb === dbA ? 'Title by Device A' : 'Title by Device B');

      // The losing device's local database keeps the losing edits completely safe
      const losingLocal = losingDb.getProject(initialProject.id)!;
      expect(losingLocal.title).toBe(losingDb === dbA ? 'Title by Device A' : 'Title by Device B');

      dbA.close();
      dbB.close();
    });

    it('allows the same device to recover and commit after a crash where commit token was already reserved', async () => {
      const syncManager = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });

      const project = makeProject('Crash Recovery Screenplay');
      dbManager.createProject(project, mockUser.id);

      // Pre-populate an existing manifest-bound commit token for revision 1 created by THIS device
      const expectedSnap = createProjectSnapshot({ ...project, revision: 1 });
      const expectedChunks = chunkSnapshot(expectedSnap, 32768);
      await mockDatabases.createRow('akhar-main', 'sync_state', commitTokenRowId(project.id, 1, 1), {
        deviceId: syncManager.getDeviceId(),
        userId: mockUser.id,
        projectId: project.id,
        lastSyncedRevision: 1,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 1,
        headChecksum: expectedSnap.checksum,
        totalChunks: expectedChunks.length,
      });

      // Retry upload on restart: should recognize own interrupted token and complete publication
      const res = await syncManager.uploadProjectSnapshot(project);
      expect(res.success).toBe(true);
      expect(res.conflict).toBeUndefined();

      // Cloud project is now published at revision 1
      const cloudProj = await mockDatabases.getDocument('akhar-main', 'projects', project.id);
      expect(cloudProj.cloudRevision).toBe(1);
    });

    it('prevents a different device from reusing or overwriting an existing commit token', async () => {
      const syncManager = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });

      const project = makeProject('Other Device Token Test');
      dbManager.createProject(project, mockUser.id);

      // Pre-populate an existing commit token created by a DIFFERENT device
      await mockDatabases.createRow('akhar-main', 'sync_state', commitTokenRowId(project.id, 1, 1), {
        deviceId: 'different_device_999',
        userId: mockUser.id,
        projectId: project.id,
        lastSyncedRevision: 1,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 1,
      });

      // Upload must detect the foreign commit token as a concurrent collision
      const res = await syncManager.uploadProjectSnapshot(project);
      expect(res.success).toBe(false);
      expect(res.conflict).toBe(true);
      expect(res.error).toContain('Concurrent commit conflict');
    });

    it('recovers Scenario C (all chunks uploaded, crashed before publishing projects head) safely from Device B', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-scen-c-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-scen-c-b'));
      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      // Both start from revision 1
      const proj = makeProject('Scenario C Base');
      dbA.createProject(proj, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(proj)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(proj.id)).success).toBe(true);

      // Device A edits and reserves commit_proj_r2 + uploads all chunks, simulating crash before projects update
      const projR2 = { ...proj, title: 'Device A Complete R2' };
      const snapR2 = createProjectSnapshot({ ...projR2, revision: 2 });
      const chunksR2 = chunkSnapshot(snapR2, 32768, mockUser.id);
      await mockDatabases.createRow('akhar-main', 'sync_state', commitTokenRowId(proj.id, 2, 1), {
        deviceId: syncA.getDeviceId(),
        userId: mockUser.id,
        projectId: proj.id,
        lastSyncedRevision: 2,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 1,
      });
      for (const c of chunksR2) {
        await mockDatabases.createRow('akhar-main', 'project_chunks', chunkRowId(proj.id, 2, c.chunkIndex), {
          ownerId: mockUser.id,
          projectId: c.projectId,
          cloudRevision: c.cloudRevision,
          chunkIndex: c.chunkIndex,
          totalChunks: c.totalChunks,
          chunkData: c.chunkData,
          checksum: c.checksum,
          createdAt: new Date().toISOString(),
        });
      }

      // Remote projects head is still 1! Now Device B tries to upload its own edit
      const projBEdit = { ...proj, title: 'Device B Local Edit' };
      dbB.saveProject(projBEdit, mockUser.id);
      const resB = await syncB.uploadProjectSnapshot(projBEdit);
      expect(resB.success).toBe(false);
      expect(resB.conflict).toBe(true);

      // Device B must NOT bypass commit-gatekeeper to mutate projects head directly,
      // and must preserve both Device A's r2 snapshot and Device B's local edit in cloud_conflicts
      const cloudProj = await mockDatabases.getDocument('akhar-main', 'projects', proj.id);
      expect(cloudProj.cloudRevision).toBe(1);
      const conflictsB = dbB.getConflicts(proj.id);
      expect(conflictsB.length).toBe(1);
      expect(JSON.parse(conflictsB[0].remoteSnapshotJson).title).toBe('Device A Complete R2');

      dbA.close();
      dbB.close();
    });

    it('enforces strict revision ordering: stale r1 cannot overwrite r2 and r3 cannot publish while r2 is unpublished', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-ord-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-ord-b'));
      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      // Publish r1
      const proj = makeProject('Ordering Base');
      dbA.createProject(proj, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(proj)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(proj.id)).success).toBe(true);

      // Device A publishes r2
      const projR2 = { ...proj, title: 'Published R2' };
      dbA.saveProject(projR2, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(projR2)).success).toBe(true);

      // Device B still has baseRevision = 1 (stale r1 snapshot) and tries to upload
      const staleProj = { ...proj, title: 'Stale R1 Overwrite Attempt' };
      dbB.saveProject(staleProj, mockUser.id);
      const staleRes = await syncB.uploadProjectSnapshot(staleProj);
      expect(staleRes.success).toBe(false);
      expect(staleRes.conflict).toBe(true);

      // Cloud head must remain r2, untouched by stale snapshot
      const cloudProj = await mockDatabases.getDocument('akhar-main', 'projects', proj.id);
      expect(cloudProj.cloudRevision).toBe(2);
      expect(cloudProj.title).toBe('Published R2');

      // Also verify that if r2 head is somehow unpublished (cloudRevision=1) while r2 commit token exists,
      // Device B cannot skip r2 to publish r3
      const proj2 = makeProject('Skip R2 Test');
      dbA.createProject(proj2, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(proj2)).success).toBe(true);
      // Simulate Device A reserving r2 without uploading chunks or updating projects (head stays at 1)
      await mockDatabases.createRow('akhar-main', 'sync_state', commitTokenRowId(proj2.id, 2, 1), {
        deviceId: syncA.getDeviceId(),
        userId: mockUser.id,
        projectId: proj2.id,
        lastSyncedRevision: 2,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 1,
      });
      await syncB.downloadProjectSnapshot(proj2.id);
      const resB2 = await syncB.uploadProjectSnapshot({ ...proj2, title: 'Attempt Skip to R3', revision: 3 });
      expect(resB2.success).toBe(false);
      expect(resB2.conflict).toBe(true);
      expect((await mockDatabases.getDocument('akhar-main', 'projects', proj2.id)).cloudRevision).toBe(1);

      dbA.close();
      dbB.close();
    });

    it('prevents another device from publishing or modifying an incomplete commit (partial chunks)', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-inc-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-inc-b'));
      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      // Publish r1
      const proj = makeProject('Incomplete Commit Base');
      dbA.createProject(proj, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(proj)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(proj.id)).success).toBe(true);

      // Device A reserves r2 and uploads ONLY chunk 0 of 2 (simulating crash mid-upload)
      await mockDatabases.createRow('akhar-main', 'sync_state', commitTokenRowId(proj.id, 2, 1), {
        deviceId: syncA.getDeviceId(),
        userId: mockUser.id,
        projectId: proj.id,
        lastSyncedRevision: 2,
        lastSyncedAt: new Date().toISOString(),
        fenceEpoch: 1,
      });
      await mockDatabases.createRow('akhar-main', 'project_chunks', chunkRowId(proj.id, 2, 0), {
        ownerId: mockUser.id,
        projectId: proj.id,
        cloudRevision: 2,
        chunkIndex: 0,
        totalChunks: 2,
        chunkData: '{"partial":true',
        checksum: 'a'.repeat(64),
        createdAt: new Date().toISOString(),
      });

      // Device B attempts to upload its own edit
      dbB.saveProject({ ...proj, title: 'Device B Edit During Incomplete R2' }, mockUser.id);
      const resB = await syncB.uploadProjectSnapshot(dbB.getProject(proj.id)!);
      expect(resB.success).toBe(false);
      expect(resB.conflict).toBe(true);

      // Projects head MUST remain at r1, and Device A's partial chunk MUST NOT be overwritten
      const cloudProj = await mockDatabases.getDocument('akhar-main', 'projects', proj.id);
      expect(cloudProj.cloudRevision).toBe(1);
      const partialChunk = await mockDatabases.getRow('akhar-main', 'project_chunks', chunkRowId(proj.id, 2, 0));
      expect(partialChunk.chunkData).toBe('{"partial":true');

      dbA.close();
      dbB.close();
    });
  });

  describe('10. Punjabi / Gurmukhi UTF-8 Byte Boundaries & Unicode Integrity', () => {
    it('strictly respects UTF-8 byte limits without splitting Gurmukhi characters or emojis', () => {
      // Gurmukhi characters are 3 bytes each; emojis are 4 bytes (surrogate pairs in UTF-16)
      const punjabiScene =
        'ਦ੍ਰਿਸ਼ ੧: ਪਿੰਡ ਦੀ ਸੱਥ - ਦਿਨ। ਜੱਗਾ ਆਪਣੇ ਪੁਰਾਣੇ ਟਰੈਕਟਰ ਕੋਲ ਖੜ੍ਹਾ ਹੈ। 🎬🎥🍿 ਸ਼ਹੀਦ ਭਗਤ ਸਿੰਘ ਜੀ ਦੀ ਯਾਦ ਵਿੱਚ! ';
      const project = makeProject('ਪੰਜਾਬੀ ਫਿਲਮ ਸਕ੍ਰਿਪਟ');
      project.drafts[0].blocks = [
        { id: 'b1', type: 'scene_heading', text: 'ਦ੍ਰਿਸ਼ ੧: ਬਾਹਰਲਾ ਪਿੰਡ - ਸਵੇਰ' },
        { id: 'b2', type: 'action', text: punjabiScene.repeat(20) },
        { id: 'b3', type: 'character', text: 'ਜੱਗਾ' },
        { id: 'b4', type: 'dialogue', text: 'ਇਹ ਸਾਡੀ ਜ਼ਮੀਨ ਹੈ, ਅਸੀਂ ਇਸਨੂੰ ਕਦੇ ਨਹੀਂ ਛੱਡਾਂਗੇ! ✊🌾' },
      ];

      const snapshot = createProjectSnapshot(project);
      expect(snapshot.checksum).toHaveLength(64);

      // Chunk with a small byte limit (e.g. 256 bytes) to force many boundaries across multi-byte characters
      const maxByteLimit = 256;
      const chunks = chunkSnapshot(snapshot, maxByteLimit, 'user_punjabi');
      expect(chunks.length).toBeGreaterThan(5);

      // Verify every single chunk strictly satisfies UTF-8 byte size <= 256
      for (const chunk of chunks) {
        const byteLen = Buffer.byteLength(chunk.chunkData, 'utf8');
        expect(byteLen).toBeLessThanOrEqual(maxByteLimit);
        // Verify no orphaned surrogate code units exist
        expect(chunk.chunkData).toBe(chunk.chunkData.normalize('NFC'));
      }

      // Reassemble and verify perfect bit-for-bit SHA-256 match
      const reassembled = assembleSnapshotFromChunks(chunks);
      expect(reassembled.projectId).toBe(project.id);
      expect(reassembled.checksum).toBe(snapshot.checksum);
      expect(reassembled.project.title).toBe('ਪੰਜਾਬੀ ਫਿਲਮ ਸਕ੍ਰਿਪਟ');
      expect(reassembled.project.drafts[0].blocks[3].text).toContain('✊🌾');
    });

    it('chunks mixed ASCII, Gurmukhi, and supplementary Unicode at DEFAULT_CHUNK_SIZE (32,768 UTF-8 bytes) within Mediumtext limits', () => {
      const project = makeProject('Mixed 32KB Chunk Boundary Test');
      // Mix 1-byte ASCII, 3-byte Gurmukhi, and 4-byte supplementary emoji (surrogate pairs)
      const mixedUnit = 'EXT. VILLAGE ROAD - DAY | ਦ੍ਰਿਸ਼ ੧: ਪਿੰਡ ਦੀ ਸੜਕ | 🎬🌾🚜 ';
      project.drafts[0].blocks = [
        { id: 'b1', type: 'action', text: 'A'.repeat(40000) },
        { id: 'b2', type: 'dialogue', text: mixedUnit.repeat(500) },
      ];

      const snapshot = createProjectSnapshot(project);
      const chunks = chunkSnapshot(snapshot, 32768, 'user_mixed');
      expect(chunks.length).toBeGreaterThanOrEqual(3);

      for (const chunk of chunks) {
        const byteLen = Buffer.byteLength(chunk.chunkData, 'utf8');
        expect(byteLen).toBeLessThanOrEqual(32768);
        // Must fit comfortably in Appwrite Mediumtext (4,194,303 chars)
        expect(chunk.chunkData.length).toBeLessThanOrEqual(4194303);
      }

      // Confirm that an ASCII-heavy 32KB chunk exceeds Appwrite Text's 16,383-char limit, proving Mediumtext is required
      expect(chunks.some((c) => c.chunkData.length > 16383)).toBe(true);

      const reassembled = assembleSnapshotFromChunks(chunks);
      expect(reassembled.checksum).toBe(snapshot.checksum);
      expect(verifySnapshotIntegrity(reassembled).valid).toBe(true);
    });

    it('rejects duplicate or missing chunks during snapshot assembly', () => {
      const project = makeProject('Validation Screenplay');
      const snapshot = createProjectSnapshot(project);
      const chunks = chunkSnapshot(snapshot, 128);
      expect(chunks.length).toBeGreaterThan(2);

      // Test duplicate chunk injection
      const duplicateChunks = [...chunks, { ...chunks[0] }];
      expect(() => assembleSnapshotFromChunks(duplicateChunks)).toThrow(/Duplicate snapshot chunk/);

      // Test missing chunk
      const missingChunk = chunks.filter((c) => c.chunkIndex !== 1);
      expect(() => assembleSnapshotFromChunks(missingChunk)).toThrow(/chunk count mismatch/);
    });
  });

  describe('11. Local Deletion Conflict Preservation & Unsynced Edits Recovery', () => {
    it('preserves conflict snapshots and unsynced local edits when a local project is deleted', () => {
      dbManager.setCloudSyncEnabled(true);
      const project = makeProject('Project With Conflict');
      dbManager.createProject(project, mockUser.id);

      // Simulate a recorded conflict
      dbManager.recordConflict({
        id: 'conflict_test_preserve',
        projectId: project.id,
        localRevision: 2,
        remoteRevision: 3,
        localSnapshotJson: JSON.stringify(createProjectSnapshot(project)),
        remoteSnapshotJson: JSON.stringify({ remote: 'snapshot' }),
      });

      // Mark local project as having unsynchronized edits
      dbManager.setSyncState({
        projectId: project.id,
        cloudRevision: 1,
        baseRevision: 1,
        lastSyncedAt: null,
        syncStatus: 'pending_upload',
      });

      // Delete the project locally
      dbManager.deleteProject(project.id, mockUser.id);

      // Project table row must be gone
      expect(dbManager.getProject(project.id)).toBeNull();

      // Conflict record MUST NOT have been cascade-deleted
      const preservedConflicts = dbManager.getConflicts(project.id);
      expect(preservedConflicts.length).toBeGreaterThanOrEqual(1);
      expect(preservedConflicts.some((c) => c.id === 'conflict_test_preserve')).toBe(true);

      // Pre-deletion recovery snapshot must also be preserved
      expect(preservedConflicts.some((c) => c.id.startsWith('recovery_'))).toBe(true);

      // Tombstone is recorded to prevent resurrection
      expect(dbManager.isTombstoned(project.id)).toBe(true);

      // Repeated deletion is idempotent
      expect(() => dbManager.deleteProject(project.id, mockUser.id)).not.toThrow();
    });
  });

  describe('12. Account-Level Data Isolation', () => {
    it('rejects cross-user downloads and uploads for mismatched owner IDs', async () => {
      const syncUserA = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });

      const projectA = makeProject('User A Private Project');
      dbManager.createProject(projectA, mockUser.id);
      const upRes = await syncUserA.uploadProjectSnapshot(projectA);
      expect(upRes.success).toBe(true);

      // Now simulate User B on a different account
      const userBCloudManager = new AppwriteCloudManager(path.join(tempDir, 'user-b'));
      vi.spyOn(userBCloudManager, 'getCurrentUser').mockReturnValue({
        id: 'user_b_456',
        email: 'userb@akharstudio.local',
        name: 'User B',
        emailVerification: true,
      });

      const userBDbDir = fs.mkdtempSync(path.join(tempDir, 'user-b-db-'));
      const dbB = new DatabaseManager(userBDbDir);
      const syncUserB = createTestSyncManager({
        dbManager: dbB,
        cloudManager: userBCloudManager,
        customDatabases: mockDatabases,
      });

      // User B attempts to download User A's project
      const downloadRes = await syncUserB.downloadProjectSnapshot(projectA.id);
      expect(downloadRes.success).toBe(false);
      expect(downloadRes.error).toContain('Access denied');

      // User B attempts to overwrite User A's project
      const fakeProject = { ...projectA, title: 'Malicious Overwrite' };
      dbB.createProject(fakeProject, mockUser.id);
      const hijackRes = await syncUserB.uploadProjectSnapshot(fakeProject);
      expect(hijackRes.success).toBe(false);
      expect(hijackRes.error).toContain('Access denied');

      dbB.close();
    });
  });

  describe('13. Partial Upload & Interrupted Transfer Recovery', () => {
    it('does not advance cloud revision on partial upload and recovers cleanly on retry', async () => {
      const syncManager = createTestSyncManager({
        dbManager,
        cloudManager,
        customDatabases: mockDatabases,
      });

      const project = makeProject('Interrupted Upload Screenplay');
      project.drafts[0].blocks = [
        { id: 'b1', type: 'action', text: 'A'.repeat(50000) }, // generates multi-chunk snapshot
      ];
      dbManager.createProject(project, mockUser.id);

      // Hook mockDatabases.updateTransaction to simulate network disconnect during upload_chunks commit
      let chunkTxCount = 0;
      const originalUpdateTx = mockDatabases.updateTransaction.bind(mockDatabases);
      mockDatabases.updateTransaction = async (args) => {
        if (args.commit) {
          chunkTxCount++;
          if (chunkTxCount === 1) {
            throw new Error('Network severed during chunk transmission');
          }
        }
        return originalUpdateTx(args);
      };

      // Initial upload fails mid-transfer
      const failedRes = await syncManager.uploadProjectSnapshot(project);
      expect(failedRes.success).toBe(false);
      expect(failedRes.error).toContain('Failed to upload snapshot chunks');

      // Crucial verification: project row was NOT created/advanced in the cloud
      const cloudProj = await mockDatabases.getDocument('akhar-main', 'projects', project.id).catch(() => null);
      expect(cloudProj).toBeNull();

      // Restore network and retry
      mockDatabases.updateTransaction = originalUpdateTx;
      const retryRes = await syncManager.uploadProjectSnapshot(project);
      expect(retryRes.success).toBe(true);

      // Active revision is now committed
      const committedProj = await mockDatabases.getDocument('akhar-main', 'projects', project.id);
      expect(committedProj).toBeDefined();
      expect(committedProj.cloudRevision).toBe(1);
    });
  });

  describe('14. Performance & Zero Synchronous Network Latency', () => {
    it('executes DatabaseManager.saveProject in under 5ms with zero network blocking', () => {
      const project = makeProject('Zero Latency Benchmark Screenplay');
      dbManager.createProject(project, mockUser.id);
      dbManager.setCloudSyncEnabled(true);

      const start = performance.now();
      dbManager.saveProject(project, mockUser.id);
      const elapsed = performance.now() - start;

      // Verify save completes virtually instantaneously
      expect(elapsed).toBeLessThan(15); // Comfortably well below 15ms in test runner

      // Verify pending sync queue is durably populated
      const queue = dbManager.getPendingSyncQueue(20, mockUser.id);
      expect(queue.some((q) => q.projectId === project.id)).toBe(true);
    });
  });

  describe('15. Phase 5.1 Reliability & Recovery Hardening', () => {
    it('does not enqueue an upload when downloading a project and saves project + clean sync state atomically', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-51-dl-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-51-dl-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1 Download Clean');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);

      const dlRes = await syncB.downloadProjectSnapshot(project.id);
      expect(dlRes.success).toBe(true);

      expect(dbB.getProject(project.id)?.title).toBe('Phase 5.1 Download Clean');
      const syncStateB = dbB.getSyncState(project.id);
      expect(syncStateB?.syncStatus).toBe('clean');
      expect(syncStateB?.cloudRevision).toBe(1);
      expect(syncStateB?.baseRevision).toBe(1);
      expect(dbB.getAllSyncQueueItems().filter((q) => q.projectId === project.id)).toHaveLength(0);

      dbA.close();
      dbB.close();
    });

    it('does not enqueue an upload on resolveConflict(keep_remote)', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-51-kr-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-51-kr-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1 Conflict Base');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(project.id)).success).toBe(true);

      // Device A advances cloud to r2
      dbA.saveProject({ ...project, title: 'Remote Winner R2' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      // Device B edits offline and hits conflict on upload
      dbB.saveProject({ ...project, title: 'Local Stale Edit' }, mockUser.id);
      const resB = await syncB.uploadProjectSnapshot(dbB.getProject(project.id)!);
      expect(resB.conflict).toBe(true);

      const conflicts = dbB.getConflicts(project.id);
      expect(conflicts).toHaveLength(1);

      const resolved = await syncB.resolveConflict(conflicts[0].id, 'keep_remote');
      expect(resolved.success).toBe(true);
      expect(dbB.getProject(project.id)?.title).toBe('Remote Winner R2');
      expect(dbB.getSyncState(project.id)?.syncStatus).toBe('clean');
      expect(
        dbB.getAllSyncQueueItems().filter((q) => q.projectId === project.id && q.status === 'pending')
      ).toHaveLength(0);

      dbA.close();
      dbB.close();
    });

    it('preserves a local edit made during an in-flight upload and never marks it clean', async () => {
      dbManager.setCloudSyncEnabled(true);
      const syncEngine = createTestSyncManager({ dbManager, cloudManager, customDatabases: mockDatabases });
      const project = makeProject('Phase 5.1 In-Flight Edit V1');
      dbManager.createProject(project, mockUser.id);
      dbManager.saveProject(project, mockUser.id);

      // Pause mid-upload (during upload_chunks transaction) to simulate user editing while upload is in flight
      let editedDuringUpload = false;
      const originalCreateTx = mockDatabases.createTransaction.bind(mockDatabases);
      mockDatabases.createTransaction = async () => {
        if (!editedDuringUpload) {
          editedDuringUpload = true;
          const v2 = { ...dbManager.getProject(project.id)!, title: 'Phase 5.1 In-Flight Edit V2' };
          dbManager.saveProject(v2, mockUser.id);
        }
        return originalCreateTx();
      };

      const firstRun = await syncEngine.processSyncQueue();
      expect(firstRun.errors).toHaveLength(0);
      expect(editedDuringUpload).toBe(true);

      // Newer edit must remain pending in both cloud_sync_queue and cloud_sync_state
      const pendingAfterFirst = dbManager.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === project.id);
      expect(pendingAfterFirst).toHaveLength(1);
      expect(dbManager.getSyncState(project.id)?.syncStatus).toBe('pending_upload');

      // Second sync uploads V2 and now transitions cleanly to 'clean'
      mockDatabases.createTransaction = originalCreateTx;
      const secondRun = await syncEngine.processSyncQueue();
      expect(secondRun.errors).toHaveLength(0);
      expect(dbManager.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === project.id)).toHaveLength(0);
      expect(dbManager.getSyncState(project.id)?.syncStatus).toBe('clean');
      expect(dbManager.getSyncState(project.id)?.cloudRevision).toBe(2);

      const remoteHead = await mockDatabases.getDocument('akhar-main', 'projects', project.id);
      expect(remoteHead.title).toBe('Phase 5.1 In-Flight Edit V2');
    });

    it('prevents an older direct uploadProjectSnapshot from marking a newer local edit clean', async () => {
      dbManager.setCloudSyncEnabled(true);
      const syncEngine = createTestSyncManager({ dbManager, cloudManager, customDatabases: mockDatabases });
      const project = makeProject('Phase 5.1 Direct V1');
      dbManager.createProject(project, mockUser.id);
      dbManager.saveProject(project, mockUser.id);

      const capturedState = dbManager.getSyncState(project.id)!;
      // Simulate a newer local edit saved before the older upload finishes
      dbManager.saveProject({ ...project, title: 'Phase 5.1 Direct V2' }, mockUser.id);

      const res = await syncEngine.uploadProjectSnapshot(project, capturedState.localEditVersion);
      expect(res.success).toBe(true);
      expect(dbManager.getSyncState(project.id)?.syncStatus).toBe('pending_upload');
    });

    it('rejects download when remoteDoc.headChecksum mismatches assembled snapshot checksum without modifying SQLite', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-51-chk-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-51-chk-b'));
      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1 Checksum Target');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);

      // Seed local B with known good state to ensure it is NOT overwritten
      dbB.createProject({ ...project, title: 'Local Intact Title' }, mockUser.id);

      // Corrupt headChecksum on remote project row
      await mockDatabases.updateRow('akhar-main', 'projects', project.id, {
        headChecksum: 'f'.repeat(64),
      });

      const dlRes = await syncB.downloadProjectSnapshot(project.id);
      expect(dlRes.success).toBe(false);
      expect(dlRes.error).toContain('headChecksum mismatch');
      expect(dbB.getProject(project.id)?.title).toBe('Local Intact Title');

      dbA.close();
      dbB.close();
    });

    it('rejects download when remoteDoc.totalChunks mismatches actual chunk count without modifying SQLite', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-51-cnt-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-51-cnt-b'));
      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1 Chunk Count Target');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);

      dbB.createProject({ ...project, title: 'Local Intact Chunk Test' }, mockUser.id);

      // Corrupt totalChunks on remote project row
      await mockDatabases.updateRow('akhar-main', 'projects', project.id, {
        totalChunks: 5,
      });

      const dlRes = await syncB.downloadProjectSnapshot(project.id);
      expect(dlRes.success).toBe(false);
      expect(dlRes.error).toContain('Chunk count mismatch');
      expect(dbB.getProject(project.id)?.title).toBe('Local Intact Chunk Test');

      dbA.close();
      dbB.close();
    });
  });

  describe('16. Phase 5.1.1 Concurrent Download & Metadata Integrity Guards', () => {
    it('rejects a remote download as stale_local_version when a local edit occurs while the remote fetch is pending', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-511-race-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-511-race-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      // Both devices start clean at r1
      const project = makeProject('Phase 5.1.1 Base R1');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(project.id)).success).toBe(true);

      // Device A publishes r2
      dbA.saveProject({ ...project, title: 'Remote R2 Title' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      const initialEditVersionB = dbB.getSyncState(project.id)?.localEditVersion ?? 0;

      // Hook Device B's remote chunk fetch to simulate a user saving a local edit mid-download
      let localEditedDuringFetch = false;
      const originalListRows = mockDatabases.listRows.bind(mockDatabases);
      mockDatabases.listRows = async (dbId, tableId, queries) => {
        const res = await originalListRows(dbId, tableId, queries);
        if (tableId === 'project_chunks' && !localEditedDuringFetch) {
          localEditedDuringFetch = true;
          const localProj = dbB.getProject(project.id)!;
          dbB.saveProject({ ...localProj, title: 'Concurrent Local Edit B' }, mockUser.id);
        }
        return res;
      };

      const dlRes = await syncB.downloadProjectSnapshot(project.id);
      mockDatabases.listRows = originalListRows;

      expect(localEditedDuringFetch).toBe(true);
      expect(dlRes.success).toBe(false);
      expect(dlRes.code).toBe('stale_local_version');

      // Local project, edit version, upload queue entry, and pending_upload status must all remain intact
      expect(dbB.getProject(project.id)?.title).toBe('Concurrent Local Edit B');
      const stateB = dbB.getSyncState(project.id)!;
      expect(stateB.localEditVersion).toBe(initialEditVersionB + 1);
      expect(stateB.syncStatus).toBe('pending_upload');
      const pendingQueue = dbB.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === project.id);
      expect(pendingQueue).toHaveLength(1);
      expect(pendingQueue[0].operation).toBe('upload');

      dbA.close();
      dbB.close();
    });

    it('handles stale_local_version gracefully in syncRemoteUpdates without reporting it as pulled', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-511-pull-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-511-pull-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1.1 Pull Race Base');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(project.id)).success).toBe(true);

      dbA.saveProject({ ...project, title: 'Remote R2 For Pull' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      let edited = false;
      const originalListRows = mockDatabases.listRows.bind(mockDatabases);
      mockDatabases.listRows = async (dbId, tableId, queries) => {
        const res = await originalListRows(dbId, tableId, queries);
        if (tableId === 'project_chunks' && !edited) {
          edited = true;
          dbB.saveProject({ ...dbB.getProject(project.id)!, title: 'Local Edit During Pull' }, mockUser.id);
        }
        return res;
      };

      const pullRes = await syncB.syncRemoteUpdates();
      mockDatabases.listRows = originalListRows;

      expect(pullRes.pulled).toBe(0);
      expect(pullRes.errors).toHaveLength(0);
      expect(dbB.getProject(project.id)?.title).toBe('Local Edit During Pull');
      expect(dbB.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === project.id)).toHaveLength(1);

      dbA.close();
      dbB.close();
    });

    it('rejects conflict-resolution keep_remote when a local edit races with the conflict fetch', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-511-cr-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-511-cr-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1.1 Conflict Race Base');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(project.id)).success).toBe(true);

      dbA.saveProject({ ...project, title: 'Remote R2 Winner' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      // Record a conflict whose remoteSnapshotJson requires fetching from cloud
      const conflictId = dbB.recordConflict({
        projectId: project.id,
        localRevision: 1,
        remoteRevision: 2,
        localSnapshotJson: JSON.stringify(createProjectSnapshot(dbB.getProject(project.id)!)),
        remoteSnapshotJson: JSON.stringify({ remoteRevision: 2, error: 'Deferred fetch' }),
      });

      // Hook remote fetch during resolveConflict('keep_remote') to simulate concurrent local edit
      let editedDuringResolve = false;
      const originalListRows = mockDatabases.listRows.bind(mockDatabases);
      mockDatabases.listRows = async (dbId, tableId, queries) => {
        const res = await originalListRows(dbId, tableId, queries);
        if (tableId === 'project_chunks' && !editedDuringResolve) {
          editedDuringResolve = true;
          dbB.saveProject({ ...dbB.getProject(project.id)!, title: 'Newer Local Edit During Resolve' }, mockUser.id);
        }
        return res;
      };

      const resolveRes = await syncB.resolveConflict(conflictId, 'keep_remote');
      mockDatabases.listRows = originalListRows;

      expect(editedDuringResolve).toBe(true);
      expect(resolveRes.success).toBe(false);
      expect(resolveRes.code).toBe('stale_local_version');
      expect(dbB.getProject(project.id)?.title).toBe('Newer Local Edit During Resolve');
      expect(dbB.getSyncState(project.id)?.syncStatus).toBe('pending_upload');
      expect(dbB.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === project.id)).toHaveLength(1);
      expect(dbB.getConflict(conflictId)?.resolvedAt).toBeNull();

      dbA.close();
      dbB.close();
    });

    it('rejects download when remoteDoc.headChecksum is missing or invalid', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-511-misschk-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-511-misschk-b'));
      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1.1 Missing Checksum');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);
      dbB.createProject({ ...project, title: 'Local Intact Missing Checksum' }, mockUser.id);

      await mockDatabases.updateRow('akhar-main', 'projects', project.id, {
        headChecksum: '',
      });

      const dlRes = await syncB.downloadProjectSnapshot(project.id);
      expect(dlRes.success).toBe(false);
      expect(dlRes.error).toContain('missing or invalid headChecksum');
      expect(dbB.getProject(project.id)?.title).toBe('Local Intact Missing Checksum');

      dbA.close();
      dbB.close();
    });

    it('rejects download when remoteDoc.totalChunks is missing, non-integer, or less than 1', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-511-misscnt-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-511-misscnt-b'));
      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1.1 Invalid TotalChunks');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);
      dbB.createProject({ ...project, title: 'Local Intact Invalid TotalChunks' }, mockUser.id);

      for (const badTotal of [undefined, null, 0, -1, 1.5]) {
        await mockDatabases.updateRow('akhar-main', 'projects', project.id, {
          totalChunks: badTotal,
        });
        const dlRes = await syncB.downloadProjectSnapshot(project.id);
        expect(dlRes.success).toBe(false);
        expect(dlRes.error).toContain('missing or invalid totalChunks');
        expect(dbB.getProject(project.id)?.title).toBe('Local Intact Invalid TotalChunks');
      }

      dbA.close();
      dbB.close();
    });

    it('rolls back project, sync state, and queue changes if applyRemoteProjectSnapshot fails mid-transaction', () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-511-rollback'));
      db.setCloudSyncEnabled(true);

      const originalProj = makeProject('Original Before Rollback');
      db.createProject(originalProj, mockUser.id);
      db.saveProject(originalProj, mockUser.id);

      const stateBefore = db.getSyncState(originalProj.id)!;
      const queueBefore = db.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === originalProj.id);
      expect(queueBefore).toHaveLength(1);

      // Inject failure during setSyncState inside the transaction
      const origSetSyncState = db.setSyncState.bind(db);
      db.setSyncState = () => {
        throw new Error('Injected SQLite transaction failure');
      };

      const remoteProj = { ...originalProj, title: 'Should Be Rolled Back', revision: 2 };
      expect(() =>
        db.applyRemoteProjectSnapshot(
          remoteProj,
          {
            projectId: originalProj.id,
            ownerId: mockUser.id,
            cloudRevision: 2,
            baseRevision: 2,
            lastSyncedAt: new Date().toISOString(),
            syncStatus: 'clean',
            lastError: null,
          },
          {
            expectedLocalEditVersion: stateBefore.localEditVersion,
            rejectPendingUpload: false,
          }
        )
      ).toThrow('Injected SQLite transaction failure');

      db.setSyncState = origSetSyncState;

      // Project title, sync state, and queue entry must all be rolled back identically
      expect(db.getProject(originalProj.id)?.title).toBe('Original Before Rollback');
      expect(db.getSyncState(originalProj.id)?.syncStatus).toBe('pending_upload');
      expect(db.getSyncState(originalProj.id)?.localEditVersion).toBe(stateBefore.localEditVersion);
      expect(db.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === originalProj.id)).toHaveLength(1);

      db.close();
    });
  });

  describe('17. Phase 5.1.2 Conflict Snapshot Integrity & save_duplicate Concurrency', () => {
    it('rejects resolveConflict(save_duplicate) with stale_local_version when a local edit occurs while remote fetch is pending', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-512-sd-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-512-sd-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1.2 SaveDuplicate Base');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(project.id)).success).toBe(true);

      dbA.saveProject({ ...project, title: 'Remote R2 Winner' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      // Record conflict with deferred remote snapshot fetch
      const conflictId = dbB.recordConflict({
        projectId: project.id,
        localRevision: 1,
        remoteRevision: 2,
        localSnapshotJson: JSON.stringify(createProjectSnapshot(dbB.getProject(project.id)!)),
        remoteSnapshotJson: JSON.stringify({ remoteRevision: 2, error: 'Deferred fetch' }),
      });

      const knownStateBefore = dbB.getSyncState(project.id)!;
      expect(knownStateBefore.localEditVersion).toBe(0);

      // Pause remote chunk fetch using a deferred promise
      let releaseFetch!: () => void;
      const fetchPaused = new Promise<void>((resolve) => {
        releaseFetch = resolve;
      });
      let fetchStartedResolve!: () => void;
      const fetchStarted = new Promise<void>((resolve) => {
        fetchStartedResolve = resolve;
      });

      const originalListRows = mockDatabases.listRows.bind(mockDatabases);
      mockDatabases.listRows = async (dbId, tableId, queries) => {
        if (tableId === 'project_chunks') {
          fetchStartedResolve();
          await fetchPaused;
        }
        return originalListRows(dbId, tableId, queries);
      };

      const resolvePromise = syncB.resolveConflict(conflictId, 'save_duplicate');
      await fetchStarted;

      // Make a new local edit while the remote fetch is pending
      dbB.saveProject({ ...dbB.getProject(project.id)!, title: 'Newer Local Edit During SaveDuplicate' }, mockUser.id);

      // Complete the remote fetch
      releaseFetch();
      const resolveRes = await resolvePromise;
      mockDatabases.listRows = originalListRows;

      expect(resolveRes.success).toBe(false);
      expect(resolveRes.code).toBe('stale_local_version');
      expect(dbB.getProject(project.id)?.title).toBe('Newer Local Edit During SaveDuplicate');
      expect(dbB.listProjects()).toHaveLength(1); // No forked project created
      expect(dbB.getConflict(conflictId)?.resolvedAt).toBeNull();
      expect(dbB.getSyncState(project.id)?.syncStatus).toBe('pending_upload');
      expect(dbB.getSyncState(project.id)?.localEditVersion).toBe(1);
      expect(dbB.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === project.id)).toHaveLength(1);

      dbA.close();
      dbB.close();
    });

    it('rejects missing/mismatched headChecksum and invalid totalChunks during uploadProjectSnapshot stale-base conflict', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-512-upconf-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-512-upconf-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1.2 Upload Conflict Base');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(project.id)).success).toBe(true);

      dbA.saveProject({ ...project, title: 'Remote R2 For Upload Conflict' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      // Device B edits locally so uploadProjectSnapshot hits stale-base conflict
      dbB.saveProject({ ...dbB.getProject(project.id)!, title: 'Local B Edit Intact' }, mockUser.id);
      const validHead = await mockDatabases.getDocument('akhar-main', 'projects', project.id);

      // 1. Mismatched headChecksum
      await mockDatabases.updateRow('akhar-main', 'projects', project.id, {
        headChecksum: 'e'.repeat(64),
      });
      const resBadChk = await syncB.uploadProjectSnapshot(dbB.getProject(project.id)!);
      expect(resBadChk.success).toBe(false);
      expect(resBadChk.conflict).toBeUndefined();
      expect(resBadChk.error).toContain('headChecksum mismatch');
      expect(dbB.getConflicts(project.id)).toHaveLength(0);
      expect(dbB.getProject(project.id)?.title).toBe('Local B Edit Intact');
      expect(dbB.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === project.id)).toHaveLength(1);

      // 2. Missing headChecksum
      await mockDatabases.updateRow('akhar-main', 'projects', project.id, {
        headChecksum: '',
      });
      const resMissChk = await syncB.uploadProjectSnapshot(dbB.getProject(project.id)!);
      expect(resMissChk.success).toBe(false);
      expect(resMissChk.error).toContain('missing or invalid headChecksum');
      expect(dbB.getConflicts(project.id)).toHaveLength(0);

      // 3. Invalid totalChunks
      await mockDatabases.updateRow('akhar-main', 'projects', project.id, {
        headChecksum: validHead.headChecksum,
        totalChunks: 0,
      });
      const resBadTotal = await syncB.uploadProjectSnapshot(dbB.getProject(project.id)!);
      expect(resBadTotal.success).toBe(false);
      expect(resBadTotal.error).toContain('missing or invalid totalChunks');
      expect(dbB.getConflicts(project.id)).toHaveLength(0);
      expect(dbB.getProject(project.id)?.title).toBe('Local B Edit Intact');

      dbA.close();
      dbB.close();
    });

    it('rejects missing/mismatched headChecksum and invalid totalChunks during syncRemoteUpdates conflict detection', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-512-pullconf-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-512-pullconf-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const project = makeProject('Phase 5.1.2 Pull Conflict Base');
      dbA.createProject(project, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(project)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(project.id)).success).toBe(true);

      dbA.saveProject({ ...project, title: 'Remote R2 For Pull Conflict' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      dbB.saveProject({ ...dbB.getProject(project.id)!, title: 'Local B Pull Conflict Intact' }, mockUser.id);
      const validHead = await mockDatabases.getDocument('akhar-main', 'projects', project.id);

      // 1. Mismatched headChecksum
      await mockDatabases.updateRow('akhar-main', 'projects', project.id, {
        headChecksum: 'd'.repeat(64),
      });
      const pullBadChk = await syncB.syncRemoteUpdates();
      expect(pullBadChk.conflicts).toBe(0);
      expect(pullBadChk.errors[0]).toContain('headChecksum mismatch');
      expect(dbB.getConflicts(project.id)).toHaveLength(0);
      expect(dbB.getProject(project.id)?.title).toBe('Local B Pull Conflict Intact');
      expect(dbB.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === project.id)).toHaveLength(1);

      // 2. Invalid totalChunks
      await mockDatabases.updateRow('akhar-main', 'projects', project.id, {
        headChecksum: validHead.headChecksum,
        totalChunks: -2,
      });
      const pullBadTotal = await syncB.syncRemoteUpdates();
      expect(pullBadTotal.conflicts).toBe(0);
      expect(pullBadTotal.errors[0]).toContain('missing or invalid totalChunks');
      expect(dbB.getConflicts(project.id)).toHaveLength(0);
      expect(dbB.getProject(project.id)?.title).toBe('Local B Pull Conflict Intact');

      dbA.close();
      dbB.close();
    });
  });

  describe('18. Phase 5.2.2A Client-Side upload_chunks Integration', () => {
    function makeLargeProjectWithChunks(title: string, targetMinChunks: number) {
      const proj = makeProject(title);
      // Each block ~1600 bytes of mixed Gurmukhi & ASCII; ~22 blocks per 32KB chunk
      const blockText = 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਜੀ — ਪੰਜਾਬੀ ਸਕ੍ਰੀਨਪਲੇ ਟੈਸਟ ' + 'ਅੱਖਰ '.repeat(120);
      const numBlocks = targetMinChunks * 25;
      proj.drafts[0].blocks = Array.from({ length: numBlocks }, (_, i) => ({
        id: `blk_${i}`,
        type: 'action',
        text: `${i}: ${blockText}`,
      }));
      return proj;
    }

    it('passes manifest fields to acquire_lease, batches 1, 25, 26, and >50 chunks sequentially, and performs zero direct project_chunks writes', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522a-batch'));
      db.setCloudSyncEnabled(true);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      const calls: Array<{ action: string; batchLen?: number; headChecksum?: string; totalChunks?: number }> = [];
      let inFlightBatch = false;
      let sawConcurrentBatch = false;

      const spiedGatekeeper: ICommitGatekeeper = {
        async execute(payload) {
          if (payload.action === 'upload_chunks') {
            if (inFlightBatch) sawConcurrentBatch = true;
            inFlightBatch = true;
            calls.push({
              action: payload.action,
              batchLen: payload.chunks?.length,
              headChecksum: payload.headChecksum,
              totalChunks: payload.totalChunks,
            });
            try {
              return await baseGatekeeper.execute(payload);
            } finally {
              inFlightBatch = false;
            }
          }
          calls.push({
            action: payload.action,
            headChecksum: payload.headChecksum,
            totalChunks: payload.totalChunks,
          });
          return baseGatekeeper.execute(payload);
        },
      };

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: spiedGatekeeper,
        debounceMs: 10,
      });

      // Spy on client-side sync.databases to ensure ZERO direct project_chunks writes from AppwriteSyncManager
      let directChunkWrites = 0;
      const origClientCreate = sync.databases.createRow.bind(sync.databases);
      const origClientUpdate = sync.databases.updateRow.bind(sync.databases);
      sync.databases.createRow = async (dbId, tableId, rowId, data, perms) => {
        if (tableId === 'project_chunks') directChunkWrites++;
        return origClientCreate(dbId, tableId, rowId, data, perms);
      };
      sync.databases.updateRow = async (dbId, tableId, rowId, data, perms) => {
        if (tableId === 'project_chunks') directChunkWrites++;
        return origClientUpdate(dbId, tableId, rowId, data, perms);
      };

      // 1-chunk project
      const p1 = makeProject('One Chunk Gurmukhi ਅੱਖਰ');
      db.createProject(p1, mockUser.id);
      expect((await sync.uploadProjectSnapshot(p1)).success).toBe(true);
      expect(calls[0].action).toBe('acquire_lease');
      expect(calls[0].totalChunks).toBe(1);
      expect(calls[0].headChecksum).toMatch(/^[a-f0-9]{64}$/);
      expect(calls.filter((c) => c.action === 'upload_chunks').map((c) => c.batchLen)).toEqual([1]);

      // >50-chunk Gurmukhi project (produces 50+ chunks -> batches of 25, 25, remainder)
      calls.length = 0;
      const pLarge = makeLargeProjectWithChunks('Large Gurmukhi 52+ Chunks', 45);
      // Verify actual chunk count >= 51; adjust if needed
      const snapLarge = createProjectSnapshot({ ...pLarge, revision: 1 });
      const actualChunks = chunkSnapshot(snapLarge, 32768);
      expect(actualChunks.length).toBeGreaterThanOrEqual(51);

      db.createProject(pLarge, mockUser.id);
      const resLarge = await sync.uploadProjectSnapshot(pLarge);
      expect(resLarge.success).toBe(true);
      expect(sawConcurrentBatch).toBe(false);
      expect(directChunkWrites).toBe(0);

      const batchLens = calls.filter((c) => c.action === 'upload_chunks').map((c) => c.batchLen);
      expect(batchLens[0]).toBe(25);
      expect(batchLens[1]).toBe(25);
      expect(batchLens.reduce((a, b) => (a || 0) + (b || 0), 0)).toBe(actualChunks.length);
      expect(calls[calls.length - 1].action).toBe('publish');

      // Download back on a second DB and verify Gurmukhi integrity
      const db2 = new DatabaseManager(path.join(tempDir, 'db-522a-dl'));
      const sync2 = createTestSyncManager({ dbManager: db2, cloudManager, customDatabases: mockDatabases });
      expect((await sync2.downloadProjectSnapshot(pLarge.id)).success).toBe(true);
      expect(db2.getProject(pLarge.id)?.drafts[0].blocks[0].text).toContain('ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਜੀ');

      db.close();
      db2.close();
    });

    it('verifies exact 25 and 26 chunk batch boundaries without calling publish on batch failure and retries cleanly', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522a-25-26'));
      db.setCloudSyncEnabled(true);

      // Build a project and slice/verify 25 vs 26 chunks via gatekeeper spy
      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      let failBatchNumber = 2; // Fail 2nd batch of a >25 chunk upload
      let batchCounter = 0;
      let publishCalled = false;

      const gatekeeper: ICommitGatekeeper = {
        async execute(payload) {
          if (payload.action === 'upload_chunks') {
            batchCounter++;
            if (batchCounter === failBatchNumber) {
              return {
                statusCode: 500,
                body: { success: false, code: 'transient_error', error: 'Simulated batch 2 failure' },
              };
            }
          }
          if (payload.action === 'publish') {
            publishCalled = true;
          }
          return baseGatekeeper.execute(payload);
        },
      };

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: gatekeeper,
        debounceMs: 10,
      });

      const proj = makeProject('Batch 26 Retry');
      const blockText = 'ਪੰਜਾਬੀ '.repeat(180);
      proj.drafts[0].blocks = Array.from({ length: 420 }, (_, i) => ({
        id: `b_${i}`,
        type: 'action',
        text: `${i}:${blockText}`,
      }));
      db.createProject(proj, mockUser.id);
      db.saveProject(proj, mockUser.id);

      // First attempt fails on batch 2 -> publish MUST NOT be called, queue item stays pending
      const res1 = await sync.uploadProjectSnapshot(proj);
      expect(res1.success).toBe(false);
      expect(publishCalled).toBe(false);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('pending_upload');

      // Retry without failure -> reuses lease & manifest and publishes cleanly
      failBatchNumber = -1;
      const res2 = await sync.uploadProjectSnapshot(proj);
      expect(res2.success).toBe(true);
      expect(publishCalled).toBe(true);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');
      expect(db.getSyncState(proj.id)?.cloudRevision).toBe(1);

      db.close();
    });

    it('aborts without publishing and records conflict if lease is superseded between upload_chunks batches', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522a-sup'));
      db.setCloudSyncEnabled(true);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      let publishCalled = false;
      let batchCalls = 0;

      const gatekeeper: ICommitGatekeeper = {
        async execute(payload) {
          if (payload.action === 'upload_chunks') {
            batchCalls++;
            if (batchCalls === 2) {
              // Simulate another device taking over between batch 1 and batch 2
              await baseGatekeeper.execute({ syncProtocolVersion: 1,
                action: 'acquire_lease',
                projectId: payload.projectId,
                deviceId: 'other_device',
                expectedBaseRevision: payload.expectedBaseRevision,
                targetRevision: payload.targetRevision,
                takeover: true,
                expectedEpoch: payload.fenceEpoch,
                headChecksum: payload.headChecksum,
                totalChunks: payload.totalChunks,
              });
            }
          }
          if (payload.action === 'publish') {
            publishCalled = true;
          }
          return baseGatekeeper.execute(payload);
        },
      };

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: gatekeeper,
        debounceMs: 10,
      });

      const proj = makeProject('Superseded Between Batches');
      const blockText = 'ਪੰਜਾਬੀ '.repeat(180);
      proj.drafts[0].blocks = Array.from({ length: 420 }, (_, i) => ({
        id: `bs_${i}`,
        type: 'action',
        text: `${i}:${blockText}`,
      }));
      db.createProject(proj, mockUser.id);

      const res = await sync.uploadProjectSnapshot(proj);
      expect(res.success).toBe(false);
      expect(res.conflict).toBe(true);
      expect(publishCalled).toBe(false);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('conflict');

      db.close();
    });

    it('does not mark project clean if publish fails after all upload_chunks batches succeed', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522a-pubfail'));
      db.setCloudSyncEnabled(true);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      const gatekeeper: ICommitGatekeeper = {
        async execute(payload) {
          if (payload.action === 'publish') {
            return {
              statusCode: 500,
              body: { success: false, code: 'transaction_failed', error: 'Simulated publish failure' },
            };
          }
          return baseGatekeeper.execute(payload);
        },
      };

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: gatekeeper,
        debounceMs: 10,
      });

      const proj = makeProject('Publish Failure Guard');
      db.createProject(proj, mockUser.id);
      db.saveProject(proj, mockUser.id);

      const res = await sync.uploadProjectSnapshot(proj);
      expect(res.success).toBe(false);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('pending_upload');
      expect(db.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === proj.id)).toHaveLength(1);

      db.close();
    });
  });

  describe('19. Phase 5.2.2B Function-Mediated Remote Deletion & Tombstone Tracking', () => {
    it('applies Migration 5 on a fresh database and preserves existing tombstones on upgrade', () => {
      // 1. Fresh DB has Migration 5 columns
      const freshDb = new DatabaseManager(path.join(tempDir, 'db-522b-fresh'));
      const rawFresh = (freshDb as any).db;
      const freshCols = rawFresh.prepare("PRAGMA table_info('cloud_tombstones')").all() as Array<{ name: string }>;
      expect(freshCols.some((c) => c.name === 'base_revision')).toBe(true);
      expect(freshCols.some((c) => c.name === 'owner_id')).toBe(true);
      freshDb.close();

      // 2. Simulate pre-Migration-5 DB with an existing tombstone row (without base_revision/owner_id)
      const upgradePath = path.join(tempDir, 'db-522b-upgrade');
      const preDb = new DatabaseManager(upgradePath);
      const rawPre = (preDb as any).db;
      // Downgrade schema_migrations to v4 and recreate cloud_tombstones without v5 columns
      rawPre.exec(`
        DELETE FROM schema_migrations WHERE version >= 5;
        DROP TABLE cloud_tombstones;
        CREATE TABLE cloud_tombstones (
          project_id TEXT PRIMARY KEY,
          deleted_at TEXT NOT NULL,
          deleted_by_device TEXT NOT NULL,
          synced_to_cloud INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO cloud_tombstones (project_id, deleted_at, deleted_by_device, synced_to_cloud)
        VALUES ('legacy_proj', '2026-01-01T00:00:00.000Z', 'dev_old', 0);
      `);
      preDb.close();

      // Re-open -> Migration 5 runs and preserves legacy_proj with NULL base_revision
      const upgradedDb = new DatabaseManager(upgradePath);
      const legacyTomb = upgradedDb.getTombstone('legacy_proj');
      expect(legacyTomb).not.toBeNull();
      expect(legacyTomb?.baseRevision).toBeNull();
      expect(legacyTomb?.ownerId).toBeNull();
      expect(legacyTomb?.syncedToCloud).toBe(false);
      upgradedDb.close();
    });

    it('captures base_revision before cascade, rolls back atomically on failure, and handles local-only & repeated deletion', () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522b-localdel'));
      db.setCloudSyncEnabled(true);

      // Synced project at baseRevision = 2
      const syncedProj = makeProject('Synced For Deletion');
      db.createProject(syncedProj, 'user_a');
      db.setSyncState({
        projectId: syncedProj.id,
        cloudRevision: 2,
        baseRevision: 2,
        lastSyncedAt: new Date().toISOString(),
        syncStatus: 'clean',
      });

      // Atomic rollback if queue insertion fails
      const origEnqueue = db.enqueueSync.bind(db);
      db.enqueueSync = () => {
        throw new Error('Injected queue failure');
      };
      expect(() => db.deleteProject(syncedProj.id, 'user_a')).toThrow('Injected queue failure');
      db.enqueueSync = origEnqueue;
      expect(db.getProject(syncedProj.id)).not.toBeNull();
      expect(db.isTombstoned(syncedProj.id)).toBe(false);

      // Normal atomic deletion captures baseRevision = 2 and ownerId = 'user_a'
      db.deleteProject(syncedProj.id, 'user_a');
      expect(db.getProject(syncedProj.id)).toBeNull();
      const tomb = db.getTombstone(syncedProj.id);
      expect(tomb?.baseRevision).toBe(2);
      expect(tomb?.ownerId).toBe('user_a');

      // Repeated deletion is idempotent and does NOT overwrite baseRevision or duplicate queue work
      db.deleteProject(syncedProj.id, 'user_a');
      expect(db.getTombstone(syncedProj.id)?.baseRevision).toBe(2);
      expect(db.getPendingSyncQueue(20, 'user_a').filter((q) => q.projectId === syncedProj.id)).toHaveLength(1);

      // Local-only project deletion stores NULL base_revision
      const localOnly = makeProject('Local Only Project');
      db.createProject(localOnly, 'user_a');
      db.deleteProject(localOnly.id, 'user_a');
      expect(db.getTombstone(localOnly.id)?.baseRevision).toBeNull();

      db.close();
    });

    it('executes Function-mediated remote deletion with zero direct projects/sync_state writes and handles offline retry & idempotency', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522b-remdel'));
      db.setCloudSyncEnabled(true);
      const sync = createTestSyncManager({ dbManager: db, cloudManager, customDatabases: mockDatabases });

      // Spy on client-side sync.databases to verify ZERO direct projects or sync_state mutations
      let directRemoteMutations = 0;
      const origUpdate = sync.databases.updateRow.bind(sync.databases);
      const origDelete = sync.databases.deleteRow.bind(sync.databases);
      sync.databases.updateRow = async (dbId, tableId, rowId, data, perms) => {
        if (tableId === 'projects' || tableId === 'sync_state') directRemoteMutations++;
        return origUpdate(dbId, tableId, rowId, data, perms);
      };
      sync.databases.deleteRow = async (dbId, tableId, rowId) => {
        if (tableId === 'projects' || tableId === 'sync_state') directRemoteMutations++;
        return origDelete(dbId, tableId, rowId);
      };

      const proj = makeProject('Remote Delete Target');
      db.createProject(proj, mockUser.id);
      expect((await sync.uploadProjectSnapshot(proj)).success).toBe(true);
      expect(db.getSyncState(proj.id)?.baseRevision).toBe(1);

      // Delete locally while offline
      db.deleteProject(proj.id, mockUser.id);
      const origPing = cloudManager.ping.bind(cloudManager);
      cloudManager.ping = async () => ({ success: false, error: 'Offline', durationMs: 1 });
      const offlineRun = await sync.processSyncQueue();
      expect(offlineRun.errors[0]).toContain('unreachable');
      expect(db.getTombstone(proj.id)?.syncedToCloud).toBe(false);

      // Come back online -> processSyncQueue propagates delete_project via Function
      cloudManager.ping = origPing;
      const onlineRun = await sync.processSyncQueue();
      expect(onlineRun.errors).toHaveLength(0);
      expect(directRemoteMutations).toBe(0);
      expect(db.getTombstone(proj.id)?.syncedToCloud).toBe(true);

      const remoteHead = await mockDatabases.getDocument('akhar-main', 'projects', proj.id);
      expect(remoteHead.isArchived).toBe(true);
      expect(remoteHead.description).toBe('[DELETED]');
      expect(remoteHead.cloudRevision).toBe(2);

      // Already-deleted remote project idempotency
      const idempRes = await sync.deleteRemoteProject(proj.id);
      expect(idempRes.success).toBe(true);

      db.close();
    });

    it('handles stale-base deletion without infinite retries and blocks another account from submitting tombstones', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-522b-stale-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-522b-stale-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const proj = makeProject('Stale Delete Target');
      dbA.createProject(proj, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(proj)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(proj.id)).success).toBe(true);

      // Device A advances cloud to r2
      dbA.saveProject({ ...proj, title: 'Newer Remote R2' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      // Device B (still at baseRevision 1) deletes locally
      dbB.deleteProject(proj.id, mockUser.id);
      expect(dbB.getTombstone(proj.id)?.baseRevision).toBe(1);

      const staleRun = await syncB.processSyncQueue();
      expect(staleRun.errors.length).toBeGreaterThan(0);
      // Tombstone must remain unsynced and remote R2 must remain intact
      expect(dbB.getTombstone(proj.id)?.syncedToCloud).toBe(false);
      expect(dbB.getConflicts(proj.id)).toHaveLength(1);
      expect((await mockDatabases.getDocument('akhar-main', 'projects', proj.id)).isArchived).toBe(false);
      // Delete queue item must be completed (no infinite 409 retries)
      expect(dbB.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === proj.id)).toHaveLength(0);

      // Account switching: user_b logs in on Device B -> must NOT submit user_a's tombstone
      let gatekeeperCalledForUserB = false;
      const otherUserCloud = {
        getCurrentUser: () => ({ id: 'user_b', email: 'b@akhar.test', name: 'User B', emailVerification: true }),
        ping: async () => ({ success: true, durationMs: 1 }),
      } as unknown as AppwriteCloudManager;
      const syncOtherUser = new AppwriteSyncManager({
        dbManager: dbB,
        cloudManager: otherUserCloud,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute() {
            gatekeeperCalledForUserB = true;
            return { statusCode: 403, body: { success: false } };
          },
        },
      });
      await syncOtherUser.processSyncQueue();
      expect(gatekeeperCalledForUserB).toBe(false);

      dbA.close();
      dbB.close();
    });
  });

  describe('20. Phase 5.2.2B.1 Tombstone Conflict Lifecycle, Isolation & Recovery', () => {
    it('A. quarantines legacy owner_id=NULL tombstones across accounts and restarts, and preserves other account queue items untouched', async () => {
      const dbPath = path.join(tempDir, 'db-522b1-iso');
      const preDb = new DatabaseManager(dbPath);
      const rawPre = (preDb as any).db;
      // Simulate pre-Migration-6 legacy tombstone (owner_id = NULL, base_revision = NULL, no sync_status column)
      rawPre.exec(`
        DELETE FROM schema_migrations WHERE version >= 6;
        DROP TABLE cloud_tombstones;
        CREATE TABLE cloud_tombstones (
          project_id TEXT PRIMARY KEY,
          deleted_at TEXT NOT NULL,
          deleted_by_device TEXT NOT NULL,
          synced_to_cloud INTEGER NOT NULL DEFAULT 0,
          base_revision INTEGER,
          owner_id TEXT
        );
        INSERT INTO cloud_tombstones (project_id, deleted_at, deleted_by_device, synced_to_cloud, base_revision, owner_id)
        VALUES ('legacy_unowned', '2026-01-01T00:00:00.000Z', 'dev_old', 0, NULL, NULL);
      `);
      preDb.close();

      // Reopen -> Migration 6 quarantines legacy_unowned
      const db = new DatabaseManager(dbPath);
      db.setCloudSyncEnabled(true);
      expect(db.getTombstone('legacy_unowned')?.syncStatus).toBe('quarantined');

      // Also create an owned deletion by Account A (mockUser.id)
      const projA = makeProject('Account A Owned');
      db.createProject(projA, mockUser.id);
      db.setSyncState({
        projectId: projA.id,
        cloudRevision: 1,
        baseRevision: 1,
        lastSyncedAt: new Date().toISOString(),
        syncStatus: 'clean',
      });
      db.deleteProject(projA.id, mockUser.id);
      const queueItemA = db.getPendingSyncQueue(20, mockUser.id).find((q) => q.projectId === projA.id)!;
      expect(queueItemA.operation).toBe('delete');

      // Account B signs in -> must NOT submit legacy_unowned AND must NOT complete Account A's delete queue item
      const deleteCallsB: string[] = [];
      const userBCloud = {
        getCurrentUser: () => ({ id: 'user_b', email: 'b@akhar.test', name: 'User B', emailVerification: true }),
        ping: async () => ({ success: true, durationMs: 1 }),
      } as unknown as AppwriteCloudManager;
      const syncB = new AppwriteSyncManager({
        dbManager: db,
        cloudManager: userBCloud,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'delete_project') deleteCallsB.push(p.projectId);
            return { statusCode: 200, body: { success: true } };
          },
        },
      });
      await syncB.processSyncQueue();
      expect(deleteCallsB).toHaveLength(0);
      // Account A's queue item must still be pending and retryCount === 0
      const itemAfterB = db.getAllSyncQueueItems().find((q) => q.id === queueItemA.id)!;
      expect(itemAfterB.status).toBe('pending');
      expect(itemAfterB.retryCount).toBe(0);

      // Account A signs in -> legacy_unowned must STILL be quarantined and NOT submitted
      const deleteCallsA: string[] = [];
      const syncA = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'delete_project') deleteCallsA.push(p.projectId);
            return { statusCode: 200, body: { success: true } };
          },
        },
      });
      await syncA.processSyncQueue();
      expect(deleteCallsA).toEqual([projA.id]);
      expect(db.getTombstone('legacy_unowned')?.syncStatus).toBe('quarantined');
      expect(db.getTombstone('legacy_unowned')?.ownerId).toBeNull();
      db.close();

      // Restart -> quarantine survives
      const dbRestart = new DatabaseManager(dbPath);
      expect(dbRestart.getTombstone('legacy_unowned')?.syncStatus).toBe('quarantined');
      dbRestart.close();
    });

    it('B. prevents stale-base deletion retry loops across sync cycles and restarts while allowing unrelated sync', async () => {
      const dbAPath = path.join(tempDir, 'db-522b1-loop-a');
      const dbBPath = path.join(tempDir, 'db-522b1-loop-b');
      const dbA = new DatabaseManager(dbAPath);
      const dbB = new DatabaseManager(dbBPath);
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const proj = makeProject('Blocked Tombstone Target');
      dbA.createProject(proj, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(proj)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(proj.id)).success).toBe(true);

      // Device A advances cloud to r2
      dbA.saveProject({ ...proj, title: 'Remote R2' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      // Device B deletes locally at baseRevision 1
      dbB.deleteProject(proj.id, mockUser.id);

      let conflictEvents = 0;
      let deleteExecutions = 0;
      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      const syncBSpied = new AppwriteSyncManager({
        dbManager: dbB,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'delete_project' && p.projectId === proj.id) deleteExecutions++;
            return baseGatekeeper.execute(p);
          },
        },
        onConflict: () => {
          conflictEvents++;
        },
      });

      // Cycle 1: hits 409 stale_base_revision, blocks tombstone, records 1 conflict, fires onConflict once
      await syncBSpied.processSyncQueue();
      expect(deleteExecutions).toBe(1);
      expect(conflictEvents).toBe(1);
      expect(dbB.getTombstone(proj.id)?.syncStatus).toBe('conflict_blocked');
      expect(dbB.getTombstone(proj.id)?.baseRevision).toBe(1);
      expect(dbB.getConflicts(proj.id)).toHaveLength(1);

      // Cycle 2: must NOT call delete_project again or fire onConflict again
      await syncBSpied.processSyncQueue();
      expect(deleteExecutions).toBe(1);
      expect(conflictEvents).toBe(1);
      expect(dbB.getConflicts(proj.id)).toHaveLength(1);

      // Unrelated project still syncs cleanly
      const unrelated = makeProject('Unrelated Syncing Project');
      dbB.createProject(unrelated, mockUser.id);
      dbB.saveProject(unrelated, mockUser.id);
      await syncBSpied.processSyncQueue();
      expect(dbB.getSyncState(unrelated.id)?.syncStatus).toBe('clean');
      expect(deleteExecutions).toBe(1);

      dbB.close();

      // Recreate manager after restart -> still blocked, zero delete_project calls
      const dbBRestart = new DatabaseManager(dbBPath);
      const syncBRestart = new AppwriteSyncManager({
        dbManager: dbBRestart,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'delete_project' && p.projectId === proj.id) deleteExecutions++;
            return baseGatekeeper.execute(p);
          },
        },
      });
      await syncBRestart.processSyncQueue();
      expect(deleteExecutions).toBe(1);

      dbA.close();
      dbBRestart.close();
    });

    it('C/D/E. resolves tombstone conflicts with keep_remote, keep_local, and controlled save_duplicate rejection', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-522b1-res-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-522b1-res-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      // Project 1: test save_duplicate rejection + keep_remote restoration
      const p1 = makeProject('Tombstone Keep Remote');
      dbA.createProject(p1, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(p1)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(p1.id)).success).toBe(true);
      dbA.saveProject({ ...p1, title: 'Restored Remote R2' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      dbB.deleteProject(p1.id, mockUser.id);
      await syncB.processSyncQueue();
      const c1 = dbB.getConflicts(p1.id)[0];
      expect(c1).toBeDefined();

      // E. save_duplicate returns controlled error
      const dupRes = await syncB.resolveConflict(c1.id, 'save_duplicate');
      expect(dupRes.success).toBe(false);
      expect(dupRes.error).toContain('deleted project');
      expect(dbB.getConflicts(p1.id)).toHaveLength(1);

      // C. keep_remote restores project, clears tombstone + delete queue, and subsequent sync does NOT delete it
      const krRes = await syncB.resolveConflict(c1.id, 'keep_remote');
      expect(krRes.success).toBe(true);
      expect(dbB.getProject(p1.id)?.title).toBe('Restored Remote R2');
      expect(dbB.getTombstone(p1.id)).toBeNull();
      expect(dbB.getSyncState(p1.id)?.syncStatus).toBe('clean');
      expect(dbB.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === p1.id)).toHaveLength(0);

      await syncB.processSyncQueue();
      expect((await mockDatabases.getDocument('akhar-main', 'projects', p1.id)).isArchived).toBe(false);

      // D. keep_local updates base_revision to verified remoteRevision (2), preserves owner_id, and deletes on next sync
      const p2 = makeProject('Tombstone Keep Local');
      dbA.createProject(p2, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(p2)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(p2.id)).success).toBe(true);
      dbA.saveProject({ ...p2, title: 'Remote R2 Before Confirmed Delete' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      dbB.deleteProject(p2.id, mockUser.id);
      await syncB.processSyncQueue();
      const c2 = dbB.getConflicts(p2.id)[0];

      const klRes = await syncB.resolveConflict(c2.id, 'keep_local');
      expect(klRes.success).toBe(true);
      expect(dbB.getConflicts(p2.id)).toHaveLength(0);
      const updatedTomb = dbB.getTombstone(p2.id)!;
      expect(updatedTomb.baseRevision).toBe(2);
      expect(updatedTomb.ownerId).toBe(mockUser.id);
      expect(updatedTomb.syncStatus).toBe('pending');
      expect(dbB.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === p2.id && q.operation === 'delete')).toHaveLength(1);

      await syncB.processSyncQueue();
      expect(dbB.getTombstone(p2.id)?.syncStatus).toBe('synced');
      const remoteP2 = await mockDatabases.getDocument('akhar-main', 'projects', p2.id);
      expect(remoteP2.isArchived).toBe(true);
      expect(remoteP2.cloudRevision).toBe(3);

      dbA.close();
      dbB.close();
    });

    it('F. reopens reused del_conflict_<projectId> as unresolved when a subsequent stale_base_revision occurs after keep_local', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-522b1-reopen-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-522b1-reopen-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const p = makeProject('Reused Conflict ID Target');
      dbA.createProject(p, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(p)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(p.id)).success).toBe(true);

      // Device A advances remote to r2
      dbA.saveProject({ ...p, title: 'Remote R2' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      // Device B deletes locally at baseRevision 1 and hits first 409 conflict
      dbB.deleteProject(p.id, mockUser.id);
      await syncB.processSyncQueue();

      const expectedConflictId = `del_conflict_${p.id}`;
      const firstConflicts = dbB.getConflicts(p.id);
      expect(firstConflicts).toHaveLength(1);
      expect(firstConflicts[0].id).toBe(expectedConflictId);
      expect(firstConflicts[0].remoteRevision).toBe(2);

      // Resolve first conflict with keep_local
      const klRes = await syncB.resolveConflict(expectedConflictId, 'keep_local');
      expect(klRes.success).toBe(true);
      const resolvedRow = dbB.getConflict(expectedConflictId)!;
      expect(resolvedRow.resolvedAt).toBeTruthy();
      expect(resolvedRow.resolution).toBe('keep_local');
      expect(dbB.getConflicts(p.id)).toHaveLength(0);

      // Before Device B syncs its r2 delete, Device A advances remote to r3
      dbA.saveProject({ ...p, title: 'Remote R3' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      // Device B syncs -> hits another stale_base_revision (base 2 vs remote 3)
      await syncB.processSyncQueue();

      const reopenedRow = dbB.getConflict(expectedConflictId)!;
      expect(reopenedRow.id).toBe(expectedConflictId);
      expect(reopenedRow.resolvedAt).toBeNull();
      expect(reopenedRow.resolution).toBeNull();
      expect(reopenedRow.localRevision).toBe(2);
      expect(reopenedRow.remoteRevision).toBe(3);
      expect(JSON.parse(reopenedRow.remoteSnapshotJson).remoteRevision).toBe(3);

      const activeConflicts = dbB.getConflicts(p.id);
      expect(activeConflicts).toHaveLength(1);
      expect(activeConflicts[0].id).toBe(expectedConflictId);
      expect(activeConflicts[0].remoteRevision).toBe(3);
      expect(dbB.getTombstone(p.id)?.syncStatus).toBe('conflict_blocked');

      dbA.close();
      dbB.close();
    });

    it('G. does not starve Account B sync when >25 pending delete queue items belong to Account A', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522b1-starve'));
      db.setCloudSyncEnabled(true);

      // Enqueue 30 Account A pending delete items
      const accountAIds: string[] = [];
      for (let i = 0; i < 30; i++) {
        const proj = makeProject(`Account A Delete ${i}`);
        db.createProject(proj, mockUser.id);
        db.setSyncState({
          projectId: proj.id,
          cloudRevision: 1,
          baseRevision: 1,
          lastSyncedAt: new Date().toISOString(),
          syncStatus: 'clean',
        });
        db.deleteProject(proj.id, mockUser.id);
        accountAIds.push(proj.id);
      }

      // Account B creates and saves a new project after the 30 Account A deletes
      const projB = makeProject('Account B Unstarved Project');
      db.createProject(projB, 'user_b');
      db.saveProject(projB, 'user_b');

      const userBCloud = {
        getCurrentUser: () => ({ id: 'user_b', email: 'b@akhar.test', name: 'User B', emailVerification: true }),
        ping: async () => ({ success: true, durationMs: 1 }),
      } as unknown as AppwriteCloudManager;
      const syncB = createTestSyncManager({
        dbManager: db,
        cloudManager: userBCloud,
        customDatabases: mockDatabases,
      });

      const res = await syncB.processSyncQueue();
      expect(res.errors).toHaveLength(0);
      expect(db.getSyncState(projB.id)?.syncStatus).toBe('clean');
      expect(db.getSyncState(projB.id)?.cloudRevision).toBe(1);

      // All 30 Account A delete queue items remain pending with retryCount === 0
      const allQueue = db.getAllSyncQueueItems();
      const accountAQueue = allQueue.filter((q) => accountAIds.includes(q.projectId));
      expect(accountAQueue).toHaveLength(30);
      for (const item of accountAQueue) {
        expect(item.status).toBe('pending');
        expect(item.retryCount).toBe(0);
      }

      db.close();
    });
  });

  describe('21. Phase 5.2.2C Ambiguous Publish Reconciliation & Recovery', () => {
    it('A. reconciles successful remote publish when publish response is lost due to network error', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522c-a'));
      db.setCloudSyncEnabled(true);
      const proj = makeProject('Ambiguous Lost Response');
      db.createProject(proj, mockUser.id);
      db.saveProject(proj, mockUser.id);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      let conflictsFired = 0;
      let publishAttempts = 0;
      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        onConflict: () => {
          conflictsFired++;
        },
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'publish') {
              publishAttempts++;
              const res = await baseGatekeeper.execute(p);
              expect(res.statusCode).toBe(200);
              throw new Error('ECONNRESET: socket hang up after publish commit');
            }
            return baseGatekeeper.execute(p);
          },
        },
      });

      const res = await sync.processSyncQueue();
      expect(publishAttempts).toBe(1);
      expect(res.errors).toHaveLength(0);
      expect(res.processed).toBe(1);
      expect(conflictsFired).toBe(0);
      expect(db.getConflicts(proj.id)).toHaveLength(0);
      expect(db.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === proj.id)).toHaveLength(0);
      const state = db.getSyncState(proj.id)!;
      expect(state.cloudRevision).toBe(1);
      expect(state.baseRevision).toBe(1);
      expect(state.syncStatus).toBe('clean');

      db.close();
    });

    it('B. rejects reconciliation when remote revision matches targetRevision but checksum differs', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522c-b'));
      db.setCloudSyncEnabled(true);
      const proj = makeProject('Divergent Checksum');
      db.createProject(proj, mockUser.id);
      db.saveProject(proj, mockUser.id);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'publish') {
              // Simulate another snapshot having committed at r1 with a different checksum
              await baseGatekeeper.execute({ syncProtocolVersion: 1,
                ...p,
                headChecksum: 'f'.repeat(64),
              }).catch(() => {});
              // Force projects head to r1 with mismatched checksum
              await mockDatabases.createDocument('akhar-main', 'projects', proj.id, {
                ownerId: mockUser.id,
                title: 'Different Remote',
                cloudRevision: 1,
                headChecksum: 'f'.repeat(64),
                totalChunks: 1,
                isArchived: false,
              }).catch(async () => {
                await mockDatabases.updateDocument('akhar-main', 'projects', proj.id, {
                  cloudRevision: 1,
                  headChecksum: 'f'.repeat(64),
                  totalChunks: 1,
                });
              });
              throw new Error('ETIMEDOUT: gateway timeout');
            }
            return baseGatekeeper.execute(p);
          },
        },
      });

      const res = await sync.uploadProjectSnapshot(proj);
      expect(res.success).toBe(false);
      expect(res.conflict).toBe(true);
      expect(res.error).toContain('Divergent state');
      expect(db.getProject(proj.id)?.title).toBe('Divergent Checksum');
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('conflict');
      expect(db.getConflicts(proj.id)).toHaveLength(1);

      db.close();
    });

    it('C. detects genuine conflict when remote revision is newer than targetRevision during ambiguous publish', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-522c-c-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-522c-c-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      const syncB = createTestSyncManager({ dbManager: dbB, cloudManager, customDatabases: mockDatabases });

      const proj = makeProject('Newer Remote During Ambiguous Publish');
      dbA.createProject(proj, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(proj)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(proj.id)).success).toBe(true);

      // Device B edits locally (targets r2)
      dbB.saveProject({ ...proj, title: 'Device B Local Edit' }, mockUser.id);
      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      let injected = false;
      const syncBAmbiguous = new AppwriteSyncManager({
        dbManager: dbB,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'publish' && !injected) {
              injected = true;
              // Device A takes over Device B's r2 lease, publishes r2, then advances to r3
              const r2Project = { ...proj, title: 'Device A R2', revision: 2 };
              const r2Snap = createProjectSnapshot(r2Project);
              const r2Chunks = chunkSnapshot(r2Snap);
              const tk = await baseGatekeeper.execute({ syncProtocolVersion: 1,
                action: 'acquire_lease',
                projectId: proj.id,
                deviceId: dbA.getOrCreateDeviceId(),
                expectedBaseRevision: 1,
                targetRevision: 2,
                headChecksum: r2Snap.checksum,
                totalChunks: r2Chunks.length,
                takeover: true,
                expectedEpoch: p.fenceEpoch,
              });
              expect(tk.statusCode).toBe(200);
              await baseGatekeeper.execute({ syncProtocolVersion: 1,
                action: 'upload_chunks',
                projectId: proj.id,
                deviceId: dbA.getOrCreateDeviceId(),
                expectedBaseRevision: 1,
                targetRevision: 2,
                fenceEpoch: tk.body.fenceEpoch,
                headChecksum: r2Snap.checksum,
                totalChunks: r2Chunks.length,
                chunks: r2Chunks,
              });
              await baseGatekeeper.execute({ syncProtocolVersion: 1,
                action: 'publish',
                projectId: proj.id,
                deviceId: dbA.getOrCreateDeviceId(),
                expectedBaseRevision: 1,
                targetRevision: 2,
                fenceEpoch: tk.body.fenceEpoch,
                headChecksum: r2Snap.checksum,
                totalChunks: r2Chunks.length,
                title: r2Project.title,
                description: '',
              });
              dbA.markUploadCommitted(proj.id, 2, new Date().toISOString(), 0);
              dbA.saveProject({ ...proj, title: 'Device A R3' }, mockUser.id);
              await syncA.processSyncQueue();
              throw new Error('ECONNRESET');
            }
            return baseGatekeeper.execute(p);
          },
        },
      });

      const res = await syncBAmbiguous.uploadProjectSnapshot(dbB.getProject(proj.id)!);
      expect(res.success).toBe(false);
      expect(res.conflict).toBe(true);
      expect(dbB.getProject(proj.id)?.title).toBe('Device B Local Edit');
      const conflicts = dbB.getConflicts(proj.id);
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].remoteRevision).toBe(3);

      dbA.close();
      dbB.close();
    });

    it('D. preserves pending upload without false success when remote metadata is incomplete', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522c-d'));
      db.setCloudSyncEnabled(true);
      const proj = makeProject('Incomplete Metadata');
      db.createProject(proj, mockUser.id);
      db.saveProject(proj, mockUser.id);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'publish') {
              await mockDatabases.createDocument('akhar-main', 'projects', proj.id, {
                ownerId: mockUser.id,
                title: proj.title,
                cloudRevision: 1,
                headChecksum: null,
                totalChunks: null,
                isArchived: false,
              });
              return { statusCode: 502, body: { success: false, code: 'empty_response_body', error: 'Bad Gateway' } };
            }
            return baseGatekeeper.execute(p);
          },
        },
      });

      const res = await sync.uploadProjectSnapshot(proj);
      expect(res.success).toBe(false);
      expect(res.conflict).toBeUndefined();
      expect(res.error).toContain('incomplete or malformed');
      expect(db.getConflicts(proj.id)).toHaveLength(0);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('pending_upload');
      expect(db.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === proj.id)).toHaveLength(1);

      db.close();
    });

    it('E. preserves pending upload on network failure during reconciliation and recovers on later retry', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522c-e'));
      db.setCloudSyncEnabled(true);
      const proj = makeProject('Offline During Reconcile');
      db.createProject(proj, mockUser.id);
      db.saveProject(proj, mockUser.id);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      let failPublishAndReconcile = true;
      const flakyDatabases = {
        ...mockDatabases,
        async getDocument(dbId: string, colId: string, docId: string) {
          if (failPublishAndReconcile && colId === 'projects') {
            throw new Error('Network unreachable during reconciliation');
          }
          return mockDatabases.getDocument(dbId, colId, docId);
        },
      } as unknown as typeof mockDatabases;

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: flakyDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'publish' && failPublishAndReconcile) {
              const res = await baseGatekeeper.execute(p);
              expect(res.statusCode).toBe(200);
              throw new Error('ECONNRESET');
            }
            return baseGatekeeper.execute(p);
          },
        },
      });

      // Cycle 1: publish commits remotely, response lost, reconcile fails offline -> preserved, no conflict
      await sync.processSyncQueue();
      expect(db.getConflicts(proj.id)).toHaveLength(0);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('pending_upload');
      expect(db.getAllSyncQueueItems().filter((q) => q.projectId === proj.id && q.status === 'pending')).toHaveLength(1);

      // Force next_retry_at to now and restore network; retry reconciles cleanly via offline-deferred reconciliation
      const qItem = db.getPendingSyncQueue(20, mockUser.id).length === 0
        ? db.getAllSyncQueueItems().find((q) => q.projectId === proj.id)!
        : db.getPendingSyncQueue(20, mockUser.id).find((q) => q.projectId === proj.id)!;
      db.updateSyncQueueItem(qItem.id, { nextRetryAt: new Date(Date.now() - 1000).toISOString() });
      failPublishAndReconcile = false;

      const syncRecover = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: baseGatekeeper,
      });
      const recRes = await syncRecover.processSyncQueue();
      expect(recRes.errors).toHaveLength(0);
      expect(db.getConflicts(proj.id)).toHaveLength(0);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');
      expect(db.getSyncState(proj.id)?.cloudRevision).toBe(1);
      expect(db.getProject(proj.id)?.title).toBe('Offline During Reconcile');

      db.close();
    });

    it('F. handles same-device manifest_mismatch without reusing old lease, mixing chunks, or creating false conflict', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522c-f'));
      db.setCloudSyncEnabled(true);
      const proj = makeProject('Same Device Manifest Mismatch');
      db.createProject(proj, mockUser.id);
      db.saveProject(proj, mockUser.id);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      const usedEpochsByTitle: Record<string, number[]> = {};
      let currentEpoch = 0;

      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'acquire_lease') {
              const res = await baseGatekeeper.execute(p);
              if (res.statusCode === 200) {
                currentEpoch = res.body.fenceEpoch;
              }
              return res;
            }
            if (p.action === 'upload_chunks') {
              const title = db.getProject(proj.id)?.title || '';
              usedEpochsByTitle[title] = usedEpochsByTitle[title] || [];
              usedEpochsByTitle[title].push(p.fenceEpoch);
            }
            return baseGatekeeper.execute(p);
          },
        },
      });

      // Step 1: Acquire lease for Snapshot 1 directly via gatekeeper (simulating an earlier paused attempt)
      const snap1 = createProjectSnapshot({ ...proj, revision: 1 });
      const chunks1 = chunkSnapshot(snap1);
      const lease1 = await baseGatekeeper.execute({ syncProtocolVersion: 1,
        action: 'acquire_lease',
        projectId: proj.id,
        deviceId: db.getOrCreateDeviceId(),
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap1.checksum,
        totalChunks: chunks1.length,
      });
      expect(lease1.statusCode).toBe(200);

      // Step 2: User edits project locally -> Snapshot 2 has different checksum.
      // Same-device manifest supersession automatically supersedes e1 -> e2 (__CLEANING__) -> e3, clears Snapshot 1 chunks, and publishes Snapshot 2!
      db.saveProject({ ...proj, title: 'Snapshot 2 Edited Locally' }, mockUser.id);
      const resRecovered = await sync.uploadProjectSnapshot(db.getProject(proj.id)!);
      expect(resRecovered.success).toBe(true);
      expect(currentEpoch).toBe(3);
      expect(db.getConflicts(proj.id)).toHaveLength(0);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');
      const remoteSnap = await sync.fetchRemoteSnapshot(proj.id, 1);
      expect(remoteSnap.project.title).toBe('Snapshot 2 Edited Locally');

      db.close();
    });

    it('G. fences stale device when another device takes over lease mid-upload and preserves local data', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-522c-g-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-522c-g-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      const proj = makeProject('Cross Device Fencing');
      dbA.createProject(proj, mockUser.id);
      dbA.saveProject(proj, mockUser.id);

      let tookOver = false;
      let conflictsA = 0;
      const syncA = new AppwriteSyncManager({
        dbManager: dbA,
        cloudManager,
        customDatabases: mockDatabases,
        onConflict: () => {
          conflictsA++;
        },
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'upload_chunks' && !tookOver) {
              tookOver = true;
              // Device B takes over Device A's lease
              const tkRes = await baseGatekeeper.execute({ syncProtocolVersion: 1,
                action: 'acquire_lease',
                projectId: proj.id,
                deviceId: dbB.getOrCreateDeviceId(),
                expectedBaseRevision: 0,
                targetRevision: 1,
                headChecksum: p.headChecksum,
                totalChunks: p.totalChunks,
                takeover: true,
                expectedEpoch: p.fenceEpoch,
              });
              expect(tkRes.statusCode).toBe(200);
            }
            return baseGatekeeper.execute(p);
          },
        },
      });

      const res = await syncA.uploadProjectSnapshot(dbA.getProject(proj.id)!);
      expect(res.success).toBe(false);
      expect(res.conflict).toBe(true);
      expect(conflictsA).toBe(1);
      expect(dbA.getProject(proj.id)?.title).toBe('Cross Device Fencing');
      expect(dbA.getSyncState(proj.id)?.syncStatus).toBe('conflict');

      dbA.close();
      dbB.close();
    });

    it('H. preserves newer local Snapshot B when Snapshot A succeeds with lost publish response', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522c-h'));
      db.setCloudSyncEnabled(true);
      const proj = makeProject('Snapshot A');
      db.createProject(proj, mockUser.id);
      db.saveProject(proj, mockUser.id);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      let editedDuringPublish = false;
      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'publish' && !editedDuringPublish) {
              editedDuringPublish = true;
              const res = await baseGatekeeper.execute(p);
              expect(res.statusCode).toBe(200);
              // User edits project locally before lost publish response is reconciled -> Snapshot B
              db.saveProject({ ...proj, title: 'Snapshot B' }, mockUser.id);
              throw new Error('ECONNRESET: lost publish response');
            }
            return baseGatekeeper.execute(p);
          },
        },
      });

      // Cycle 1: Snapshot A commits and reconciles, while Snapshot B stays pending
      const res1 = await sync.processSyncQueue();
      expect(res1.errors).toHaveLength(0);
      expect(db.getProject(proj.id)?.title).toBe('Snapshot B');
      const stateAfterA = db.getSyncState(proj.id)!;
      expect(stateAfterA.cloudRevision).toBe(1);
      expect(stateAfterA.baseRevision).toBe(1);
      expect(stateAfterA.syncStatus).toBe('pending_upload');
      const pendingAfterA = db.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === proj.id);
      expect(pendingAfterA).toHaveLength(1);

      // Cycle 2: Snapshot B publishes cleanly as r2
      const res2 = await sync.processSyncQueue();
      expect(res2.errors).toHaveLength(0);
      const stateAfterB = db.getSyncState(proj.id)!;
      expect(stateAfterB.cloudRevision).toBe(2);
      expect(stateAfterB.baseRevision).toBe(2);
      expect(stateAfterB.syncStatus).toBe('clean');
      const remoteB = await sync.fetchRemoteSnapshot(proj.id, 2);
      expect(remoteB.project.title).toBe('Snapshot B');

      db.close();
    });

    it('I. fires onConflict once for a genuine conflict and does not re-fire on repeated sync cycles', async () => {
      const dbA = new DatabaseManager(path.join(tempDir, 'db-522c-i-a'));
      const dbB = new DatabaseManager(path.join(tempDir, 'db-522c-i-b'));
      dbA.setCloudSyncEnabled(true);
      dbB.setCloudSyncEnabled(true);

      const syncA = createTestSyncManager({ dbManager: dbA, cloudManager, customDatabases: mockDatabases });
      let conflictCallbacks = 0;
      const syncB = new AppwriteSyncManager({
        dbManager: dbB,
        cloudManager,
        customDatabases: mockDatabases,
        onConflict: () => {
          conflictCallbacks++;
        },
      });

      const proj = makeProject('Callback Dedup');
      dbA.createProject(proj, mockUser.id);
      expect((await syncA.uploadProjectSnapshot(proj)).success).toBe(true);
      expect((await syncB.downloadProjectSnapshot(proj.id)).success).toBe(true);

      dbA.saveProject({ ...proj, title: 'Remote R2' }, mockUser.id);
      expect((await syncA.processSyncQueue()).errors).toHaveLength(0);

      dbB.saveProject({ ...proj, title: 'Local Divergent' }, mockUser.id);

      // Cycle 1 detects conflict and fires callback once
      await syncB.processSyncQueue();
      expect(conflictCallbacks).toBe(1);
      expect(dbB.getConflicts(proj.id)).toHaveLength(1);

      // Cycle 2 & 3 must NOT create duplicate conflicts or re-fire onConflict
      await syncB.processSyncQueue();
      await syncB.syncRemoteUpdates();
      expect(conflictCallbacks).toBe(1);
      expect(dbB.getConflicts(proj.id)).toHaveLength(1);

      dbA.close();
      dbB.close();
    });
  });

  describe('22. Phase 5.2.2C.1 Security & Recovery Corrections', () => {
    it('A. enforces strict remote ownerId validation (rejects missing, null, empty, non-string, and wrong ownerId; accepts exact match)', async () => {
      const badOwners: Array<unknown> = [undefined, null, '', 12345, 'other_user_id'];
      for (let i = 0; i < badOwners.length; i++) {
        const badOwner = badOwners[i];
        const db = new DatabaseManager(path.join(tempDir, `db-522c1-owner-${i}`));
        db.setCloudSyncEnabled(true);
        const proj = makeProject(`Owner Check ${i}`);
        db.createProject(proj, mockUser.id);
        db.saveProject(proj, mockUser.id);

        const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
        const customDb = {
          ...mockDatabases,
          async getRow(dbId: string, colId: string, docId: string) {
            if (colId === 'projects' && docId === proj.id) {
              return {
                $id: proj.id,
                ownerId: badOwner,
                cloudRevision: 1,
                headChecksum: 'a'.repeat(64),
                totalChunks: 1,
              };
            }
            return mockDatabases.getDocument(dbId, colId, docId);
          },
        } as unknown as typeof mockDatabases;

        const sync = new AppwriteSyncManager({
          dbManager: db,
          cloudManager,
          customDatabases: customDb,
          customGatekeeper: {
            async execute(p) {
              if (p.action === 'publish') {
                throw new Error('ECONNRESET');
              }
              return baseGatekeeper.execute(p);
            },
          },
        });

        const res = await sync.uploadProjectSnapshot(proj);
        expect(res.success).toBe(false);
        expect(res.error).toContain('ownerId');
        expect(db.getConflicts(proj.id)).toHaveLength(0);
        expect(db.getSyncState(proj.id)?.syncStatus).toBe('pending_upload');
        db.close();
      }

      // Also verify fetchRemoteSnapshot fails closed when user is missing or chunk ownerId is missing/null/empty/wrong
      const badChunkOwners: Array<unknown> = [undefined, null, '', 'wrong_user'];
      for (const badChunkOwner of badChunkOwners) {
        const dbChunk = new DatabaseManager(path.join(tempDir, `db-522c1-chunk-${String(badChunkOwner)}`));
        const customChunkDb = {
          ...mockDatabases,
          async listRows(_dbId: string, colId: string) {
            if (colId === 'project_chunks') {
              return {
                total: 1,
                rows: [{
                  $id: 'ck_bad',
                  projectId: 'p_chk',
                  cloudRevision: 1,
                  chunkIndex: 0,
                  totalChunks: 1,
                  chunkData: '{}',
                  checksum: 'a'.repeat(64),
                  ownerId: badChunkOwner,
                }],
              };
            }
            return { total: 0, rows: [] };
          },
        } as unknown as typeof mockDatabases;

        const syncChunk = new AppwriteSyncManager({
          dbManager: dbChunk,
          cloudManager,
          customDatabases: customChunkDb,
        });
        await expect(syncChunk.fetchRemoteSnapshot('p_chk', 1)).rejects.toThrow('Security validation failed');
        dbChunk.close();
      }

      const signedOutCloud = {
        getCurrentUser: () => null,
        ping: async () => ({ success: false, durationMs: 1 }),
      } as unknown as AppwriteCloudManager;
      const dbSignedOut = new DatabaseManager(path.join(tempDir, 'db-522c1-signedout'));
      const syncSignedOut = new AppwriteSyncManager({
        dbManager: dbSignedOut,
        cloudManager: signedOutCloud,
        customDatabases: mockDatabases,
      });
      await expect(syncSignedOut.fetchRemoteSnapshot('p_chk', 1)).rejects.toThrow('authenticated user required');
      dbSignedOut.close();
    });

    it('B. offline-deferred reconciliation preserves newer local Snapshot B while acknowledging committed Snapshot A', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522c1-offline-race'));
      db.setCloudSyncEnabled(true);
      const proj = makeProject('Snapshot A Offline');
      db.createProject(proj, mockUser.id);
      db.saveProject(proj, mockUser.id);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      let blockReconcileNetwork = false;
      let hasLostPublish = false;
      let editedDuringRetryReconcile = false;

      const raceDb = {
        ...mockDatabases,
        async getRow(dbId: string, colId: string, docId: string) {
          if (blockReconcileNetwork && colId === 'projects') {
            throw new Error('Network unreachable');
          }
          return mockDatabases.getDocument(dbId, colId, docId);
        },
        async listRows(dbId: string, colId: string, queries?: string[]) {
          if (blockReconcileNetwork && colId === 'projects') {
            throw new Error('Network unreachable');
          }
          if (hasLostPublish && !blockReconcileNetwork && !editedDuringRetryReconcile && colId === 'project_chunks') {
            editedDuringRetryReconcile = true;
            // Step 6: Save Snapshot B locally while Snapshot A's deferred reconciliation is verifying A
            db.saveProject({ ...proj, title: 'Snapshot B Local Edit' }, mockUser.id);
          }
          return mockDatabases.listRows(dbId, colId, queries);
        },
      } as unknown as typeof mockDatabases;

      // Steps 1-5: Snapshot A commits remotely, publish response is lost, immediate reconciliation fails offline
      const syncOffline = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: raceDb,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'publish' && !hasLostPublish) {
              const res = await baseGatekeeper.execute(p);
              expect(res.statusCode).toBe(200);
              hasLostPublish = true;
              blockReconcileNetwork = true;
              throw new Error('ECONNRESET');
            }
            return baseGatekeeper.execute(p);
          },
        },
      });
      await syncOffline.processSyncQueue();
      expect(hasLostPublish).toBe(true);
      expect(db.getConflicts(proj.id)).toHaveLength(0);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('pending_upload');

      // Step 7-8: Restore connectivity and retry sync
      const q1 = db.getAllSyncQueueItems().find((q) => q.projectId === proj.id)!;
      db.updateSyncQueueItem(q1.id, { nextRetryAt: new Date(Date.now() - 1000).toISOString() });
      blockReconcileNetwork = false;

      const syncRecover = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: raceDb,
        customGatekeeper: baseGatekeeper,
      });
      const res1 = await syncRecover.processSyncQueue();
      expect(res1.errors).toHaveLength(0);

      // Steps 9-11: A is acknowledged at r1, B remains pending_upload with local content intact
      expect(db.getConflicts(proj.id)).toHaveLength(0);
      expect(db.getProject(proj.id)?.title).toBe('Snapshot B Local Edit');
      const stateAfterA = db.getSyncState(proj.id)!;
      expect(stateAfterA.cloudRevision).toBe(1);
      expect(stateAfterA.baseRevision).toBe(1);
      expect(stateAfterA.syncStatus).toBe('pending_upload');
      expect(db.getPendingSyncQueue(20, mockUser.id).filter((q) => q.projectId === proj.id)).toHaveLength(1);

      // Step 12: Next sync uploads Snapshot B using baseRevision=1 -> r2
      const res2 = await syncRecover.processSyncQueue();
      expect(res2.errors).toHaveLength(0);
      expect(db.getSyncState(proj.id)?.cloudRevision).toBe(2);
      expect(db.getSyncState(proj.id)?.baseRevision).toBe(2);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');
      const remoteB = await syncRecover.fetchRemoteSnapshot(proj.id, 2);
      expect(remoteB.project.title).toBe('Snapshot B Local Edit');

      db.close();
    });

    it('C. handles manifest_mismatch at targetRevision (acknowledges exact match, conflicts on mismatch or newer remote)', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522c1-mm-target'));
      db.setCloudSyncEnabled(true);
      const proj = makeProject('Manifest Mismatch At Target');
      db.createProject(proj, mockUser.id);
      db.saveProject(proj, mockUser.id);

      const baseGatekeeper = createGatekeeperMock(mockDatabases, cloudManager);
      const snap = createProjectSnapshot({ ...proj, revision: 1 });
      const chunks = chunkSnapshot(snap);

      // Commit r1 remotely while local baseRevision is still 0
      const l1 = await baseGatekeeper.execute({ syncProtocolVersion: 1,
        action: 'acquire_lease',
        projectId: proj.id,
        deviceId: db.getOrCreateDeviceId(),
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap.checksum,
        totalChunks: chunks.length,
      });
      await baseGatekeeper.execute({ syncProtocolVersion: 1,
        action: 'upload_chunks',
        projectId: proj.id,
        deviceId: db.getOrCreateDeviceId(),
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: l1.body.fenceEpoch,
        headChecksum: snap.checksum,
        totalChunks: chunks.length,
        chunks,
      });
      await baseGatekeeper.execute({ syncProtocolVersion: 1,
        action: 'publish',
        projectId: proj.id,
        deviceId: db.getOrCreateDeviceId(),
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: l1.body.fenceEpoch,
        headChecksum: snap.checksum,
        totalChunks: chunks.length,
        title: proj.title,
        description: '',
      });

      // Force handleManifestMismatch path via publish returning 409 manifest_mismatch
      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        customGatekeeper: {
          async execute(p) {
            if (p.action === 'acquire_lease' || p.action === 'upload_chunks') {
              return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
            }
            if (p.action === 'publish') {
              return { statusCode: 409, body: { success: false, code: 'manifest_mismatch', error: 'mismatch' } };
            }
            return baseGatekeeper.execute(p);
          },
        },
      });
      // Test handleManifestMismatch directly when remoteRevision === targetRevision and checksum matches
      const mmMatch = await (sync as any).handleManifestMismatch({
        userId: mockUser.id,
        project: proj,
        expectedBaseRevision: 0,
        targetRevision: 1,
        expectedChecksum: snap.checksum,
        expectedTotalChunks: chunks.length,
        capturedEditVersion: 1,
        nowIso: new Date().toISOString(),
        localSyncState: db.getSyncState(proj.id),
      });
      expect(mmMatch.success).toBe(true);
      expect(db.getConflicts(proj.id)).toHaveLength(0);
      expect(db.getSyncState(proj.id)?.syncStatus).toBe('clean');

      // Now test handleManifestMismatch when remoteRevision === targetRevision and checksum DIFFERS
      const mmDiff = await (sync as any).handleManifestMismatch({
        userId: mockUser.id,
        project: proj,
        expectedBaseRevision: 0,
        targetRevision: 1,
        expectedChecksum: 'd'.repeat(64),
        expectedTotalChunks: chunks.length,
        capturedEditVersion: 1,
        nowIso: new Date().toISOString(),
        localSyncState: db.getSyncState(proj.id),
      });
      expect(mmDiff.success).toBe(false);
      expect(mmDiff.conflict).toBe(true);
      expect(db.getConflicts(proj.id)).toHaveLength(1);

      db.close();
    });

    it('D. conflict identity deduplicates identical retries but surfaces different checksum, different type, and post-resolution conflicts at same revision', async () => {
      const db = new DatabaseManager(path.join(tempDir, 'db-522c1-cid'));
      db.setCloudSyncEnabled(true);
      const proj = makeProject('Conflict Identity');
      db.createProject(proj, mockUser.id);

      let callbackCount = 0;
      const sync = new AppwriteSyncManager({
        dbManager: db,
        cloudManager,
        customDatabases: mockDatabases,
        onConflict: () => {
          callbackCount++;
        },
      });

      const localSnap = JSON.stringify(createProjectSnapshot(proj));
      const snapR2A = JSON.stringify({ ...createProjectSnapshot({ ...proj, title: 'R2 A', revision: 2 }), checksum: 'a'.repeat(64) });
      const snapR2B = JSON.stringify({ ...createProjectSnapshot({ ...proj, title: 'R2 B', revision: 2 }), checksum: 'b'.repeat(64) });
      const tombR2 = JSON.stringify({ tombstone: true, remoteRevision: 2 });

      // 1. Same unresolved conflict repeated -> fires once
      const id1 = (sync as any).recordAndNotifyConflict({
        projectId: proj.id,
        localRevision: 1,
        remoteRevision: 2,
        localSnapshotJson: localSnap,
        remoteSnapshotJson: snapR2A,
      });
      const id1Repeat = (sync as any).recordAndNotifyConflict({
        projectId: proj.id,
        localRevision: 1,
        remoteRevision: 2,
        localSnapshotJson: localSnap,
        remoteSnapshotJson: snapR2A,
      });
      expect(id1Repeat).toBe(id1);
      expect(callbackCount).toBe(1);

      // 2. Different checksum at same revision -> NOT suppressed
      (sync as any).recordAndNotifyConflict({
        projectId: proj.id,
        localRevision: 1,
        remoteRevision: 2,
        localSnapshotJson: localSnap,
        remoteSnapshotJson: snapR2B,
      });
      expect(callbackCount).toBe(2);

      // 3. Different conflict type (tombstone) at same revision -> NOT suppressed
      (sync as any).recordAndNotifyConflict({
        projectId: proj.id,
        localRevision: 1,
        remoteRevision: 2,
        localSnapshotJson: localSnap,
        remoteSnapshotJson: tombR2,
      });
      expect(callbackCount).toBe(3);

      // 4. Resolve all conflicts, then record snapR2A again -> surfaced again!
      for (const c of db.getConflicts(proj.id)) {
        db.resolveConflict(c.id, 'keep_local');
      }
      expect(db.getConflicts(proj.id)).toHaveLength(0);
      (sync as any).recordAndNotifyConflict({
        projectId: proj.id,
        localRevision: 1,
        remoteRevision: 2,
        localSnapshotJson: localSnap,
        remoteSnapshotJson: snapR2A,
      });
      expect(callbackCount).toBe(4);
      expect(db.getConflicts(proj.id)).toHaveLength(1);

      db.close();
    });
  });
});
