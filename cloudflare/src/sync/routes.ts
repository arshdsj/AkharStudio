import { AuthEnv, buildCorsHeaders, jsonResponse } from '../auth/routes';
import { validateSession } from '../auth/sessionService';
import { ChunkConflictError, ChunkValidationError, StoredProjectChunk } from '../storage/ChunkStorage';
import { D1ChunkStorage } from '../storage/D1ChunkStorage';
import { deleteProjectFenced } from './deletionService';
import { acquireOrResumeLease, verifyAndRenewActiveLease } from './leaseService';
import { publishRevision } from './publicationService';
import { enforceSyncRateLimits, SyncRateBucket } from './syncRateLimit';

export const SUPPORTED_SYNC_PROTOCOL_VERSION = 1;
const MAX_META_BODY_BYTES = 16 * 1024; // 16 KB
const MAX_CHUNKS_BODY_BYTES = 1024 * 1024; // 1 MB
const MAX_CHUNKS_PER_BATCH = 25;
const MAX_CHUNK_UTF8_BYTES = 32768;

const ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const UTF8_ENCODER = new TextEncoder();

function getClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp && cfIp.trim().length > 0) return cfIp.trim();
  const fwd = request.headers.get('X-Forwarded-For');
  if (fwd && fwd.trim().length > 0) return fwd.split(',')[0].trim();
  return 'unknown';
}

function getBearerToken(request: Request): string | null {
  const auth = request.headers.get('Authorization');
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const tok = auth.slice(7).trim();
  return tok.length > 0 ? tok : null;
}

async function parseJsonWithLimit(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; code: string }> {
  const contentLength = Number(request.headers.get('Content-Length') || '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false, status: 413, code: 'payload_too_large' };
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return { ok: false, status: 400, code: 'bad_request' };
  }

  if (UTF8_ENCODER.encode(rawText).byteLength > maxBytes) {
    return { ok: false, status: 413, code: 'payload_too_large' };
  }

  if (rawText.trim().length === 0) {
    return { ok: true, data: {} };
  }

  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, code: 'bad_request' };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, code: 'bad_request' };
  }
}

function checkProtocolVersion(request: Request, body?: Record<string, unknown>): boolean {
  const hdr = request.headers.get('X-Sync-Protocol-Version');
  if (hdr !== null && Number(hdr) !== SUPPORTED_SYNC_PROTOCOL_VERSION) {
    return false;
  }
  if (body && body.syncProtocolVersion !== undefined && Number(body.syncProtocolVersion) !== SUPPORTED_SYNC_PROTOCOL_VERSION) {
    return false;
  }
  return true;
}

function normalizeId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return ID_RE.test(trimmed) ? trimmed : null;
}

export async function handleSyncRequest(request: Request, env: AuthEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/sync/')) {
    return null;
  }

  const cors = buildCorsHeaders(request, env);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  if (!env.SESSION_PEPPER) {
    return jsonResponse({ ok: false, code: 'server_misconfigured' }, 500, cors);
  }

  if (!checkProtocolVersion(request)) {
    return jsonResponse(
      { ok: false, code: 'protocol_incompatible', error: 'Unsupported sync protocol version.' },
      426,
      cors
    );
  }

  // 1. Authenticate bearer session & require verified active user
  const token = getBearerToken(request);
  const session = token
    ? await validateSession({ db: env.DB, sessionPepper: env.SESSION_PEPPER, rawToken: token })
    : null;

  if (!session) {
    return jsonResponse({ ok: false, code: 'session_invalid', error: 'Invalid or expired session.' }, 401, cors);
  }

  if (!session.user.emailVerification) {
    return jsonResponse(
      {
        ok: false,
        code: 'email_verification_required',
        error: 'Verified email address required for cloud synchronization.',
      },
      403,
      cors
    );
  }

  const ownerId = session.user.id;
  const ip = getClientIp(request);

  const checkRate = async (bucket: SyncRateBucket): Promise<Response | null> => {
    const rl = await enforceSyncRateLimits({ db: env.DB, userId: ownerId, ip, bucket });
    if (!rl.allowed) {
      return jsonResponse(
        {
          ok: false,
          code: 'rate_limited',
          error: 'Sync rate limit exceeded.',
          retryAfterMs: rl.retryAfterSeconds * 1000,
        },
        429,
        { ...cors, 'Retry-After': String(rl.retryAfterSeconds) }
      );
    }
    return null;
  };

  // GET /sync/projects
  if (request.method === 'GET' && url.pathname === '/sync/projects') {
    const limited = await checkRate('meta_read');
    if (limited) return limited;

    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 50)));
    const cursor = url.searchParams.get('cursor');
    const includeTombstones = url.searchParams.get('includeTombstones') !== 'false';

    const projRes = cursor
      ? await env.DB
          .prepare(
            `SELECT p.id, p.title, p.description, p.content_updated_at, p.is_archived,
                    p.cloud_revision, p.head_checksum, p.total_chunks, p.updated_at
             FROM projects p
             WHERE p.owner_id = ?1 AND p.id > ?2
               AND NOT EXISTS (
                 SELECT 1 FROM tombstones t WHERE t.project_id = p.id AND t.status = 'deleted'
               )
             ORDER BY p.id ASC
             LIMIT ?3`
          )
          .bind(ownerId, cursor, limit + 1)
          .all<any>()
      : await env.DB
          .prepare(
            `SELECT p.id, p.title, p.description, p.content_updated_at, p.is_archived,
                    p.cloud_revision, p.head_checksum, p.total_chunks, p.updated_at
             FROM projects p
             WHERE p.owner_id = ?1
               AND NOT EXISTS (
                 SELECT 1 FROM tombstones t WHERE t.project_id = p.id AND t.status = 'deleted'
               )
             ORDER BY p.id ASC
             LIMIT ?2`
          )
          .bind(ownerId, limit + 1)
          .all<any>();

    const rows = projRes.results ?? [];
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore && page.length > 0 ? page[page.length - 1].id : null;

    const tombstones = includeTombstones
      ? (
          await env.DB
            .prepare(
              `SELECT project_id AS projectId, base_revision AS baseRevision,
                      deleted_by_device AS deletedByDevice, deleted_at AS deletedAt
               FROM tombstones
               WHERE owner_id = ?1 AND status = 'deleted'`
            )
            .bind(ownerId)
            .all<any>()
        ).results ?? []
      : [];

    return jsonResponse(
      {
        ok: true,
        syncProtocolVersion: SUPPORTED_SYNC_PROTOCOL_VERSION,
        projects: page.map((p: any) => ({
          id: p.id,
          title: p.title,
          description: p.description ?? '',
          contentUpdatedAt: p.content_updated_at,
          isArchived: Number(p.is_archived) === 1,
          cloudRevision: Number(p.cloud_revision),
          headChecksum: p.head_checksum,
          totalChunks: p.total_chunks !== null ? Number(p.total_chunks) : null,
          updatedAt: p.updated_at,
        })),
        tombstones,
        nextCursor,
      },
      200,
      cors
    );
  }

  // GET /sync/state
  if (request.method === 'GET' && url.pathname === '/sync/state') {
    const limited = await checkRate('meta_read');
    if (limited) return limited;

    const deviceId = normalizeId(url.searchParams.get('deviceId') ?? request.headers.get('X-Device-Id'));
    const rows = deviceId
      ? (
          await env.DB
            .prepare(
              `SELECT project_id AS projectId, device_id AS deviceId,
                      last_synced_revision AS lastSyncedRevision, last_synced_at AS lastSyncedAt,
                      head_checksum AS headChecksum, total_chunks AS totalChunks
               FROM sync_state
               WHERE user_id = ?1 AND device_id = ?2`
            )
            .bind(ownerId, deviceId)
            .all<any>()
        ).results ?? []
      : (
          await env.DB
            .prepare(
              `SELECT project_id AS projectId, device_id AS deviceId,
                      last_synced_revision AS lastSyncedRevision, last_synced_at AS lastSyncedAt,
                      head_checksum AS headChecksum, total_chunks AS totalChunks
               FROM sync_state
               WHERE user_id = ?1`
            )
            .bind(ownerId)
            .all<any>()
        ).results ?? [];

    return jsonResponse({ ok: true, states: rows }, 200, cors);
  }

  // POST /sync/devices/register
  if (request.method === 'POST' && url.pathname === '/sync/devices/register') {
    const limited = await checkRate('meta_read');
    if (limited) return limited;

    const parsed = await parseJsonWithLimit(request, MAX_META_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ ok: false, code: parsed.code }, parsed.status, cors);
    if (!checkProtocolVersion(request, parsed.data)) {
      return jsonResponse({ ok: false, code: 'protocol_incompatible' }, 426, cors);
    }

    const deviceId = normalizeId(parsed.data.deviceId ?? request.headers.get('X-Device-Id'));
    if (!deviceId) {
      return jsonResponse({ ok: false, code: 'invalid_device_id', error: 'Valid deviceId is required.' }, 400, cors);
    }

    const deviceName =
      typeof parsed.data.deviceName === 'string'
        ? parsed.data.deviceName.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 64)
        : null;
    const nowIso = new Date().toISOString();

    await env.DB
      .prepare(
        `INSERT INTO sync_devices (id, user_id, device_name, last_seen_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?4)
         ON CONFLICT(user_id, id) DO UPDATE SET
           device_name = COALESCE(excluded.device_name, sync_devices.device_name),
           last_seen_at = excluded.last_seen_at`
      )
      .bind(deviceId, ownerId, deviceName, nowIso)
      .run();

    return jsonResponse({ ok: true, deviceId, registeredAt: nowIso }, 200, cors);
  }

  // Project-scoped routes: /sync/projects/:projectId...
  const projMatch = url.pathname.match(/^\/sync\/projects\/([a-zA-Z0-9_-]{1,128})(?:\/(.*))?$/);
  if (!projMatch) {
    return jsonResponse({ ok: false, code: 'not_found', error: 'Not found' }, 404, cors);
  }

  const projectId = projMatch[1];
  const subPath = projMatch[2] || '';

  // GET /sync/projects/:projectId
  if (request.method === 'GET' && subPath === '') {
    const limited = await checkRate('meta_read');
    if (limited) return limited;

    const tomb = (
      await env.DB
        .prepare(
          `SELECT owner_id, base_revision AS baseRevision, deleted_by_device AS deletedByDevice,
                  deleted_at AS deletedAt, status
           FROM tombstones WHERE project_id = ?1 LIMIT 1`
        )
        .bind(projectId)
        .all<any>()
    ).results?.[0];

    if (tomb && tomb.status === 'deleted') {
      if (tomb.owner_id !== ownerId) {
        return jsonResponse({ ok: false, code: 'project_not_found', error: 'Project not found.' }, 404, cors);
      }
      return jsonResponse(
        {
          ok: true,
          tombstone: {
            projectId,
            baseRevision: tomb.baseRevision !== null ? Number(tomb.baseRevision) : null,
            deletedByDevice: tomb.deletedByDevice,
            deletedAt: tomb.deletedAt,
          },
        },
        200,
        cors
      );
    }

    const proj = (
      await env.DB
        .prepare(
          `SELECT id, title, description, content_updated_at, is_archived,
                  cloud_revision, head_checksum, total_chunks, fence_epoch, updated_at
           FROM projects WHERE id = ?1 AND owner_id = ?2 LIMIT 1`
        )
        .bind(projectId, ownerId)
        .all<any>()
    ).results?.[0];

    if (!proj) {
      return jsonResponse({ ok: false, code: 'project_not_found', error: 'Project not found.' }, 404, cors);
    }

    return jsonResponse(
      {
        ok: true,
        project: {
          id: proj.id,
          title: proj.title,
          description: proj.description ?? '',
          contentUpdatedAt: proj.content_updated_at,
          isArchived: Number(proj.is_archived) === 1,
          cloudRevision: Number(proj.cloud_revision),
          headChecksum: proj.head_checksum,
          totalChunks: proj.total_chunks !== null ? Number(proj.total_chunks) : null,
          fenceEpoch: proj.fence_epoch !== null ? Number(proj.fence_epoch) : null,
          updatedAt: proj.updated_at,
        },
      },
      200,
      cors
    );
  }

  // POST /sync/projects/:projectId/lease
  if (request.method === 'POST' && subPath === 'lease') {
    const limited = await checkRate('lease_publish_delete');
    if (limited) return limited;

    const parsed = await parseJsonWithLimit(request, MAX_META_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ ok: false, code: parsed.code }, parsed.status, cors);
    if (!checkProtocolVersion(request, parsed.data)) {
      return jsonResponse({ ok: false, code: 'protocol_incompatible' }, 426, cors);
    }

    const deviceId = normalizeId(parsed.data.deviceId ?? request.headers.get('X-Device-Id'));
    const headChecksum = typeof parsed.data.headChecksum === 'string' ? parsed.data.headChecksum.trim() : '';
    const expectedBaseRevision = Number(parsed.data.expectedBaseRevision);
    const targetRevision = Number(parsed.data.targetRevision);
    const totalChunks = Number(parsed.data.totalChunks);

    if (!deviceId || !SHA256_HEX_RE.test(headChecksum)) {
      return jsonResponse({ ok: false, code: 'invalid_request', error: 'Valid deviceId and headChecksum required.' }, 400, cors);
    }

    const res = await acquireOrResumeLease({
      db: env.DB,
      ownerId,
      projectId,
      deviceId,
      expectedBaseRevision,
      targetRevision,
      headChecksum,
      totalChunks,
    });

    if (!res.ok) {
      return jsonResponse(
        {
          ok: false,
          code: res.code,
          error: res.error,
          fenceEpoch: res.fenceEpoch,
          currentHeadRevision: res.currentHeadRevision,
        },
        res.status,
        cors
      );
    }

    return jsonResponse(res, 200, cors);
  }

  // POST /sync/projects/:projectId/chunks
  if (request.method === 'POST' && subPath === 'chunks') {
    const limited = await checkRate('chunk_write');
    if (limited) return limited;

    const parsed = await parseJsonWithLimit(request, MAX_CHUNKS_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ ok: false, code: parsed.code }, parsed.status, cors);
    if (!checkProtocolVersion(request, parsed.data)) {
      return jsonResponse({ ok: false, code: 'protocol_incompatible' }, 426, cors);
    }

    const deviceId = normalizeId(parsed.data.deviceId ?? request.headers.get('X-Device-Id'));
    const leaseToken = typeof parsed.data.leaseToken === 'string' ? parsed.data.leaseToken.trim() : '';
    const headChecksum = typeof parsed.data.headChecksum === 'string' ? parsed.data.headChecksum.trim() : '';
    const targetRevision = Number(parsed.data.targetRevision);
    const fenceEpoch = Number(parsed.data.fenceEpoch);
    const totalChunks = Number(parsed.data.totalChunks);
    const rawChunks = parsed.data.chunks;

    if (
      !deviceId ||
      !leaseToken ||
      !SHA256_HEX_RE.test(headChecksum) ||
      !Number.isInteger(targetRevision) ||
      targetRevision < 1 ||
      !Number.isInteger(fenceEpoch) ||
      fenceEpoch < 1 ||
      !Number.isInteger(totalChunks) ||
      totalChunks < 1 ||
      !Array.isArray(rawChunks) ||
      rawChunks.length === 0 ||
      rawChunks.length > MAX_CHUNKS_PER_BATCH
    ) {
      return jsonResponse(
        { ok: false, code: 'invalid_chunk_batch', error: 'Invalid chunk upload payload or batch size.' },
        400,
        cors
      );
    }

    const leaseCheck = await verifyAndRenewActiveLease({
      db: env.DB,
      ownerId,
      projectId,
      deviceId,
      targetRevision,
      fenceEpoch,
      leaseToken,
      headChecksum,
      totalChunks,
    });
    if (!leaseCheck.ok) {
      return jsonResponse({ ok: false, code: leaseCheck.code, error: leaseCheck.error }, leaseCheck.status, cors);
    }

    const nowIso = new Date().toISOString();
    const chunksToStore: StoredProjectChunk[] = [];
    for (const item of rawChunks) {
      if (!item || typeof item !== 'object') {
        return jsonResponse({ ok: false, code: 'invalid_chunk' }, 400, cors);
      }
      const chunkIndex = Number((item as any).chunkIndex);
      const chunkData = (item as any).chunkData;
      if (
        !Number.isInteger(chunkIndex) ||
        typeof chunkData !== 'string' ||
        chunkData.length === 0 ||
        UTF8_ENCODER.encode(chunkData).byteLength > MAX_CHUNK_UTF8_BYTES
      ) {
        return jsonResponse(
          { ok: false, code: 'invalid_chunk', error: 'Chunk exceeds size limit or has invalid index/data.' },
          400,
          cors
        );
      }
      chunksToStore.push({
        id: `${projectId}_${targetRevision}_${chunkIndex}`,
        ownerId,
        projectId,
        cloudRevision: targetRevision,
        chunkIndex,
        totalChunks,
        chunkData,
        checksum: headChecksum.toLowerCase(),
        createdAt: nowIso,
      });
    }

    const storage = new D1ChunkStorage(env.DB);
    try {
      await storage.putChunks(chunksToStore);
      return jsonResponse({ ok: true, storedCount: chunksToStore.length, totalChunks }, 200, cors);
    } catch (err) {
      if (err instanceof ChunkConflictError) {
        return jsonResponse({ ok: false, code: err.code, error: err.message }, 409, cors);
      }
      if (err instanceof ChunkValidationError) {
        return jsonResponse({ ok: false, code: err.code, error: err.message }, 400, cors);
      }
      throw err;
    }
  }

  // POST /sync/projects/:projectId/publish
  if (request.method === 'POST' && subPath === 'publish') {
    const limited = await checkRate('lease_publish_delete');
    if (limited) return limited;

    const parsed = await parseJsonWithLimit(request, MAX_META_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ ok: false, code: parsed.code }, parsed.status, cors);
    if (!checkProtocolVersion(request, parsed.data)) {
      return jsonResponse({ ok: false, code: 'protocol_incompatible' }, 426, cors);
    }

    const deviceId = normalizeId(parsed.data.deviceId ?? request.headers.get('X-Device-Id'));
    const leaseToken = typeof parsed.data.leaseToken === 'string' ? parsed.data.leaseToken.trim() : '';
    const headChecksum = typeof parsed.data.headChecksum === 'string' ? parsed.data.headChecksum.trim() : '';
    const title =
      typeof parsed.data.title === 'string' && parsed.data.title.trim().length > 0
        ? parsed.data.title.trim().normalize('NFC').slice(0, 200)
        : '';
    const expectedBaseRevision = Number(parsed.data.expectedBaseRevision);
    const targetRevision = Number(parsed.data.targetRevision);
    const fenceEpoch = Number(parsed.data.fenceEpoch);
    const totalChunks = Number(parsed.data.totalChunks);

    if (
      !deviceId ||
      !leaseToken ||
      !title ||
      !SHA256_HEX_RE.test(headChecksum) ||
      !Number.isInteger(fenceEpoch) ||
      fenceEpoch < 1 ||
      !Number.isInteger(totalChunks) ||
      totalChunks < 1
    ) {
      return jsonResponse({ ok: false, code: 'invalid_request', error: 'Invalid publish payload.' }, 400, cors);
    }

    const res = await publishRevision({
      db: env.DB,
      chunkStorage: new D1ChunkStorage(env.DB),
      ownerId,
      projectId,
      deviceId,
      expectedBaseRevision,
      targetRevision,
      fenceEpoch,
      leaseToken,
      headChecksum,
      totalChunks,
      title,
      description: typeof parsed.data.description === 'string' ? parsed.data.description.slice(0, 1000) : '',
      contentUpdatedAt: typeof parsed.data.contentUpdatedAt === 'string' ? parsed.data.contentUpdatedAt : null,
      isArchived: Boolean(parsed.data.isArchived),
    });

    if (!res.ok) {
      return jsonResponse(
        {
          ok: false,
          code: res.code,
          error: res.error,
          currentHeadRevision: res.currentHeadRevision,
        },
        res.status,
        cors
      );
    }

    return jsonResponse(res, 200, cors);
  }

  // GET /sync/projects/:projectId/revisions/:revision/chunks
  const revMatch = subPath.match(/^revisions\/(\d+)\/chunks$/);
  if (request.method === 'GET' && revMatch) {
    const limited = await checkRate('chunk_read');
    if (limited) return limited;

    const revision = Number(revMatch[1]);
    if (!Number.isInteger(revision) || revision < 1) {
      return jsonResponse({ ok: false, code: 'invalid_revision' }, 400, cors);
    }

    // Only serve committed revisions where revision <= published projects.cloud_revision
    const manifest = (
      await env.DB
        .prepare(
          `SELECT r.head_checksum AS headChecksum, r.total_chunks AS totalChunks
           FROM project_revisions r
           JOIN projects p ON p.id = r.project_id AND p.owner_id = r.owner_id
           WHERE r.project_id = ?1
             AND r.owner_id = ?2
             AND r.cloud_revision = ?3
             AND r.status = 'committed'
             AND r.cloud_revision <= p.cloud_revision
           LIMIT 1`
        )
        .bind(projectId, ownerId, revision)
        .all<{ headChecksum: string; totalChunks: number }>()
    ).results?.[0];

    if (!manifest) {
      return jsonResponse({ ok: false, code: 'revision_not_found', error: 'Committed revision not found.' }, 404, cors);
    }

    const storage = new D1ChunkStorage(env.DB);
    const chunks = await storage.getChunksForRevision(projectId, revision, ownerId);
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') || 50)));
    const slice = chunks.slice(offset, offset + limit);

    return jsonResponse(
      {
        ok: true,
        projectId,
        cloudRevision: revision,
        headChecksum: manifest.headChecksum,
        totalChunks: Number(manifest.totalChunks),
        chunks: slice.map((c) => ({
          chunkIndex: Number(c.chunkIndex),
          totalChunks: Number(c.totalChunks),
          chunkData: c.chunkData,
          checksum: c.checksum,
        })),
      },
      200,
      cors
    );
  }

  // DELETE /sync/projects/:projectId
  if (request.method === 'DELETE' && subPath === '') {
    const limited = await checkRate('lease_publish_delete');
    if (limited) return limited;

    const parsed = await parseJsonWithLimit(request, MAX_META_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ ok: false, code: parsed.code }, parsed.status, cors);
    if (!checkProtocolVersion(request, parsed.data)) {
      return jsonResponse({ ok: false, code: 'protocol_incompatible' }, 426, cors);
    }

    const deviceId = normalizeId(parsed.data.deviceId ?? request.headers.get('X-Device-Id'));
    const expectedBaseRevision = Number(parsed.data.expectedBaseRevision);
    if (!deviceId) {
      return jsonResponse({ ok: false, code: 'invalid_device_id', error: 'Valid deviceId is required.' }, 400, cors);
    }

    const res = await deleteProjectFenced({
      db: env.DB,
      ownerId,
      projectId,
      deviceId,
      expectedBaseRevision,
    });

    if (!res.ok) {
      return jsonResponse(
        {
          ok: false,
          code: res.code,
          error: res.error,
          currentHeadRevision: res.currentHeadRevision,
        },
        res.status,
        cors
      );
    }

    return jsonResponse(res, 200, cors);
  }

  return jsonResponse({ ok: false, code: 'not_found', error: 'Not found' }, 404, cors);
}
