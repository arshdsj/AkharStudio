import { D1DatabaseLike } from '../storage/D1ChunkStorage';

export type DeleteProjectResult =
  | {
      ok: true;
      deleted: true;
      idempotent?: boolean;
      fenceEpoch: number;
      tombstone: {
        projectId: string;
        baseRevision: number;
        deletedByDevice: string;
        deletedAt: string;
      };
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      currentHeadRevision?: number;
    };

export async function deleteProjectFenced(params: {
  db: D1DatabaseLike;
  ownerId: string;
  projectId: string;
  deviceId: string;
  expectedBaseRevision: number;
  nowMs?: number;
}): Promise<DeleteProjectResult> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!Number.isInteger(params.expectedBaseRevision) || params.expectedBaseRevision < 0) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_revision',
      error: 'expectedBaseRevision must be an integer >= 0.',
    };
  }

  // Authoritative batch determines the outcome atomically
  const results = (await params.db.batch([
    // 1. Insert/Re-delete tombstone ONLY if project exists, is owned by ownerId, and cloud_revision <= expectedBaseRevision
    params.db
      .prepare(
        `INSERT INTO tombstones (project_id, owner_id, deleted_by_device, base_revision, deleted_at, status)
         SELECT ?1, ?2, ?3, ?4, ?5, 'deleted'
         WHERE EXISTS (
           SELECT 1 FROM projects p
           WHERE p.id = ?1 AND p.owner_id = ?2 AND p.cloud_revision <= ?4
         )
         ON CONFLICT(project_id) DO UPDATE
         SET deleted_by_device = excluded.deleted_by_device,
             base_revision = excluded.base_revision,
             deleted_at = excluded.deleted_at,
             status = 'deleted',
             restored_at = NULL,
             restored_by_device = NULL
         WHERE tombstones.owner_id = ?2
           AND tombstones.status = 'restored'
           AND EXISTS (
             SELECT 1 FROM projects p
             WHERE p.id = ?1 AND p.owner_id = ?2 AND p.cloud_revision <= ?4
           )`
      )
      .bind(params.projectId, params.ownerId, params.deviceId, params.expectedBaseRevision, nowIso),
    // 2. Abort any sync_lease & advance fence_epoch using MAX(projects.fence_epoch, sync_leases.fence_epoch) + 1
    params.db
      .prepare(
        `UPDATE sync_leases
         SET status = 'aborted',
             fence_epoch = MAX(
               COALESCE((SELECT p.fence_epoch FROM projects p WHERE p.id = ?1), 0),
               sync_leases.fence_epoch,
               0
             ) + 1,
             lease_token = '',
             publish_id = NULL,
             expires_at = 0,
             updated_at = ?3
         WHERE project_id = ?1 AND owner_id = ?2
           AND status != 'aborted'
           AND EXISTS (
             SELECT 1 FROM tombstones t
             WHERE t.project_id = ?1 AND t.owner_id = ?2 AND t.status = 'deleted'
           )`
      )
      .bind(params.projectId, params.ownerId, nowIso),
    // 3. Soft-archive projects & mirror the authoritative fence_epoch
    params.db
      .prepare(
        `UPDATE projects
         SET is_archived = 1,
             fence_epoch = COALESCE(
               (SELECT l.fence_epoch FROM sync_leases l WHERE l.project_id = ?1 AND l.owner_id = ?2),
               MAX(COALESCE(projects.fence_epoch, 0), 0) + 1
             ),
             updated_at = ?3
         WHERE id = ?1 AND owner_id = ?2 AND cloud_revision <= ?4 AND is_archived = 0
           AND EXISTS (
             SELECT 1 FROM tombstones t
             WHERE t.project_id = ?1 AND t.owner_id = ?2 AND t.status = 'deleted'
           )`
      )
      .bind(params.projectId, params.ownerId, nowIso, params.expectedBaseRevision),
  ])) as Array<{ meta?: { changes?: number } }>;

  const tombstoneCreated = Number(results[0]?.meta?.changes ?? 0) === 1;

  // Post-batch inspection determines exact status
  const tomb = (
    await params.db
      .prepare(
        `SELECT owner_id, deleted_by_device, base_revision, deleted_at, status
         FROM tombstones WHERE project_id = ?1 LIMIT 1`
      )
      .bind(params.projectId)
      .all<{
        owner_id: string;
        deleted_by_device: string;
        base_revision: number | null;
        deleted_at: string;
        status: string;
      }>()
  ).results?.[0];

  if (tomb && tomb.status === 'deleted') {
    if (tomb.owner_id !== params.ownerId) {
      // Never return success for a foreign-owned tombstone
      return { ok: false, status: 404, code: 'project_not_found', error: 'Project not found.' };
    }
    const projEpoch = (
      await params.db
        .prepare('SELECT fence_epoch FROM projects WHERE id = ?1 AND owner_id = ?2 LIMIT 1')
        .bind(params.projectId, params.ownerId)
        .all<{ fence_epoch: number | null }>()
    ).results?.[0];

    return {
      ok: true,
      deleted: true,
      idempotent: !tombstoneCreated,
      fenceEpoch: Number(projEpoch?.fence_epoch ?? 1),
      tombstone: {
        projectId: params.projectId,
        baseRevision: Number(tomb.base_revision ?? params.expectedBaseRevision),
        deletedByDevice: tomb.deleted_by_device,
        deletedAt: tomb.deleted_at,
      },
    };
  }

  const proj = (
    await params.db
      .prepare('SELECT owner_id, cloud_revision FROM projects WHERE id = ?1 LIMIT 1')
      .bind(params.projectId)
      .all<{ owner_id: string; cloud_revision: number }>()
  ).results?.[0];

  if (proj && proj.owner_id === params.ownerId && Number(proj.cloud_revision) > params.expectedBaseRevision) {
    return {
      ok: false,
      status: 409,
      code: 'stale_base_revision',
      error: `Cannot delete project: cloud head has advanced to revision ${proj.cloud_revision}.`,
      currentHeadRevision: Number(proj.cloud_revision),
    };
  }

  return { ok: false, status: 404, code: 'project_not_found', error: 'Project not found.' };
}
