import { planMigration } from './mapper';
import {
  AppwriteSnapshot,
  MigrationCheckpoint,
  MigrationPlan,
  MigrationRunOptions,
  MigrationRunResult,
  MigrationTargetDb,
  ReconciliationSummary,
} from './types';

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function assertTargetAuthorized(target: MigrationTargetDb, options: MigrationRunOptions): void {
  if (!target.identity || !target.identity.targetName.trim()) {
    throw new Error('Target identity is missing or empty; failing closed.');
  }

  const isProd = target.isProduction || target.identity.environment === 'production';
  if (!isProd) {
    return;
  }

  if (!options.confirmExecute || !options.allowProductionTarget) {
    throw new Error(
      'Production target refused: confirmExecute=true and allowProductionTarget=true are required.'
    );
  }
  if (!target.identity.databaseId || !target.identity.accountId) {
    throw new Error(
      'Production target refused: verified databaseId and accountId are required on target identity.'
    );
  }
  if (
    options.expectedProdDatabaseId !== target.identity.databaseId ||
    options.expectedProdAccountId !== target.identity.accountId
  ) {
    throw new Error(
      'Production target refused: expectedProdDatabaseId or expectedProdAccountId does not match target identity.'
    );
  }
}

async function reconcileTarget(
  target: MigrationTargetDb,
  plan: MigrationPlan
): Promise<ReconciliationSummary> {
  const [
    usersRows,
    projectsRows,
    tombstonesRows,
    revisionsRows,
    devicesRows,
    syncStatesRows,
    chunksRows,
    fkRows,
    targetProjects,
  ] = await Promise.all([
    target.queryAll<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM users'),
    target.queryAll<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM projects'),
    target.queryAll<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM tombstones'),
    target.queryAll<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM project_revisions'),
    target.queryAll<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM sync_devices'),
    target.queryAll<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM sync_state'),
    target.queryAll<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM project_chunks'),
    target.queryAll<Record<string, unknown>>('PRAGMA foreign_key_check'),
    target.queryAll<{ id: string; owner_id: string; cloud_revision: number; head_checksum: string | null }>(
      'SELECT id, owner_id, cloud_revision, head_checksum FROM projects'
    ),
  ]);

  const summary: ReconciliationSummary = {
    usersCount: Number(usersRows[0]?.cnt ?? 0),
    projectsCount: Number(projectsRows[0]?.cnt ?? 0),
    tombstonesCount: Number(tombstonesRows[0]?.cnt ?? 0),
    revisionsCount: Number(revisionsRows[0]?.cnt ?? 0),
    devicesCount: Number(devicesRows[0]?.cnt ?? 0),
    syncStatesCount: Number(syncStatesRows[0]?.cnt ?? 0),
    chunksCount: Number(chunksRows[0]?.cnt ?? 0),
    foreignKeyErrors: fkRows.length,
    mismatches: [],
  };

  if (summary.usersCount !== plan.users.length) {
    summary.mismatches.push(`users count ${summary.usersCount} !== expected ${plan.users.length}`);
  }
  if (summary.projectsCount !== plan.projects.length) {
    summary.mismatches.push(`projects count ${summary.projectsCount} !== expected ${plan.projects.length}`);
  }
  if (summary.tombstonesCount !== plan.tombstones.length) {
    summary.mismatches.push(`tombstones count ${summary.tombstonesCount} !== expected ${plan.tombstones.length}`);
  }
  if (summary.revisionsCount !== plan.revisions.length) {
    summary.mismatches.push(`project_revisions count ${summary.revisionsCount} !== expected ${plan.revisions.length}`);
  }
  if (summary.devicesCount !== plan.devices.length) {
    summary.mismatches.push(`sync_devices count ${summary.devicesCount} !== expected ${plan.devices.length}`);
  }
  if (summary.syncStatesCount !== plan.syncStates.length) {
    summary.mismatches.push(`sync_state count ${summary.syncStatesCount} !== expected ${plan.syncStates.length}`);
  }
  if (summary.chunksCount !== plan.chunks.length) {
    summary.mismatches.push(`project_chunks count ${summary.chunksCount} !== expected ${plan.chunks.length}`);
  }
  if (summary.foreignKeyErrors > 0) {
    summary.mismatches.push(`PRAGMA foreign_key_check reported ${summary.foreignKeyErrors} errors`);
  }

  const targetProjMap = new Map(targetProjects.map((p) => [p.id, p]));
  for (const expectedProj of plan.projects) {
    const actual = targetProjMap.get(expectedProj.id);
    if (
      !actual ||
      actual.owner_id !== expectedProj.ownerId ||
      Number(actual.cloud_revision) !== expectedProj.cloudRevision ||
      (actual.head_checksum ?? null) !== expectedProj.headChecksum
    ) {
      summary.mismatches.push(`project ${expectedProj.id} state mismatch in target DB`);
    }
  }

  return summary;
}

export async function runMigration(
  snapshot: AppwriteSnapshot,
  target: MigrationTargetDb,
  options: MigrationRunOptions
): Promise<MigrationRunResult> {
  const dryRun = options.dryRun !== false;
  const batchSize = Math.max(1, options.batchSize ?? 25);
  const plan = planMigration(snapshot, {
    policy: options.policy,
    allowlistUserIds: options.allowlistUserIds,
    syntheticDomains: options.syntheticDomains,
  });

  const blockers = plan.issues.filter((i) => i.severity === 'blocker');
  if (blockers.length > 0) {
    return {
      dryRun,
      aborted: true,
      interrupted: false,
      resumedFromCheckpoint: false,
      plan,
      checkpoint: null,
      reconciliation: null,
    };
  }

  if (dryRun) {
    return {
      dryRun: true,
      aborted: false,
      interrupted: false,
      resumedFromCheckpoint: false,
      plan,
      checkpoint: null,
      reconciliation: null,
    };
  }

  if (!options.confirmExecute) {
    throw new Error('Execution refused: confirmExecute=true is required when dryRun=false.');
  }

  assertTargetAuthorized(target, options);

  const chunkBatches = chunkArray(plan.chunks, batchSize);
  let checkpoint: MigrationCheckpoint | null = options.checkpointStore
    ? await options.checkpointStore.load()
    : null;
  let resumedFromCheckpoint = false;

  if (checkpoint) {
    if (checkpoint.snapshotHash !== plan.snapshotHash || checkpoint.policy !== plan.policy) {
      throw new Error('Checkpoint mismatch: snapshotHash or policy differs from existing checkpoint.');
    }
    resumedFromCheckpoint = true;
  } else {
    checkpoint = {
      snapshotHash: plan.snapshotHash,
      policy: plan.policy,
      completedStages: {
        users: false,
        projects: false,
        tombstones: false,
        revisions: false,
        devices: false,
        syncStates: false,
      },
      committedChunkBatches: 0,
      totalChunkBatches: chunkBatches.length,
      updatedAt: new Date().toISOString(),
    };
  }

  const saveCheckpoint = async () => {
    if (!checkpoint) return;
    checkpoint.updatedAt = new Date().toISOString();
    if (options.checkpointStore) {
      await options.checkpointStore.save(checkpoint);
    }
  };

  if (!checkpoint.completedStages.users) {
    const existingUsers = await target.queryAll<{
      id: string;
      email: string;
      email_verification: number;
      status: string;
    }>('SELECT id, email, email_verification, status FROM users');
    const existingById = new Map(existingUsers.map((u) => [u.id, u]));
    const existingByEmail = new Map(existingUsers.map((u) => [u.email.toLowerCase(), u]));
    const toInsert = [];

    for (const u of plan.users) {
      const byEmail = existingByEmail.get(u.email);
      if (byEmail && byEmail.id !== u.id) {
        throw new Error(`Target conflict: email ${u.email} already exists under different user ID ${byEmail.id}.`);
      }
      const prev = existingById.get(u.id);
      if (prev) {
        if (
          prev.email.toLowerCase() !== u.email ||
          Number(prev.email_verification) !== u.emailVerification ||
          prev.status !== u.status
        ) {
          throw new Error(`Target conflict: existing user ${u.id} differs from source snapshot.`);
        }
        continue;
      }
      toInsert.push(u);
    }

    for (const batch of chunkArray(toInsert, batchSize)) {
      await target.executeBatch(
        batch.map((u) => ({
          sql: `INSERT INTO users (id, email, name, password_hash, email_verification, status, created_at, updated_at)
                VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
          params: [u.id, u.email, u.name, u.emailVerification, u.status, u.createdAt, u.updatedAt],
        }))
      );
    }
    checkpoint.completedStages.users = true;
    await saveCheckpoint();
    options.onProgress?.('users', `${plan.users.length} users verified/committed`);
    if (options.interruptAfterStage === 'users') {
      return { dryRun: false, aborted: false, interrupted: true, resumedFromCheckpoint, plan, checkpoint, reconciliation: null };
    }
  }

  if (!checkpoint.completedStages.projects) {
    const existingProjects = await target.queryAll<{
      id: string;
      owner_id: string;
      cloud_revision: number;
      head_checksum: string | null;
      is_archived: number;
    }>('SELECT id, owner_id, cloud_revision, head_checksum, is_archived FROM projects');
    const existingById = new Map(existingProjects.map((p) => [p.id, p]));
    const toInsert = [];

    for (const p of plan.projects) {
      const prev = existingById.get(p.id);
      if (prev) {
        if (
          prev.owner_id !== p.ownerId ||
          Number(prev.cloud_revision) !== p.cloudRevision ||
          (prev.head_checksum ?? null) !== p.headChecksum ||
          Number(prev.is_archived) !== p.isArchived
        ) {
          throw new Error(`Target conflict: existing project ${p.id} differs from source snapshot.`);
        }
        continue;
      }
      toInsert.push(p);
    }

    for (const batch of chunkArray(toInsert, batchSize)) {
      await target.executeBatch(
        batch.map((p) => ({
          sql: `INSERT INTO projects (
                  id, owner_id, title, description, content_updated_at, is_archived,
                  cloud_revision, head_checksum, total_chunks, fence_epoch, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            p.id,
            p.ownerId,
            p.title,
            p.description,
            p.contentUpdatedAt,
            p.isArchived,
            p.cloudRevision,
            p.headChecksum,
            p.totalChunks,
            p.fenceEpoch,
            p.createdAt,
            p.updatedAt,
          ],
        }))
      );
    }
    checkpoint.completedStages.projects = true;
    await saveCheckpoint();
    options.onProgress?.('projects', `${plan.projects.length} projects verified/committed`);
    if (options.interruptAfterStage === 'projects') {
      return { dryRun: false, aborted: false, interrupted: true, resumedFromCheckpoint, plan, checkpoint, reconciliation: null };
    }
  }

  if (!checkpoint.completedStages.tombstones) {
    const existingTombstones = await target.queryAll<{
      project_id: string;
      owner_id: string;
      base_revision: number | null;
      status: string;
    }>('SELECT project_id, owner_id, base_revision, status FROM tombstones');
    const existingById = new Map(existingTombstones.map((t) => [t.project_id, t]));
    const toInsert = [];

    for (const t of plan.tombstones) {
      const prev = existingById.get(t.projectId);
      if (prev) {
        if (
          prev.owner_id !== t.ownerId ||
          (prev.base_revision ?? null) !== t.baseRevision ||
          prev.status !== t.status
        ) {
          throw new Error(`Target conflict: existing tombstone ${t.projectId} differs from source snapshot.`);
        }
        continue;
      }
      toInsert.push(t);
    }

    for (const batch of chunkArray(toInsert, batchSize)) {
      await target.executeBatch(
        batch.map((t) => ({
          sql: `INSERT INTO tombstones (project_id, owner_id, deleted_by_device, base_revision, deleted_at, status)
                VALUES (?, ?, ?, ?, ?, ?)`,
          params: [t.projectId, t.ownerId, t.deletedByDevice, t.baseRevision, t.deletedAt, t.status],
        }))
      );
    }
    checkpoint.completedStages.tombstones = true;
    await saveCheckpoint();
    options.onProgress?.('tombstones', `${plan.tombstones.length} tombstones verified/committed`);
    if (options.interruptAfterStage === 'tombstones') {
      return { dryRun: false, aborted: false, interrupted: true, resumedFromCheckpoint, plan, checkpoint, reconciliation: null };
    }
  }

  if (!checkpoint.completedStages.revisions) {
    const existingRevs = await target.queryAll<{
      project_id: string;
      owner_id: string;
      cloud_revision: number;
      head_checksum: string;
      total_chunks: number;
    }>('SELECT project_id, owner_id, cloud_revision, head_checksum, total_chunks FROM project_revisions');
    const existingByKey = new Map(existingRevs.map((r) => [`${r.project_id}:${r.cloud_revision}`, r]));
    const toInsert = [];

    for (const r of plan.revisions) {
      const prev = existingByKey.get(`${r.projectId}:${r.cloudRevision}`);
      if (prev) {
        if (
          prev.owner_id !== r.ownerId ||
          prev.head_checksum !== r.headChecksum ||
          Number(prev.total_chunks) !== r.totalChunks
        ) {
          throw new Error(
            `Target conflict: existing project_revisions ${r.projectId}:${r.cloudRevision} differs from source snapshot.`
          );
        }
        continue;
      }
      toInsert.push(r);
    }

    for (const batch of chunkArray(toInsert, batchSize)) {
      await target.executeBatch(
        batch.map((r) => ({
          sql: `INSERT INTO project_revisions (
                  project_id, owner_id, cloud_revision, head_checksum, total_chunks,
                  device_id, fence_epoch, status, publish_id, published_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            r.projectId,
            r.ownerId,
            r.cloudRevision,
            r.headChecksum,
            r.totalChunks,
            r.deviceId,
            r.fenceEpoch,
            r.status,
            r.publishId,
            r.publishedAt,
          ],
        }))
      );
    }
    checkpoint.completedStages.revisions = true;
    await saveCheckpoint();
    options.onProgress?.('revisions', `${plan.revisions.length} revisions verified/committed`);
    if (options.interruptAfterStage === 'revisions') {
      return { dryRun: false, aborted: false, interrupted: true, resumedFromCheckpoint, plan, checkpoint, reconciliation: null };
    }
  }

  if (!checkpoint.completedStages.devices) {
    const existingDevices = await target.queryAll<{ id: string; user_id: string }>(
      'SELECT id, user_id FROM sync_devices'
    );
    const existingByKey = new Set(existingDevices.map((d) => `${d.user_id}:${d.id}`));
    const toInsert = plan.devices.filter((d) => !existingByKey.has(`${d.userId}:${d.id}`));

    for (const batch of chunkArray(toInsert, batchSize)) {
      await target.executeBatch(
        batch.map((d) => ({
          sql: `INSERT INTO sync_devices (id, user_id, device_name, last_seen_at, created_at)
                VALUES (?, ?, ?, ?, ?)`,
          params: [d.id, d.userId, d.deviceName, d.lastSeenAt, d.createdAt],
        }))
      );
    }
    checkpoint.completedStages.devices = true;
    await saveCheckpoint();
    options.onProgress?.('devices', `${plan.devices.length} devices verified/committed`);
    if (options.interruptAfterStage === 'devices') {
      return { dryRun: false, aborted: false, interrupted: true, resumedFromCheckpoint, plan, checkpoint, reconciliation: null };
    }
  }

  if (!checkpoint.completedStages.syncStates) {
    const existingSync = await target.queryAll<{
      id: string;
      project_id: string;
      user_id: string;
      device_id: string;
      last_synced_revision: number;
    }>('SELECT id, project_id, user_id, device_id, last_synced_revision FROM sync_state');
    const existingByPair = new Map(
      existingSync.map((s) => [`${s.project_id}:${s.user_id}:${s.device_id}`, s])
    );
    const toInsert = [];

    for (const s of plan.syncStates) {
      const prev = existingByPair.get(`${s.projectId}:${s.userId}:${s.deviceId}`);
      if (prev) {
        if (prev.id !== s.id || Number(prev.last_synced_revision) !== s.lastSyncedRevision) {
          throw new Error(
            `Target conflict: existing sync_state ${s.projectId}:${s.deviceId} differs from source snapshot.`
          );
        }
        continue;
      }
      toInsert.push(s);
    }

    for (const batch of chunkArray(toInsert, batchSize)) {
      await target.executeBatch(
        batch.map((s) => ({
          sql: `INSERT INTO sync_state (
                  id, project_id, user_id, device_id, last_synced_revision,
                  last_synced_at, fence_epoch, head_checksum, total_chunks
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            s.id,
            s.projectId,
            s.userId,
            s.deviceId,
            s.lastSyncedRevision,
            s.lastSyncedAt,
            s.fenceEpoch,
            s.headChecksum,
            s.totalChunks,
          ],
        }))
      );
    }
    checkpoint.completedStages.syncStates = true;
    await saveCheckpoint();
    options.onProgress?.('syncStates', `${plan.syncStates.length} device sync states verified/committed`);
    if (options.interruptAfterStage === 'syncStates') {
      return { dryRun: false, aborted: false, interrupted: true, resumedFromCheckpoint, plan, checkpoint, reconciliation: null };
    }
  }

  for (let i = checkpoint.committedChunkBatches; i < chunkBatches.length; i++) {
    if (
      options.interruptAfterChunkBatches !== undefined &&
      i >= options.interruptAfterChunkBatches
    ) {
      return {
        dryRun: false,
        aborted: false,
        interrupted: true,
        resumedFromCheckpoint,
        plan,
        checkpoint,
        reconciliation: null,
      };
    }

    const batch = chunkBatches[i];
    const ids = batch.map((c) => c.id);
    const placeholders = ids.map(() => '?').join(', ');
    const existingChunks = await target.queryAll<{
      id: string;
      project_id: string;
      cloud_revision: number;
      chunk_index: number;
      checksum: string;
      chunk_data: string;
    }>(
      `SELECT id, project_id, cloud_revision, chunk_index, checksum, chunk_data
       FROM project_chunks WHERE id IN (${placeholders})`,
      ids
    );
    const existingById = new Map(existingChunks.map((c) => [c.id, c]));
    const toInsert = [];

    for (const c of batch) {
      const prev = existingById.get(c.id);
      if (prev) {
        if (
          prev.project_id !== c.projectId ||
          Number(prev.cloud_revision) !== c.cloudRevision ||
          Number(prev.chunk_index) !== c.chunkIndex ||
          prev.checksum !== c.checksum ||
          prev.chunk_data !== c.chunkData
        ) {
          throw new Error(`Target conflict: existing chunk ${c.id} differs from source snapshot.`);
        }
        continue;
      }
      toInsert.push(c);
    }

    if (toInsert.length > 0) {
      await target.executeBatch(
        toInsert.map((c) => ({
          sql: `INSERT INTO project_chunks (
                  id, owner_id, project_id, cloud_revision, chunk_index,
                  total_chunks, chunk_data, checksum, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            c.id,
            c.ownerId,
            c.projectId,
            c.cloudRevision,
            c.chunkIndex,
            c.totalChunks,
            c.chunkData,
            c.checksum,
            c.createdAt,
          ],
        }))
      );
    }

    checkpoint.committedChunkBatches = i + 1;
    await saveCheckpoint();
    options.onProgress?.('chunks', `batch ${i + 1}/${chunkBatches.length}`);
  }

  const reconciliation = await reconcileTarget(target, plan);
  return {
    dryRun: false,
    aborted: reconciliation.mismatches.length > 0,
    interrupted: false,
    resumedFromCheckpoint,
    plan,
    checkpoint,
    reconciliation,
  };
}
