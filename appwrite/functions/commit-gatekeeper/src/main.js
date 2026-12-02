import crypto from 'crypto';
import { Client, TablesDB, Query, Permission, Role } from 'node-appwrite';

const SEALED_MARKER = '__SEALED__';
const PUBLISHING_PREFIX = '__PUBLISHING__:';
const CLEANING_PREFIX = '__CLEANING__:';
const MAX_CHUNKS_PER_BATCH = 25;
const CLEANUP_BATCH_SIZE = 25;
export const CURRENT_SYNC_PROTOCOL_VERSION = 1;
export const MIN_SUPPORTED_SYNC_PROTOCOL_VERSION = 1;
export const MAX_SUPPORTED_SYNC_PROTOCOL_VERSION = 1;

export function validateSyncProtocolVersion(payload) {
  const raw = payload?.syncProtocolVersion;
  if (raw === undefined || raw === null || raw === '') {
    return {
      ok: false,
      status: 426,
      body: {
        success: false,
        code: 'sync_protocol_version_required',
        error: `Client syncProtocolVersion is required. Supported protocol versions: ${MIN_SUPPORTED_SYNC_PROTOCOL_VERSION}-${MAX_SUPPORTED_SYNC_PROTOCOL_VERSION}.`,
        minSupportedProtocolVersion: MIN_SUPPORTED_SYNC_PROTOCOL_VERSION,
        maxSupportedProtocolVersion: MAX_SUPPORTED_SYNC_PROTOCOL_VERSION,
        currentProtocolVersion: CURRENT_SYNC_PROTOCOL_VERSION,
      },
    };
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    return {
      ok: false,
      status: 400,
      body: {
        success: false,
        code: 'invalid_sync_protocol_version',
        error: `Malformed syncProtocolVersion (${String(raw)}). Expected a positive integer.`,
        minSupportedProtocolVersion: MIN_SUPPORTED_SYNC_PROTOCOL_VERSION,
        maxSupportedProtocolVersion: MAX_SUPPORTED_SYNC_PROTOCOL_VERSION,
        currentProtocolVersion: CURRENT_SYNC_PROTOCOL_VERSION,
      },
    };
  }
  if (raw < MIN_SUPPORTED_SYNC_PROTOCOL_VERSION) {
    return {
      ok: false,
      status: 426,
      body: {
        success: false,
        code: 'sync_protocol_upgrade_required',
        error: `Client syncProtocolVersion ${raw} is no longer supported (minimum supported: ${MIN_SUPPORTED_SYNC_PROTOCOL_VERSION}). Please update Akhar Studio.`,
        minSupportedProtocolVersion: MIN_SUPPORTED_SYNC_PROTOCOL_VERSION,
        maxSupportedProtocolVersion: MAX_SUPPORTED_SYNC_PROTOCOL_VERSION,
        currentProtocolVersion: CURRENT_SYNC_PROTOCOL_VERSION,
      },
    };
  }
  if (raw > MAX_SUPPORTED_SYNC_PROTOCOL_VERSION) {
    return {
      ok: false,
      status: 426,
      body: {
        success: false,
        code: 'sync_protocol_unsupported',
        error: `Client syncProtocolVersion ${raw} is newer than server supported version ${MAX_SUPPORTED_SYNC_PROTOCOL_VERSION}.`,
        minSupportedProtocolVersion: MIN_SUPPORTED_SYNC_PROTOCOL_VERSION,
        maxSupportedProtocolVersion: MAX_SUPPORTED_SYNC_PROTOCOL_VERSION,
        currentProtocolVersion: CURRENT_SYNC_PROTOCOL_VERSION,
      },
    };
  }
  return { ok: true, version: raw };
}

/**
 * Deterministic 35-character Appwrite-compliant row ID generators (<= 36 chars).
 * Must match src/main/cloud/AppwriteSyncManager.ts identically.
 */
export function commitTokenRowId(projectId, targetRevision, epoch) {
  const hash = crypto
    .createHash('sha256')
    .update(`${String(projectId)}:r${Number(targetRevision)}:e${Number(epoch)}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `cm_${hash}`;
}

export function deviceSyncRowId(deviceId, projectId) {
  const hash = crypto
    .createHash('sha256')
    .update(`${String(deviceId)}:${String(projectId)}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `ds_${hash}`;
}

export function chunkRowId(projectId, cloudRevision, chunkIndex) {
  const hash = crypto
    .createHash('sha256')
    .update(`${String(projectId)}:r${Number(cloudRevision)}:c${Number(chunkIndex)}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `ck_${hash}`;
}

function isPublishingDevice(deviceId) {
  return typeof deviceId === 'string' && deviceId.startsWith(PUBLISHING_PREFIX);
}

function publishingOwnerDevice(deviceId) {
  return isPublishingDevice(deviceId) ? deviceId.slice(PUBLISHING_PREFIX.length) : null;
}

function isCleaningDevice(deviceId) {
  return typeof deviceId === 'string' && deviceId.startsWith(CLEANING_PREFIX);
}

function cleaningOwnerDevice(deviceId) {
  if (!isCleaningDevice(deviceId)) return null;
  const suffix = deviceId.slice(CLEANING_PREFIX.length);
  return suffix.length > 0 ? suffix : null;
}

/**
 * Stage B + Stage C of lease supersession:
 * Deletes all stale uncommitted chunks for (projectId, targetRevision, authUserId) in
 * bounded 26-op transactions (1 sync_state write fence + up to 25 chunk deletes),
 * then atomically transitions _e<cleanupEpoch> (__CLEANING__:<deviceId>) to
 * _e<cleanupEpoch + 1> (<deviceId>).
 */
async function cleanupStaleChunksAndFinalizeLease({
  tables,
  databaseId,
  projectId,
  targetRevision,
  authUserId,
  deviceId,
  tokenRowId,
  cleanupEpoch,
  boundChecksum,
  boundTotalChunks,
}) {
  const cleaningMarker = `${CLEANING_PREFIX}${deviceId}`;
  const finalEpoch = cleanupEpoch + 1;
  const finalRowId = commitTokenRowId(projectId, targetRevision, finalEpoch);

  const checkPostConflictState = async () => {
    const latest = await findLatestEpochToken(tables, databaseId, projectId, targetRevision);
    if (!latest) {
      return { status: 'conflict', code: 'lease_conflict', error: 'Lease disappeared during cleanup.' };
    }
    if (latest.row.userId !== authUserId) {
      return { status: 'forbidden', code: 'forbidden', error: 'Commit token belongs to another user.' };
    }
    if (
      latest.epoch === finalEpoch &&
      latest.row.deviceId === deviceId &&
      !hasManifestMismatch(latest.row, true, boundChecksum, boundTotalChunks)
    ) {
      return { status: 'already_finalized', finalizedEpoch: finalEpoch };
    }
    if (
      latest.epoch === cleanupEpoch &&
      latest.row.deviceId === cleaningMarker &&
      !hasManifestMismatch(latest.row, true, boundChecksum, boundTotalChunks)
    ) {
      return { status: 'still_cleaning' };
    }
    return {
      status: 'conflict',
      code: 'supersede_race_lost',
      error: `Cleanup fence lost: active epoch is now ${latest.epoch} (${latest.row.deviceId}).`,
    };
  };

  let deletedCount = 0;
  let iterations = 0;
  while (true) {
    iterations++;
    if (iterations > 1000) {
      throw new Error(`Exceeded maximum stale-chunk cleanup iterations for ${projectId} r${targetRevision}`);
    }

    // Verify cleanup token row is still active with exact __CLEANING__:<deviceId> marker before querying
    let currentToken;
    try {
      currentToken = await tables.getRow(databaseId, 'sync_state', tokenRowId);
    } catch (err) {
      if (err?.code === 404 || err?.status === 404) {
        const postState = await checkPostConflictState();
        if (postState.status === 'already_finalized') {
          return { finalizedEpoch: postState.finalizedEpoch, deletedCount, alreadyFinalized: true };
        }
        const conflictErr = new Error(postState.error || 'Cleanup token no longer active.');
        conflictErr.code = postState.status === 'forbidden' ? 403 : 409;
        conflictErr.gatekeeperCode = postState.code;
        throw conflictErr;
      }
      throw err;
    }

    if (
      currentToken.userId !== authUserId ||
      currentToken.deviceId !== cleaningMarker ||
      Number(currentToken.fenceEpoch) !== cleanupEpoch
    ) {
      const conflictErr = new Error('Cleanup token state no longer matches expected __CLEANING__ marker.');
      conflictErr.code = 409;
      conflictErr.gatekeeperCode = 'supersede_race_lost';
      throw conflictErr;
    }

    const page = await tables.listRows(databaseId, 'project_chunks', [
      Query.equal('projectId', projectId),
      Query.equal('cloudRevision', targetRevision),
      Query.equal('ownerId', authUserId),
      Query.limit(CLEANUP_BATCH_SIZE),
    ]);
    const batch = (page?.rows || []).slice(0, CLEANUP_BATCH_SIZE);
    if (batch.length === 0) {
      break;
    }

    // Fenced Stage B transaction: 1 write fence on _e<cleanupEpoch> + up to 25 chunk deletes (max 26 ops)
    const delTx = await tables.createTransaction();
    try {
      await tables.createOperations({
        transactionId: delTx.$id,
        operations: [
          {
            action: 'update',
            databaseId,
            tableId: 'sync_state',
            rowId: tokenRowId,
            data: {
              deviceId: cleaningMarker,
            },
            permissions: [],
          },
          ...batch.map((chunkRow) => ({
            action: 'delete',
            databaseId,
            tableId: 'project_chunks',
            rowId: chunkRow.$id,
          })),
        ],
      });
      const committedDel = await tables.updateTransaction({ transactionId: delTx.$id, commit: true });
      if (committedDel?.status !== 'committed') {
        throw new Error(`Stale-chunk cleanup transaction did not commit (status: ${committedDel?.status || 'unknown'})`);
      }
      deletedCount += batch.length;
    } catch (delErr) {
      await tables.updateTransaction({ transactionId: delTx.$id, rollback: true }).catch(() => {});
      if (delErr?.code === 404 || delErr?.status === 404 || delErr?.code === 409 || delErr?.status === 409) {
        const postState = await checkPostConflictState();
        if (postState.status === 'already_finalized') {
          return { finalizedEpoch: postState.finalizedEpoch, deletedCount, alreadyFinalized: true };
        }
        if (postState.status === 'still_cleaning') {
          // Overlapping cleanup worker deleted some rows in this batch; re-query remaining rows safely
          continue;
        }
        const conflictErr = new Error(postState.error || 'Cleanup fence lost during batch deletion.');
        conflictErr.code = postState.status === 'forbidden' ? 403 : 409;
        conflictErr.gatekeeperCode = postState.code;
        throw conflictErr;
      }
      throw delErr;
    }
  }

  // Stage C: Atomic 2-op epoch transition (_e<cleanupEpoch> -> _e<cleanupEpoch + 1>)
  const finTx = await tables.createTransaction();
  try {
    await tables.createOperations({
      transactionId: finTx.$id,
      operations: [
        {
          action: 'delete',
          databaseId,
          tableId: 'sync_state',
          rowId: tokenRowId,
        },
        {
          action: 'create',
          databaseId,
          tableId: 'sync_state',
          rowId: finalRowId,
          data: {
            deviceId,
            userId: authUserId,
            projectId,
            lastSyncedRevision: targetRevision,
            lastSyncedAt: new Date().toISOString(),
            fenceEpoch: finalEpoch,
            headChecksum: boundChecksum,
            totalChunks: boundTotalChunks,
          },
          permissions: [],
        },
      ],
    });
    const committedFin = await tables.updateTransaction({ transactionId: finTx.$id, commit: true });
    if (committedFin?.status !== 'committed') {
      throw new Error(`Cleanup finalisation transaction did not commit (status: ${committedFin?.status || 'unknown'})`);
    }
    return { finalizedEpoch: finalEpoch, deletedCount, alreadyFinalized: false };
  } catch (finErr) {
    await tables.updateTransaction({ transactionId: finTx.$id, rollback: true }).catch(() => {});
    if (finErr?.code === 404 || finErr?.status === 404 || finErr?.code === 409 || finErr?.status === 409) {
      const postState = await checkPostConflictState();
      if (postState.status === 'already_finalized') {
        return { finalizedEpoch: postState.finalizedEpoch, deletedCount, alreadyFinalized: true };
      }
      const conflictErr = new Error(postState.error || 'Concurrent finalisation or supersession won the epoch transition.');
      conflictErr.code = postState.status === 'forbidden' ? 403 : 409;
      conflictErr.gatekeeperCode = postState.code;
      throw conflictErr;
    }
    throw finErr;
  }
}

/**
 * Bounded, retryable chunk cleanup for already-tombstoned deleted projects.
 * Verifies ownership and [DELETED] tombstone state before every batch of <= 25 deletes.
 */
async function cleanupDeletedProjectChunks({ tables, databaseId, projectId, authUserId }) {
  let deletedCount = 0;
  let iterations = 0;
  while (true) {
    iterations++;
    if (iterations > 1000) {
      throw new Error(`Exceeded maximum deleted-project chunk cleanup iterations for ${projectId}`);
    }

    const proj = await tables.getRow(databaseId, 'projects', projectId);
    if (
      !proj ||
      proj.ownerId !== authUserId ||
      !Boolean(proj.isArchived) ||
      !String(proj.description || '').includes('[DELETED]')
    ) {
      const err = new Error(`Project ${projectId} is not safely tombstoned for chunk cleanup.`);
      err.code = proj && proj.ownerId !== authUserId ? 403 : 409;
      err.gatekeeperCode = proj && proj.ownerId !== authUserId ? 'forbidden' : 'not_tombstoned';
      throw err;
    }

    const page = await tables.listRows(databaseId, 'project_chunks', [
      Query.equal('projectId', projectId),
      Query.equal('ownerId', authUserId),
      Query.limit(CLEANUP_BATCH_SIZE),
    ]);
    const batch = (page?.rows || []).slice(0, CLEANUP_BATCH_SIZE);
    if (batch.length === 0) {
      break;
    }

    const delTx = await tables.createTransaction();
    try {
      await tables.createOperations({
        transactionId: delTx.$id,
        operations: batch.map((chunkRow) => ({
          action: 'delete',
          databaseId,
          tableId: 'project_chunks',
          rowId: chunkRow.$id,
        })),
      });
      const committed = await tables.updateTransaction({ transactionId: delTx.$id, commit: true });
      if (committed?.status !== 'committed') {
        throw new Error(`Deleted-project chunk cleanup transaction did not commit (status: ${committed?.status || 'unknown'})`);
      }
      deletedCount += batch.length;
    } catch (delErr) {
      await tables.updateTransaction({ transactionId: delTx.$id, rollback: true }).catch(() => {});
      if (delErr?.code === 404 || delErr?.status === 404 || delErr?.code === 409 || delErr?.status === 409) {
        // Concurrent delete_project may have already deleted rows in this batch; re-query remaining rows
        continue;
      }
      throw delErr;
    }
  }
  return deletedCount;
}

function isValidSha256(val) {
  return typeof val === 'string' && /^[a-f0-9]{64}$/i.test(val.trim());
}

function parsePositiveInt(val) {
  if (typeof val === 'boolean' || val === null || val === undefined || val === '') return NaN;
  const num = Number(val);
  return Number.isInteger(num) && num >= 1 ? num : NaN;
}

function hasManifestMismatch(leaseRow, hasManifest, boundChecksum, boundTotalChunks) {
  if (!hasManifest) return false;
  if (!leaseRow.headChecksum && (leaseRow.totalChunks === undefined || leaseRow.totalChunks === null)) {
    return false;
  }
  return Boolean(
    (leaseRow.headChecksum && leaseRow.headChecksum !== boundChecksum) ||
    (leaseRow.totalChunks !== undefined && leaseRow.totalChunks !== null && Number(leaseRow.totalChunks) !== boundTotalChunks)
  );
}

/**
 * Finds the highest existing epoch row for a revision, tolerating deleted prior
 * uploading epochs (e.g., when publish Stage 1 deleted _e1 and created _e2).
 */
async function findLatestEpochToken(tables, databaseId, projectId, targetRevision) {
  const res = await tables.listRows(databaseId, 'sync_state', [
    Query.equal('projectId', projectId),
    Query.equal('lastSyncedRevision', targetRevision),
    Query.limit(100),
  ]);
  const rows = res?.rows || [];
  let latest = null;
  for (const row of rows) {
    const epoch = Number(row.fenceEpoch);
    if (!Number.isInteger(epoch) || epoch < 1) continue;
    const expectedId = commitTokenRowId(projectId, targetRevision, epoch);
    if (row.$id !== expectedId) continue;
    if (!latest || epoch > latest.epoch) {
      latest = { epoch, row, rowId: expectedId };
    }
  }
  return latest;
}

/**
 * Authoritative server-side commit fencing, chunk upload, & publication gatekeeper for Akhar Studio.
 */
export async function handleCommitGatekeeper({ req, res, tables, databaseId = 'akhar-main', log = console.log, error = console.error }) {
  const authUserId = req.headers?.['x-appwrite-user-id'] || req.headers?.['X-Appwrite-User-Id'];
  if (!authUserId || typeof authUserId !== 'string' || authUserId.trim().length === 0) {
    return res.json({ success: false, code: 'unauthorized', error: 'Authenticated Appwrite user required.' }, 401);
  }

  let payload;
  try {
    payload = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  } catch {
    return res.json({ success: false, code: 'invalid_json', error: 'Invalid JSON request body.' }, 400);
  }

  // Reject any attempt to forge caller identity in the request body
  if (
    (payload.userId && payload.userId !== authUserId) ||
    (payload.ownerId && payload.ownerId !== authUserId)
  ) {
    return res.json({
      success: false,
      code: 'identity_mismatch',
      error: 'Forged userId/ownerId in payload does not match authenticated caller.',
    }, 403);
  }

  // Central protocol compatibility enforcement before any project inspection or mutation
  const protoCheck = validateSyncProtocolVersion(payload);
  if (!protoCheck.ok) {
    return res.json(protoCheck.body, protoCheck.status);
  }

  const { action, projectId, deviceId } = payload;
  if (!action || !projectId || !deviceId) {
    return res.json({ success: false, code: 'bad_request', error: 'Missing required fields: action, projectId, deviceId.' }, 400);
  }

  const ownerPerms = [
    Permission.read(Role.user(authUserId)),
  ];

  // Fetch existing project row (if any) and verify ownership
  let remoteProject = null;
  try {
    remoteProject = await tables.getRow(databaseId, 'projects', projectId);
  } catch (err) {
    if (err?.code !== 404 && err?.status !== 404) {
      error(`Failed to read project ${projectId}: ${err?.message || err}`);
      return res.json({ success: false, code: 'internal_error', error: 'Failed to inspect project.' }, 500);
    }
  }

  if (remoteProject && remoteProject.ownerId !== authUserId) {
    return res.json({ success: false, code: 'forbidden', error: 'Access denied: project belongs to another user.' }, 403);
  }

  const expectedBaseRevision = Number(payload.expectedBaseRevision ?? 0);
  if (!Number.isInteger(expectedBaseRevision) || expectedBaseRevision < 0) {
    return res.json({ success: false, code: 'invalid_revision', error: 'Invalid expectedBaseRevision.' }, 400);
  }

  const nowIso = new Date().toISOString();

  // --- DELETE_PROJECT ---
  if (action === 'delete_project') {
    // Idempotency check BEFORE stale_base_revision rejection
    if (!remoteProject) {
      return res.json({ success: true, alreadyDeleted: true, cloudRevision: 0, cleanedChunks: 0 });
    }
    if (Boolean(remoteProject.isArchived) && String(remoteProject.description || '').includes('[DELETED]')) {
      try {
        await tables.updateRow(databaseId, 'projects', projectId, {}, ownerPerms);
      } catch (permErr) {
        error(`Failed to re-apply owner permissions to deleted projects/${projectId}: ${permErr?.message || permErr}`);
        return res.json({
          success: false,
          committed: true,
          code: 'permission_update_failed',
          error: 'Project deleted, but applying project row permissions failed.',
        }, 500);
      }
      const cleanedChunks = await cleanupDeletedProjectChunks({
        tables,
        databaseId,
        projectId,
        authUserId,
      });
      return res.json({
        success: true,
        alreadyDeleted: true,
        cloudRevision: Number(remoteProject.cloudRevision) || 0,
        cleanedChunks,
      });
    }

    const currentHeadRev = Number(remoteProject.cloudRevision) || 0;
    if (currentHeadRev !== expectedBaseRevision) {
      return res.json({
        success: false,
        code: 'stale_base_revision',
        error: `Stale base revision: cloud head is at ${currentHeadRev}, expected ${expectedBaseRevision}.`,
        currentHeadRevision: currentHeadRev,
      }, 409);
    }

    const targetRevision = expectedBaseRevision + 1;
    const latest = await findLatestEpochToken(tables, databaseId, projectId, targetRevision);
    if (latest) {
      if (latest.row.userId !== authUserId) {
        return res.json({ success: false, code: 'forbidden', error: 'Commit token belongs to another user.' }, 403);
      }
      if (latest.row.deviceId === SEALED_MARKER) {
        return res.json({
          success: false,
          code: 'already_published',
          error: `Revision ${targetRevision} is already sealed and published.`,
        }, 409);
      }
    }

    const sealEpoch = latest ? latest.epoch + 1 : 1;
    const sealRowId = commitTokenRowId(projectId, targetRevision, sealEpoch);
    const deviceSyncId = deviceSyncRowId(deviceId, projectId);

    const tx = await tables.createTransaction();
    try {
      const operations = [];
      if (latest) {
        operations.push({
          action: 'delete',
          databaseId,
          tableId: 'sync_state',
          rowId: latest.rowId,
        });
      }
      operations.push(
        {
          action: 'create',
          databaseId,
          tableId: 'sync_state',
          rowId: sealRowId,
          data: {
            deviceId: SEALED_MARKER,
            userId: authUserId,
            projectId,
            lastSyncedRevision: targetRevision,
            lastSyncedAt: nowIso,
            fenceEpoch: sealEpoch,
          },
          permissions: [],
        },
        {
          action: 'update',
          databaseId,
          tableId: 'projects',
          rowId: projectId,
          data: {
            ownerId: authUserId,
            title: remoteProject.title,
            description: '[DELETED]',
            contentUpdatedAt: nowIso,
            isArchived: true,
            cloudRevision: targetRevision,
            headChecksum: null,
            totalChunks: 0,
            fenceEpoch: sealEpoch,
          },
          permissions: ownerPerms,
        },
        {
          action: 'upsert',
          databaseId,
          tableId: 'sync_state',
          rowId: deviceSyncId,
          data: {
            deviceId,
            userId: authUserId,
            projectId,
            lastSyncedRevision: targetRevision,
            lastSyncedAt: nowIso,
            fenceEpoch: sealEpoch,
          },
          permissions: [],
        }
      );

      await tables.createOperations({ transactionId: tx.$id, operations });
      const committedTx = await tables.updateTransaction({ transactionId: tx.$id, commit: true });
      if (committedTx?.status !== 'committed') {
        return res.json({
          success: false,
          code: 'transaction_not_committed',
          error: `Delete transaction did not reach committed state (status: ${committedTx?.status || 'unknown'}).`,
          transactionStatus: committedTx?.status || 'unknown',
        }, 500);
      }
    } catch (txErr) {
      await tables.updateTransaction({ transactionId: tx.$id, rollback: true }).catch(() => {});
      const errMsg = String(txErr?.message || '');
      const isConflictOrExpired =
        txErr?.code === 409 ||
        txErr?.status === 409 ||
        txErr?.code === 404 ||
        txErr?.status === 404 ||
        txErr?.type === 'transaction_expired' ||
        errMsg.includes('already exists') ||
        errMsg.includes('conflict') ||
        errMsg.includes('expired');

      if (isConflictOrExpired) {
        return res.json({
          success: false,
          code: 'stale_fence_epoch',
          error: `Atomic deletion rejected: revision ${targetRevision} was superseded or conflicted during commit.`,
        }, 409);
      }
      error(`Transaction failed during delete_project for ${projectId}: ${errMsg}`);
      return res.json({
        success: false,
        code: 'transaction_failed',
        error: 'Atomic deletion transaction failed and was rolled back.',
      }, 500);
    }

    try {
      await tables.updateRow(databaseId, 'projects', projectId, {}, ownerPerms);
    } catch (permErr) {
      error(`Failed to apply owner permissions to deleted projects/${projectId}: ${permErr?.message || permErr}`);
      return res.json({
        success: false,
        committed: true,
        code: 'permission_update_failed',
        error: 'Project deleted, but applying project row permissions failed.',
      }, 500);
    }

    const cleanedChunks = await cleanupDeletedProjectChunks({
      tables,
      databaseId,
      projectId,
      authUserId,
    });

    log(`Deleted ${projectId} at revision ${targetRevision} (epoch ${sealEpoch}) by ${deviceId}, cleaned ${cleanedChunks} chunks`);
    return res.json({
      success: true,
      cloudRevision: targetRevision,
      fenceEpoch: sealEpoch,
      alreadyDeleted: false,
      cleanedChunks,
    });
  }

  // All remaining actions require sequential targetRevision === expectedBaseRevision + 1
  const targetRevision = Number(payload.targetRevision);
  if (!Number.isInteger(targetRevision) || targetRevision < 1) {
    return res.json({ success: false, code: 'invalid_revision', error: 'Invalid targetRevision or expectedBaseRevision.' }, 400);
  }
  if (targetRevision !== expectedBaseRevision + 1) {
    return res.json({
      success: false,
      code: 'non_sequential_revision',
      error: `Revision must advance sequentially: expected targetRevision ${expectedBaseRevision + 1}, got ${targetRevision}.`,
    }, 409);
  }

  if (remoteProject) {
    if (Boolean(remoteProject.isArchived) || String(remoteProject.description || '').includes('[DELETED]')) {
      return res.json({
        success: false,
        code: 'project_deleted',
        error: `Project ${projectId} has been deleted/archived and cannot be modified or republished.`,
      }, 409);
    }
    const currentHeadRev = Number(remoteProject.cloudRevision) || 0;
    if (currentHeadRev !== expectedBaseRevision) {
      return res.json({
        success: false,
        code: 'stale_base_revision',
        error: `Stale base revision: cloud head is at ${currentHeadRev}, expected ${expectedBaseRevision}.`,
        currentHeadRevision: currentHeadRev,
      }, 409);
    }
  } else if (expectedBaseRevision !== 0) {
    return res.json({
      success: false,
      code: 'project_not_found',
      error: `Project ${projectId} does not exist remotely for base revision ${expectedBaseRevision}.`,
    }, 404);
  }

  // --- ACQUIRE_LEASE ---
  if (action === 'acquire_lease') {
    const allowTakeover = Boolean(payload.takeover);
    const supersedeManifest = Boolean(payload.supersedeManifest);
    if (allowTakeover && supersedeManifest) {
      return res.json({
        success: false,
        code: 'invalid_lease_request',
        error: 'Cannot combine takeover and supersedeManifest in a single acquire_lease request.',
      }, 400);
    }
    // Temporary migration compatibility: pre-5.2.2 clients omit headChecksum/totalChunks on acquire_lease.
    // Once Phase 5.2.2 clients are rolled out, manifest fields should be unconditionally required here.
    const hasManifest = payload.headChecksum !== undefined || payload.totalChunks !== undefined;
    let boundChecksum = null;
    let boundTotalChunks = null;

    if (hasManifest) {
      if (!isValidSha256(payload.headChecksum)) {
        return res.json({
          success: false,
          code: 'invalid_manifest',
          error: 'headChecksum must be a valid 64-character hexadecimal SHA-256.',
        }, 400);
      }
      const parsedTotal = parsePositiveInt(payload.totalChunks);
      if (!Number.isInteger(parsedTotal)) {
        return res.json({
          success: false,
          code: 'invalid_manifest',
          error: 'totalChunks must be a positive integer.',
        }, 400);
      }
      boundChecksum = payload.headChecksum.trim();
      boundTotalChunks = parsedTotal;
    }

    if (supersedeManifest && !hasManifest) {
      return res.json({
        success: false,
        code: 'invalid_manifest',
        error: 'supersedeManifest requires valid headChecksum and totalChunks.',
      }, 400);
    }

    const e1RowId = commitTokenRowId(projectId, targetRevision, 1);

    if (!allowTakeover) {
      // Check if an epoch already exists (including e2+ when e1 was deleted by a prior publish lock)
      const existingLatest = await findLatestEpochToken(tables, databaseId, projectId, targetRevision);
      if (!existingLatest) {
        if (supersedeManifest) {
          return res.json({
            success: false,
            code: 'supersede_race_lost',
            error: `No active lease found to supersede for ${projectId} r${targetRevision}.`,
          }, 409);
        }
        try {
          await tables.createRow(
            databaseId,
            'sync_state',
            e1RowId,
            {
              deviceId,
              userId: authUserId,
              projectId,
              lastSyncedRevision: targetRevision,
              lastSyncedAt: nowIso,
              fenceEpoch: 1,
              ...(hasManifest ? { headChecksum: boundChecksum, totalChunks: boundTotalChunks } : {}),
            },
            []
          );
          log(`Lease acquired for ${e1RowId} by ${deviceId} (epoch 1)`);
          return res.json({ success: true, fenceEpoch: 1, resumed: false });
        } catch (err) {
          if (err?.code !== 409 && err?.status !== 409) {
            throw err;
          }
        }
      }

      const latest = await findLatestEpochToken(tables, databaseId, projectId, targetRevision);
      if (!latest) {
        return res.json({ success: false, code: 'lease_conflict', error: 'Lease conflict detected.' }, 409);
      }
      if (latest.row.userId !== authUserId) {
        return res.json({ success: false, code: 'forbidden', error: 'Commit token belongs to another user.' }, 403);
      }
      if (latest.row.deviceId === SEALED_MARKER) {
        return res.json({
          success: false,
          code: 'already_published',
          error: `Revision ${targetRevision} is already sealed and published.`,
        }, 409);
      }

      // Same-device recovery from a crashed publication lock (__PUBLISHING__:<deviceId>)
      if (publishingOwnerDevice(latest.row.deviceId) === deviceId) {
        const nextEpoch = latest.epoch + 1;
        const nextRowId = commitTokenRowId(projectId, targetRevision, nextEpoch);
        const recTx = await tables.createTransaction();
        try {
          await tables.createOperations({
            transactionId: recTx.$id,
            operations: [
              {
                action: 'delete',
                databaseId,
                tableId: 'sync_state',
                rowId: latest.rowId,
              },
              {
                action: 'create',
                databaseId,
                tableId: 'sync_state',
                rowId: nextRowId,
                data: {
                  deviceId,
                  userId: authUserId,
                  projectId,
                  lastSyncedRevision: targetRevision,
                  lastSyncedAt: nowIso,
                  fenceEpoch: nextEpoch,
                  ...(hasManifest ? { headChecksum: boundChecksum, totalChunks: boundTotalChunks } : {}),
                },
                permissions: [],
              },
            ],
          });
          const committedRec = await tables.updateTransaction({ transactionId: recTx.$id, commit: true });
          if (committedRec?.status !== 'committed') {
            return res.json({ success: false, code: 'transaction_not_committed', error: 'Recovery transaction did not commit.' }, 500);
          }
          log(`Recovered crashed publishing lock for ${projectId} r${targetRevision}: epoch ${latest.epoch} -> ${nextEpoch} (${deviceId})`);
          return res.json({ success: true, fenceEpoch: nextEpoch, resumed: true, recoveredFromPublishing: true });
        } catch (err) {
          await tables.updateTransaction({ transactionId: recTx.$id, rollback: true }).catch(() => {});
          if (err?.code === 409 || err?.status === 409 || err?.code === 404 || err?.status === 404) {
            return res.json({ success: false, code: 'lease_conflict', error: 'Concurrent recovery won by another request.' }, 409);
          }
          throw err;
        }
      }

      // Reject malformed cleanup markers (e.g., __CLEANING__: with empty device suffix)
      if (isCleaningDevice(latest.row.deviceId) && !cleaningOwnerDevice(latest.row.deviceId)) {
        return res.json({
          success: false,
          code: 'malformed_cleanup_marker',
          error: 'Cleanup lease marker is malformed.',
        }, 409);
      }

      // Same-device resume/supersession of a crashed cleanup-pending lease (__CLEANING__:<deviceId>)
      if (cleaningOwnerDevice(latest.row.deviceId) === deviceId) {
        if (!hasManifestMismatch(latest.row, hasManifest, boundChecksum, boundTotalChunks)) {
          try {
            const cleanRes = await cleanupStaleChunksAndFinalizeLease({
              tables,
              databaseId,
              projectId,
              targetRevision,
              authUserId,
              deviceId,
              tokenRowId: latest.rowId,
              cleanupEpoch: latest.epoch,
              boundChecksum: latest.row.headChecksum,
              boundTotalChunks: Number(latest.row.totalChunks),
            });
            log(`Resumed and finalized stale-chunk cleanup for ${projectId} r${targetRevision} epoch ${latest.epoch} -> ${cleanRes.finalizedEpoch} (${deviceId}), cleared ${cleanRes.deletedCount} chunks`);
            return res.json({
              success: true,
              fenceEpoch: cleanRes.finalizedEpoch,
              resumed: true,
              resumedCleanup: true,
              alreadyFinalized: cleanRes.alreadyFinalized,
            });
          } catch (cleanErr) {
            if (cleanErr?.code === 403 || cleanErr?.code === 409) {
              return res.json({
                success: false,
                code: cleanErr.gatekeeperCode || 'supersede_race_lost',
                error: cleanErr.message,
              }, cleanErr.code);
            }
            throw cleanErr;
          }
        }

        if (!supersedeManifest) {
          return res.json({
            success: false,
            code: 'manifest_mismatch',
            error: 'Cannot change manifest (headChecksum/totalChunks) under an existing cleanup-pending lease.',
            fenceEpoch: latest.epoch,
          }, 409);
        }
      }

      if (latest.row.deviceId === deviceId || cleaningOwnerDevice(latest.row.deviceId) === deviceId) {
        if (hasManifestMismatch(latest.row, hasManifest, boundChecksum, boundTotalChunks)) {
          if (!supersedeManifest) {
            return res.json({
              success: false,
              code: 'manifest_mismatch',
              error: 'Cannot change manifest (headChecksum/totalChunks) under an existing active lease.',
              fenceEpoch: latest.epoch,
            }, 409);
          }

          const expectedEpoch = Number(payload.expectedEpoch);
          if (!Number.isInteger(expectedEpoch) || expectedEpoch < 1) {
            return res.json({
              success: false,
              code: 'invalid_expected_epoch',
              error: 'supersedeManifest requires expectedEpoch to be an integer >= 1.',
            }, 400);
          }
          if (latest.epoch !== expectedEpoch) {
            return res.json({
              success: false,
              code: 'supersede_race_lost',
              error: `Stale expectedEpoch for manifest supersession: expected ${expectedEpoch}, latest is ${latest.epoch}.`,
              currentEpoch: latest.epoch,
            }, 409);
          }

          const nextEpoch = expectedEpoch + 1;
          const nextRowId = commitTokenRowId(projectId, targetRevision, nextEpoch);

          // Stage A: Atomic 2-op lease switch into __CLEANING__:<deviceId> state
          const supTx = await tables.createTransaction();
          try {
            const operations = [
              {
                action: 'delete',
                databaseId,
                tableId: 'sync_state',
                rowId: latest.rowId,
              },
              {
                action: 'create',
                databaseId,
                tableId: 'sync_state',
                rowId: nextRowId,
                data: {
                  deviceId: `${CLEANING_PREFIX}${deviceId}`,
                  userId: authUserId,
                  projectId,
                  lastSyncedRevision: targetRevision,
                  lastSyncedAt: nowIso,
                  fenceEpoch: nextEpoch,
                  headChecksum: boundChecksum,
                  totalChunks: boundTotalChunks,
                },
                permissions: [],
              },
            ];

            await tables.createOperations({ transactionId: supTx.$id, operations });
            const committedSup = await tables.updateTransaction({ transactionId: supTx.$id, commit: true });
            if (committedSup?.status !== 'committed') {
              return res.json({
                success: false,
                code: 'transaction_not_committed',
                error: 'Manifest supersession transaction did not commit.',
              }, 500);
            }
          } catch (supErr) {
            await tables.updateTransaction({ transactionId: supTx.$id, rollback: true }).catch(() => {});
            if (supErr?.code === 409 || supErr?.status === 409 || supErr?.code === 404 || supErr?.status === 404) {
              return res.json({
                success: false,
                code: 'supersede_race_lost',
                error: `Concurrent lease change prevented supersession from epoch ${expectedEpoch}.`,
              }, 409);
            }
            throw supErr;
          }

          // Stage B + Stage C: Fenced 26-op batched stale-chunk cleanup, then atomic epoch transition to _e<nextEpoch + 1>
          try {
            const cleanRes = await cleanupStaleChunksAndFinalizeLease({
              tables,
              databaseId,
              projectId,
              targetRevision,
              authUserId,
              deviceId,
              tokenRowId: nextRowId,
              cleanupEpoch: nextEpoch,
              boundChecksum,
              boundTotalChunks,
            });
            log(`Same-device manifest supersession for ${projectId} r${targetRevision}: epoch ${expectedEpoch} -> ${nextEpoch} -> ${cleanRes.finalizedEpoch} (${deviceId}), cleared ${cleanRes.deletedCount} stale chunks`);
            return res.json({
              success: true,
              fenceEpoch: cleanRes.finalizedEpoch,
              resumed: false,
              supersededFromEpoch: expectedEpoch,
            });
          } catch (cleanErr) {
            if (cleanErr?.code === 403 || cleanErr?.code === 409) {
              return res.json({
                success: false,
                code: cleanErr.gatekeeperCode || 'supersede_race_lost',
                error: cleanErr.message,
              }, cleanErr.code);
            }
            throw cleanErr;
          }
        }
        return res.json({ success: true, fenceEpoch: latest.epoch, resumed: true });
      }

      if (supersedeManifest) {
        return res.json({
          success: false,
          code: 'forbidden',
          error: `Same-device manifest supersession rejected: lease is held by ${latest.row.deviceId}.`,
        }, 403);
      }

      return res.json({
        success: false,
        code: 'lease_held_by_other_device',
        error: `Commit lease for revision ${targetRevision} is currently held by device ${latest.row.deviceId}.`,
        holderDeviceId: latest.row.deviceId,
        fenceEpoch: latest.epoch,
      }, 409);
    }

    // Fenced Takeover: require expectedEpoch >= 1 and atomically create _e<expectedEpoch + 1>
    const expectedEpoch = Number(payload.expectedEpoch);
    if (!Number.isInteger(expectedEpoch) || expectedEpoch < 1) {
      return res.json({
        success: false,
        code: 'invalid_expected_epoch',
        error: 'Takeover requires expectedEpoch to be an integer >= 1.',
      }, 400);
    }

    const latest = await findLatestEpochToken(tables, databaseId, projectId, targetRevision);
    if (!latest) {
      return res.json({
        success: false,
        code: 'takeover_race_lost',
        error: `No active lease found at expectedEpoch ${expectedEpoch} for revision ${targetRevision}.`,
      }, 409);
    }

    if (latest.row.userId !== authUserId) {
      return res.json({ success: false, code: 'forbidden', error: 'Commit token belongs to another user.' }, 403);
    }
    if (latest.row.deviceId === SEALED_MARKER) {
      return res.json({
        success: false,
        code: 'already_published',
        error: `Revision ${targetRevision} is already sealed and published.`,
      }, 409);
    }
    if (isCleaningDevice(latest.row.deviceId)) {
      return res.json({
        success: false,
        code: cleaningOwnerDevice(latest.row.deviceId) ? 'cleanup_in_progress' : 'malformed_cleanup_marker',
        error: cleaningOwnerDevice(latest.row.deviceId)
          ? `Stale-chunk cleanup is in progress for ${projectId} r${targetRevision}.`
          : 'Cleanup lease marker is malformed.',
      }, 409);
    }
    if (latest.epoch !== expectedEpoch) {
      return res.json({
        success: false,
        code: 'takeover_race_lost',
        error: `Stale expectedEpoch: expected ${expectedEpoch}, latest is ${latest.epoch}.`,
        currentEpoch: latest.epoch,
      }, 409);
    }
    if (latest.row.deviceId === deviceId) {
      if (hasManifestMismatch(latest.row, hasManifest, boundChecksum, boundTotalChunks)) {
        return res.json({
          success: false,
          code: 'manifest_mismatch',
          error: 'Cannot change manifest (headChecksum/totalChunks) during same-device takeover.',
        }, 409);
      }
      return res.json({ success: true, fenceEpoch: latest.epoch, resumed: true });
    }

    const manifestDiffers = hasManifestMismatch(latest.row, hasManifest, boundChecksum, boundTotalChunks);
    let hasExistingChunks = false;
    if (!manifestDiffers) {
      const existingChunkProbe = await tables.listRows(databaseId, 'project_chunks', [
        Query.equal('projectId', projectId),
        Query.equal('cloudRevision', targetRevision),
        Query.equal('ownerId', authUserId),
        Query.limit(1),
      ]);
      hasExistingChunks = (existingChunkProbe?.rows || []).length > 0;
    }

    const needsCleanup = hasManifest && (manifestDiffers || hasExistingChunks);
    const nextEpoch = expectedEpoch + 1;
    const nextRowId = commitTokenRowId(projectId, targetRevision, nextEpoch);
    const takeTx = await tables.createTransaction();
    try {
      await tables.createOperations({
        transactionId: takeTx.$id,
        operations: [
          {
            action: 'delete',
            databaseId,
            tableId: 'sync_state',
            rowId: latest.rowId,
          },
          {
            action: 'create',
            databaseId,
            tableId: 'sync_state',
            rowId: nextRowId,
            data: {
              deviceId: needsCleanup ? `${CLEANING_PREFIX}${deviceId}` : deviceId,
              userId: authUserId,
              projectId,
              lastSyncedRevision: targetRevision,
              lastSyncedAt: nowIso,
              fenceEpoch: nextEpoch,
              ...(hasManifest ? { headChecksum: boundChecksum, totalChunks: boundTotalChunks } : {}),
            },
            permissions: [],
          },
        ],
      });
      const committedTake = await tables.updateTransaction({ transactionId: takeTx.$id, commit: true });
      if (committedTake?.status !== 'committed') {
        return res.json({ success: false, code: 'transaction_not_committed', error: 'Takeover transaction did not commit.' }, 500);
      }

      if (needsCleanup) {
        const cleanRes = await cleanupStaleChunksAndFinalizeLease({
          tables,
          databaseId,
          projectId,
          targetRevision,
          authUserId,
          deviceId,
          tokenRowId: nextRowId,
          cleanupEpoch: nextEpoch,
          boundChecksum,
          boundTotalChunks,
        });
        log(`Fenced takeover + cleanup of commit_${projectId}_r${targetRevision}: ${latest.row.deviceId} (epoch ${latest.epoch}) -> ${nextEpoch} -> ${cleanRes.finalizedEpoch} (${deviceId}), cleared ${cleanRes.deletedCount} stale chunks`);
        return res.json({
          success: true,
          fenceEpoch: cleanRes.finalizedEpoch,
          takenOverFrom: latest.row.deviceId,
          cleanedChunks: cleanRes.deletedCount,
        });
      }

      log(`Fenced takeover of commit_${projectId}_r${targetRevision}: ${latest.row.deviceId} (epoch ${latest.epoch}) -> ${deviceId} (epoch ${nextEpoch})`);
      return res.json({ success: true, fenceEpoch: nextEpoch, takenOverFrom: latest.row.deviceId });
    } catch (err) {
      await tables.updateTransaction({ transactionId: takeTx.$id, rollback: true }).catch(() => {});
      if (err?.code === 403 || err?.code === 409 || err?.status === 409 || err?.code === 404 || err?.status === 404) {
        return res.json({
          success: false,
          code: err?.gatekeeperCode || (err?.code === 403 ? 'forbidden' : 'takeover_race_lost'),
          error: err?.message || `Concurrent takeover for epoch ${nextEpoch} was won by another device.`,
        }, err?.code === 403 ? 403 : 409);
      }
      throw err;
    }
  }

  // --- UPLOAD_CHUNKS ---
  if (action === 'upload_chunks') {
    const fenceEpoch = Number(payload.fenceEpoch);
    const headChecksum = payload.headChecksum;
    const totalChunks = parsePositiveInt(payload.totalChunks);
    const chunks = payload.chunks;

    if (!Number.isInteger(fenceEpoch) || fenceEpoch < 1 || !isValidSha256(headChecksum) || !Number.isInteger(totalChunks)) {
      return res.json({
        success: false,
        code: 'bad_request',
        error: 'Missing or invalid fenceEpoch, headChecksum, or totalChunks.',
      }, 400);
    }

    if (!Array.isArray(chunks) || chunks.length === 0) {
      return res.json({
        success: false,
        code: 'bad_request',
        error: 'chunks must be a non-empty array.',
      }, 400);
    }

    if (chunks.length > MAX_CHUNKS_PER_BATCH) {
      return res.json({
        success: false,
        code: 'batch_too_large',
        error: `Batch size ${chunks.length} exceeds MAX_CHUNKS_PER_BATCH (${MAX_CHUNKS_PER_BATCH}).`,
      }, 400);
    }

    const normalizedChecksum = headChecksum.trim();
    const tokenRowId = commitTokenRowId(projectId, targetRevision, fenceEpoch);
    const nextEpochRowId = commitTokenRowId(projectId, targetRevision, fenceEpoch + 1);

    // Verify active uploading lease
    let token = null;
    try {
      token = await tables.getRow(databaseId, 'sync_state', tokenRowId);
    } catch {
      const latest = await findLatestEpochToken(tables, databaseId, projectId, targetRevision);
      if (latest && latest.row.deviceId === SEALED_MARKER) {
        return res.json({
          success: false,
          code: 'already_published',
          error: `Upload rejected: revision ${targetRevision} is already sealed and published.`,
        }, 409);
      }
      if (latest && latest.epoch > fenceEpoch) {
        return res.json({
          success: false,
          code: 'stale_fence_epoch',
          error: `Upload rejected: lease epoch ${fenceEpoch} was superseded by epoch ${latest.epoch}.`,
        }, 409);
      }
      return res.json({ success: false, code: 'missing_lease', error: `No active commit lease found for ${tokenRowId}.` }, 409);
    }

    if (token.userId !== authUserId) {
      return res.json({ success: false, code: 'forbidden', error: 'Commit token belongs to another user.' }, 403);
    }
    if (isCleaningDevice(token.deviceId)) {
      return res.json({
        success: false,
        code: cleaningOwnerDevice(token.deviceId) ? 'cleanup_in_progress' : 'malformed_cleanup_marker',
        error: cleaningOwnerDevice(token.deviceId)
          ? `Upload rejected: stale-chunk cleanup is still in progress for ${tokenRowId}.`
          : `Upload rejected: malformed cleanup marker on ${tokenRowId}.`,
      }, 409);
    }
    if (isPublishingDevice(token.deviceId) || token.deviceId === SEALED_MARKER) {
      return res.json({
        success: false,
        code: 'stale_fence_epoch',
        error: `Upload rejected: lease ${tokenRowId} is already locked or sealed.`,
      }, 409);
    }
    if (token.deviceId !== deviceId || Number(token.fenceEpoch || 1) !== fenceEpoch) {
      return res.json({
        success: false,
        code: 'stale_fence_epoch',
        error: `Fenced upload rejected: expected device=${token.deviceId} epoch=${token.fenceEpoch || 1}, got device=${deviceId} epoch=${fenceEpoch}.`,
      }, 409);
    }

    // Verify lease manifest matches payload manifest
    if (!token.headChecksum || !Number.isInteger(Number(token.totalChunks))) {
      return res.json({
        success: false,
        code: 'unbound_manifest',
        error: 'Lease does not have a bound upload manifest.',
      }, 409);
    }
    if (token.headChecksum !== normalizedChecksum || Number(token.totalChunks) !== totalChunks) {
      return res.json({
        success: false,
        code: 'manifest_mismatch',
        error: `Upload manifest mismatch: lease bound to (${token.headChecksum}, ${token.totalChunks}), got (${normalizedChecksum}, ${totalChunks}).`,
      }, 409);
    }

    // Reject if a newer epoch (publication lock, takeover, or seal) already exists
    try {
      await tables.getRow(databaseId, 'sync_state', nextEpochRowId);
      return res.json({
        success: false,
        code: 'stale_fence_epoch',
        error: `Upload rejected: lease ${tokenRowId} was superseded by epoch ${fenceEpoch + 1}.`,
      }, 409);
    } catch (err) {
      if (err?.code !== 404 && err?.status !== 404) {
        throw err;
      }
    }

    // Validate every chunk in the batch
    const seenBatchIndices = new Set();
    for (const chunk of chunks) {
      if (!chunk || typeof chunk !== 'object') {
        return res.json({ success: false, code: 'invalid_chunk', error: 'Chunk entry must be an object.' }, 400);
      }
      const idx = chunk.chunkIndex;
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= totalChunks) {
        return res.json({
          success: false,
          code: 'invalid_chunk_index',
          error: `Chunk index ${idx} is out of bounds [0, ${totalChunks - 1}].`,
        }, 400);
      }
      if (seenBatchIndices.has(idx)) {
        return res.json({
          success: false,
          code: 'duplicate_chunk_index',
          error: `Duplicate chunkIndex ${idx} in upload batch.`,
        }, 400);
      }
      seenBatchIndices.add(idx);

      if (typeof chunk.chunkData !== 'string' || chunk.chunkData.length === 0) {
        return res.json({
          success: false,
          code: 'invalid_chunk_payload',
          error: `Chunk ${idx} missing non-empty chunkData string.`,
        }, 400);
      }
      if (chunk.checksum && chunk.checksum !== normalizedChecksum) {
        return res.json({
          success: false,
          code: 'manifest_mismatch',
          error: `Chunk ${idx} checksum does not match manifest headChecksum.`,
        }, 409);
      }
      if (chunk.totalChunks !== undefined && Number(chunk.totalChunks) !== totalChunks) {
        return res.json({
          success: false,
          code: 'manifest_mismatch',
          error: `Chunk ${idx} totalChunks does not match manifest totalChunks.`,
        }, 409);
      }
    }

    // Atomically update lease row + upsert batch chunks in one TablesDB transaction
    const tx = await tables.createTransaction();
    try {
      const operations = [
        {
          action: 'update',
          databaseId,
          tableId: 'sync_state',
          rowId: tokenRowId,
          data: {
            lastSyncedAt: nowIso,
          },
          permissions: [],
        },
        ...chunks.map((chunk) => ({
          action: 'upsert',
          databaseId,
          tableId: 'project_chunks',
          rowId: chunkRowId(projectId, targetRevision, chunk.chunkIndex),
          data: {
            ownerId: authUserId,
            projectId,
            cloudRevision: targetRevision,
            chunkIndex: chunk.chunkIndex,
            totalChunks,
            chunkData: chunk.chunkData,
            checksum: normalizedChecksum,
            createdAt: nowIso,
          },
          permissions: ownerPerms,
        })),
      ];

      await tables.createOperations({ transactionId: tx.$id, operations });
      const committedTx = await tables.updateTransaction({ transactionId: tx.$id, commit: true });
      if (committedTx?.status !== 'committed') {
        return res.json({
          success: false,
          code: 'transaction_not_committed',
          error: `Chunk upload transaction did not reach committed state (status: ${committedTx?.status || 'unknown'}).`,
        }, 500);
      }
    } catch (txErr) {
      await tables.updateTransaction({ transactionId: tx.$id, rollback: true }).catch(() => {});
      const errMsg = String(txErr?.message || '');
      const isConflictOrMissing =
        txErr?.code === 404 ||
        txErr?.status === 404 ||
        txErr?.code === 409 ||
        txErr?.status === 409 ||
        txErr?.type === 'transaction_expired' ||
        errMsg.includes('not found') ||
        errMsg.includes('conflict') ||
        errMsg.includes('expired');

      if (isConflictOrMissing) {
        return res.json({
          success: false,
          code: 'stale_fence_epoch',
          error: `Upload batch rejected: lease ${tokenRowId} was locked, superseded, or conflicted during commit.`,
        }, 409);
      }
      error(`Chunk upload transaction failed for ${projectId}: ${errMsg}`);
      return res.json({
        success: false,
        code: 'transaction_failed',
        error: 'Atomic chunk upload transaction failed and was rolled back.',
      }, 500);
    }

    // Explicitly apply owner-read-only row permissions to every uploaded project_chunks row
    try {
      for (const chunk of chunks) {
        const chunkDocId = chunkRowId(projectId, targetRevision, chunk.chunkIndex);
        await tables.updateRow(databaseId, 'project_chunks', chunkDocId, {}, ownerPerms);
      }
    } catch (permErr) {
      error(`Failed to apply owner permissions to project_chunks for ${projectId}: ${permErr?.message || permErr}`);
      return res.json({
        success: false,
        committed: true,
        code: 'permission_update_failed',
        error: 'Chunks committed, but applying chunk row permissions failed.',
      }, 500);
    }

    return res.json({ success: true, uploadedCount: chunks.length, fenceEpoch });
  }

  // --- PUBLISH (3-Stage Publication Lock Protocol) ---
  if (action === 'publish') {
    const fenceEpoch = Number(payload.fenceEpoch);
    const totalChunks = Number(payload.totalChunks);
    const headChecksum = payload.headChecksum;

    if (!Number.isInteger(fenceEpoch) || fenceEpoch < 1 || !Number.isInteger(totalChunks) || totalChunks < 1 || !isValidSha256(headChecksum)) {
      return res.json({ success: false, code: 'bad_request', error: 'Missing or invalid fenceEpoch, totalChunks, or headChecksum.' }, 400);
    }

    const tokenRowId = commitTokenRowId(projectId, targetRevision, fenceEpoch);
    const lockEpoch = fenceEpoch + 1;
    const lockRowId = commitTokenRowId(projectId, targetRevision, lockEpoch);
    const sealEpoch = fenceEpoch + 2;
    const sealRowId = commitTokenRowId(projectId, targetRevision, sealEpoch);

    // Verify caller holds the uploading lease for fenceEpoch
    let token = null;
    try {
      token = await tables.getRow(databaseId, 'sync_state', tokenRowId);
    } catch {
      return res.json({ success: false, code: 'missing_lease', error: `No active commit lease found for ${tokenRowId}.` }, 409);
    }

    if (token.userId !== authUserId) {
      return res.json({ success: false, code: 'forbidden', error: 'Commit token belongs to another user.' }, 403);
    }
    if (isCleaningDevice(token.deviceId)) {
      return res.json({
        success: false,
        code: cleaningOwnerDevice(token.deviceId) ? 'cleanup_in_progress' : 'malformed_cleanup_marker',
        error: cleaningOwnerDevice(token.deviceId)
          ? `Fenced publication rejected: stale-chunk cleanup is still in progress for ${tokenRowId}.`
          : `Fenced publication rejected: malformed cleanup marker on ${tokenRowId}.`,
      }, 409);
    }
    if (isPublishingDevice(token.deviceId) || token.deviceId === SEALED_MARKER) {
      return res.json({
        success: false,
        code: 'stale_fence_epoch',
        error: `Fenced publication rejected: lease ${tokenRowId} is already locked or sealed.`,
      }, 409);
    }
    if (token.deviceId !== deviceId || Number(token.fenceEpoch || 1) !== fenceEpoch) {
      return res.json({
        success: false,
        code: 'stale_fence_epoch',
        error: `Fenced publication rejected: expected device=${token.deviceId} epoch=${token.fenceEpoch || 1}, got device=${deviceId} epoch=${fenceEpoch}.`,
      }, 409);
    }

    // If lease has a bound manifest, enforce it
    if (token.headChecksum && token.headChecksum !== headChecksum.trim()) {
      return res.json({
        success: false,
        code: 'manifest_mismatch',
        error: 'Publish headChecksum does not match lease manifest.',
      }, 409);
    }
    if (token.totalChunks !== undefined && token.totalChunks !== null && Number(token.totalChunks) !== totalChunks) {
      return res.json({
        success: false,
        code: 'manifest_mismatch',
        error: 'Publish totalChunks does not match lease manifest.',
      }, 409);
    }

    // Check if a newer epoch (takeover, publication lock, or seal) already exists
    try {
      await tables.getRow(databaseId, 'sync_state', lockRowId);
      return res.json({
        success: false,
        code: 'stale_fence_epoch',
        error: `Fenced publication rejected: lease ${tokenRowId} was superseded by epoch ${lockEpoch}.`,
      }, 409);
    } catch (err) {
      if (err?.code !== 404 && err?.status !== 404) {
        throw err;
      }
    }

    // STAGE 1: Atomically delete uploading lease (_e<fenceEpoch>) and create publication lock (_e<fenceEpoch + 1>)
    const lockTx = await tables.createTransaction();
    try {
      await tables.createOperations({
        transactionId: lockTx.$id,
        operations: [
          {
            action: 'delete',
            databaseId,
            tableId: 'sync_state',
            rowId: tokenRowId,
          },
          {
            action: 'create',
            databaseId,
            tableId: 'sync_state',
            rowId: lockRowId,
            data: {
              deviceId: `${PUBLISHING_PREFIX}${deviceId}`,
              userId: authUserId,
              projectId,
              lastSyncedRevision: targetRevision,
              lastSyncedAt: nowIso,
              fenceEpoch: lockEpoch,
              ...(token.headChecksum ? { headChecksum: token.headChecksum } : {}),
              ...(token.totalChunks !== undefined && token.totalChunks !== null ? { totalChunks: Number(token.totalChunks) } : {}),
            },
            permissions: [],
          },
        ],
      });
      const committedLock = await tables.updateTransaction({ transactionId: lockTx.$id, commit: true });
      if (committedLock?.status !== 'committed') {
        return res.json({
          success: false,
          code: 'transaction_not_committed',
          error: `Publication lock did not reach committed state (status: ${committedLock?.status || 'unknown'}).`,
          transactionStatus: committedLock?.status || 'unknown',
        }, 500);
      }
    } catch (lockErr) {
      await tables.updateTransaction({ transactionId: lockTx.$id, rollback: true }).catch(() => {});
      const errMsg = String(lockErr?.message || '');
      const isConflictOrExpired =
        lockErr?.code === 409 ||
        lockErr?.status === 409 ||
        lockErr?.code === 404 ||
        lockErr?.status === 404 ||
        lockErr?.type === 'transaction_expired' ||
        errMsg.includes('already exists') ||
        errMsg.includes('not found') ||
        errMsg.includes('conflict') ||
        errMsg.includes('expired');
      if (isConflictOrExpired) {
        return res.json({
          success: false,
          code: 'stale_fence_epoch',
          error: `Publication lock rejected: lease ${tokenRowId} was superseded or expired.`,
        }, 409);
      }
      error(`Publication lock failed for ${projectId}: ${errMsg}`);
      return res.json({
        success: false,
        code: 'transaction_failed',
        error: 'Publication lock transaction failed and was rolled back.',
      }, 500);
    }

    // STAGE 2: Read all chunks via cursor pagination (Appwrite max 100 rows per query) and verify exact snapshot integrity
    const chunks = [];
    let chunkCursor = null;
    while (true) {
      const pageQueries = [
        Query.equal('projectId', projectId),
        Query.equal('cloudRevision', targetRevision),
        Query.equal('ownerId', authUserId),
        Query.orderAsc('chunkIndex'),
        Query.limit(100),
      ];
      if (chunkCursor) {
        pageQueries.push(Query.cursorAfter(chunkCursor));
      }
      const chunkPage = await tables.listRows(databaseId, 'project_chunks', pageQueries);
      const pageRows = chunkPage.rows || [];
      if (pageRows.length === 0) {
        break;
      }
      chunks.push(...pageRows);
      if (pageRows.length < 100) {
        break;
      }
      chunkCursor = pageRows[pageRows.length - 1].$id;
    }
    if (chunks.length !== totalChunks) {
      return res.json({
        success: false,
        code: 'incomplete_chunks',
        error: `Cannot publish incomplete snapshot: found ${chunks.length} of ${totalChunks} chunks.`,
      }, 409);
    }

    const normalizedHeadChecksum = headChecksum.trim();
    for (let i = 0; i < totalChunks; i++) {
      if (Number(chunks[i].chunkIndex) !== i || chunks[i].checksum !== normalizedHeadChecksum) {
        return res.json({
          success: false,
          code: 'corrupt_or_mismatched_chunks',
          error: `Chunk integrity verification failed at index ${i}.`,
        }, 409);
      }
      if (typeof chunks[i].chunkData !== 'string' || chunks[i].chunkData.length === 0) {
        return res.json({
          success: false,
          code: 'corrupt_or_mismatched_chunks',
          error: `Chunk data missing or empty at index ${i}.`,
        }, 409);
      }
    }

    // Reassemble exact serialized snapshot and verify SHA-256 of JSON.stringify(parsed.project)
    const fullJson = chunks.map((c) => c.chunkData).join('');
    let parsedSnapshot;
    try {
      parsedSnapshot = JSON.parse(fullJson);
    } catch {
      return res.json({
        success: false,
        code: 'corrupt_or_mismatched_chunks',
        error: 'Assembled snapshot chunks do not form valid JSON.',
      }, 409);
    }

    if (
      !parsedSnapshot ||
      typeof parsedSnapshot !== 'object' ||
      parsedSnapshot.projectId !== projectId ||
      Number(parsedSnapshot.revision) !== targetRevision ||
      !parsedSnapshot.project ||
      typeof parsedSnapshot.project !== 'object' ||
      parsedSnapshot.checksum !== normalizedHeadChecksum
    ) {
      return res.json({
        success: false,
        code: 'corrupt_or_mismatched_chunks',
        error: 'Assembled snapshot metadata or project payload failed verification.',
      }, 409);
    }

    const computedHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(parsedSnapshot.project), 'utf8')
      .digest('hex');

    if (computedHash !== normalizedHeadChecksum) {
      return res.json({
        success: false,
        code: 'corrupt_or_mismatched_chunks',
        error: `Snapshot payload SHA-256 mismatch: expected ${normalizedHeadChecksum}, computed ${computedHash}.`,
      }, 409);
    }

    // STAGE 3: Atomically create sealed epoch (_e<fenceEpoch + 2>), advance projects head, and update device sync_state
    const projectData = {
      ownerId: authUserId,
      title: String(payload.title || 'Untitled Screenplay').slice(0, 255),
      description: String(payload.description || '').slice(0, 1000),
      contentUpdatedAt: nowIso,
      isArchived: false,
      cloudRevision: targetRevision,
      headChecksum: normalizedHeadChecksum,
      totalChunks,
      fenceEpoch: sealEpoch,
    };

    const deviceSyncId = deviceSyncRowId(deviceId, projectId);
    const deviceSyncData = {
      deviceId,
      userId: authUserId,
      projectId,
      lastSyncedRevision: targetRevision,
      lastSyncedAt: nowIso,
      fenceEpoch: sealEpoch,
    };

    const sealTx = await tables.createTransaction();
    try {
      const operations = [
        {
          action: 'delete',
          databaseId,
          tableId: 'sync_state',
          rowId: lockRowId,
        },
        {
          action: 'create',
          databaseId,
          tableId: 'sync_state',
          rowId: sealRowId,
          data: {
            deviceId: SEALED_MARKER,
            userId: authUserId,
            projectId,
            lastSyncedRevision: targetRevision,
            lastSyncedAt: nowIso,
            fenceEpoch: sealEpoch,
          },
          permissions: [],
        },
        {
          action: remoteProject ? 'update' : 'create',
          databaseId,
          tableId: 'projects',
          rowId: projectId,
          data: projectData,
          permissions: ownerPerms,
        },
        {
          action: 'upsert',
          databaseId,
          tableId: 'sync_state',
          rowId: deviceSyncId,
          data: deviceSyncData,
          permissions: [],
        },
      ];

      await tables.createOperations({ transactionId: sealTx.$id, operations });
      const committedTx = await tables.updateTransaction({ transactionId: sealTx.$id, commit: true });
      if (committedTx?.status !== 'committed') {
        return res.json({
          success: false,
          code: 'transaction_not_committed',
          error: `Transaction did not reach committed state (status: ${committedTx?.status || 'unknown'}).`,
          transactionStatus: committedTx?.status || 'unknown',
        }, 500);
      }
    } catch (txErr) {
      await tables.updateTransaction({ transactionId: sealTx.$id, rollback: true }).catch(() => {});
      const errMsg = String(txErr?.message || '');
      const isConflictOrExpired =
        txErr?.code === 409 ||
        txErr?.status === 409 ||
        txErr?.code === 404 ||
        txErr?.status === 404 ||
        txErr?.type === 'transaction_expired' ||
        errMsg.includes('already exists') ||
        errMsg.includes('not found') ||
        errMsg.includes('conflict') ||
        errMsg.includes('expired');

      if (isConflictOrExpired) {
        return res.json({
          success: false,
          code: 'stale_fence_epoch',
          error: `Atomic publication rejected: lock ${lockRowId} was superseded, conflicted, or expired during commit.`,
        }, 409);
      }
      error(`Transaction failed during publish for ${projectId}: ${errMsg}`);
      return res.json({
        success: false,
        code: 'transaction_failed',
        error: 'Atomic publication transaction failed and was rolled back.',
      }, 500);
    }

    // Explicitly apply owner-read row permissions to projects after confirmed transaction commit
    try {
      await tables.updateRow(databaseId, 'projects', projectId, {}, ownerPerms);
    } catch (permErr) {
      error(`Failed to apply owner permissions to projects/${projectId}: ${permErr?.message || permErr}`);
      return res.json({
        success: false,
        committed: true,
        code: 'permission_update_failed',
        error: 'Snapshot committed, but applying project row permissions failed.',
      }, 500);
    }

    log(`Published ${projectId} revision ${targetRevision} (epoch ${sealEpoch}) by ${deviceId}`);
    return res.json({ success: true, cloudRevision: targetRevision, fenceEpoch: sealEpoch });
  }

  return res.json({ success: false, code: 'unsupported_action', error: `Unsupported action: ${action}` }, 400);
}

export default async ({ req, res, log, error }) => {
  const endpoint = process.env.APPWRITE_FUNCTION_API_ENDPOINT || 'https://sgp.cloud.appwrite.io/v1';
  const projectId = process.env.APPWRITE_FUNCTION_PROJECT_ID;
  const apiKey = process.env.APPWRITE_API_KEY;
  const databaseId = process.env.AKHAR_DATABASE_ID || 'akhar-main';

  if (!projectId || !apiKey) {
    error('Missing required server environment variables: APPWRITE_FUNCTION_PROJECT_ID or APPWRITE_API_KEY');
    return res.json({ success: false, code: 'server_misconfigured', error: 'Server configuration incomplete.' }, 500);
  }

  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
  const tables = new TablesDB(client);

  return handleCommitGatekeeper({ req, res, tables, databaseId, log, error });
};
