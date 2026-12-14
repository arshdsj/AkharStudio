import { D1DatabaseLike } from '../storage/D1ChunkStorage';
import { generateRandomHex } from '../auth/crypto';

export const LEASE_TTL_MS = 60 * 1000; // 60 seconds
export const MAX_CHUNKS_PER_REVISION = 80; // ~2.5 MB max at 32 KB/chunk

export type LeaseAcquireResult =
  | {
      ok: true;
      fenceEpoch: number;
      leaseToken: string;
      expiresAt: string;
      resumed: boolean;
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      fenceEpoch?: number;
      currentHeadRevision?: number;
    };

export async function acquireOrResumeLease(params: {
  db: D1DatabaseLike;
  ownerId: string;
  projectId: string;
  deviceId: string;
  expectedBaseRevision: number;
  targetRevision: number;
  headChecksum: string;
  totalChunks: number;
  nowMs?: number;
}): Promise<LeaseAcquireResult> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (
    !Number.isInteger(params.expectedBaseRevision) ||
    params.expectedBaseRevision < 0 ||
    !Number.isInteger(params.targetRevision) ||
    params.targetRevision !== params.expectedBaseRevision + 1
  ) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_revision',
      error: 'targetRevision must equal expectedBaseRevision + 1.',
    };
  }

  if (!Number.isInteger(params.totalChunks) || params.totalChunks < 1 || params.totalChunks > MAX_CHUNKS_PER_REVISION) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_manifest',
      error: `totalChunks must be between 1 and ${MAX_CHUNKS_PER_REVISION}.`,
    };
  }

  // 1. Check active tombstone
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
    return {
      ok: false,
      status: 409,
      code: 'project_deleted',
      error: 'Project has been deleted and cannot accept new revisions.',
    };
  }

  // 2. Check existing project head & ownership
  const proj = (
    await params.db
      .prepare('SELECT owner_id, cloud_revision, fence_epoch FROM projects WHERE id = ?1 LIMIT 1')
      .bind(params.projectId)
      .all<{ owner_id: string; cloud_revision: number; fence_epoch: number | null }>()
  ).results?.[0];

  if (proj) {
    if (proj.owner_id !== params.ownerId) {
      return { ok: false, status: 404, code: 'project_not_found', error: 'Project not found.' };
    }
    if (Number(proj.cloud_revision) > params.expectedBaseRevision) {
      return {
        ok: false,
        status: 409,
        code: 'stale_base_revision',
        error: `Cloud head has advanced to revision ${proj.cloud_revision}.`,
        currentHeadRevision: Number(proj.cloud_revision),
      };
    }
  } else if (params.expectedBaseRevision > 0) {
    return {
      ok: false,
      status: 404,
      code: 'project_not_found',
      error: 'Project not found for expected base revision.',
    };
  }

  // 3. Check existing lease
  const existingLease = (
    await params.db
      .prepare(
        `SELECT owner_id, device_id, target_revision, fence_epoch, lease_token,
                head_checksum, total_chunks, status, expires_at
         FROM sync_leases WHERE project_id = ?1 LIMIT 1`
      )
      .bind(params.projectId)
      .all<{
        owner_id: string;
        device_id: string;
        target_revision: number;
        fence_epoch: number;
        lease_token: string;
        head_checksum: string;
        total_chunks: number;
        status: string;
        expires_at: number;
      }>()
  ).results?.[0];

  if (existingLease && existingLease.owner_id !== params.ownerId) {
    return { ok: false, status: 404, code: 'project_not_found', error: 'Project not found.' };
  }

  const isLeaseStillActive =
    existingLease &&
    existingLease.status === 'active' &&
    Number(existingLease.expires_at) > nowMs;

  if (isLeaseStillActive && existingLease) {
    if (existingLease.device_id !== params.deviceId) {
      return {
        ok: false,
        status: 409,
        code: 'lease_held_by_other_device',
        error: 'An active upload lease is held by another device.',
        fenceEpoch: Number(existingLease.fence_epoch),
      };
    }

    const sameManifest =
      Number(existingLease.target_revision) === params.targetRevision &&
      existingLease.head_checksum.toLowerCase() === params.headChecksum.toLowerCase() &&
      Number(existingLease.total_chunks) === params.totalChunks;

    if (!sameManifest) {
      return {
        ok: false,
        status: 409,
        code: 'manifest_mismatch',
        error: 'Active lease has a different snapshot manifest.',
        fenceEpoch: Number(existingLease.fence_epoch),
      };
    }

    // Same-device interrupted upload recovery: extend lease TTL & return existing token/epoch
    const nextExpiresMs = nowMs + LEASE_TTL_MS;
    const upd = await params.db
      .prepare(
        `UPDATE sync_leases
         SET expires_at = ?1, updated_at = ?2
         WHERE project_id = ?3 AND owner_id = ?4 AND device_id = ?5
           AND fence_epoch = ?6 AND lease_token = ?7 AND status = 'active' AND expires_at > ?8`
      )
      .bind(
        nextExpiresMs,
        nowIso,
        params.projectId,
        params.ownerId,
        params.deviceId,
        existingLease.fence_epoch,
        existingLease.lease_token,
        nowMs
      )
      .run();

    if (Number(upd.meta?.changes ?? 0) === 1) {
      return {
        ok: true,
        fenceEpoch: Number(existingLease.fence_epoch),
        leaseToken: existingLease.lease_token,
        expiresAt: new Date(nextExpiresMs).toISOString(),
        resumed: true,
      };
    }
  }

  // 4. Issue new fenced lease: epoch = MAX(projects.fence_epoch, sync_leases.fence_epoch, 0) + 1
  const nextEpoch =
    Math.max(
      Number(proj?.fence_epoch ?? 0),
      Number(existingLease?.fence_epoch ?? 0),
      0
    ) + 1;
  const leaseToken = generateRandomHex(16);
  const expiresMs = nowMs + LEASE_TTL_MS;

  // Clean up any orphan unpublished manifest for targetRevision before acquiring
  const res = await params.db.batch([
    params.db
      .prepare(
        `DELETE FROM project_revisions
         WHERE project_id = ?1 AND cloud_revision = ?2 AND owner_id = ?3
           AND NOT EXISTS (
             SELECT 1 FROM projects p
             WHERE p.id = ?1 AND p.cloud_revision >= ?2
           )`
      )
      .bind(params.projectId, params.targetRevision, params.ownerId),
    params.db
      .prepare(
        `INSERT INTO sync_leases (
           project_id, owner_id, device_id, expected_base_revision, target_revision,
           fence_epoch, lease_token, head_checksum, total_chunks,
           status, publish_id, expires_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'active', NULL, ?10, ?11)
         ON CONFLICT(project_id) DO UPDATE SET
           owner_id = excluded.owner_id,
           device_id = excluded.device_id,
           expected_base_revision = excluded.expected_base_revision,
           target_revision = excluded.target_revision,
           fence_epoch = excluded.fence_epoch,
           lease_token = excluded.lease_token,
           head_checksum = excluded.head_checksum,
           total_chunks = excluded.total_chunks,
           status = 'active',
           publish_id = NULL,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at
         WHERE sync_leases.owner_id = ?2
           AND (sync_leases.status != 'active' OR sync_leases.expires_at <= ?12)`
      )
      .bind(
        params.projectId,
        params.ownerId,
        params.deviceId,
        params.expectedBaseRevision,
        params.targetRevision,
        nextEpoch,
        leaseToken,
        params.headChecksum.toLowerCase(),
        params.totalChunks,
        expiresMs,
        nowIso,
        nowMs
      ),
  ]);

  if (Number((res[1] as { meta?: { changes?: number } })?.meta?.changes ?? 0) !== 1) {
    return {
      ok: false,
      status: 409,
      code: 'lease_held_by_other_device',
      error: 'Unable to acquire upload lease due to concurrent activity.',
    };
  }

  return {
    ok: true,
    fenceEpoch: nextEpoch,
    leaseToken,
    expiresAt: new Date(expiresMs).toISOString(),
    resumed: false,
  };
}

export async function verifyAndRenewActiveLease(params: {
  db: D1DatabaseLike;
  ownerId: string;
  projectId: string;
  deviceId: string;
  targetRevision: number;
  fenceEpoch: number;
  leaseToken: string;
  headChecksum: string;
  totalChunks: number;
  nowMs?: number;
}): Promise<{ ok: true } | { ok: false; status: number; code: string; error: string }> {
  const nowMs = params.nowMs ?? Date.now();
  const nextExpiresMs = nowMs + LEASE_TTL_MS;
  const nowIso = new Date(nowMs).toISOString();

  const upd = await params.db
    .prepare(
      `UPDATE sync_leases
       SET expires_at = ?1, updated_at = ?2
       WHERE project_id = ?3 AND owner_id = ?4 AND device_id = ?5
         AND target_revision = ?6 AND fence_epoch = ?7 AND lease_token = ?8
         AND head_checksum = ?9 AND total_chunks = ?10
         AND status = 'active' AND expires_at > ?11
         AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.project_id = ?3 AND t.status = 'deleted')`
    )
    .bind(
      nextExpiresMs,
      nowIso,
      params.projectId,
      params.ownerId,
      params.deviceId,
      params.targetRevision,
      params.fenceEpoch,
      params.leaseToken,
      params.headChecksum.toLowerCase(),
      params.totalChunks,
      nowMs
    )
    .run();

  if (Number(upd.meta?.changes ?? 0) === 1) {
    return { ok: true };
  }

  return {
    ok: false,
    status: 409,
    code: 'stale_fence_epoch',
    error: 'Upload lease is expired, superseded, or invalid.',
  };
}
