import { D1DatabaseLike } from '../storage/D1ChunkStorage';

export const OFFLINE_DEVICE_GRACE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const DEVICE_ACTIVITY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
export const INCOMPLETE_PUBLICATION_GRACE_MS = 24 * 60 * 60 * 1000; // 24 hours
export const TOMBSTONE_CHUNK_GRACE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const DEFAULT_RETENTION_BATCH_SIZE = 20;

export interface RetentionOptions {
  dryRun?: boolean;
  batchSize?: number;
  nowMs?: number;
  offlineGraceMs?: number;
  deviceActivityWindowMs?: number;
  incompleteGraceMs?: number;
  tombstoneGraceMs?: number;
}

export interface EligibleRevisionTarget {
  projectId: string;
  ownerId: string;
  cloudRevision: number;
  status: 'staged' | 'committed' | 'orphan_chunks';
  chunkCount: number;
  estimatedBytes: number;
  reason: 'superseded_history' | 'stale_incomplete_publication' | 'expired_tombstone_history';
}

export interface RetentionReport {
  dryRun: boolean;
  evaluatedAt: string;
  batchSize: number;
  totalProjectsScanned: number;
  protectedCounts: {
    currentHead: number;
    previousCommitted: number;
    activeLease: number;
    unresolvedConflict: number;
    offlineDeviceGrace: number;
    incompleteGrace: number;
    tombstoneGrace: number;
  };
  eligibleRevisions: EligibleRevisionTarget[];
  eligibleRevisionCount: number;
  eligibleChunkCount: number;
  estimatedBytesFreed: number;
  deletedRevisionCount: number;
  deletedChunkCount: number;
}

interface ProjectRow {
  id: string;
  owner_id: string;
  cloud_revision: number;
}

interface RevisionRow {
  project_id: string;
  owner_id: string;
  cloud_revision: number;
  status: 'staged' | 'committed';
  published_at: string;
}

interface LeaseRow {
  project_id: string;
  owner_id: string;
  expected_base_revision: number;
  target_revision: number;
  status: string;
  expires_at: number;
}

interface ConflictRow {
  project_id: string;
  owner_id: string;
  local_revision: number;
  remote_revision: number;
}

interface SyncStateDeviceRow {
  project_id: string;
  user_id: string;
  device_id: string;
  last_synced_revision: number;
  last_synced_at: string | null;
  device_last_seen_at: string | null;
}

interface TombstoneRow {
  project_id: string;
  owner_id: string;
  base_revision: number | null;
  deleted_at: string;
  status: string;
}

interface ChunkSummaryRow {
  project_id: string;
  owner_id: string;
  cloud_revision: number;
  chunk_count: number;
  total_bytes: number;
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso || typeof iso !== 'string') return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Evaluates and optionally prunes historical D1 revisions and chunks while strictly
 * protecting current heads, one prior committed revision, active/unexpired leases,
 * unresolved conflicts, 30-day/90-day offline devices, and tombstone grace windows.
 */
export async function runRetentionCleanup(
  db: D1DatabaseLike,
  options: RetentionOptions = {}
): Promise<RetentionReport> {
  const dryRun = options.dryRun !== false; // Fail-safe default: dry-run unless explicitly false
  const batchSize = Math.max(1, Math.min(200, Math.floor(options.batchSize ?? DEFAULT_RETENTION_BATCH_SIZE)));
  const nowMs = options.nowMs ?? Date.now();
  const offlineGraceMs = options.offlineGraceMs ?? OFFLINE_DEVICE_GRACE_MS;
  const deviceActivityWindowMs = options.deviceActivityWindowMs ?? DEVICE_ACTIVITY_WINDOW_MS;
  const incompleteGraceMs = options.incompleteGraceMs ?? INCOMPLETE_PUBLICATION_GRACE_MS;
  const tombstoneGraceMs = options.tombstoneGraceMs ?? TOMBSTONE_CHUNK_GRACE_MS;

  const [projectsRes, revisionsRes, leasesRes, conflictsRes, syncStateRes, tombstonesRes, chunkSummaryRes] =
    await Promise.all([
      db.prepare('SELECT id, owner_id, cloud_revision FROM projects').all<ProjectRow>(),
      db
        .prepare(
          'SELECT project_id, owner_id, cloud_revision, status, published_at FROM project_revisions ORDER BY project_id, cloud_revision DESC'
        )
        .all<RevisionRow>(),
      db
        .prepare(
          'SELECT project_id, owner_id, expected_base_revision, target_revision, status, expires_at FROM sync_leases'
        )
        .all<LeaseRow>(),
      db
        .prepare(
          'SELECT project_id, owner_id, local_revision, remote_revision FROM sync_conflicts WHERE resolved_at IS NULL'
        )
        .all<ConflictRow>(),
      db
        .prepare(
          `SELECT s.project_id, s.user_id, s.device_id, s.last_synced_revision, s.last_synced_at, d.last_seen_at AS device_last_seen_at
           FROM sync_state s
           LEFT JOIN sync_devices d ON d.user_id = s.user_id AND d.id = s.device_id`
        )
        .all<SyncStateDeviceRow>(),
      db
        .prepare('SELECT project_id, owner_id, base_revision, deleted_at, status FROM tombstones')
        .all<TombstoneRow>(),
      db
        .prepare(
          `SELECT project_id, owner_id, cloud_revision, COUNT(*) AS chunk_count, COALESCE(SUM(length(chunk_data)), 0) AS total_bytes
           FROM project_chunks
           GROUP BY project_id, owner_id, cloud_revision`
        )
        .all<ChunkSummaryRow>(),
    ]);

  const projects = projectsRes.results ?? [];
  const revisions = revisionsRes.results ?? [];
  const leases = leasesRes.results ?? [];
  const conflicts = conflictsRes.results ?? [];
  const syncStates = syncStateRes.results ?? [];
  const tombstones = tombstonesRes.results ?? [];
  const chunkSummaries = chunkSummaryRes.results ?? [];

  const projectMap = new Map<string, ProjectRow>();
  for (const p of projects) {
    projectMap.set(`${p.owner_id}:${p.id}`, p);
  }

  const tombstoneMap = new Map<string, TombstoneRow>();
  for (const t of tombstones) {
    if (t.status === 'deleted') {
      tombstoneMap.set(`${t.owner_id}:${t.project_id}`, t);
    }
  }

  // Group committed revisions <= head per project to find the 1 prior committed revision
  const priorCommittedByProject = new Map<string, number>();
  for (const r of revisions) {
    if (r.status !== 'committed') continue;
    const key = `${r.owner_id}:${r.project_id}`;
    const proj = projectMap.get(key);
    if (!proj) continue;
    if (r.cloud_revision < proj.cloud_revision) {
      const existing = priorCommittedByProject.get(key);
      if (existing === undefined || r.cloud_revision > existing) {
        priorCommittedByProject.set(key, r.cloud_revision);
      }
    }
  }

  // Active or unexpired leases pin their project and revisions
  const activeLeaseProjects = new Set<string>();
  const pinnedLeaseRevisions = new Set<string>();
  for (const l of leases) {
    const isActiveOrUnexpired = l.status === 'active' || l.status === 'publishing' || l.expires_at > nowMs;
    if (isActiveOrUnexpired) {
      activeLeaseProjects.add(`${l.owner_id}:${l.project_id}`);
      pinnedLeaseRevisions.add(`${l.owner_id}:${l.project_id}:${l.target_revision}`);
      pinnedLeaseRevisions.add(`${l.owner_id}:${l.project_id}:${l.expected_base_revision}`);
    }
  }

  // Unresolved conflicts pin local_revision and remote_revision
  const pinnedConflictRevisions = new Set<string>();
  const unresolvedConflictProjects = new Set<string>();
  for (const c of conflicts) {
    unresolvedConflictProjects.add(`${c.owner_id}:${c.project_id}`);
    pinnedConflictRevisions.add(`${c.owner_id}:${c.project_id}:${c.local_revision}`);
    pinnedConflictRevisions.add(`${c.owner_id}:${c.project_id}:${c.remote_revision}`);
  }

  // Offline device grace: protect revisions >= MIN(last_synced_revision) for active/offline-grace devices
  const minDeviceRevByProject = new Map<string, number>();
  for (const s of syncStates) {
    const seenMs = parseIsoMs(s.device_last_seen_at);
    const syncedMs = parseIsoMs(s.last_synced_at);
    const withinDeviceWindow = seenMs !== null && nowMs - seenMs <= deviceActivityWindowMs;
    const withinOfflineGrace = syncedMs !== null && nowMs - syncedMs <= offlineGraceMs;
    if (withinDeviceWindow || withinOfflineGrace) {
      const key = `${s.user_id}:${s.project_id}`;
      const prev = minDeviceRevByProject.get(key);
      if (prev === undefined || s.last_synced_revision < prev) {
        minDeviceRevByProject.set(key, s.last_synced_revision);
      }
    }
  }

  const chunkMap = new Map<string, ChunkSummaryRow>();
  for (const cs of chunkSummaries) {
    chunkMap.set(`${cs.owner_id}:${cs.project_id}:${cs.cloud_revision}`, cs);
  }

  const protectedCounts = {
    currentHead: 0,
    previousCommitted: 0,
    activeLease: 0,
    unresolvedConflict: 0,
    offlineDeviceGrace: 0,
    incompleteGrace: 0,
    tombstoneGrace: 0,
  };

  const candidates = new Map<string, EligibleRevisionTarget>();
  const seenKeys = new Set<string>();

  // Evaluate all project_revisions
  for (const rev of revisions) {
    const projKey = `${rev.owner_id}:${rev.project_id}`;
    const revKey = `${rev.owner_id}:${rev.project_id}:${rev.cloud_revision}`;
    seenKeys.add(revKey);

    const proj = projectMap.get(projKey);
    const tomb = tombstoneMap.get(projKey);
    const chunkInfo = chunkMap.get(revKey);
    const chunkCount = Number(chunkInfo?.chunk_count ?? 0);
    const estimatedBytes = Number(chunkInfo?.total_bytes ?? 0);

    if (activeLeaseProjects.has(projKey) || pinnedLeaseRevisions.has(revKey)) {
      protectedCounts.activeLease++;
      continue;
    }

    if (pinnedConflictRevisions.has(revKey)) {
      protectedCounts.unresolvedConflict++;
      continue;
    }

    if (tomb) {
      const deletedMs = parseIsoMs(tomb.deleted_at);
      const withinTombGrace = deletedMs === null || nowMs - deletedMs < tombstoneGraceMs;
      if (withinTombGrace || unresolvedConflictProjects.has(projKey)) {
        protectedCounts.tombstoneGrace++;
        continue;
      }
      candidates.set(revKey, {
        projectId: rev.project_id,
        ownerId: rev.owner_id,
        cloudRevision: rev.cloud_revision,
        status: rev.status,
        chunkCount,
        estimatedBytes,
        reason: 'expired_tombstone_history',
      });
      continue;
    }

    // Incomplete or staged publication (not yet head)
    if (rev.status === 'staged' || (proj && rev.cloud_revision > proj.cloud_revision)) {
      const pubMs = parseIsoMs(rev.published_at);
      if (pubMs === null || nowMs - pubMs < incompleteGraceMs) {
        protectedCounts.incompleteGrace++;
        continue;
      }
      candidates.set(revKey, {
        projectId: rev.project_id,
        ownerId: rev.owner_id,
        cloudRevision: rev.cloud_revision,
        status: rev.status,
        chunkCount,
        estimatedBytes,
        reason: 'stale_incomplete_publication',
      });
      continue;
    }

    if (proj && rev.cloud_revision === proj.cloud_revision) {
      protectedCounts.currentHead++;
      continue;
    }

    if (priorCommittedByProject.get(projKey) === rev.cloud_revision) {
      protectedCounts.previousCommitted++;
      continue;
    }

    const minDeviceRev = minDeviceRevByProject.get(projKey);
    if (minDeviceRev !== undefined && rev.cloud_revision >= minDeviceRev) {
      protectedCounts.offlineDeviceGrace++;
      continue;
    }

    candidates.set(revKey, {
      projectId: rev.project_id,
      ownerId: rev.owner_id,
      cloudRevision: rev.cloud_revision,
      status: rev.status,
      chunkCount,
      estimatedBytes,
      reason: 'superseded_history',
    });
  }

  // Also check orphan chunk groups that have no project_revisions row (e.g. aborted lease chunks)
  for (const cs of chunkSummaries) {
    const revKey = `${cs.owner_id}:${cs.project_id}:${cs.cloud_revision}`;
    if (seenKeys.has(revKey)) continue;
    const projKey = `${cs.owner_id}:${cs.project_id}`;
    const proj = projectMap.get(projKey);

    if (activeLeaseProjects.has(projKey) || pinnedLeaseRevisions.has(revKey)) {
      protectedCounts.activeLease++;
      continue;
    }
    if (pinnedConflictRevisions.has(revKey)) {
      protectedCounts.unresolvedConflict++;
      continue;
    }
    if (proj && cs.cloud_revision === proj.cloud_revision) {
      protectedCounts.currentHead++;
      continue;
    }
    if (priorCommittedByProject.get(projKey) === cs.cloud_revision) {
      protectedCounts.previousCommitted++;
      continue;
    }

    const tomb = tombstoneMap.get(projKey);
    if (tomb) {
      const deletedMs = parseIsoMs(tomb.deleted_at);
      if (deletedMs === null || nowMs - deletedMs < tombstoneGraceMs) {
        protectedCounts.tombstoneGrace++;
        continue;
      }
    }

    candidates.set(revKey, {
      projectId: cs.project_id,
      ownerId: cs.owner_id,
      cloudRevision: cs.cloud_revision,
      status: 'orphan_chunks',
      chunkCount: Number(cs.chunk_count),
      estimatedBytes: Number(cs.total_bytes),
      reason: tomb ? 'expired_tombstone_history' : 'stale_incomplete_publication',
    });
  }

  const eligibleRevisions = Array.from(candidates.values()).slice(0, batchSize);
  const eligibleChunkCount = eligibleRevisions.reduce((sum, r) => sum + r.chunkCount, 0);
  const estimatedBytesFreed = eligibleRevisions.reduce((sum, r) => sum + r.estimatedBytes, 0);

  let deletedRevisionCount = 0;
  let deletedChunkCount = 0;

  if (!dryRun && eligibleRevisions.length > 0) {
    for (const target of eligibleRevisions) {
      // Conditionally fenced batch: re-verify no active/unexpired lease, no head match,
      // and no unresolved conflict at execution time so concurrent publication cannot be corrupted.
      const batchRes = await db.batch<{ meta?: { changes?: number } }>([
        db
          .prepare(
            `DELETE FROM project_chunks
             WHERE project_id = ?1
               AND owner_id = ?2
               AND cloud_revision = ?3
               AND NOT EXISTS (
                 SELECT 1 FROM projects p
                 WHERE p.id = ?1 AND p.owner_id = ?2 AND p.cloud_revision = ?3
                   AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.project_id = ?1 AND t.owner_id = ?2 AND t.status = 'deleted')
               )
               AND NOT EXISTS (
                 SELECT 1 FROM sync_leases l
                 WHERE l.project_id = ?1 AND (l.status IN ('active', 'publishing') OR l.expires_at > ?4)
               )
               AND NOT EXISTS (
                 SELECT 1 FROM sync_conflicts c
                 WHERE c.project_id = ?1 AND c.owner_id = ?2 AND c.resolved_at IS NULL
                   AND (c.local_revision = ?3 OR c.remote_revision = ?3)
               )`
          )
          .bind(target.projectId, target.ownerId, target.cloudRevision, nowMs),
        db
          .prepare(
            `DELETE FROM project_revisions
             WHERE project_id = ?1
               AND owner_id = ?2
               AND cloud_revision = ?3
               AND NOT EXISTS (
                 SELECT 1 FROM project_chunks pc
                 WHERE pc.project_id = ?1 AND pc.owner_id = ?2 AND pc.cloud_revision = ?3
               )
               AND NOT EXISTS (
                 SELECT 1 FROM projects p
                 WHERE p.id = ?1 AND p.owner_id = ?2 AND p.cloud_revision = ?3
                   AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.project_id = ?1 AND t.owner_id = ?2 AND t.status = 'deleted')
               )
               AND NOT EXISTS (
                 SELECT 1 FROM sync_leases l
                 WHERE l.project_id = ?1 AND (l.status IN ('active', 'publishing') OR l.expires_at > ?4)
               )
               AND NOT EXISTS (
                 SELECT 1 FROM sync_conflicts c
                 WHERE c.project_id = ?1 AND c.owner_id = ?2 AND c.resolved_at IS NULL
                   AND (c.local_revision = ?3 OR c.remote_revision = ?3)
               )`
          )
          .bind(target.projectId, target.ownerId, target.cloudRevision, nowMs),
      ]);

      deletedChunkCount += Number(batchRes[0]?.meta?.changes ?? 0);
      deletedRevisionCount += Number(batchRes[1]?.meta?.changes ?? 0);
    }
  }

  return {
    dryRun,
    evaluatedAt: new Date(nowMs).toISOString(),
    batchSize,
    totalProjectsScanned: projects.length,
    protectedCounts,
    eligibleRevisions,
    eligibleRevisionCount: eligibleRevisions.length,
    eligibleChunkCount,
    estimatedBytesFreed,
    deletedRevisionCount,
    deletedChunkCount,
  };
}
