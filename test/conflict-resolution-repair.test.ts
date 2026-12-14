import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { AppwriteSyncManager } from '../src/main/cloud/AppwriteSyncManager';
import {
  createProjectSnapshot,
} from '../src/main/cloud/ProjectSnapshotManager';
import {
  ICloudSyncProvider,
  RemoteChunkRecord,
} from '../src/main/cloud/ICloudSyncProvider';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { ScriptProject } from '../src/types/screenplay';

class InMemoryCloudSyncProvider implements ICloudSyncProvider {
  public readonly providerId = 'cloudflare' as const;
  public projects = new Map<string, any>();
  public chunks = new Map<string, RemoteChunkRecord[]>();
  public failNextGet: Error | null = null;
  public failNextPublish: { statusCode: number; code: string; error: string } | null = null;
  public failNextLease: { statusCode: number; code: string; error: string } | null = null;
  public fenceEpoch = 1;

  seedProject(userId: string, project: ScriptProject, cloudRevision: number) {
    const snap = createProjectSnapshot(project);
    const payload = JSON.stringify(snap);
    this.projects.set(project.id, {
      $id: project.id,
      ownerId: userId,
      title: project.title,
      description: '',
      cloudRevision,
      headChecksum: snap.checksum,
      totalChunks: 1,
      contentUpdatedAt: new Date().toISOString(),
      isArchived: false,
    });
    this.chunks.set(`${project.id}:r${cloudRevision}`, [
      {
        projectId: project.id,
        cloudRevision,
        chunkIndex: 0,
        totalChunks: 1,
        chunkData: payload,
        checksum: snap.checksum,
        ownerId: userId,
      },
    ]);
  }

  async getProject(params: { projectId: string }): Promise<any> {
    if (this.failNextGet) {
      const err = this.failNextGet;
      this.failNextGet = null;
      throw err;
    }
    const proj = this.projects.get(params.projectId);
    if (!proj) return { found: false };
    return { found: true, kind: 'project', project: proj };
  }

  async registerDevice(params: { deviceId: string }) {
    return { ok: true, deviceId: params.deviceId };
  }

  async getSyncState() {
    return [];
  }

  async listProjects() {
    return { projects: Array.from(this.projects.values()), tombstones: [], nextCursor: null };
  }

  async acquireLease(params: { projectId: string; expectedBaseRevision: number }) {
    if (this.failNextLease) {
      const f = this.failNextLease;
      this.failNextLease = null;
      return { ok: false, ...f };
    }
    const existing = this.projects.get(params.projectId);
    if (existing && existing.cloudRevision > params.expectedBaseRevision) {
      return {
        ok: false,
        statusCode: 409,
        code: 'revision_conflict',
        error: `Cloud head is r${existing.cloudRevision}, expected base r${params.expectedBaseRevision}`,
        currentHeadRevision: existing.cloudRevision,
      };
    }
    this.fenceEpoch += 1;
    return {
      ok: true,
      statusCode: 200,
      leaseToken: `lease_${this.fenceEpoch}`,
      fenceEpoch: this.fenceEpoch,
      targetRevision: params.expectedBaseRevision + 1,
    };
  }

  async uploadChunks(params: {
    projectId: string;
    targetRevision: number;
    chunks: Array<{ chunkIndex: number; totalChunks: number; chunkData: string; checksum: string }>;
    ownerId: string;
  }) {
    this.chunks.set(
      `${params.projectId}:r${params.targetRevision}`,
      params.chunks.map((c) => ({
        projectId: params.projectId,
        cloudRevision: params.targetRevision,
        chunkIndex: c.chunkIndex,
        totalChunks: c.totalChunks,
        chunkData: c.chunkData,
        checksum: c.checksum,
        ownerId: params.ownerId,
      }))
    );
    return { ok: true, statusCode: 200, uploadedCount: params.chunks.length };
  }

  async publishRevision(params: {
    projectId: string;
    targetRevision: number;
    headChecksum: string;
    totalChunks: number;
    title: string;
    ownerId?: string;
  }) {
    if (this.failNextPublish) {
      const f = this.failNextPublish;
      this.failNextPublish = null;
      return { ok: false, ...f };
    }
    const prev = this.projects.get(params.projectId);
    this.projects.set(params.projectId, {
      $id: params.projectId,
      ownerId: prev?.ownerId || params.ownerId || 'user_1',
      title: params.title,
      description: '',
      cloudRevision: params.targetRevision,
      headChecksum: params.headChecksum,
      totalChunks: params.totalChunks,
      contentUpdatedAt: new Date().toISOString(),
      isArchived: false,
    });
    return {
      ok: true,
      statusCode: 200,
      cloudRevision: params.targetRevision,
      headChecksum: params.headChecksum,
      totalChunks: params.totalChunks,
      fenceEpoch: this.fenceEpoch,
    };
  }

  async downloadRevisionChunks(params: { projectId: string; cloudRevision: number }) {
    const key = `${params.projectId}:r${params.cloudRevision}`;
    const list = this.chunks.get(key) ?? [];
    const rec = this.projects.get(params.projectId);
    return {
      chunks: list,
      headChecksum: rec?.headChecksum,
      totalChunks: rec?.totalChunks,
    };
  }

  async deleteProject() {
    return { ok: true, statusCode: 200 };
  }
}

describe('Critical Conflict Resolution Repair (r20 vs r6 & Edge Cases)', () => {
  let tempDir: string;
  let db: DatabaseManager;
  let provider: InMemoryCloudSyncProvider;
  let activeUser: { id: string; email: string; name: string; emailVerification: boolean } | null;
  let authEpoch: number;
  let authState: 'authenticated' | 'offline_unverified' | 'signed_out';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-conflict-repair-'));
    db = new DatabaseManager(tempDir);
    db.setCloudSyncEnabled(true);
    provider = new InMemoryCloudSyncProvider();
    activeUser = { id: 'user_1', email: 'writer@akhar.test', name: 'Writer', emailVerification: true };
    authEpoch = 1;
    authState = 'authenticated';
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function createSyncManager() {
    const fakeAuth: any = {
      providerId: 'cloudflare',
      ping: async () => ({ success: true, durationMs: 1 }),
      getCurrentUser: () => (authState === 'authenticated' ? activeUser : null),
      getLocalActorId: () => (authState === 'signed_out' ? null : activeUser?.id ?? null),
      getAuthEpoch: () => authEpoch,
      getSyncAuthContext: () =>
        authState === 'authenticated' && activeUser
          ? { authEpoch, userId: activeUser.id, emailVerification: true, authState: 'authenticated' }
          : null,
      onBeforeAuthTransition: () => () => {},
    };
    return new AppwriteSyncManager({
      dbManager: db,
      cloudManager: fakeAuth,
      authProvider: fakeAuth,
      syncProvider: provider,
    });
  }

  function seedReportedR20vsR6Conflict(options?: { omitRemoteProjectInConflict?: boolean; withAssetsAndMultiDraft?: boolean }) {
    const projectId = 'proj_conflict_master';
    const localProj = createDefaultProject('pa-Guru');
    localProj.id = projectId;
    localProj.title = 'Template Script';
    localProj.revision = 20;
    localProj.lastSavedRevision = 20;
    localProj.drafts[0].id = 'Master';
    localProj.drafts[0].name = 'Master';
    localProj.drafts[0].blocks.push({ id: 'b_loc', type: 'dialogue', text: 'ਲੋਕਲ ਡਰਾਫਟ r20' });
    localProj.activeDraftId = 'Master';

    if (options?.withAssetsAndMultiDraft) {
      localProj.drafts.push({
        id: 'Draft2',
        name: 'Draft 2',
        isMain: false,
        sourceDraftId: 'Master',
        createdAt: new Date().toISOString(),
        modifiedAt: new Date().toISOString(),
        blocks: [{ id: 'b_d2', type: 'action', text: 'Second draft content' }],
      });
      localProj.activeDraftId = 'Draft2';
    }

    db.saveProject(localProj, 'user_1');

    const remoteProj = createDefaultProject('pa-Guru');
    remoteProj.id = projectId;
    remoteProj.title = 'Screenplay';
    remoteProj.revision = 6;
    remoteProj.lastSavedRevision = 6;
    remoteProj.drafts[0].id = 'Master';
    remoteProj.drafts[0].name = 'Master';
    remoteProj.drafts[0].blocks.push({ id: 'b_rem', type: 'action', text: 'ਕਲਾਉਡ ਵਰਜ਼ਨ r6' });
    remoteProj.activeDraftId = 'Master';

    provider.seedProject('user_1', remoteProj, 6);

    db.setSyncState({
      projectId,
      ownerId: 'user_1',
      cloudRevision: 5,
      baseRevision: 5,
      lastSyncedAt: new Date().toISOString(),
      syncStatus: 'conflict',
      remoteRevision: 6,
      localEditVersion: 20,
    });

    const localSnap = createProjectSnapshot(localProj);
    const remoteSnap = createProjectSnapshot(remoteProj);
    const conflictId = db.recordConflict({
      id: 'cf_r20_vs_r6',
      projectId,
      ownerId: 'user_1',
      localRevision: 20,
      remoteRevision: 6,
      localSnapshotJson: JSON.stringify(localSnap),
      remoteSnapshotJson: options?.omitRemoteProjectInConflict
        ? JSON.stringify({ remoteRevision: 6, error: 'Could not fetch remote content' })
        : JSON.stringify(remoteSnap),
    });

    return { conflictId, projectId, localProj, remoteProj };
  }

  it('1. Resolves reported r20 vs r6 conflict via save_duplicate: preserves both versions, remaps drafts, preserves assets, and is idempotent on retry', async () => {
    const sync = createSyncManager();
    const { conflictId, projectId } = seedReportedR20vsR6Conflict({ withAssetsAndMultiDraft: true });

    // Seed a project_asset on original project
    (db as any).db
      .prepare(
        'INSERT INTO project_assets (id, project_id, asset_type, mime_type, filename, data, byte_size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('asset_1', projectId, 'cover', 'image/png', 'poster.png', Buffer.from('PNGDATA'), 7, new Date().toISOString());

    const res1 = await sync.resolveConflict(conflictId, 'save_duplicate');
    expect(res1.success).toBe(true);

    // Original project updated to Cloud r6 ('Screenplay', activeDraftId: 'Master')
    const updatedOriginal = db.getProject(projectId, 'user_1')!;
    expect(updatedOriginal.title).toBe('Screenplay');
    expect(updatedOriginal.activeDraftId).toBe('Master');
    expect(updatedOriginal.drafts[0].blocks.some((b) => b.text === 'ਕਲਾਉਡ ਵਰਜ਼ਨ r6')).toBe(true);
    expect(db.getSyncState(projectId)?.syncStatus).toBe('clean');
    expect(db.getSyncState(projectId)?.cloudRevision).toBe(6);

    // Duplicate project created with local r20 content ('Template Script (Conflict Copy)'), multi-draft & sourceDraftId remapped, and asset copied
    const allProjects = db.listProjects('user_1');
    expect(allProjects).toHaveLength(2);
    const dupSummary = allProjects.find((p) => p.id !== projectId)!;
    const dupProj = db.getProject(dupSummary.id, 'user_1')!;
    expect(dupProj.title).toBe('Template Script (Conflict Copy)');
    expect(dupProj.drafts).toHaveLength(2);
    const dupDraft2 = dupProj.drafts.find((d) => d.name === 'Draft 2')!;
    const dupMaster = dupProj.drafts.find((d) => d.name === 'Master')!;
    expect(dupDraft2.sourceDraftId).toBe(dupMaster.id);
    expect(dupProj.activeDraftId).toBe(dupDraft2.id);

    const dupAssets = (db as any).db
      .prepare('SELECT * FROM project_assets WHERE project_id = ?')
      .all(dupProj.id) as any[];
    expect(dupAssets).toHaveLength(1);
    expect(dupAssets[0].filename).toBe('poster.png');

    // Retry same resolveConflict call -> idempotent, does NOT create a 3rd project
    const resRetry = await sync.resolveConflict(conflictId, 'save_duplicate');
    expect(resRetry.success).toBe(true);
    expect(db.listProjects('user_1')).toHaveLength(2);

    sync.dispose();
  });

  it('2. Resolves reported r20 vs r6 conflict via keep_local: advances cloud revision to r7 using baseRevision=6', async () => {
    const sync = createSyncManager();
    const { conflictId, projectId } = seedReportedR20vsR6Conflict();

    const res = await sync.resolveConflict(conflictId, 'keep_local');
    expect(res.success).toBe(true);

    const remoteHead = await provider.getProject({ projectId });
    expect(remoteHead?.project?.cloudRevision).toBe(7);
    expect(remoteHead?.project?.title).toBe('Template Script');
    expect(db.getSyncState(projectId)?.cloudRevision).toBe(7);
    expect(db.getSyncState(projectId)?.syncStatus).toBe('clean');
    expect(db.getConflicts(projectId, 'user_1')).toHaveLength(0);

    sync.dispose();
  });

  it('3. Resolves reported r20 vs r6 conflict via keep_remote: replaces local with r6 Screenplay and preserves conflict history', async () => {
    const sync = createSyncManager();
    const { conflictId, projectId } = seedReportedR20vsR6Conflict();

    const res = await sync.resolveConflict(conflictId, 'keep_remote');
    expect(res.success).toBe(true);

    const localAfter = db.getProject(projectId, 'user_1')!;
    expect(localAfter.title).toBe('Screenplay');
    expect(localAfter.activeDraftId).toBe('Master');
    expect(localAfter.drafts[0].blocks.some((b) => b.text === 'ਕਲਾਉਡ ਵਰਜ਼ਨ r6')).toBe(true);
    expect(db.getConflicts(projectId, 'user_1')).toHaveLength(0);

    // Local snapshot remains preserved in resolved cloud_conflicts row for audit/recovery
    const conflictRow = db.getConflict(conflictId)!;
    expect(conflictRow.resolution).toBe('keep_remote');
    expect(conflictRow.localSnapshotJson).toContain('Template Script');

    sync.dispose();
  });

  it('4. Succeeds when remote cloud head advanced (r6 -> r7) while remoteSnapshot was omitted in conflict record', async () => {
    const sync = createSyncManager();
    const { conflictId, projectId } = seedReportedR20vsR6Conflict({ omitRemoteProjectInConflict: true });

    // Another device published r7 in the meantime
    const r7Proj = createDefaultProject('pa-Guru');
    r7Proj.id = projectId;
    r7Proj.title = 'Screenplay r7';
    r7Proj.revision = 7;
    r7Proj.drafts[0].id = 'Master';
    r7Proj.drafts[0].name = 'Master';
    r7Proj.activeDraftId = 'Master';
    provider.seedProject('user_1', r7Proj, 7);

    const res = await sync.resolveConflict(conflictId, 'save_duplicate');
    expect(res.success).toBe(true);
    expect(db.getProject(projectId, 'user_1')?.title).toBe('Screenplay r7');
    expect(db.getSyncState(projectId)?.cloudRevision).toBe(7);

    sync.dispose();
  });

  it('5. Supports offline resolution with cached remoteSnapshot when offline_unverified, but rejects signed_out or cross-account', async () => {
    const sync = createSyncManager();
    const { conflictId, projectId } = seedReportedR20vsR6Conflict();

    // Offline (same account) -> succeeds using cached remoteSnapshot
    authState = 'offline_unverified';
    const offlineRes = await sync.resolveConflict(conflictId, 'save_duplicate');
    expect(offlineRes.success).toBe(true);
    expect(db.getProject(projectId, 'user_1')?.title).toBe('Screenplay');

    // New conflict: signed out -> rejected
    const { conflictId: cf2 } = seedReportedR20vsR6Conflict();
    authState = 'signed_out';
    const signedOutRes = await sync.resolveConflict(cf2, 'keep_remote');
    expect(signedOutRes.success).toBe(false);
    expect(signedOutRes.code).toBe('owner_mismatch');

    // Account switched -> rejected
    activeUser = { id: 'user_2', email: 'other@akhar.test', name: 'Other', emailVerification: true };
    authState = 'authenticated';
    const crossAcctRes = await sync.resolveConflict(cf2, 'save_duplicate');
    expect(crossAcctRes.success).toBe(false);
    expect(crossAcctRes.code).toBe('owner_mismatch');

    sync.dispose();
  });

  it('6. Returns specific actionable errors on network interruption, missing chunks, and rolls back cleanly on DB failure', async () => {
    const sync = createSyncManager();
    const { conflictId, projectId } = seedReportedR20vsR6Conflict({ omitRemoteProjectInConflict: true });

    // Network interruption during fetch
    provider.failNextGet = new Error('ECONNRESET network failed');
    const netRes = await sync.resolveConflict(conflictId, 'keep_remote');
    expect(netRes.success).toBe(false);
    expect(netRes.error).toMatch(/Network connection interrupted/i);
    expect(db.getProject(projectId, 'user_1')?.title).toBe('Template Script');
    expect(db.getConflict(conflictId)?.resolvedAt).toBeNull();

    // Missing cloud chunks
    provider.chunks.delete(`${projectId}:r6`);
    const chunkRes = await sync.resolveConflict(conflictId, 'keep_remote');
    expect(chunkRes.success).toBe(false);
    expect(chunkRes.error).toMatch(/verification failed|chunk/i);
    expect(db.getProject(projectId, 'user_1')?.title).toBe('Template Script');

    // Simulate app restart with unresolved conflict -> conflict still present & resolvable once chunks restored
    sync.dispose();
    const r6Proj = createDefaultProject('pa-Guru');
    r6Proj.id = projectId;
    r6Proj.title = 'Screenplay';
    r6Proj.revision = 6;
    r6Proj.drafts[0].id = 'Master';
    r6Proj.drafts[0].name = 'Master';
    r6Proj.activeDraftId = 'Master';
    provider.seedProject('user_1', r6Proj, 6);

    const syncAfterRestart = createSyncManager();
    expect(db.getConflicts(projectId, 'user_1')).toHaveLength(1);
    const afterRestartRes = await syncAfterRestart.resolveConflict(conflictId, 'save_duplicate');
    expect(afterRestartRes).toEqual({ success: true });
    expect(db.listProjects('user_1')).toHaveLength(2);
    syncAfterRestart.dispose();
  });

  it('7. Resolves real-world recovery_ conflict (bare ScriptProject in local_snapshot_json + note-only remote_snapshot_json + synced tombstone) across all 3 strategies', async () => {
    const sync = createSyncManager();

    const makeRecoveryConflict = (suffix: string) => {
      const pid = `379355b7-61a7-4fce-9020-${suffix}`;
      const bareProj = createDefaultProject('hi-Deva');
      bareProj.id = pid;
      bareProj.title = 'Template Script';
      bareProj.revision = 20;
      bareProj.lastSavedRevision = 20;
      bareProj.drafts[0].id = `draft_${suffix}`;
      bareProj.drafts[0].name = 'Master Draft';
      bareProj.drafts[0].blocks.push({ id: 'b1', type: 'action', text: 'Recovered bare ScriptProject text' });
      bareProj.activeDraftId = bareProj.drafts[0].id;

      // Project is deleted from `projects` and tombstoned at baseRevision 6 (exact live DB state)
      db.recordTombstone(pid, 'dev_1', 6, 'user_1');
      db.markTombstoneSynced(pid);

      const cfId = `recovery_${pid}_1796893783595`;
      db.recordConflict({
        id: cfId,
        projectId: pid,
        ownerId: 'user_1',
        localRevision: 20,
        remoteRevision: 6,
        localSnapshotJson: JSON.stringify(bareProj), // bare ScriptProject, NOT { project: ... }
        remoteSnapshotJson: JSON.stringify({ note: 'Pre-deletion local edit recovery snapshot' }),
      });

      return { cfId, pid, bareProj };
    };

    // Strategy A: save_duplicate (offline & online)
    const { cfId: cfDup, pid: pidDup } = makeRecoveryConflict('000000000001');
    authState = 'offline_unverified';
    const dupRes = await sync.resolveConflict(cfDup, 'save_duplicate');
    expect(dupRes).toEqual({ success: true });
    const projectsAfterDup = db.listProjects('user_1');
    expect(projectsAfterDup).toHaveLength(1);
    expect(projectsAfterDup[0].title).toBe('Template Script (Conflict Copy)');
    const recoveredDup = db.getProject(projectsAfterDup[0].id, 'user_1')!;
    expect(recoveredDup.drafts[0].blocks.some((b) => b.text === 'Recovered bare ScriptProject text')).toBe(true);
    expect(db.isTombstoned(pidDup)).toBe(true); // original tombstone preserved

    // Strategy B: keep_local (online) -> restores project, clears tombstone, publishes r7
    authState = 'authenticated';
    const { cfId: cfKeepLocal, pid: pidKeepLocal } = makeRecoveryConflict('000000000002');
    const keepLocalRes = await sync.resolveConflict(cfKeepLocal, 'keep_local');
    expect(keepLocalRes.success).toBe(true);
    const restoredLocal = db.getProject(pidKeepLocal, 'user_1');
    expect(restoredLocal).not.toBeNull();
    expect(restoredLocal?.title).toBe('Template Script');
    expect(db.isTombstoned(pidKeepLocal)).toBe(false);

    // Strategy C: keep_remote (offline/tombstoned) -> accepts cloud deletion, resolves conflict cleanly
    authState = 'offline_unverified';
    const { cfId: cfKeepRemote, pid: pidKeepRemote } = makeRecoveryConflict('000000000003');
    const keepRemoteRes = await sync.resolveConflict(cfKeepRemote, 'keep_remote');
    expect(keepRemoteRes).toEqual({ success: true });
    expect(db.getProject(pidKeepRemote, 'user_1')).toBeNull();
    expect(db.getConflicts(pidKeepRemote, 'user_1')).toHaveLength(0);

    sync.dispose();
  });

  it('8. Recovers local snapshot from authoritative SQLite projects table when conflict local_snapshot_json is corrupted, and fails safely when genuinely unrecoverable', async () => {
    const sync = createSyncManager();
    const { conflictId } = seedReportedR20vsR6Conflict();

    // Corrupt local_snapshot_json in cloud_conflicts while `projects` table still has the real project
    (db as any).db
      .prepare('UPDATE cloud_conflicts SET local_snapshot_json = ? WHERE id = ?')
      .run('{CORRUPTED_JSON', conflictId);

    const res = await sync.resolveConflict(conflictId, 'save_duplicate');
    expect(res.success).toBe(true);
    expect(db.listProjects('user_1')).toHaveLength(2);

    // Now test genuinely unrecoverable: both local_snapshot_json corrupted AND project missing from SQLite
    const { conflictId: cfUnrec, projectId: pidUnrec } = seedReportedR20vsR6Conflict();
    (db as any).db.prepare('DELETE FROM projects WHERE id = ?').run(pidUnrec);
    (db as any).db
      .prepare('UPDATE cloud_conflicts SET local_snapshot_json = ? WHERE id = ?')
      .run('{"broken":true}', cfUnrec);

    const unrecRes = await sync.resolveConflict(cfUnrec, 'save_duplicate');
    expect(unrecRes.success).toBe(false);
    expect(unrecRes.error).toMatch(/could not be recovered/i);
    expect(db.getConflicts(pidUnrec, 'user_1')).toHaveLength(1); // Conflict remains unresolved

    sync.dispose();
  });

  it('9. keep_local returns actionable error when remote project is [DELETED] instead of silently closing modal in a loop, and resolved recovery_ conflict stays excluded after DB reopen', async () => {
    const sync = createSyncManager();
    const pid = '379355b7-61a7-4fce-9020-deletedremote';
    const bareProj = createDefaultProject('hi-Deva');
    bareProj.id = pid;
    bareProj.title = 'Template Script';
    bareProj.revision = 20;
    bareProj.drafts[0].id = 'd_master';
    bareProj.drafts[0].name = 'Master Draft';
    bareProj.activeDraftId = 'd_master';

    // Remote has project archived/deleted at r7
    provider.projects.set(pid, {
      $id: pid,
      ownerId: 'user_1',
      title: 'Deleted Project',
      description: '[DELETED]',
      cloudRevision: 7,
      headChecksum: 'chk',
      totalChunks: 1,
      contentUpdatedAt: new Date().toISOString(),
      isArchived: true,
    });

    db.recordTombstone(pid, 'dev_1', 7, 'user_1');
    db.markTombstoneSynced(pid);
    const cfId = `recovery_${pid}_1797254621873`;
    db.recordConflict({
      id: cfId,
      projectId: pid,
      ownerId: 'user_1',
      localRevision: 20,
      remoteRevision: 7,
      localSnapshotJson: JSON.stringify(bareProj),
      remoteSnapshotJson: JSON.stringify({ note: 'Pre-deletion local edit recovery snapshot' }),
    });

    // Attempting keep_local against a [DELETED] remote project must return { success: false } with clear guidance
    const klRes = await sync.resolveConflict(cfId, 'keep_local');
    expect(klRes.success).toBe(false);
    expect(klRes.error).toMatch(/deleted in the cloud/i);

    // Resolving the newly recorded conflict via save_duplicate clears active conflicts and persists across restart
    const active = db.getConflicts(pid, 'user_1');
    expect(active.length).toBeGreaterThanOrEqual(1);
    const dupRes = await sync.resolveConflict(active[0].id, 'save_duplicate');
    expect(dupRes).toEqual({ success: true });
    expect(db.getConflicts(pid, 'user_1')).toHaveLength(0);

    // Audit row remains in cloud_conflicts with resolved_at set
    const auditRow = db.getConflict(active[0].id)!;
    expect(auditRow.resolvedAt).not.toBeNull();
    expect(auditRow.resolution).toBe('save_duplicate');

    // Reopen SQLite DB (simulating app restart) -> resolved conflict does not resurrect
    sync.dispose();
    db.close();
    db = new DatabaseManager(tempDir);
    expect(db.getConflicts(pid, 'user_1')).toHaveLength(0);
    expect(db.listProjects('user_1').some((p) => p.title === 'Template Script (Conflict Copy)')).toBe(true);
  });

  it('10. 20-cycle background sync stability test: save_duplicate on remote-[DELETED] project never resurrects conflict across 20 sync cycles and app restart', async () => {
    const sync = createSyncManager();
    const pid = '4a7cf468-313a-4c9d-9281-93e2de60037c';

    // 1. Create local project & upload r1
    const proj = createDefaultProject('pa-Guru');
    proj.id = pid;
    proj.title = 'Template Script';
    proj.revision = 9;
    proj.drafts[0].id = 'd_master';
    proj.drafts[0].name = 'Master Draft';
    proj.drafts[0].blocks.push({ id: 'b1', type: 'action', text: 'Stability test content' });
    proj.activeDraftId = 'd_master';
    db.saveProject(proj, 'user_1');
    await sync.processSyncQueue(); await sync.syncRemoteUpdates();
    expect(db.getSyncState(pid)?.cloudRevision).toBe(1);

    // 2. Cloud project is deleted at r2 (simulating another device deleting it)
    provider.projects.set(pid, {
      $id: pid,
      ownerId: 'user_1',
      title: 'Template Script',
      description: '[DELETED]',
      cloudRevision: 2,
      headChecksum: null,
      totalChunks: 0,
      contentUpdatedAt: new Date().toISOString(),
      isArchived: true,
    });

    // 3. Local edit r10 triggers sync conflict against [DELETED] r2
    proj.revision = 10;
    proj.drafts[0].blocks.push({ id: 'b2', type: 'dialogue', text: 'Unsynced local edit r10' });
    db.saveProject(proj, 'user_1');
    await sync.processSyncQueue(); await sync.syncRemoteUpdates();

    const activeBefore = db.getConflicts(pid, 'user_1');
    expect(activeBefore).toHaveLength(1);
    const cfId = activeBefore[0].id;

    // 4. Resolve via Save Separate Duplicate Copy
    const dupRes = await sync.resolveConflict(cfId, 'save_duplicate');
    expect(dupRes).toEqual({ success: true });

    // Immediately verify DB state:
    // - Original project removed from `projects` and queue cleared
    // - Synced tombstone exists for original project
    // - Duplicate project exists once with its own ID & pending upload
    expect(db.getProject(pid, 'user_1')).toBeNull();
    expect(db.isTombstoned(pid)).toBe(true);
    expect(db.getConflicts(undefined, 'user_1')).toHaveLength(0);
    const projsAfterDup = db.listProjects('user_1');
    expect(projsAfterDup).toHaveLength(1);
    const dupId = projsAfterDup[0].id;
    expect(dupId).not.toBe(pid);
    expect(projsAfterDup[0].title).toBe('Template Script (Conflict Copy)');

    // 5. Run 20 consecutive background sync scheduler cycles
    for (let cycle = 1; cycle <= 20; cycle++) {
      await sync.processSyncQueue(); await sync.syncRemoteUpdates();
      expect(db.getConflicts(undefined, 'user_1')).toHaveLength(0);
      expect(db.listProjects('user_1')).toHaveLength(1);
      expect(db.listProjects('user_1')[0].id).toBe(dupId);
      expect(db.isTombstoned(pid)).toBe(true);
    }

    // Duplicate uploaded cleanly to cloud under its own ID
    expect(db.getSyncState(dupId)?.syncStatus).toBe('clean');
    expect(db.getSyncState(dupId)?.cloudRevision).toBe(1);
    expect((await provider.getProject({ projectId: dupId }))?.found).toBe(true);

    // 6. Simulate application restart and run sync again
    sync.dispose();
    db.close();
    db = new DatabaseManager(tempDir);
    const syncRestarted = createSyncManager();
    await syncRestarted.processSyncQueue(); await syncRestarted.syncRemoteUpdates();
    expect(db.getConflicts(undefined, 'user_1')).toHaveLength(0);
    expect(db.listProjects('user_1')).toHaveLength(1);
    expect(db.listProjects('user_1')[0].id).toBe(dupId);
    syncRestarted.dispose();
  });
});
