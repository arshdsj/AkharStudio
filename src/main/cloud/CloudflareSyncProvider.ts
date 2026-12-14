/**
 * CloudflareSyncProvider.ts - Main-Process ICloudSyncProvider for Cloudflare Test Worker
 *
 * Communicates exclusively with the isolated Cloudflare test Worker
 * (`https://akhar-api-test.arshdsj.workers.dev`) using the main-process bearer
 * session from CloudflareAuthManager. Never logs or exposes bearer tokens or
 * screenplay contents.
 */

import {
  CLOUDFLARE_PRODUCTION_ENDPOINT,
  CLOUDFLARE_TEST_ENDPOINT,
  resolveCloudflareEndpoint,
} from './cloudflareEndpointConfig';
import {
  AcquireLeaseParams,
  AcquireLeaseResult,
  DeleteRemoteProjectParams,
  DeleteRemoteProjectResult,
  DownloadChunksParams,
  DownloadChunksResult,
  GetRemoteProjectResult,
  ICloudSyncProvider,
  ListRemoteProjectsParams,
  ListRemoteProjectsResult,
  PublishRevisionParams,
  PublishRevisionResult,
  RemoteChunkRecord,
  RemoteProjectMetadata,
  RemoteSyncStateEntry,
  RemoteTombstoneMetadata,
  SYNC_PROTOCOL_VERSION,
  SyncProviderError,
  UploadChunksParams,
  UploadChunksResult,
} from './ICloudSyncProvider';

export const CLOUDFLARE_MAX_CHUNK_UTF8_BYTES = 32768;
export const CLOUDFLARE_MAX_CHUNKS_PER_BATCH = 25;
export const CLOUDFLARE_MAX_CHUNKS_BODY_BYTES = 1024 * 1024;
export const CLOUDFLARE_MAX_CHUNKS_PER_REVISION = 80;
export const CLOUDFLARE_DOWNLOAD_PAGE_SIZE = 50;

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export interface CloudflareTokenSource {
  getActiveToken(): string | null;
}

export interface CloudflareSyncProviderOptions {
  authManager: CloudflareTokenSource;
  endpoint?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  isPackaged?: boolean;
  nodeEnv?: string;
}

function parseRetryAfterHeaderMs(headers: Headers, bodyRetryMs?: unknown): number | undefined {
  if (typeof bodyRetryMs === 'number' && Number.isFinite(bodyRetryMs) && bodyRetryMs > 0) {
    return bodyRetryMs;
  }
  const ra = headers.get('Retry-After');
  if (!ra) return undefined;
  const sec = Number(ra);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.ceil(sec * 1000);
  }
  return undefined;
}

function sanitizeErrorMessage(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw ?? 'Unknown error');
  return msg.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]').slice(0, 300);
}

export class CloudflareSyncProvider implements ICloudSyncProvider {
  public readonly providerId = 'cloudflare' as const;

  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly authManager: CloudflareTokenSource;
  private readonly fetchFn: typeof fetch;

  constructor(options: CloudflareSyncProviderOptions) {
    this.authManager = options.authManager;
    const isPackaged = options.isPackaged ?? false;
    const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
    const isProduction = isPackaged || nodeEnv === 'production';
    const defaultEndpoint = isProduction
      ? CLOUDFLARE_PRODUCTION_ENDPOINT
      : CLOUDFLARE_TEST_ENDPOINT;
    this.endpoint = CloudflareSyncProvider.validateEndpoint(
      options.endpoint ?? defaultEndpoint,
      isPackaged,
      nodeEnv
    );
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private static validateEndpoint(raw: string, isPackaged: boolean, nodeEnv?: string): string {
    return resolveCloudflareEndpoint({
      isPackaged,
      nodeEnv,
      requestedEndpoint: raw,
      label: 'Cloudflare sync',
    });
  }

  private async requestJson(
    method: 'GET' | 'POST' | 'DELETE',
    pathWithQuery: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ status: number; headers: Headers; data: Record<string, any> }> {
    const token = this.authManager.getActiveToken();
    if (!token) {
      throw new SyncProviderError('Invalid or expired Cloudflare session.', {
        statusCode: 401,
        code: 'session_invalid',
      });
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw new SyncProviderError('Sync request aborted.', { isTimeout: false });
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      'X-Sync-Protocol-Version': String(SYNC_PROTOCOL_VERSION),
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await this.fetchFn(`${this.endpoint}${pathWithQuery}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err: any) {
      if (timedOut) {
        throw new SyncProviderError(`Cloudflare sync request timed out after ${this.timeoutMs}ms.`, {
          statusCode: 408,
          code: 'timeout',
          isTimeout: true,
        });
      }
      if (signal?.aborted) {
        throw new SyncProviderError('Sync request aborted.', { isTimeout: false });
      }
      throw new SyncProviderError(
        `Cloudflare sync network error: ${sanitizeErrorMessage(err)}`,
        { isNetworkError: true }
      );
    } finally {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }

    let rawText = '';
    try {
      rawText = await response.text();
    } catch (err: any) {
      throw new SyncProviderError(
        `Failed reading Cloudflare sync response: ${sanitizeErrorMessage(err)}`,
        { statusCode: response.status, isNetworkError: true }
      );
    }

    let parsed: Record<string, any> = {};
    if (rawText.trim().length > 0) {
      try {
        const json = JSON.parse(rawText);
        if (!json || typeof json !== 'object' || Array.isArray(json)) {
          throw new Error('Response JSON must be an object');
        }
        parsed = json as Record<string, any>;
      } catch {
        throw new SyncProviderError(
          `Malformed JSON response from Cloudflare sync backend (HTTP ${response.status}).`,
          { statusCode: response.status, code: 'malformed_response' }
        );
      }
    }

    const retryAfterMs = parseRetryAfterHeaderMs(response.headers, parsed.retryAfterMs);

    if (response.status === 401) {
      throw new SyncProviderError(parsed.error || 'Invalid or expired Cloudflare session.', {
        statusCode: 401,
        code: parsed.code || 'session_invalid',
      });
    }
    if (response.status === 403) {
      throw new SyncProviderError(
        parsed.error || 'Verified email address required for cloud synchronization.',
        { statusCode: 403, code: parsed.code || 'email_verification_required' }
      );
    }
    if (response.status === 426) {
      throw new SyncProviderError(parsed.error || 'Unsupported sync protocol version.', {
        statusCode: 426,
        code: parsed.code || 'protocol_incompatible',
      });
    }
    if (response.status === 429) {
      throw new SyncProviderError(parsed.error || 'Sync rate limit exceeded.', {
        statusCode: 429,
        code: parsed.code || 'rate_limited',
        retryAfterMs,
      });
    }
    if (response.status === 413) {
      throw new SyncProviderError(parsed.error || 'Sync payload exceeds server size limit.', {
        statusCode: 413,
        code: parsed.code || 'payload_too_large',
      });
    }
    if (response.status >= 500) {
      throw new SyncProviderError(
        parsed.error || `Cloudflare sync server error (HTTP ${response.status}).`,
        { statusCode: response.status, code: parsed.code || 'server_error', retryAfterMs }
      );
    }

    return { status: response.status, headers: response.headers, data: parsed };
  }

  public async registerDevice(params: {
    deviceId: string;
    deviceName?: string;
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; deviceId: string }> {
    const { status, data } = await this.requestJson(
      'POST',
      '/sync/devices/register',
      {
        syncProtocolVersion: SYNC_PROTOCOL_VERSION,
        deviceId: params.deviceId,
        ...(params.deviceName ? { deviceName: params.deviceName } : {}),
      },
      params.signal
    );

    if (status !== 200 || data.ok !== true) {
      throw new SyncProviderError(data.error || `Device registration failed (HTTP ${status}).`, {
        statusCode: status,
        code: data.code,
      });
    }

    return { ok: true, deviceId: String(data.deviceId || params.deviceId) };
  }

  public async listProjects(params: ListRemoteProjectsParams): Promise<ListRemoteProjectsResult> {
    const limit = Math.min(100, Math.max(1, params.limit ?? 100));
    const qs = new URLSearchParams();
    qs.set('limit', String(limit));
    if (params.cursor) {
      qs.set('cursor', params.cursor);
    }
    if (params.includeTombstones !== undefined) {
      qs.set('includeTombstones', String(params.includeTombstones));
    }

    const { status, data } = await this.requestJson(
      'GET',
      `/sync/projects?${qs.toString()}`,
      undefined,
      params.signal
    );
    if (status !== 200 || data.ok !== true || !Array.isArray(data.projects)) {
      throw new SyncProviderError(data.error || `Failed to list remote projects (HTTP ${status}).`, {
        statusCode: status,
        code: data.code,
      });
    }

    const projects: RemoteProjectMetadata[] = data.projects.map((p: any) => ({
      id: String(p.id),
      ownerId: params.ownerId,
      title: String(p.title || 'Untitled Screenplay'),
      description: typeof p.description === 'string' ? p.description : '',
      contentUpdatedAt: p.contentUpdatedAt ?? null,
      isArchived: Boolean(p.isArchived),
      cloudRevision: Number(p.cloudRevision ?? 1),
      headChecksum: typeof p.headChecksum === 'string' ? p.headChecksum : null,
      totalChunks: p.totalChunks !== undefined && p.totalChunks !== null ? Number(p.totalChunks) : null,
      fenceEpoch: p.fenceEpoch !== undefined && p.fenceEpoch !== null ? Number(p.fenceEpoch) : null,
      updatedAt: String(p.updatedAt || new Date().toISOString()),
    }));

    const tombstones: RemoteTombstoneMetadata[] = Array.isArray(data.tombstones)
      ? data.tombstones.map((t: any) => ({
          projectId: String(t.projectId),
          baseRevision: t.baseRevision !== undefined && t.baseRevision !== null ? Number(t.baseRevision) : null,
          deletedByDevice: String(t.deletedByDevice || ''),
          deletedAt: String(t.deletedAt || ''),
        }))
      : [];

    return {
      projects,
      tombstones,
      nextCursor: typeof data.nextCursor === 'string' ? data.nextCursor : null,
    };
  }

  public async getProject(params: {
    ownerId: string;
    projectId: string;
    signal?: AbortSignal;
  }): Promise<GetRemoteProjectResult> {
    const encodedId = encodeURIComponent(params.projectId);
    const { status, data } = await this.requestJson(
      'GET',
      `/sync/projects/${encodedId}`,
      undefined,
      params.signal
    );

    if (status === 404) {
      return { found: false };
    }
    if (status !== 200 || data.ok !== true) {
      throw new SyncProviderError(data.error || `Failed to fetch project metadata (HTTP ${status}).`, {
        statusCode: status,
        code: data.code,
      });
    }

    if (data.tombstone && typeof data.tombstone === 'object') {
      return {
        found: true,
        kind: 'tombstone',
        tombstone: {
          projectId: String(data.tombstone.projectId || params.projectId),
          baseRevision:
            data.tombstone.baseRevision !== undefined && data.tombstone.baseRevision !== null
              ? Number(data.tombstone.baseRevision)
              : null,
          deletedByDevice: String(data.tombstone.deletedByDevice || ''),
          deletedAt: String(data.tombstone.deletedAt || ''),
        },
      };
    }

    if (data.project && typeof data.project === 'object') {
      const p = data.project;
      return {
        found: true,
        kind: 'project',
        project: {
          id: String(p.id || params.projectId),
          ownerId: params.ownerId,
          title: String(p.title || 'Untitled Screenplay'),
          description: typeof p.description === 'string' ? p.description : '',
          contentUpdatedAt: p.contentUpdatedAt ?? null,
          isArchived: Boolean(p.isArchived),
          cloudRevision: Number(p.cloudRevision ?? 1),
          headChecksum: typeof p.headChecksum === 'string' ? p.headChecksum : null,
          totalChunks: p.totalChunks !== undefined && p.totalChunks !== null ? Number(p.totalChunks) : null,
          fenceEpoch: p.fenceEpoch !== undefined && p.fenceEpoch !== null ? Number(p.fenceEpoch) : null,
          updatedAt: String(p.updatedAt || new Date().toISOString()),
        },
      };
    }

    throw new SyncProviderError('Malformed project response from Cloudflare sync backend.', {
      statusCode: status,
      code: 'malformed_response',
    });
  }

  public async getSyncState(params: {
    ownerId: string;
    deviceId?: string;
    signal?: AbortSignal;
  }): Promise<RemoteSyncStateEntry[]> {
    const qs = new URLSearchParams();
    if (params.deviceId) {
      qs.set('deviceId', params.deviceId);
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const { status, data } = await this.requestJson('GET', `/sync/state${suffix}`, undefined, params.signal);
    if (status !== 200 || data.ok !== true || !Array.isArray(data.states)) {
      throw new SyncProviderError(data.error || `Failed to fetch sync state (HTTP ${status}).`, {
        statusCode: status,
        code: data.code,
      });
    }

    return data.states.map((s: any) => ({
      projectId: String(s.projectId),
      deviceId: String(s.deviceId),
      lastSyncedRevision: Number(s.lastSyncedRevision ?? 0),
      lastSyncedAt: s.lastSyncedAt ?? null,
      headChecksum: s.headChecksum ?? null,
      totalChunks: s.totalChunks !== undefined && s.totalChunks !== null ? Number(s.totalChunks) : null,
    }));
  }

  public async acquireLease(params: AcquireLeaseParams): Promise<AcquireLeaseResult> {
    if (params.totalChunks > CLOUDFLARE_MAX_CHUNKS_PER_REVISION) {
      return {
        ok: false,
        statusCode: 413,
        code: 'revision_too_large',
        error: `Revision exceeds maximum ${CLOUDFLARE_MAX_CHUNKS_PER_REVISION} chunks (${params.totalChunks} chunks).`,
      };
    }

    const encodedId = encodeURIComponent(params.projectId);
    const { status, data } = await this.requestJson(
      'POST',
      `/sync/projects/${encodedId}/lease`,
      {
        syncProtocolVersion: SYNC_PROTOCOL_VERSION,
        deviceId: params.deviceId,
        expectedBaseRevision: params.expectedBaseRevision,
        targetRevision: params.targetRevision,
        headChecksum: params.headChecksum,
        totalChunks: params.totalChunks,
      },
      params.signal
    );

    if (status === 200 && data.ok === true && typeof data.leaseToken === 'string') {
      return {
        ok: true,
        statusCode: 200,
        fenceEpoch: Number(data.fenceEpoch),
        leaseToken: data.leaseToken,
        expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : undefined,
        resumed: Boolean(data.resumed),
      };
    }

    return {
      ok: false,
      statusCode: status,
      code: data.code,
      error: data.error,
      fenceEpoch: data.fenceEpoch !== undefined ? Number(data.fenceEpoch) : undefined,
      currentHeadRevision:
        data.currentHeadRevision !== undefined ? Number(data.currentHeadRevision) : undefined,
    };
  }

  public async uploadChunks(params: UploadChunksParams): Promise<UploadChunksResult> {
    if (!params.leaseToken) {
      return {
        ok: false,
        statusCode: 409,
        code: 'stale_fence_epoch',
        error: 'Missing Cloudflare lease token for chunk upload.',
      };
    }

    const encodedId = encodeURIComponent(params.projectId);

    // Split into sub-batches that satisfy both <= 25 chunks and <= 1 MB JSON body
    const subBatches: Array<typeof params.chunks> = [];
    let current: typeof params.chunks = [];

    for (const chunk of params.chunks) {
      if (Buffer.byteLength(chunk.chunkData, 'utf8') > CLOUDFLARE_MAX_CHUNK_UTF8_BYTES) {
        return {
          ok: false,
          statusCode: 413,
          code: 'chunk_too_large',
          error: `Chunk ${chunk.chunkIndex} exceeds ${CLOUDFLARE_MAX_CHUNK_UTF8_BYTES} UTF-8 bytes.`,
        };
      }

      const candidate = [...current, chunk];
      const candidateBody = JSON.stringify({
        syncProtocolVersion: SYNC_PROTOCOL_VERSION,
        deviceId: params.deviceId,
        targetRevision: params.targetRevision,
        fenceEpoch: params.fenceEpoch,
        leaseToken: params.leaseToken,
        headChecksum: params.headChecksum,
        totalChunks: params.totalChunks,
        chunks: candidate.map((c) => ({ chunkIndex: c.chunkIndex, chunkData: c.chunkData })),
      });

      if (
        current.length > 0 &&
        (candidate.length > CLOUDFLARE_MAX_CHUNKS_PER_BATCH ||
          Buffer.byteLength(candidateBody, 'utf8') > CLOUDFLARE_MAX_CHUNKS_BODY_BYTES - 1024)
      ) {
        subBatches.push(current);
        current = [chunk];
      } else {
        current = candidate;
      }
    }
    if (current.length > 0) {
      subBatches.push(current);
    }

    let totalStored = 0;
    for (const batch of subBatches) {
      const { status, data } = await this.requestJson(
        'POST',
        `/sync/projects/${encodedId}/chunks`,
        {
          syncProtocolVersion: SYNC_PROTOCOL_VERSION,
          deviceId: params.deviceId,
          targetRevision: params.targetRevision,
          fenceEpoch: params.fenceEpoch,
          leaseToken: params.leaseToken,
          headChecksum: params.headChecksum,
          totalChunks: params.totalChunks,
          chunks: batch.map((c) => ({ chunkIndex: c.chunkIndex, chunkData: c.chunkData })),
        },
        params.signal
      );

      if (status !== 200 || data.ok !== true) {
        return {
          ok: false,
          statusCode: status,
          code: data.code,
          error: data.error,
        };
      }
      totalStored += Number(data.storedCount ?? batch.length);
    }

    return {
      ok: true,
      statusCode: 200,
      storedCount: totalStored,
    };
  }

  public async publishRevision(params: PublishRevisionParams): Promise<PublishRevisionResult> {
    if (!params.leaseToken) {
      return {
        ok: false,
        statusCode: 409,
        code: 'stale_fence_epoch',
        error: 'Missing Cloudflare lease token for publication.',
      };
    }

    const encodedId = encodeURIComponent(params.projectId);
    const { status, data } = await this.requestJson(
      'POST',
      `/sync/projects/${encodedId}/publish`,
      {
        syncProtocolVersion: SYNC_PROTOCOL_VERSION,
        deviceId: params.deviceId,
        expectedBaseRevision: params.expectedBaseRevision,
        targetRevision: params.targetRevision,
        fenceEpoch: params.fenceEpoch,
        leaseToken: params.leaseToken,
        headChecksum: params.headChecksum,
        totalChunks: params.totalChunks,
        title: params.title,
        description: params.description ?? '',
        contentUpdatedAt: params.contentUpdatedAt ?? null,
        isArchived: Boolean(params.isArchived),
      },
      params.signal
    );

    if (status === 200 && data.ok === true) {
      return {
        ok: true,
        statusCode: 200,
        cloudRevision: Number(data.cloudRevision ?? params.targetRevision),
        headChecksum: data.headChecksum ?? params.headChecksum,
        totalChunks: Number(data.totalChunks ?? params.totalChunks),
        fenceEpoch: Number(data.fenceEpoch ?? params.fenceEpoch),
        publishedAt: data.publishedAt,
        idempotent: Boolean(data.idempotent),
      };
    }

    return {
      ok: false,
      statusCode: status,
      code: data.code,
      error: data.error,
      currentHeadRevision:
        data.currentHeadRevision !== undefined ? Number(data.currentHeadRevision) : undefined,
    };
  }

  public async downloadRevisionChunks(params: DownloadChunksParams): Promise<DownloadChunksResult> {
    const encodedId = encodeURIComponent(params.projectId);
    const allChunks: RemoteChunkRecord[] = [];
    let offset = 0;
    let headChecksum: string | undefined;
    let totalChunks: number | undefined;

    while (true) {
      const qs = new URLSearchParams({
        offset: String(offset),
        limit: String(CLOUDFLARE_DOWNLOAD_PAGE_SIZE),
      });
      const { status, data } = await this.requestJson(
        'GET',
        `/sync/projects/${encodedId}/revisions/${params.cloudRevision}/chunks?${qs.toString()}`,
        undefined,
        params.signal
      );

      if (status !== 200 || data.ok !== true || !Array.isArray(data.chunks)) {
        throw new SyncProviderError(
          data.error || `Failed to download revision chunks (HTTP ${status}).`,
          { statusCode: status, code: data.code }
        );
      }

      if (typeof data.headChecksum === 'string') {
        headChecksum = data.headChecksum;
      }
      if (data.totalChunks !== undefined) {
        totalChunks = Number(data.totalChunks);
      }

      const page: RemoteChunkRecord[] = data.chunks.map((c: any) => ({
        projectId: params.projectId,
        cloudRevision: params.cloudRevision,
        chunkIndex: Number(c.chunkIndex),
        totalChunks: Number(c.totalChunks),
        chunkData: String(c.chunkData),
        checksum: String(c.checksum),
        ownerId: params.ownerId,
      }));

      allChunks.push(...page);

      if (page.length < CLOUDFLARE_DOWNLOAD_PAGE_SIZE || (totalChunks !== undefined && allChunks.length >= totalChunks)) {
        break;
      }
      offset += page.length;
    }

    return {
      chunks: allChunks,
      headChecksum,
      totalChunks,
    };
  }

  public async deleteProject(params: DeleteRemoteProjectParams): Promise<DeleteRemoteProjectResult> {
    const encodedId = encodeURIComponent(params.projectId);
    const { status, data } = await this.requestJson(
      'DELETE',
      `/sync/projects/${encodedId}`,
      {
        syncProtocolVersion: SYNC_PROTOCOL_VERSION,
        deviceId: params.deviceId,
        expectedBaseRevision: params.expectedBaseRevision,
      },
      params.signal
    );

    if (status === 404) {
      return { ok: true, statusCode: 404, deleted: true };
    }
    if (status === 200 && data.ok === true) {
      return {
        ok: true,
        statusCode: 200,
        deleted: Boolean(data.deleted ?? true),
        idempotent: Boolean(data.idempotent),
        fenceEpoch: data.fenceEpoch !== undefined ? Number(data.fenceEpoch) : undefined,
      };
    }

    return {
      ok: false,
      statusCode: status,
      code: data.code,
      error: data.error,
      currentHeadRevision:
        data.currentHeadRevision !== undefined ? Number(data.currentHeadRevision) : undefined,
    };
  }
}
