/**
 * AppwriteSyncProvider.ts - ICloudSyncProvider Adapter for Appwrite Backend
 *
 * Wraps the existing Appwrite TablesDB + commit-gatekeeper Function transport
 * behind the provider-independent ICloudSyncProvider contract, preserving all
 * existing Appwrite sync semantics and test mock compatibility.
 */

import { Query } from 'node-appwrite';
import type { IAppwriteTablesDB, ICommitGatekeeper } from './AppwriteSyncManager';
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
  SYNC_PROTOCOL_VERSION,
  UploadChunksParams,
  UploadChunksResult,
} from './ICloudSyncProvider';
import { parseRetryAfterMs } from './syncErrorClassifier';

export interface AppwriteSyncProviderOptions {
  tables: IAppwriteTablesDB;
  gatekeeper: ICommitGatekeeper;
  databaseId?: string;
}

function mapAppwriteProjectRow(doc: any): RemoteProjectMetadata {
  return {
    id: String(doc.$id || doc.projectId || ''),
    ownerId: String(doc.ownerId || ''),
    title: String(doc.title || 'Untitled Screenplay'),
    description: typeof doc.description === 'string' ? doc.description : '',
    contentUpdatedAt: doc.contentUpdatedAt ?? null,
    isArchived: Boolean(doc.isArchived),
    cloudRevision: Number(doc.cloudRevision ?? 1),
    headChecksum: typeof doc.headChecksum === 'string' ? doc.headChecksum : null,
    totalChunks: doc.totalChunks !== undefined && doc.totalChunks !== null ? Number(doc.totalChunks) : null,
    fenceEpoch: doc.fenceEpoch !== undefined && doc.fenceEpoch !== null ? Number(doc.fenceEpoch) : null,
    updatedAt: String(doc.updatedAt || doc.$updatedAt || new Date().toISOString()),
  };
}

export class AppwriteSyncProvider implements ICloudSyncProvider {
  public readonly providerId = 'appwrite' as const;

  private readonly tables: IAppwriteTablesDB;
  private readonly gatekeeper: ICommitGatekeeper;
  private readonly databaseId: string;

  constructor(options: AppwriteSyncProviderOptions) {
    this.tables = options.tables;
    this.gatekeeper = options.gatekeeper;
    this.databaseId = options.databaseId || 'akhar-main';
  }

  public async registerDevice(params: {
    deviceId: string;
    deviceName?: string;
  }): Promise<{ ok: boolean; deviceId: string }> {
    return { ok: true, deviceId: params.deviceId };
  }

  public async listProjects(params: ListRemoteProjectsParams): Promise<ListRemoteProjectsResult> {
    const limit = Math.min(100, Math.max(1, params.limit ?? 100));
    const queries = [Query.equal('ownerId', params.ownerId), Query.limit(limit)];
    if (params.cursor) {
      queries.push(Query.cursorAfter(params.cursor));
    }

    const page: any = await this.tables.listRows(this.databaseId, 'projects', queries);
    const pageRows: any[] = page?.rows || page?.documents || [];
    const lastId = pageRows.length > 0 ? pageRows[pageRows.length - 1]?.$id : null;
    const nextCursor = pageRows.length >= limit && lastId && lastId !== params.cursor ? String(lastId) : null;

    return {
      projects: pageRows.map(mapAppwriteProjectRow),
      tombstones: [],
      nextCursor,
    };
  }

  public async getProject(params: {
    ownerId: string;
    projectId: string;
  }): Promise<GetRemoteProjectResult> {
    try {
      const doc = await this.tables.getRow(this.databaseId, 'projects', params.projectId);
      if (!doc) {
        return { found: false };
      }
      return {
        found: true,
        kind: 'project',
        project: mapAppwriteProjectRow(doc),
      };
    } catch (err: any) {
      if (err?.code === 404 || err?.status === 404) {
        return { found: false };
      }
      throw err;
    }
  }

  public async getSyncState(params: {
    ownerId: string;
    deviceId?: string;
  }): Promise<RemoteSyncStateEntry[]> {
    const queries = [Query.equal('ownerId', params.ownerId), Query.limit(100)];
    if (params.deviceId) {
      queries.push(Query.equal('deviceId', params.deviceId));
    }
    const res: any = await this.tables.listRows(this.databaseId, 'sync_state', queries);
    const rows: any[] = res?.rows || res?.documents || [];
    return rows.map((r) => ({
      projectId: String(r.projectId || ''),
      deviceId: String(r.deviceId || ''),
      lastSyncedRevision: Number(r.lastSyncedRevision ?? 0),
      lastSyncedAt: r.lastSyncedAt ?? null,
      headChecksum: r.headChecksum ?? null,
      totalChunks: r.totalChunks !== undefined && r.totalChunks !== null ? Number(r.totalChunks) : null,
    }));
  }

  public async acquireLease(params: AcquireLeaseParams): Promise<AcquireLeaseResult> {
    const payload: Record<string, any> = {
      syncProtocolVersion: SYNC_PROTOCOL_VERSION,
      action: 'acquire_lease',
      projectId: params.projectId,
      deviceId: params.deviceId,
      expectedBaseRevision: params.expectedBaseRevision,
      targetRevision: params.targetRevision,
      headChecksum: params.headChecksum,
      totalChunks: params.totalChunks,
    };
    if (params.supersedeManifest) {
      payload.supersedeManifest = true;
      payload.expectedEpoch = params.expectedEpoch;
    }

    const res = await this.gatekeeper.execute(payload);
    return {
      ok: res.statusCode === 200 && Boolean(res.body?.success),
      statusCode: res.statusCode,
      code: res.body?.code,
      error: res.body?.error,
      fenceEpoch: res.body?.fenceEpoch !== undefined ? Number(res.body.fenceEpoch) : undefined,
      currentHeadRevision:
        res.body?.currentHeadRevision !== undefined ? Number(res.body.currentHeadRevision) : undefined,
      retryAfterMs: parseRetryAfterMs(res) ?? undefined,
    };
  }

  public async uploadChunks(params: UploadChunksParams): Promise<UploadChunksResult> {
    const res = await this.gatekeeper.execute({
      syncProtocolVersion: SYNC_PROTOCOL_VERSION,
      action: 'upload_chunks',
      projectId: params.projectId,
      deviceId: params.deviceId,
      expectedBaseRevision: params.expectedBaseRevision,
      targetRevision: params.targetRevision,
      fenceEpoch: params.fenceEpoch,
      headChecksum: params.headChecksum,
      totalChunks: params.totalChunks,
      chunks: params.chunks.map((c) => ({
        chunkIndex: c.chunkIndex,
        chunkData: c.chunkData,
        checksum: c.checksum,
        totalChunks: c.totalChunks,
      })),
    });

    return {
      ok: res.statusCode === 200 && Boolean(res.body?.success),
      statusCode: res.statusCode,
      code: res.body?.code,
      error: res.body?.error,
      storedCount: res.body?.storedCount !== undefined ? Number(res.body.storedCount) : undefined,
      retryAfterMs: parseRetryAfterMs(res) ?? undefined,
    };
  }

  public async publishRevision(params: PublishRevisionParams): Promise<PublishRevisionResult> {
    const res = await this.gatekeeper.execute({
      syncProtocolVersion: SYNC_PROTOCOL_VERSION,
      action: 'publish',
      projectId: params.projectId,
      deviceId: params.deviceId,
      expectedBaseRevision: params.expectedBaseRevision,
      targetRevision: params.targetRevision,
      fenceEpoch: params.fenceEpoch,
      headChecksum: params.headChecksum,
      totalChunks: params.totalChunks,
      title: params.title,
      description: params.description ?? '',
    });

    return {
      ok: res.statusCode === 200 && Boolean(res.body?.success),
      statusCode: res.statusCode,
      code: res.body?.code,
      error: res.body?.error,
      cloudRevision: res.body?.cloudRevision !== undefined ? Number(res.body.cloudRevision) : undefined,
      headChecksum: res.body?.headChecksum,
      totalChunks: res.body?.totalChunks !== undefined ? Number(res.body.totalChunks) : undefined,
      fenceEpoch: res.body?.fenceEpoch !== undefined ? Number(res.body.fenceEpoch) : undefined,
      publishedAt: res.body?.publishedAt,
      idempotent: Boolean(res.body?.idempotent),
      currentHeadRevision:
        res.body?.currentHeadRevision !== undefined ? Number(res.body.currentHeadRevision) : undefined,
      retryAfterMs: parseRetryAfterMs(res) ?? undefined,
    };
  }

  public async downloadRevisionChunks(params: DownloadChunksParams): Promise<DownloadChunksResult> {
    const rawChunks: any[] = [];
    let chunkCursor: string | null = null;
    while (true) {
      const queries = [
        Query.equal('projectId', params.projectId),
        Query.equal('cloudRevision', params.cloudRevision),
        Query.equal('ownerId', params.ownerId),
        Query.orderAsc('chunkIndex'),
        Query.limit(100),
      ];
      if (chunkCursor) {
        queries.push(Query.cursorAfter(chunkCursor));
      }

      const result: any = await this.tables.listRows(this.databaseId, 'project_chunks', queries);
      const pageRows: any[] = result?.rows || result?.documents || [];
      if (pageRows.length === 0) {
        break;
      }
      rawChunks.push(...pageRows);
      if (pageRows.length < 100) {
        break;
      }
      chunkCursor = pageRows[pageRows.length - 1].$id;
    }

    const chunks: RemoteChunkRecord[] = rawChunks.map((doc: any) => ({
      projectId: String(doc.projectId || ''),
      cloudRevision: Number(doc.cloudRevision),
      chunkIndex: Number(doc.chunkIndex),
      totalChunks: Number(doc.totalChunks),
      chunkData: String(doc.chunkData || ''),
      checksum: String(doc.checksum || ''),
      ownerId: String(doc.ownerId || ''),
    }));

    return { chunks };
  }

  public async deleteProject(params: DeleteRemoteProjectParams): Promise<DeleteRemoteProjectResult> {
    const res = await this.gatekeeper.execute({
      syncProtocolVersion: SYNC_PROTOCOL_VERSION,
      action: 'delete_project',
      projectId: params.projectId,
      deviceId: params.deviceId,
      expectedBaseRevision: params.expectedBaseRevision,
    });

    return {
      ok: (res.statusCode === 200 && Boolean(res.body?.success)) || res.statusCode === 404,
      statusCode: res.statusCode,
      code: res.body?.code,
      error: res.body?.error,
      deleted: res.statusCode === 200 ? Boolean(res.body?.deleted ?? true) : undefined,
      idempotent: Boolean(res.body?.idempotent),
      currentHeadRevision:
        res.body?.currentHeadRevision !== undefined ? Number(res.body.currentHeadRevision) : undefined,
      retryAfterMs: parseRetryAfterMs(res) ?? undefined,
    };
  }
}
