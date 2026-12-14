/**
 * ICloudSyncProvider.ts - Provider-Independent Cloud Synchronization Contract
 *
 * Defines application-owned domain types and remote sync transport operations,
 * decoupling the main-process sync orchestrator from Appwrite-specific SDKs
 * or Cloudflare Worker HTTP details.
 */

import type { CloudProviderId } from './ICloudAuthProvider';

export const SYNC_PROTOCOL_VERSION = 1;

export interface RemoteProjectMetadata {
  id: string;
  ownerId: string;
  title: string;
  description: string;
  contentUpdatedAt: string | null;
  isArchived: boolean;
  cloudRevision: number;
  headChecksum: string | null;
  totalChunks: number | null;
  fenceEpoch: number | null;
  updatedAt: string;
}

export interface RemoteTombstoneMetadata {
  projectId: string;
  baseRevision: number | null;
  deletedByDevice: string;
  deletedAt: string;
}

export interface RemoteSyncStateEntry {
  projectId: string;
  deviceId: string;
  lastSyncedRevision: number;
  lastSyncedAt: string | null;
  headChecksum: string | null;
  totalChunks: number | null;
}

export interface RemoteChunkRecord {
  projectId: string;
  cloudRevision: number;
  chunkIndex: number;
  totalChunks: number;
  chunkData: string;
  checksum: string;
  ownerId: string;
}

export interface ListRemoteProjectsParams {
  ownerId: string;
  limit?: number;
  cursor?: string | null;
  includeTombstones?: boolean;
  signal?: AbortSignal;
}

export interface ListRemoteProjectsResult {
  projects: RemoteProjectMetadata[];
  tombstones: RemoteTombstoneMetadata[];
  nextCursor: string | null;
}

export type GetRemoteProjectResult =
  | { found: false }
  | { found: true; kind: 'project'; project: RemoteProjectMetadata }
  | { found: true; kind: 'tombstone'; tombstone: RemoteTombstoneMetadata };

export interface AcquireLeaseParams {
  ownerId: string;
  projectId: string;
  deviceId: string;
  expectedBaseRevision: number;
  targetRevision: number;
  headChecksum: string;
  totalChunks: number;
  supersedeManifest?: boolean;
  expectedEpoch?: number;
  signal?: AbortSignal;
}

export interface AcquireLeaseResult {
  ok: boolean;
  statusCode: number;
  code?: string;
  error?: string;
  fenceEpoch?: number;
  leaseToken?: string;
  expiresAt?: string;
  resumed?: boolean;
  currentHeadRevision?: number;
  retryAfterMs?: number;
}

export interface UploadChunkItem {
  chunkIndex: number;
  chunkData: string;
  checksum: string;
  totalChunks: number;
}

export interface UploadChunksParams {
  ownerId: string;
  projectId: string;
  deviceId: string;
  expectedBaseRevision: number;
  targetRevision: number;
  fenceEpoch: number;
  leaseToken?: string;
  headChecksum: string;
  totalChunks: number;
  chunks: UploadChunkItem[];
  signal?: AbortSignal;
}

export interface UploadChunksResult {
  ok: boolean;
  statusCode: number;
  code?: string;
  error?: string;
  storedCount?: number;
  retryAfterMs?: number;
}

export interface PublishRevisionParams {
  ownerId: string;
  projectId: string;
  deviceId: string;
  expectedBaseRevision: number;
  targetRevision: number;
  fenceEpoch: number;
  leaseToken?: string;
  headChecksum: string;
  totalChunks: number;
  title: string;
  description?: string;
  contentUpdatedAt?: string | null;
  isArchived?: boolean;
  signal?: AbortSignal;
}

export interface PublishRevisionResult {
  ok: boolean;
  statusCode: number;
  code?: string;
  error?: string;
  cloudRevision?: number;
  headChecksum?: string;
  totalChunks?: number;
  fenceEpoch?: number;
  publishedAt?: string;
  idempotent?: boolean;
  currentHeadRevision?: number;
  retryAfterMs?: number;
}

export interface DownloadChunksParams {
  ownerId: string;
  projectId: string;
  cloudRevision: number;
  expectedTotalChunks?: number;
  signal?: AbortSignal;
}

export interface DownloadChunksResult {
  chunks: RemoteChunkRecord[];
  headChecksum?: string;
  totalChunks?: number;
}

export interface DeleteRemoteProjectParams {
  ownerId: string;
  projectId: string;
  deviceId: string;
  expectedBaseRevision: number;
  signal?: AbortSignal;
}

export interface DeleteRemoteProjectResult {
  ok: boolean;
  statusCode: number;
  code?: string;
  error?: string;
  deleted?: boolean;
  idempotent?: boolean;
  fenceEpoch?: number;
  currentHeadRevision?: number;
  retryAfterMs?: number;
}

export class SyncProviderError extends Error {
  public readonly statusCode?: number;
  public readonly code?: string;
  public readonly retryAfterMs?: number;
  public readonly isTimeout: boolean;
  public readonly isNetworkError: boolean;

  constructor(
    message: string,
    options: {
      statusCode?: number;
      code?: string;
      retryAfterMs?: number;
      isTimeout?: boolean;
      isNetworkError?: boolean;
    } = {}
  ) {
    super(message);
    this.name = 'SyncProviderError';
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.retryAfterMs = options.retryAfterMs;
    this.isTimeout = Boolean(options.isTimeout);
    this.isNetworkError = Boolean(options.isNetworkError);
  }
}

export interface ICloudSyncProvider {
  readonly providerId: CloudProviderId;

  registerDevice(params: {
    deviceId: string;
    deviceName?: string;
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; deviceId: string }>;

  listProjects(params: ListRemoteProjectsParams): Promise<ListRemoteProjectsResult>;

  getProject(params: {
    ownerId: string;
    projectId: string;
    signal?: AbortSignal;
  }): Promise<GetRemoteProjectResult>;

  getSyncState(params: {
    ownerId: string;
    deviceId?: string;
    signal?: AbortSignal;
  }): Promise<RemoteSyncStateEntry[]>;

  acquireLease(params: AcquireLeaseParams): Promise<AcquireLeaseResult>;

  uploadChunks(params: UploadChunksParams): Promise<UploadChunksResult>;

  publishRevision(params: PublishRevisionParams): Promise<PublishRevisionResult>;

  downloadRevisionChunks(params: DownloadChunksParams): Promise<DownloadChunksResult>;

  deleteProject(params: DeleteRemoteProjectParams): Promise<DeleteRemoteProjectResult>;
}
