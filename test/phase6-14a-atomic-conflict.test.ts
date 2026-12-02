/**
 * phase6-14a-atomic-conflict.test.ts - Phase 6.14A Atomic Conflict Resolution Persistence Tests
 *
 * Verifies genuine SQLite transaction atomicity and rollback for resolveConflictKeepLocalAtomic()
 * and AppwriteSyncManager.resolveConflict(..., 'keep_local').
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (str: string) => Buffer.from(`MOCK_ENC:${str}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^MOCK_ENC:/, ''),
  },
  app: { getPath: () => os.tmpdir() },
}));

import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import { AppwriteSyncManager } from '../src/main/cloud/AppwriteSyncManager';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { createProjectSnapshot, chunkSnapshot, DEFAULT_CHUNK_SIZE } from '../src/main/cloud/ProjectSnapshotManager';

describe('Phase 6.14A — Atomic Conflict Resolution Persistence', () => {
  let tempDir: string;
  let dbDir: string;
  let userDataDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-614a-'));
    dbDir = path.join(tempDir, 'db');
    userDataDir = path.join(tempDir, 'ud');
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  function setupConflictFixture(db: DatabaseManager, ownerId: string = 'u1') {
    db.setCloudSyncEnabled(true);
    const proj = createDefaultProject();
    proj.title = 'Original Local Title';
    proj.revision = 2;
    db.createProject(proj, ownerId);
    db.setSyncState({
      projectId: proj.id,
      ownerId,
      cloudRevision: 1,
      baseRevision: 1,
      lastSyncedAt: '2026-01-01T00:00:00.000Z',
      syncStatus: 'conflict',
      remoteRevision: 3,
      localEditVersion: 1,
    });
    const conflictId = db.recordConflict({
      projectId: proj.id,
      ownerId,
      localRevision: 2,
      remoteRevision: 3,
      localSnapshotJson: JSON.stringify(createProjectSnapshot({ ...proj, title: 'Updated Local Title', revision: 2 })),
      remoteSnapshotJson: JSON.stringify(createProjectSnapshot({ ...proj, title: 'Remote Title', revision: 3 })),
    });
    return { proj, conflictId };
  }

  it('1. Successful transaction commits every state change atomically', () => {
    const db = new DatabaseManager(dbDir);
    const { proj, conflictId } = setupConflictFixture(db, 'u1');

    const updated = { ...proj, title: 'Updated Local Title', revision: 4 };
    const { localEditVersion } = db.resolveConflictKeepLocalAtomic({
      conflictId,
      project: updated,
      remoteRevision: 3,
      ownerId: 'u1',
    });

    expect(localEditVersion).toBe(2);
    expect(db.getProject(proj.id, 'u1')?.title).toBe('Updated Local Title');
    expect(db.getProject(proj.id, 'u1')?.revision).toBe(4);

    const state = db.getSyncState(proj.id);
    expect(state?.cloudRevision).toBe(3);
    expect(state?.baseRevision).toBe(3);
    expect(state?.syncStatus).toBe('pending_upload');
    expect(state?.localEditVersion).toBe(2);

    const queue = db.getPendingSyncQueue(10, 'u1');
    expect(queue.length).toBe(1);
    expect(queue[0].projectId).toBe(proj.id);
    expect(queue[0].operation).toBe('upload');
    expect(queue[0].editVersion).toBe(2);

    expect(db.getConflicts(proj.id, 'u1').length).toBe(0);
    expect(db.getConflict(conflictId)?.resolution).toBe('keep_local');

    db.close();
  });

  it('2. Failure during project persistence rolls back all changes', () => {
    const db = new DatabaseManager(dbDir);
    const { proj, conflictId } = setupConflictFixture(db, 'u1');

    vi.spyOn(db as any, 'upsertProjectRows').mockImplementation(() => {
      throw new Error('Simulated SQLite project write failure');
    });

    expect(() =>
      db.resolveConflictKeepLocalAtomic({
        conflictId,
        project: { ...proj, title: 'Updated Local Title', revision: 4 },
        remoteRevision: 3,
        ownerId: 'u1',
      })
    ).toThrow('Simulated SQLite project write failure');

    expect(db.getProject(proj.id, 'u1')?.title).toBe('Original Local Title');
    expect(db.getProject(proj.id, 'u1')?.revision).toBe(2);
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('conflict');
    expect(db.getSyncState(proj.id)?.baseRevision).toBe(1);
    expect(db.getPendingSyncQueue(10, 'u1').length).toBe(0);
    expect(db.getConflicts(proj.id, 'u1').length).toBe(1);

    db.close();
  });

  it('3. Failure during sync-state persistence rolls back project, queue, and conflict changes', () => {
    const db = new DatabaseManager(dbDir);
    const { proj, conflictId } = setupConflictFixture(db, 'u1');

    vi.spyOn(db, 'setSyncState').mockImplementation(() => {
      throw new Error('Simulated SQLite sync_state failure');
    });

    expect(() =>
      db.resolveConflictKeepLocalAtomic({
        conflictId,
        project: { ...proj, title: 'Updated Local Title', revision: 4 },
        remoteRevision: 3,
        ownerId: 'u1',
      })
    ).toThrow('Simulated SQLite sync_state failure');

    // Project upsert must have been rolled back!
    expect(db.getProject(proj.id, 'u1')?.title).toBe('Original Local Title');
    expect(db.getProject(proj.id, 'u1')?.revision).toBe(2);
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('conflict');
    expect(db.getSyncState(proj.id)?.baseRevision).toBe(1);
    expect(db.getPendingSyncQueue(10, 'u1').length).toBe(0);
    expect(db.getConflicts(proj.id, 'u1').length).toBe(1);

    db.close();
  });

  it('4. Failure during queue persistence rolls back project, sync-state, and conflict changes', () => {
    const db = new DatabaseManager(dbDir);
    const { proj, conflictId } = setupConflictFixture(db, 'u1');

    vi.spyOn(db, 'enqueueSync').mockImplementation(() => {
      throw new Error('Simulated SQLite queue failure');
    });

    expect(() =>
      db.resolveConflictKeepLocalAtomic({
        conflictId,
        project: { ...proj, title: 'Updated Local Title', revision: 4 },
        remoteRevision: 3,
        ownerId: 'u1',
      })
    ).toThrow('Simulated SQLite queue failure');

    expect(db.getProject(proj.id, 'u1')?.title).toBe('Original Local Title');
    expect(db.getProject(proj.id, 'u1')?.revision).toBe(2);
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('conflict');
    expect(db.getSyncState(proj.id)?.baseRevision).toBe(1);
    expect(db.getPendingSyncQueue(10, 'u1').length).toBe(0);
    expect(db.getConflicts(proj.id, 'u1').length).toBe(1);

    db.close();
  });

  it('5. Failure during conflict resolution rolls back project, sync-state, and queue changes', () => {
    const db = new DatabaseManager(dbDir);
    const { proj, conflictId } = setupConflictFixture(db, 'u1');

    // Either resolveConflict returns false (e.g. missing conflict) or throws
    vi.spyOn(db, 'resolveConflict').mockReturnValue(false);

    expect(() =>
      db.resolveConflictKeepLocalAtomic({
        conflictId,
        project: { ...proj, title: 'Updated Local Title', revision: 4 },
        remoteRevision: 3,
        ownerId: 'u1',
      })
    ).toThrow(/Failed to mark conflict/i);

    expect(db.getProject(proj.id, 'u1')?.title).toBe('Original Local Title');
    expect(db.getProject(proj.id, 'u1')?.revision).toBe(2);
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('conflict');
    expect(db.getSyncState(proj.id)?.baseRevision).toBe(1);
    expect(db.getPendingSyncQueue(10, 'u1').length).toBe(0);
    expect(db.getConflicts(proj.id, 'u1').length).toBe(1);

    db.close();
  });

  it('6 & 7. Restart after offline commit preserves pending upload and background retry publishes correct revision', async () => {
    const db1 = new DatabaseManager(dbDir);
    const { proj, conflictId } = setupConflictFixture(db1, 'u1');
    const cloud1 = new AppwriteCloudManager(userDataDir);
    vi.spyOn(cloud1, 'getCurrentUser').mockReturnValue({
      id: 'u1',
      email: 'u1@test.com',
      name: 'U1',
      emailVerification: true,
    });

    const sync1 = new AppwriteSyncManager({
      dbManager: db1,
      cloudManager: cloud1,
      customTablesDB: {
        getRow: vi.fn().mockRejectedValue({ code: 'ECONNREFUSED', message: 'Offline' }),
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
      } as any,
    });

    const res = await sync1.resolveConflict(conflictId, 'keep_local');
    expect(res.success).toBe(true);
    expect(res.queuedForUpload).toBe(true);

    sync1.dispose();
    db1.close();

    // Restart with fresh DatabaseManager and AppwriteSyncManager
    const db2 = new DatabaseManager(dbDir);
    const cloud2 = new AppwriteCloudManager(userDataDir);
    vi.spyOn(cloud2, 'getCurrentUser').mockReturnValue({
      id: 'u1',
      email: 'u1@test.com',
      name: 'U1',
      emailVerification: true,
    });
    vi.spyOn(cloud2, 'ping').mockResolvedValue({ success: true, durationMs: 1 });

    const gatekeeperPayloads: any[] = [];
    const sync2 = new AppwriteSyncManager({
      dbManager: db2,
      cloudManager: cloud2,
      customTablesDB: {
        getRow: vi.fn().mockResolvedValue({ $id: proj.id, ownerId: 'u1', cloudRevision: 3 }),
        listRows: vi.fn().mockResolvedValue({ rows: [] }),
      } as any,
      customGatekeeper: {
        execute: vi.fn().mockImplementation(async (payload: any) => {
          gatekeeperPayloads.push(payload);
          if (payload.action === 'acquire_lease') {
            return { statusCode: 200, body: { success: true, fenceEpoch: 1 } };
          }
          return { statusCode: 200, body: { success: true, cloudRevision: 4 } };
        }),
      },
    });

    const pass = await sync2.processSyncQueue();
    expect(pass.processed).toBe(1);
    const publishPayload = gatekeeperPayloads.find((p) => p.action === 'publish');
    expect(publishPayload?.expectedBaseRevision).toBe(3);
    expect(publishPayload?.targetRevision).toBe(4);
    expect(db2.getSyncState(proj.id)?.syncStatus).toBe('clean');
    expect(db2.getSyncState(proj.id)?.cloudRevision).toBe(4);
    expect(db2.getPendingSyncQueue(10, 'u1').length).toBe(0);

    sync2.dispose();
    db2.close();
  });

  it('8. Existing keep_remote and save_duplicate behaviour remains unchanged', async () => {
    const db = new DatabaseManager(dbDir);
    const { proj, conflictId } = setupConflictFixture(db, 'u1');
    const remoteProj = { ...proj, title: 'Remote Title', revision: 3 };
    const remoteSnap = createProjectSnapshot(remoteProj);
    const remoteChunks = chunkSnapshot(remoteSnap, DEFAULT_CHUNK_SIZE, 'u1');

    const cloud = new AppwriteCloudManager(userDataDir);
    vi.spyOn(cloud, 'getCurrentUser').mockReturnValue({
      id: 'u1',
      email: 'u1@test.com',
      name: 'U1',
      emailVerification: true,
    });

    const sync = new AppwriteSyncManager({
      dbManager: db,
      cloudManager: cloud,
      customTablesDB: {
        getRow: vi.fn().mockResolvedValue({
          $id: proj.id,
          ownerId: 'u1',
          cloudRevision: 3,
          headChecksum: remoteSnap.checksum,
          totalChunks: remoteChunks.length,
        }),
        listRows: vi.fn().mockResolvedValue({
          rows: remoteChunks.map((c, idx) => ({ $id: `ck_${idx}`, ...c })),
        }),
      } as any,
    });

    const dupRes = await sync.resolveConflict(conflictId, 'save_duplicate');
    expect(dupRes.success).toBe(true);
    const projects = db.listProjects('u1');
    expect(projects.length).toBe(2);
    expect(projects.some((p) => p.id === proj.id && p.title === 'Remote Title')).toBe(true);
    expect(projects.some((p) => p.title.includes('(Conflict Copy)'))).toBe(true);

    // Also test keep_remote on a fresh conflict
    const conflict2 = db.recordConflict({
      projectId: proj.id,
      ownerId: 'u1',
      localRevision: 4,
      remoteRevision: 5,
      localSnapshotJson: JSON.stringify(createProjectSnapshot({ ...proj, revision: 4 })),
      remoteSnapshotJson: JSON.stringify(createProjectSnapshot({ ...proj, title: 'Remote Rev 5', revision: 5 })),
    });
    const remoteRes = await sync.resolveConflict(conflict2, 'keep_remote');
    expect(remoteRes.success).toBe(true);
    expect(db.getProject(proj.id, 'u1')?.title).toBe('Remote Rev 5');
    expect(db.getSyncState(proj.id)?.cloudRevision).toBe(5);

    sync.dispose();
    db.close();
  });

  it('9. Account isolation remains intact (cross-account resolveConflictKeepLocalAtomic rolls back)', () => {
    const db = new DatabaseManager(dbDir);
    const { proj, conflictId } = setupConflictFixture(db, 'u1');

    expect(() =>
      db.resolveConflictKeepLocalAtomic({
        conflictId,
        project: { ...proj, title: 'Tampered', revision: 4 },
        remoteRevision: 3,
        ownerId: 'u2',
      })
    ).toThrow(/Ownership mismatch/i);

    expect(db.getProject(proj.id, 'u1')?.title).toBe('Original Local Title');
    expect(db.getSyncState(proj.id)?.syncStatus).toBe('conflict');
    expect(db.getConflicts(proj.id, 'u1').length).toBe(1);
    expect(db.getPendingSyncQueue(10, 'u2').length).toBe(0);

    db.close();
  });

  it('10. No duplicate queue entries are introduced when a pending upload already exists', () => {
    const db = new DatabaseManager(dbDir);
    const { proj, conflictId } = setupConflictFixture(db, 'u1');

    // Pre-existing pending upload queue item for the same project and owner
    db.enqueueSync(proj.id, 'upload', 1, 'u1');
    expect(db.getPendingSyncQueue(10, 'u1').length).toBe(1);

    db.resolveConflictKeepLocalAtomic({
      conflictId,
      project: { ...proj, title: 'Updated Local Title', revision: 4 },
      remoteRevision: 3,
      ownerId: 'u1',
    });

    const queue = db.getPendingSyncQueue(10, 'u1');
    expect(queue.length).toBe(1);
    expect(queue[0].editVersion).toBe(2);

    db.close();
  });
});
