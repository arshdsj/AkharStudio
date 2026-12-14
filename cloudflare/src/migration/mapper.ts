import { createHash } from 'crypto';
import {
  AppwriteChunkRow,
  AppwriteProject,
  AppwriteSnapshot,
  AppwriteSyncStateRow,
  D1ChunkRecord,
  D1ProjectRecord,
  D1ProjectRevisionRecord,
  D1SyncDeviceRecord,
  D1SyncStateRecord,
  D1TombstoneRecord,
  D1UserRecord,
  MigrationIssue,
  MigrationPlan,
  ProjectRevisionMappingSummary,
  SkippedRecord,
  SyntheticAccountPolicy,
  UserPolicyDecision,
} from './types';

const DEFAULT_SYNTHETIC_DOMAINS = ['akharstudio.local', 'example.com', 'example.invalid'];
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isSyntheticDomain(normalizedEmail: string, syntheticDomains: string[]): boolean {
  const atIdx = normalizedEmail.lastIndexOf('@');
  if (atIdx === -1) return false;
  const domain = normalizedEmail.slice(atIdx + 1);
  return syntheticDomains.some((d) => domain === d.toLowerCase());
}

export function isTombstoneProject(project: AppwriteProject): boolean {
  return Boolean(project.isArchived) && (project.description || '').trim() === '[DELETED]';
}

function computeSnapshotHash(
  snapshot: AppwriteSnapshot,
  options: {
    policy: SyntheticAccountPolicy;
    allowlistUserIds: string[];
    syntheticDomains: string[];
  }
): string {
  const hash = createHash('sha256');
  hash.update(
    JSON.stringify({
      sourceProjectId: snapshot.sourceProjectId,
      sourceDatabaseId: snapshot.sourceDatabaseId,
      policy: options.policy,
      allowlistUserIds: [...options.allowlistUserIds].sort(),
      syntheticDomains: [...options.syntheticDomains].sort(),
    })
  );

  const sortedUsers = [...snapshot.users].sort((a, b) => (a.$id || '').localeCompare(b.$id || ''));
  for (const u of sortedUsers) {
    hash.update(
      JSON.stringify([
        'U',
        u.$id,
        normalizeEmail(u.email || ''),
        u.name ?? null,
        Boolean(u.emailVerification),
        u.status !== false,
        u.registration,
        u.$updatedAt ?? null,
      ])
    );
  }

  const sortedProjects = [...snapshot.projects].sort((a, b) => (a.$id || '').localeCompare(b.$id || ''));
  for (const p of sortedProjects) {
    hash.update(
      JSON.stringify([
        'P',
        p.$id,
        p.ownerId,
        p.title,
        p.description ?? null,
        p.contentUpdatedAt ?? null,
        Boolean(p.isArchived),
        p.cloudRevision,
        p.headChecksum ? p.headChecksum.toLowerCase() : null,
        p.totalChunks ?? null,
        p.fenceEpoch ?? null,
        p.$createdAt,
        p.$updatedAt,
      ])
    );
  }

  const sortedSyncState = [...snapshot.syncState].sort((a, b) => (a.$id || '').localeCompare(b.$id || ''));
  for (const s of sortedSyncState) {
    hash.update(
      JSON.stringify([
        'S',
        s.$id,
        s.projectId,
        s.userId,
        s.deviceId,
        s.lastSyncedRevision,
        s.lastSyncedAt ?? null,
        s.fenceEpoch ?? null,
        s.headChecksum ? s.headChecksum.toLowerCase() : null,
        s.totalChunks ?? null,
      ])
    );
  }

  const sortedChunks = [...snapshot.chunks].sort((a, b) => (a.$id || '').localeCompare(b.$id || ''));
  for (const c of sortedChunks) {
    hash.update(
      JSON.stringify([
        'C',
        c.$id,
        c.ownerId,
        c.projectId,
        c.cloudRevision,
        c.chunkIndex,
        c.totalChunks,
        (c.checksum || '').toLowerCase(),
        c.createdAt,
      ])
    );
    hash.update(c.chunkData || '');
  }

  return hash.digest('hex');
}

export function planMigration(
  snapshot: AppwriteSnapshot,
  options: {
    policy: SyntheticAccountPolicy;
    allowlistUserIds?: string[];
    syntheticDomains?: string[];
  }
): MigrationPlan {
  const policy = options.policy;
  const syntheticDomains = (options.syntheticDomains || DEFAULT_SYNTHETIC_DOMAINS).map((d) =>
    d.trim().toLowerCase()
  );
  const allowlistIds = (options.allowlistUserIds || []).map((id) => id.trim()).filter(Boolean);
  const allowlist = new Set(allowlistIds);

  const issues: MigrationIssue[] = [];
  if (policy === 'allowlist' && allowlist.size === 0) {
    issues.push({
      severity: 'blocker',
      entity: 'user',
      sourceId: '(allowlist)',
      code: 'empty_allowlist',
      message: 'allowlist policy requires at least one non-empty user ID.',
    });
  }

  const userDecisions: UserPolicyDecision[] = [];
  const users: D1UserRecord[] = [];
  const seenUserIds = new Set<string>();
  const seenEmails = new Map<string, string>();
  const includedUserIds = new Set<string>();

  for (const u of snapshot.users) {
    if (!u.$id || !u.email) {
      issues.push({
        severity: 'blocker',
        entity: 'user',
        sourceId: u.$id || '(missing)',
        code: 'invalid_user_record',
        message: 'User record missing required $id or email.',
      });
      continue;
    }
    if (seenUserIds.has(u.$id)) {
      issues.push({
        severity: 'blocker',
        entity: 'user',
        sourceId: u.$id,
        code: 'duplicate_user_id',
        message: `Duplicate user ID: ${u.$id}`,
      });
      continue;
    }
    seenUserIds.add(u.$id);

    const normalizedEmail = normalizeEmail(u.email);
    const existingForEmail = seenEmails.get(normalizedEmail);
    if (existingForEmail && existingForEmail !== u.$id) {
      issues.push({
        severity: 'blocker',
        entity: 'user',
        sourceId: u.$id,
        code: 'duplicate_normalized_email',
        message: `Normalized email collision with user ${existingForEmail}`,
      });
      continue;
    }
    seenEmails.set(normalizedEmail, u.$id);

    let included = true;
    let reason = 'policy:all';

    if (policy === 'allowlist') {
      included = allowlist.has(u.$id);
      reason = included ? 'policy:allowlist:matched' : 'policy:allowlist:not_listed';
    } else if (policy === 'exclude-synthetic') {
      const synthetic = isSyntheticDomain(normalizedEmail, syntheticDomains);
      included = !synthetic;
      reason = synthetic ? 'policy:exclude-synthetic:synthetic_domain' : 'policy:exclude-synthetic:kept';
    }

    userDecisions.push({
      userId: u.$id,
      normalizedEmail,
      included,
      reason,
    });

    if (!included) {
      continue;
    }

    includedUserIds.add(u.$id);
    users.push({
      id: u.$id,
      email: normalizedEmail,
      name: u.name ?? null,
      emailVerification: u.emailVerification ? 1 : 0,
      status: u.status === false ? 'disabled' : 'active',
      createdAt: u.registration,
      updatedAt: u.$updatedAt || u.registration,
    });
  }

  for (const requestedId of allowlist) {
    if (!seenUserIds.has(requestedId)) {
      issues.push({
        severity: 'blocker',
        entity: 'user',
        sourceId: requestedId,
        code: 'allowlist_user_not_found',
        message: `Allowlist user ID ${requestedId} was not found in source snapshot.`,
      });
    }
  }

  // Projects & Tombstones
  const projects: D1ProjectRecord[] = [];
  const tombstones: D1TombstoneRecord[] = [];
  const projectById = new Map<string, AppwriteProject>();
  const seenProjectIds = new Set<string>();

  for (const p of snapshot.projects) {
    if (!p.$id || !p.ownerId || !p.title) {
      issues.push({
        severity: 'blocker',
        entity: 'project',
        sourceId: p.$id || '(missing)',
        code: 'invalid_project_record',
        message: 'Project record missing required $id, ownerId, or title.',
      });
      continue;
    }
    if (seenProjectIds.has(p.$id)) {
      issues.push({
        severity: 'blocker',
        entity: 'project',
        sourceId: p.$id,
        code: 'duplicate_project_id',
        message: `Duplicate project ID: ${p.$id}`,
      });
      continue;
    }
    seenProjectIds.add(p.$id);

    if (!includedUserIds.has(p.ownerId)) {
      issues.push({
        severity: 'blocker',
        entity: 'project',
        sourceId: p.$id,
        code: 'missing_owner_user',
        message: `Project owner ${p.ownerId} is missing or excluded by synthetic-account policy.`,
      });
      continue;
    }

    if (!Number.isInteger(p.cloudRevision) || p.cloudRevision < 1) {
      issues.push({
        severity: 'blocker',
        entity: 'project',
        sourceId: p.$id,
        code: 'invalid_cloud_revision',
        message: `Invalid cloudRevision (${p.cloudRevision}) on project ${p.$id}.`,
      });
      continue;
    }

    projectById.set(p.$id, p);
    projects.push({
      id: p.$id,
      ownerId: p.ownerId,
      title: p.title,
      description: p.description ?? null,
      contentUpdatedAt: p.contentUpdatedAt ?? null,
      isArchived: p.isArchived ? 1 : 0,
      cloudRevision: p.cloudRevision,
      headChecksum: p.headChecksum ? p.headChecksum.toLowerCase() : null,
      totalChunks: p.totalChunks ?? null,
      fenceEpoch: p.fenceEpoch ?? null,
      createdAt: p.$createdAt,
      updatedAt: p.$updatedAt,
    });
  }

  // Separate ds_* (device sync state) from cm_* (commit markers)
  const dsRows: AppwriteSyncStateRow[] = [];
  const cmRows: AppwriteSyncStateRow[] = [];
  const seenSyncStateIds = new Set<string>();

  for (const s of snapshot.syncState) {
    if (!s.$id || !s.projectId || !s.userId || !s.deviceId) {
      issues.push({
        severity: 'blocker',
        entity: 'sync_state',
        sourceId: s.$id || '(missing)',
        code: 'invalid_sync_state_record',
        message: 'sync_state row missing required $id, projectId, userId, or deviceId.',
      });
      continue;
    }
    if (seenSyncStateIds.has(s.$id)) {
      issues.push({
        severity: 'blocker',
        entity: 'sync_state',
        sourceId: s.$id,
        code: 'duplicate_sync_state_id',
        message: `Duplicate sync_state ID: ${s.$id}`,
      });
      continue;
    }
    seenSyncStateIds.add(s.$id);

    const parent = projectById.get(s.projectId);
    if (!parent) {
      issues.push({
        severity: 'blocker',
        entity: 'sync_state',
        sourceId: s.$id,
        code: 'missing_parent_project',
        message: `sync_state row references missing/excluded project ${s.projectId}.`,
      });
      continue;
    }
    if (s.userId !== parent.ownerId) {
      issues.push({
        severity: 'blocker',
        entity: 'sync_state',
        sourceId: s.$id,
        code: 'sync_state_owner_mismatch',
        message: `sync_state userId ${s.userId} does not match project owner ${parent.ownerId}.`,
      });
      continue;
    }

    if (s.$id.startsWith('cm_') || s.deviceId === '__SEALED__') {
      cmRows.push(s);
    } else {
      dsRows.push(s);
    }
  }

  const deviceByProject = new Map<string, string>();
  for (const ds of dsRows) {
    if (!deviceByProject.has(ds.projectId)) {
      deviceByProject.set(ds.projectId, ds.deviceId);
    }
  }

  for (const p of projects) {
    const raw = projectById.get(p.id)!;
    if (isTombstoneProject(raw)) {
      tombstones.push({
        projectId: p.id,
        ownerId: p.ownerId,
        deletedByDevice: deviceByProject.get(p.id) || 'migrated-appwrite',
        baseRevision: p.cloudRevision,
        deletedAt: p.contentUpdatedAt || p.updatedAt,
        status: 'deleted',
      });
    }
  }

  // Validate chunks and group by (projectId, cloudRevision)
  const chunks: D1ChunkRecord[] = [];
  const seenChunkIds = new Set<string>();
  const chunksByProjRev = new Map<string, AppwriteChunkRow[]>();

  for (const c of snapshot.chunks) {
    if (!c.$id || !c.projectId || !c.ownerId) {
      issues.push({
        severity: 'blocker',
        entity: 'chunk',
        sourceId: c.$id || '(missing)',
        code: 'invalid_chunk_record',
        message: 'Chunk missing required $id, projectId, or ownerId.',
      });
      continue;
    }
    if (seenChunkIds.has(c.$id)) {
      issues.push({
        severity: 'blocker',
        entity: 'chunk',
        sourceId: c.$id,
        code: 'duplicate_chunk_id',
        message: `Duplicate chunk ID: ${c.$id}`,
      });
      continue;
    }
    seenChunkIds.add(c.$id);

    const parent = projectById.get(c.projectId);
    if (!parent) {
      issues.push({
        severity: 'blocker',
        entity: 'chunk',
        sourceId: c.$id,
        code: 'missing_parent_project',
        message: `Chunk references missing/excluded project ${c.projectId}.`,
      });
      continue;
    }
    if (parent.ownerId !== c.ownerId) {
      issues.push({
        severity: 'blocker',
        entity: 'chunk',
        sourceId: c.$id,
        code: 'chunk_owner_mismatch',
        message: `Chunk owner ${c.ownerId} does not match project owner ${parent.ownerId}.`,
      });
      continue;
    }
    if (
      !Number.isInteger(c.cloudRevision) ||
      c.cloudRevision < 1 ||
      !Number.isInteger(c.chunkIndex) ||
      c.chunkIndex < 0 ||
      !Number.isInteger(c.totalChunks) ||
      c.totalChunks < 1 ||
      c.chunkIndex >= c.totalChunks ||
      typeof c.chunkData !== 'string' ||
      c.chunkData.length === 0 ||
      !SHA256_HEX_RE.test(c.checksum || '')
    ) {
      issues.push({
        severity: 'blocker',
        entity: 'chunk',
        sourceId: c.$id,
        code: 'chunk_constraint_violation',
        message: `Chunk ${c.$id} violates D1 CHECK constraints.`,
      });
      continue;
    }

    const key = `${c.projectId}:${c.cloudRevision}`;
    const list = chunksByProjRev.get(key) || [];
    list.push(c);
    chunksByProjRev.set(key, list);

    chunks.push({
      id: c.$id,
      ownerId: c.ownerId,
      projectId: c.projectId,
      cloudRevision: c.cloudRevision,
      chunkIndex: c.chunkIndex,
      totalChunks: c.totalChunks,
      chunkData: c.chunkData,
      checksum: c.checksum.toLowerCase(),
      createdAt: c.createdAt,
    });
  }

  // Reconcile chunk groups matching D1ChunkStorage.verifyRevisionChunks()
  const verifiedChunkCountByProjRev = new Map<string, { totalChunks: number; checksum: string }>();
  for (const [key, list] of chunksByProjRev.entries()) {
    list.sort((a, b) => a.chunkIndex - b.chunkIndex);
    const projectId = list[0].projectId;
    const cloudRevision = list[0].cloudRevision;
    const expectedTotal = list[0].totalChunks;
    const expectedChecksum = list[0].checksum.toLowerCase();

    let groupValid = list.length === expectedTotal;
    for (let i = 0; i < list.length; i++) {
      if (
        list[i].chunkIndex !== i ||
        list[i].totalChunks !== expectedTotal ||
        list[i].checksum.toLowerCase() !== expectedChecksum
      ) {
        groupValid = false;
        break;
      }
    }

    if (!groupValid) {
      issues.push({
        severity: 'blocker',
        entity: 'chunk',
        sourceId: key,
        code: 'inconsistent_chunk_set',
        message: `Revision ${key} has incomplete, duplicate, or out-of-order chunks (found ${list.length}, expected ${expectedTotal}).`,
      });
      continue;
    }

    const assembled = list.map((c) => c.chunkData).join('');
    let parsed: { projectId?: unknown; revision?: unknown; checksum?: unknown; project?: unknown };
    try {
      parsed = JSON.parse(assembled);
    } catch {
      issues.push({
        severity: 'blocker',
        entity: 'chunk',
        sourceId: key,
        code: 'corrupted_snapshot_json',
        message: `Assembled chunks for ${key} do not form valid JSON.`,
      });
      continue;
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.projectId !== projectId ||
      Number(parsed.revision) !== cloudRevision ||
      typeof parsed.checksum !== 'string' ||
      parsed.checksum.toLowerCase() !== expectedChecksum ||
      !parsed.project ||
      typeof parsed.project !== 'object'
    ) {
      issues.push({
        severity: 'blocker',
        entity: 'chunk',
        sourceId: key,
        code: 'checksum_payload_mismatch',
        message: `Assembled snapshot metadata does not match projectId, revision, or checksum on ${key}.`,
      });
      continue;
    }

    const computedProjectSha = createHash('sha256').update(JSON.stringify(parsed.project)).digest('hex');
    if (computedProjectSha !== expectedChecksum) {
      issues.push({
        severity: 'blocker',
        entity: 'chunk',
        sourceId: key,
        code: 'checksum_payload_mismatch',
        message: `Assembled project SHA-256 (${computedProjectSha}) mismatches chunk checksum (${expectedChecksum}) on ${key}.`,
      });
      continue;
    }

    verifiedChunkCountByProjRev.set(key, {
      totalChunks: expectedTotal,
      checksum: expectedChecksum,
    });
  }

  // Group commit markers by project
  const cmByProject = new Map<string, AppwriteSyncStateRow[]>();
  for (const cm of cmRows) {
    const arr = cmByProject.get(cm.projectId) || [];
    arr.push(cm);
    cmByProject.set(cm.projectId, arr);
  }

  // Reconcile project head & revision-history contiguity
  for (const p of projects) {
    const raw = projectById.get(p.id)!;
    const isDeleted = isTombstoneProject(raw);
    const projectCms = (cmByProject.get(p.id) || []).sort(
      (a, b) => a.lastSyncedRevision - b.lastSyncedRevision
    );

    if (isDeleted) {
      continue;
    }

    const headKey = `${p.id}:${p.cloudRevision}`;
    const headChunks = verifiedChunkCountByProjRev.get(headKey);
    if (!headChunks) {
      issues.push({
        severity: 'blocker',
        entity: 'project',
        sourceId: p.id,
        code: 'missing_head_chunks',
        message: `Active project ${p.id} head revision ${p.cloudRevision} is missing verified chunks.`,
      });
    } else {
      if (p.headChecksum && headChunks.checksum !== p.headChecksum.toLowerCase()) {
        issues.push({
          severity: 'blocker',
          entity: 'project',
          sourceId: p.id,
          code: 'head_checksum_mismatch',
          message: `Active project ${p.id} headChecksum (${p.headChecksum}) mismatches chunk checksum (${headChunks.checksum}).`,
        });
      }
      if (p.totalChunks !== null && p.totalChunks !== headChunks.totalChunks) {
        issues.push({
          severity: 'blocker',
          entity: 'project',
          sourceId: p.id,
          code: 'head_chunk_count_mismatch',
          message: `Active project ${p.id} totalChunks (${p.totalChunks}) mismatches verified chunks (${headChunks.totalChunks}).`,
        });
      }
    }

    if (projectCms.length > 0) {
      const seenRevs = new Set<number>();
      for (const cm of projectCms) {
        if (seenRevs.has(cm.lastSyncedRevision)) {
          issues.push({
            severity: 'blocker',
            entity: 'revision',
            sourceId: cm.$id,
            code: 'duplicate_commit_marker_revision',
            message: `Duplicate commit marker for ${p.id}:${cm.lastSyncedRevision}.`,
          });
        }
        seenRevs.add(cm.lastSyncedRevision);
      }

      const maxCmRev = projectCms[projectCms.length - 1].lastSyncedRevision;
      if (maxCmRev !== p.cloudRevision) {
        issues.push({
          severity: 'blocker',
          entity: 'project',
          sourceId: p.id,
          code: 'head_revision_mismatch',
          message: `Active project ${p.id} cloudRevision (${p.cloudRevision}) does not match latest commit marker (${maxCmRev}).`,
        });
      }

      for (let rev = 1; rev <= p.cloudRevision; rev++) {
        if (!seenRevs.has(rev)) {
          issues.push({
            severity: 'blocker',
            entity: 'revision',
            sourceId: `${p.id}:${rev}`,
            code: 'missing_historical_revision',
            message: `Active project ${p.id} is missing commit marker for historical revision ${rev}.`,
          });
        }
      }
    }
  }

  // Detect orphan chunk revisions on active projects without a matching commit marker
  const cmKeySet = new Set(cmRows.map((cm) => `${cm.projectId}:${cm.lastSyncedRevision}`));
  for (const key of verifiedChunkCountByProjRev.keys()) {
    const [pid] = key.split(':');
    const parent = projectById.get(pid);
    if (parent && !isTombstoneProject(parent) && !cmKeySet.has(key)) {
      issues.push({
        severity: 'blocker',
        entity: 'revision',
        sourceId: key,
        code: 'missing_commit_marker_for_chunks',
        message: `Active revision ${key} has chunks in source but no cm_* commit marker.`,
      });
    }
  }

  // Map cm_* rows -> project_revisions (never fabricating total_chunks or head_checksum)
  const revisions: D1ProjectRevisionRecord[] = [];
  const skippedDeletedByProject = new Map<string, number>();
  const skippedRecords: SkippedRecord[] = [];

  for (const d of userDecisions) {
    if (!d.included) {
      skippedRecords.push({
        entity: 'user',
        sourceId: d.userId,
        reason: d.reason,
      });
    }
  }

  for (const cm of cmRows) {
    const parent = projectById.get(cm.projectId)!;
    const key = `${cm.projectId}:${cm.lastSyncedRevision}`;
    const chunkInfo = verifiedChunkCountByProjRev.get(key);
    const isDeleted = isTombstoneProject(parent);

    if (!chunkInfo) {
      if (isDeleted && !cm.headChecksum) {
        skippedDeletedByProject.set(cm.projectId, (skippedDeletedByProject.get(cm.projectId) || 0) + 1);
        skippedRecords.push({
          entity: 'revision',
          sourceId: cm.$id,
          projectId: cm.projectId,
          reason: 'deleted_tombstone_purged_chunks_no_checksum',
        });
        continue;
      }
      issues.push({
        severity: 'blocker',
        entity: 'revision',
        sourceId: cm.$id,
        code: 'unreconcilable_commit_marker',
        message: `Commit marker ${cm.$id} (${key}) lacks verified chunks to establish total_chunks without fabrication.`,
      });
      continue;
    }

    if (cm.headChecksum && cm.headChecksum.toLowerCase() !== chunkInfo.checksum) {
      issues.push({
        severity: 'blocker',
        entity: 'revision',
        sourceId: cm.$id,
        code: 'commit_marker_checksum_mismatch',
        message: `Commit marker ${cm.$id} headChecksum mismatches verified chunks on ${key}.`,
      });
      continue;
    }

    revisions.push({
      projectId: cm.projectId,
      ownerId: parent.ownerId,
      cloudRevision: cm.lastSyncedRevision,
      headChecksum: (cm.headChecksum || chunkInfo.checksum).toLowerCase(),
      totalChunks: chunkInfo.totalChunks,
      deviceId: deviceByProject.get(cm.projectId) || 'migrated-appwrite',
      fenceEpoch: Math.max(1, Number(cm.fenceEpoch || parent.fenceEpoch || 1)),
      status: 'committed',
      publishId: `migrated_${cm.$id}`,
      publishedAt: cm.lastSyncedAt || cm.$updatedAt || cm.$createdAt || parent.updatedAt,
    });
  }

  // Map ds_* rows -> sync_devices + sync_state
  const devicesMap = new Map<string, D1SyncDeviceRecord>();
  const syncStates: D1SyncStateRecord[] = [];
  const seenDeviceProjectPairs = new Set<string>();

  for (const ds of dsRows) {
    const pairKey = `${ds.projectId}:${ds.userId}:${ds.deviceId}`;
    if (seenDeviceProjectPairs.has(pairKey)) {
      issues.push({
        severity: 'blocker',
        entity: 'sync_state',
        sourceId: ds.$id,
        code: 'duplicate_device_sync_state',
        message: `Duplicate ds_* row for (project, user, device) ${pairKey}.`,
      });
      continue;
    }
    seenDeviceProjectPairs.add(pairKey);

    const devKey = `${ds.userId}:${ds.deviceId}`;
    const seenAt = ds.lastSyncedAt || ds.$updatedAt || ds.$createdAt || new Date().toISOString();
    if (!devicesMap.has(devKey)) {
      devicesMap.set(devKey, {
        id: ds.deviceId,
        userId: ds.userId,
        deviceName: null,
        lastSeenAt: seenAt,
        createdAt: ds.$createdAt || seenAt,
      });
    }

    syncStates.push({
      id: ds.$id,
      projectId: ds.projectId,
      userId: ds.userId,
      deviceId: ds.deviceId,
      lastSyncedRevision: ds.lastSyncedRevision,
      lastSyncedAt: ds.lastSyncedAt ?? null,
      fenceEpoch: ds.fenceEpoch ?? null,
      headChecksum: ds.headChecksum ? ds.headChecksum.toLowerCase() : null,
      totalChunks: ds.totalChunks ?? null,
    });
  }

  const devices = Array.from(devicesMap.values());

  const projectSummaries: ProjectRevisionMappingSummary[] = projects.map((p) => {
    const pChunks = chunks.filter((c) => c.projectId === p.id);
    const pRevs = revisions.filter((r) => r.projectId === p.id);
    return {
      projectId: p.id,
      isTombstone: isTombstoneProject(projectById.get(p.id)!),
      cloudRevision: p.cloudRevision,
      commitMarkerCount: (cmByProject.get(p.id) || []).length,
      mappedRevisionsCount: pRevs.length,
      skippedDeletedRevisionsCount: skippedDeletedByProject.get(p.id) || 0,
      chunkCount: pChunks.length,
      chunkBytes: pChunks.reduce((acc, c) => acc + Buffer.byteLength(c.chunkData, 'utf8'), 0),
    };
  });

  const totalChunkBytes = chunks.reduce((acc, c) => acc + Buffer.byteLength(c.chunkData, 'utf8'), 0);
  const estimatedD1RowWrites =
    users.length * 2 +
    projects.length * 2 +
    tombstones.length * 2 +
    revisions.length * 3 +
    devices.length * 1 +
    syncStates.length * 3 +
    chunks.length * 4;

  return {
    snapshotHash: computeSnapshotHash(snapshot, {
      policy,
      allowlistUserIds: allowlistIds,
      syntheticDomains,
    }),
    policy,
    userDecisions,
    users,
    projects,
    tombstones,
    revisions,
    devices,
    syncStates,
    chunks,
    projectSummaries,
    skippedRecords,
    issues,
    counts: {
      sourceUsers: snapshot.users.length,
      sourceProjects: snapshot.projects.length,
      sourceSyncStateDs: dsRows.length,
      sourceSyncStateCm: cmRows.length,
      sourceChunks: snapshot.chunks.length,
      targetUsers: users.length,
      excludedUsers: snapshot.users.length - users.length,
      targetProjects: projects.length,
      targetTombstones: tombstones.length,
      targetRevisions: revisions.length,
      targetDevices: devices.length,
      targetSyncStates: syncStates.length,
      targetChunks: chunks.length,
      totalChunkBytes,
      estimatedD1RowWrites,
      estimatedStorageBytes: Math.ceil(totalChunkBytes * 1.15),
    },
  };
}
