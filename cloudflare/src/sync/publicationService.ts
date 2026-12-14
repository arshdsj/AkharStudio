import { D1ChunkStorage, D1DatabaseLike } from '../storage/D1ChunkStorage';
import { generateRandomHex } from '../auth/crypto';

export type PublishResult =
  | {
      ok: true;
      projectId: string;
      cloudRevision: number;
      headChecksum: string;
      totalChunks: number;
      fenceEpoch: number;
      publishedAt: string;
      idempotent?: boolean;
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      currentHeadRevision?: number;
    };

export async function publishRevision(params: {
  db: D1DatabaseLike;
  chunkStorage: D1ChunkStorage;
  ownerId: string;
  projectId: string;
  deviceId: string;
  expectedBaseRevision: number;
  targetRevision: number;
  fenceEpoch: number;
  leaseToken: string;
  headChecksum: string;
  totalChunks: number;
  title: string;
  description?: string;
  contentUpdatedAt?: string | null;
  isArchived?: boolean;
  nowMs?: number;
}): Promise<PublishResult> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const normalizedChecksum = params.headChecksum.toLowerCase();

  if (
    !Number.isInteger(params.expectedBaseRevision) ||
    params.expectedBaseRevision < 0 ||
    params.targetRevision !== params.expectedBaseRevision + 1
  ) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_revision',
      error: 'targetRevision must equal expectedBaseRevision + 1.',
    };
  }

  // Pre-check: verify all chunks exist, are contiguous, and match canonical SHA-256
  const integrity = await params.chunkStorage.verifyRevisionChecksum(
    params.projectId,
    params.targetRevision,
    params.ownerId,
    normalizedChecksum,
    params.totalChunks
  );
  if (!integrity.valid) {
    return {
      ok: false,
      status: 422,
      code: 'incomplete_or_invalid_chunks',
      error: integrity.error || 'Snapshot chunk integrity verification failed.',
    };
  }

  const publishId = `pub_${generateRandomHex(16)}`;
  const syncStateId = `${params.projectId}:${params.ownerId}:${params.deviceId}`;
  const isArchivedInt = params.isArchived ? 1 : 0;

  const buildHeadStatement = (effectivePublishId: string) =>
    params.expectedBaseRevision === 0
      ? params.db
          .prepare(
            `INSERT INTO projects (
               id, owner_id, title, description, content_updated_at, is_archived,
               cloud_revision, head_checksum, total_chunks, fence_epoch, created_at, updated_at
             )
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9, ?10, ?10
             WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = ?1)
               AND EXISTS (
                 SELECT 1 FROM sync_leases l
                 WHERE l.project_id = ?1 AND l.owner_id = ?2
                   AND l.fence_epoch = ?9 AND l.lease_token = ?11
                   AND l.status = 'publishing' AND l.publish_id = ?12
               )
               AND EXISTS (
                 SELECT 1 FROM project_revisions r
                 WHERE r.project_id = ?1 AND r.owner_id = ?2 AND r.cloud_revision = 1
                   AND r.status = 'committed' AND r.publish_id = ?12
               )`
          )
          .bind(
            params.projectId,
            params.ownerId,
            params.title,
            params.description ?? '',
            params.contentUpdatedAt ?? nowIso,
            isArchivedInt,
            normalizedChecksum,
            params.totalChunks,
            params.fenceEpoch,
            nowIso,
            params.leaseToken,
            effectivePublishId
          )
      : params.db
          .prepare(
            `UPDATE projects
             SET title = ?1, description = ?2, content_updated_at = ?3, is_archived = ?4,
                 cloud_revision = ?5, head_checksum = ?6, total_chunks = ?7,
                 fence_epoch = ?8, updated_at = ?9
             WHERE id = ?10 AND owner_id = ?11 AND cloud_revision = ?12
               AND EXISTS (
                 SELECT 1 FROM sync_leases l
                 WHERE l.project_id = ?10 AND l.owner_id = ?11
                   AND l.fence_epoch = ?8 AND l.lease_token = ?13
                   AND l.status = 'publishing' AND l.publish_id = ?14
               )
               AND EXISTS (
                 SELECT 1 FROM project_revisions r
                 WHERE r.project_id = ?10 AND r.owner_id = ?11 AND r.cloud_revision = ?5
                   AND r.status = 'committed' AND r.publish_id = ?14
               )`
          )
          .bind(
            params.title,
            params.description ?? '',
            params.contentUpdatedAt ?? nowIso,
            isArchivedInt,
            params.targetRevision,
            normalizedChecksum,
            params.totalChunks,
            params.fenceEpoch,
            nowIso,
            params.projectId,
            params.ownerId,
            params.expectedBaseRevision,
            params.leaseToken,
            effectivePublishId
          );

  const headStatement = buildHeadStatement(publishId);

  let results: Array<{ meta?: { changes?: number } }>;
  try {
    results = (await params.db.batch([
      // 1. Claim active lease ('active' -> 'publishing')
      params.db
        .prepare(
          `UPDATE sync_leases
           SET status = 'publishing', publish_id = ?1, updated_at = ?2
           WHERE project_id = ?3 AND owner_id = ?4 AND device_id = ?5
             AND expected_base_revision = ?6 AND target_revision = ?7
             AND fence_epoch = ?8 AND lease_token = ?9
             AND head_checksum = ?10 AND total_chunks = ?11
             AND status = 'active' AND expires_at > ?12
             AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.project_id = ?3 AND t.status = 'deleted')
             AND NOT EXISTS (SELECT 1 FROM project_revisions r WHERE r.project_id = ?3 AND r.cloud_revision = ?7)
             AND (
               (?6 >= 1 AND EXISTS (SELECT 1 FROM projects p WHERE p.id = ?3 AND p.owner_id = ?4 AND p.cloud_revision = ?6))
               OR (?6 = 0 AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = ?3))
             )`
        )
        .bind(
          publishId,
          nowIso,
          params.projectId,
          params.ownerId,
          params.deviceId,
          params.expectedBaseRevision,
          params.targetRevision,
          params.fenceEpoch,
          params.leaseToken,
          normalizedChecksum,
          params.totalChunks,
          nowMs
        ),
      // 2. Stage revision manifest (no INSERT OR IGNORE)
      params.db
        .prepare(
          `INSERT INTO project_revisions (
             project_id, owner_id, cloud_revision, head_checksum, total_chunks,
             device_id, fence_epoch, status, publish_id, published_at
           )
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'staged', ?8, ?9
           WHERE EXISTS (
             SELECT 1 FROM sync_leases l
             WHERE l.project_id = ?1 AND l.owner_id = ?2
               AND l.fence_epoch = ?7 AND l.lease_token = ?10
               AND l.status = 'publishing' AND l.publish_id = ?8
           )`
        )
        .bind(
          params.projectId,
          params.ownerId,
          params.targetRevision,
          normalizedChecksum,
          params.totalChunks,
          params.deviceId,
          params.fenceEpoch,
          publishId,
          nowIso,
          params.leaseToken
        ),
      // 3. Promote manifest ('staged' -> 'committed', still invisible until head advances)
      params.db
        .prepare(
          `UPDATE project_revisions
           SET status = 'committed', published_at = ?1
           WHERE project_id = ?2 AND owner_id = ?3 AND cloud_revision = ?4
             AND status = 'staged' AND publish_id = ?5
             AND EXISTS (
               SELECT 1 FROM sync_leases l
               WHERE l.project_id = ?2 AND l.owner_id = ?3
                 AND l.fence_epoch = ?6 AND l.lease_token = ?7
                 AND l.status = 'publishing' AND l.publish_id = ?5
             )`
        )
        .bind(
          nowIso,
          params.projectId,
          params.ownerId,
          params.targetRevision,
          publishId,
          params.fenceEpoch,
          params.leaseToken
        ),
      // 4. Advance or Insert projects head
      headStatement,
      // 5. Upsert sync_state ONLY AFTER head advancement
      params.db
        .prepare(
          `INSERT INTO sync_state (
             id, project_id, user_id, device_id, last_synced_revision,
             last_synced_at, fence_epoch, head_checksum, total_chunks
           )
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
           WHERE EXISTS (
             SELECT 1 FROM sync_leases l
             WHERE l.project_id = ?2 AND l.owner_id = ?3
               AND l.fence_epoch = ?7 AND l.lease_token = ?10
               AND l.status = 'publishing' AND l.publish_id = ?11
           )
           AND EXISTS (
             SELECT 1 FROM projects p
             WHERE p.id = ?2 AND p.owner_id = ?3 AND p.cloud_revision = ?5
               AND p.head_checksum = ?8 AND p.fence_epoch = ?7
           )
           ON CONFLICT(project_id, user_id, device_id) DO UPDATE SET
             last_synced_revision = excluded.last_synced_revision,
             last_synced_at = excluded.last_synced_at,
             fence_epoch = excluded.fence_epoch,
             head_checksum = excluded.head_checksum,
             total_chunks = excluded.total_chunks
           WHERE EXISTS (
             SELECT 1 FROM projects p
             WHERE p.id = ?2 AND p.owner_id = ?3 AND p.cloud_revision = ?5
               AND p.head_checksum = ?8 AND p.fence_epoch = ?7
           )`
        )
        .bind(
          syncStateId,
          params.projectId,
          params.ownerId,
          params.deviceId,
          params.targetRevision,
          nowIso,
          params.fenceEpoch,
          normalizedChecksum,
          params.totalChunks,
          params.leaseToken,
          publishId
        ),
      // 6. Seal lease ('publishing' -> 'committed') LAST
      params.db
        .prepare(
          `UPDATE sync_leases
           SET status = 'committed', updated_at = ?1
           WHERE project_id = ?2 AND owner_id = ?3 AND device_id = ?4
             AND fence_epoch = ?5 AND lease_token = ?6
             AND status = 'publishing' AND publish_id = ?7
             AND EXISTS (
               SELECT 1 FROM projects p
               WHERE p.id = ?2 AND p.owner_id = ?3 AND p.cloud_revision = ?8
                 AND p.head_checksum = ?9 AND p.fence_epoch = ?5
             )
             AND EXISTS (
               SELECT 1 FROM sync_state s
               WHERE s.project_id = ?2 AND s.user_id = ?3 AND s.device_id = ?4
                 AND s.last_synced_revision = ?8 AND s.fence_epoch = ?5
             )`
        )
        .bind(
          nowIso,
          params.projectId,
          params.ownerId,
          params.deviceId,
          params.fenceEpoch,
          params.leaseToken,
          publishId,
          params.targetRevision,
          normalizedChecksum
        ),
    ])) as Array<{ meta?: { changes?: number } }>;
  } catch (err) {
    // Constraint collision (e.g. manifest PK) rolls back batch; fall through to diagnostic
    results = [];
  }

  const allCommitted =
    Number(results[0]?.meta?.changes ?? 0) === 1 &&
    Number(results[1]?.meta?.changes ?? 0) === 1 &&
    Number(results[2]?.meta?.changes ?? 0) === 1 &&
    Number(results[3]?.meta?.changes ?? 0) === 1 &&
    Number(results[5]?.meta?.changes ?? 0) === 1;

  if (allCommitted) {
    return {
      ok: true,
      projectId: params.projectId,
      cloudRevision: params.targetRevision,
      headChecksum: normalizedChecksum,
      totalChunks: params.totalChunks,
      fenceEpoch: params.fenceEpoch,
      publishedAt: nowIso,
    };
  }

  // Diagnostic & Idempotent Retry / Incomplete-Publication Recovery
  const lease = (
    await params.db
      .prepare(
        `SELECT owner_id, device_id, expected_base_revision, target_revision,
                fence_epoch, lease_token, status, publish_id, head_checksum, total_chunks
         FROM sync_leases WHERE project_id = ?1 LIMIT 1`
      )
      .bind(params.projectId)
      .all<{
        owner_id: string;
        device_id: string;
        expected_base_revision: number;
        target_revision: number;
        fence_epoch: number;
        lease_token: string;
        status: string;
        publish_id: string | null;
        head_checksum: string;
        total_chunks: number;
      }>()
  ).results?.[0];

  const rev = (
    await params.db
      .prepare(
        `SELECT owner_id, head_checksum, total_chunks, device_id, fence_epoch, status, publish_id, published_at
         FROM project_revisions WHERE project_id = ?1 AND cloud_revision = ?2 LIMIT 1`
      )
      .bind(params.projectId, params.targetRevision)
      .all<{
        owner_id: string;
        head_checksum: string;
        total_chunks: number;
        device_id: string;
        fence_epoch: number;
        status: string;
        publish_id: string;
        published_at: string;
      }>()
  ).results?.[0];

  const proj = (
    await params.db
      .prepare(
        'SELECT owner_id, cloud_revision, head_checksum, total_chunks, fence_epoch FROM projects WHERE id = ?1 LIMIT 1'
      )
      .bind(params.projectId)
      .all<{
        owner_id: string;
        cloud_revision: number;
        head_checksum: string | null;
        total_chunks: number | null;
        fence_epoch: number | null;
      }>()
  ).results?.[0];

  const tomb = (
    await params.db
      .prepare("SELECT owner_id, status FROM tombstones WHERE project_id = ?1 LIMIT 1")
      .bind(params.projectId)
      .all<{ owner_id: string; status: string }>()
  ).results?.[0];

  if (tomb && tomb.status === 'deleted') {
    if (tomb.owner_id !== params.ownerId) {
      return { ok: false, status: 404, code: 'project_not_found', error: 'Project not found.' };
    }
    return { ok: false, status: 409, code: 'project_deleted', error: 'Project has been deleted.' };
  }

  const leaseMatchesCaller =
    lease &&
    lease.owner_id === params.ownerId &&
    lease.device_id === params.deviceId &&
    lease.lease_token === params.leaseToken &&
    Number(lease.fence_epoch) === params.fenceEpoch &&
    Number(lease.expected_base_revision) === params.expectedBaseRevision &&
    Number(lease.target_revision) === params.targetRevision &&
    lease.head_checksum.toLowerCase() === normalizedChecksum &&
    Number(lease.total_chunks) === params.totalChunks;

  const revMatchesCaller =
    rev &&
    rev.owner_id === params.ownerId &&
    rev.device_id === params.deviceId &&
    rev.status === 'committed' &&
    rev.head_checksum.toLowerCase() === normalizedChecksum &&
    Number(rev.total_chunks) === params.totalChunks &&
    Number(rev.fence_epoch) === params.fenceEpoch;

  // State D: Publication batch succeeded earlier (lease already 'committed'), HTTP response was lost
  if (
    leaseMatchesCaller &&
    lease.status === 'committed' &&
    revMatchesCaller &&
    proj &&
    proj.owner_id === params.ownerId &&
    Number(proj.cloud_revision) >= params.targetRevision
  ) {
    return {
      ok: true,
      projectId: params.projectId,
      cloudRevision: params.targetRevision,
      headChecksum: normalizedChecksum,
      totalChunks: params.totalChunks,
      fenceEpoch: params.fenceEpoch,
      publishedAt: rev.published_at,
      idempotent: true,
    };
  }

  // States B & C: Project head has advanced and manifest is committed, but lease is still 'publishing'
  // (and/or sync_state is stale). Repair sync_state from authoritative projects head, then seal lease.
  if (
    leaseMatchesCaller &&
    lease.status === 'publishing' &&
    lease.publish_id &&
    revMatchesCaller &&
    rev.publish_id === lease.publish_id &&
    proj &&
    proj.owner_id === params.ownerId &&
    Number(proj.cloud_revision) === params.targetRevision &&
    (proj.head_checksum ?? '').toLowerCase() === normalizedChecksum &&
    Number(proj.fence_epoch) === params.fenceEpoch
  ) {
    const recResults = (await params.db.batch([
      params.db
        .prepare(
          `INSERT INTO sync_state (
             id, project_id, user_id, device_id, last_synced_revision,
             last_synced_at, fence_epoch, head_checksum, total_chunks
           )
           SELECT ?1, p.id, p.owner_id, ?2, p.cloud_revision,
                  ?3, p.fence_epoch, p.head_checksum, p.total_chunks
           FROM projects p
           WHERE p.id = ?4 AND p.owner_id = ?5
             AND p.cloud_revision = ?6
             AND p.head_checksum = ?7
             AND p.fence_epoch = ?8
             AND EXISTS (
               SELECT 1 FROM sync_leases l
               WHERE l.project_id = ?4 AND l.owner_id = ?5 AND l.device_id = ?2
                 AND l.fence_epoch = ?8 AND l.lease_token = ?9
                 AND l.status = 'publishing' AND l.publish_id = ?10
             )
             AND EXISTS (
               SELECT 1 FROM project_revisions r
               WHERE r.project_id = ?4 AND r.owner_id = ?5 AND r.cloud_revision = ?6
                 AND r.status = 'committed' AND r.publish_id = ?10
                 AND r.head_checksum = ?7 AND r.fence_epoch = ?8 AND r.device_id = ?2
             )
           ON CONFLICT(project_id, user_id, device_id) DO UPDATE SET
             last_synced_revision = excluded.last_synced_revision,
             last_synced_at = excluded.last_synced_at,
             fence_epoch = excluded.fence_epoch,
             head_checksum = excluded.head_checksum,
             total_chunks = excluded.total_chunks
           WHERE EXISTS (
             SELECT 1 FROM projects p
             WHERE p.id = ?4 AND p.owner_id = ?5
               AND p.cloud_revision = ?6
               AND p.head_checksum = ?7
               AND p.fence_epoch = ?8
           )`
        )
        .bind(
          syncStateId,
          params.deviceId,
          nowIso,
          params.projectId,
          params.ownerId,
          params.targetRevision,
          normalizedChecksum,
          params.fenceEpoch,
          params.leaseToken,
          lease.publish_id
        ),
      params.db
        .prepare(
          `UPDATE sync_leases
           SET status = 'committed', updated_at = ?1
           WHERE project_id = ?2 AND owner_id = ?3 AND device_id = ?4
             AND fence_epoch = ?5 AND lease_token = ?6
             AND status = 'publishing' AND publish_id = ?7
             AND EXISTS (
               SELECT 1 FROM projects p
               WHERE p.id = ?2 AND p.owner_id = ?3 AND p.cloud_revision = ?8
                 AND p.head_checksum = ?9 AND p.fence_epoch = ?5
             )
             AND EXISTS (
               SELECT 1 FROM project_revisions r
               WHERE r.project_id = ?2 AND r.owner_id = ?3 AND r.cloud_revision = ?8
                 AND r.status = 'committed' AND r.publish_id = ?7
             )
             AND EXISTS (
               SELECT 1 FROM sync_state s
               WHERE s.project_id = ?2 AND s.user_id = ?3 AND s.device_id = ?4
                 AND s.last_synced_revision = ?8 AND s.fence_epoch = ?5
                 AND s.head_checksum = ?9
             )`
        )
        .bind(
          nowIso,
          params.projectId,
          params.ownerId,
          params.deviceId,
          params.fenceEpoch,
          params.leaseToken,
          lease.publish_id,
          params.targetRevision,
          normalizedChecksum
        ),
    ])) as Array<{ meta?: { changes?: number } }>;

    if (Number(recResults[1]?.meta?.changes ?? 0) === 1) {
      return {
        ok: true,
        projectId: params.projectId,
        cloudRevision: params.targetRevision,
        headChecksum: normalizedChecksum,
        totalChunks: params.totalChunks,
        fenceEpoch: params.fenceEpoch,
        publishedAt: rev.published_at,
        idempotent: true,
      };
    }
  }

  // State A: Committed manifest exists without project head advancement.
  // Only complete if the caller holds the exact original publishing lease & publish_id;
  // otherwise never advance the head from an orphaned committed manifest.
  const canAdvanceFromOriginalCommittedManifest =
    leaseMatchesCaller &&
    lease.status === 'publishing' &&
    lease.publish_id &&
    revMatchesCaller &&
    rev.publish_id === lease.publish_id &&
    ((params.expectedBaseRevision === 0 && !proj) ||
      (params.expectedBaseRevision >= 1 &&
        proj &&
        proj.owner_id === params.ownerId &&
        Number(proj.cloud_revision) === params.expectedBaseRevision));

  if (canAdvanceFromOriginalCommittedManifest && lease?.publish_id) {
    const recHead = buildHeadStatement(lease.publish_id);
    const recA = (await params.db.batch([
      recHead,
      params.db
        .prepare(
          `INSERT INTO sync_state (
             id, project_id, user_id, device_id, last_synced_revision,
             last_synced_at, fence_epoch, head_checksum, total_chunks
           )
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
           WHERE EXISTS (
             SELECT 1 FROM sync_leases l
             WHERE l.project_id = ?2 AND l.owner_id = ?3
               AND l.fence_epoch = ?7 AND l.lease_token = ?10
               AND l.status = 'publishing' AND l.publish_id = ?11
           )
           AND EXISTS (
             SELECT 1 FROM projects p
             WHERE p.id = ?2 AND p.owner_id = ?3 AND p.cloud_revision = ?5
               AND p.head_checksum = ?8 AND p.fence_epoch = ?7
           )
           ON CONFLICT(project_id, user_id, device_id) DO UPDATE SET
             last_synced_revision = excluded.last_synced_revision,
             last_synced_at = excluded.last_synced_at,
             fence_epoch = excluded.fence_epoch,
             head_checksum = excluded.head_checksum,
             total_chunks = excluded.total_chunks
           WHERE EXISTS (
             SELECT 1 FROM projects p
             WHERE p.id = ?2 AND p.owner_id = ?3 AND p.cloud_revision = ?5
               AND p.head_checksum = ?8 AND p.fence_epoch = ?7
           )`
        )
        .bind(
          syncStateId,
          params.projectId,
          params.ownerId,
          params.deviceId,
          params.targetRevision,
          nowIso,
          params.fenceEpoch,
          normalizedChecksum,
          params.totalChunks,
          params.leaseToken,
          lease.publish_id
        ),
      params.db
        .prepare(
          `UPDATE sync_leases
           SET status = 'committed', updated_at = ?1
           WHERE project_id = ?2 AND owner_id = ?3 AND device_id = ?4
             AND fence_epoch = ?5 AND lease_token = ?6
             AND status = 'publishing' AND publish_id = ?7
             AND EXISTS (
               SELECT 1 FROM projects p
               WHERE p.id = ?2 AND p.owner_id = ?3 AND p.cloud_revision = ?8
                 AND p.head_checksum = ?9 AND p.fence_epoch = ?5
             )
             AND EXISTS (
               SELECT 1 FROM sync_state s
               WHERE s.project_id = ?2 AND s.user_id = ?3 AND s.device_id = ?4
                 AND s.last_synced_revision = ?8 AND s.fence_epoch = ?5
             )`
        )
        .bind(
          nowIso,
          params.projectId,
          params.ownerId,
          params.deviceId,
          params.fenceEpoch,
          params.leaseToken,
          lease.publish_id,
          params.targetRevision,
          normalizedChecksum
        ),
    ])) as Array<{ meta?: { changes?: number } }>;

    if (Number(recA[0]?.meta?.changes ?? 0) === 1 && Number(recA[2]?.meta?.changes ?? 0) === 1) {
      return {
        ok: true,
        projectId: params.projectId,
        cloudRevision: params.targetRevision,
        headChecksum: normalizedChecksum,
        totalChunks: params.totalChunks,
        fenceEpoch: params.fenceEpoch,
        publishedAt: rev.published_at,
        idempotent: true,
      };
    }
  }

  if (proj && proj.owner_id === params.ownerId && Number(proj.cloud_revision) > params.expectedBaseRevision) {
    return {
      ok: false,
      status: 409,
      code: 'stale_base_revision',
      error: `Cloud head has already advanced to revision ${proj.cloud_revision}.`,
      currentHeadRevision: Number(proj.cloud_revision),
    };
  }

  if (rev) {
    return {
      ok: false,
      status: 409,
      code: 'manifest_conflict',
      error: `Revision ${params.targetRevision} already has a conflicting manifest.`,
    };
  }

  return {
    ok: false,
    status: 409,
    code: 'stale_fence_epoch',
    error: 'Publication rejected: lease is expired, invalid, or superseded.',
  };
}
