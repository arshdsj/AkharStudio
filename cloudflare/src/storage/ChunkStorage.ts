/**
 * ChunkStorage.ts - Backend-agnostic snapshot chunk storage abstraction.
 *
 * Separates immutable snapshot chunk storage from relational metadata/lease
 * operations so D1 can be replaced by R2 in a future phase without rewriting
 * the sync protocol or client sync engine.
 */

export interface StoredProjectChunk {
  id: string;
  ownerId: string;
  projectId: string;
  cloudRevision: number;
  chunkIndex: number;
  totalChunks: number;
  chunkData: string;
  checksum: string;
  createdAt: string;
}

export interface ChunkVerificationResult {
  valid: boolean;
  chunkCount: number;
  computedChecksum?: string;
  error?: string;
}

export class ChunkConflictError extends Error {
  public readonly code = 'chunk_conflict';
  public readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'ChunkConflictError';
  }
}

export class ChunkValidationError extends Error {
  public readonly code = 'invalid_chunk';
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ChunkValidationError';
  }
}

export interface ChunkStorageBackend {
  readonly backendName: 'd1' | 'r2';

  /**
   * Persist a single immutable chunk for (projectId, cloudRevision, chunkIndex).
   * Identical duplicates are idempotent; conflicting payloads throw ChunkConflictError.
   */
  putChunk(chunk: StoredProjectChunk): Promise<void>;

  /**
   * Persist a batch of immutable chunks atomically.
   * Identical duplicates are idempotent; conflicting payloads throw ChunkConflictError.
   */
  putChunks(chunks: StoredProjectChunk[]): Promise<void>;

  /**
   * Retrieve all chunks for a given project revision, ordered by chunkIndex ASC.
   */
  getChunksForRevision(
    projectId: string,
    cloudRevision: number,
    ownerId: string
  ): Promise<StoredProjectChunk[]>;

  /**
   * Delete uncommitted/stale chunks for a specific project revision and owner.
   */
  deleteChunksForRevision(
    projectId: string,
    cloudRevision: number,
    ownerId: string
  ): Promise<number>;

  /**
   * Reassemble chunkData and verify canonical ProjectSnapshot SHA-256 digest
   * (matching ProjectSnapshotManager.ts: sha256(JSON.stringify(snapshot.project))).
   */
  verifyRevisionChecksum(
    projectId: string,
    cloudRevision: number,
    ownerId: string,
    expectedChecksum: string,
    expectedTotalChunks: number
  ): Promise<ChunkVerificationResult>;
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
