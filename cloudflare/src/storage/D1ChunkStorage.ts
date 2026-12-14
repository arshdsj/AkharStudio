import {
  ChunkConflictError,
  ChunkStorageBackend,
  ChunkValidationError,
  ChunkVerificationResult,
  StoredProjectChunk,
  sha256Hex,
} from './ChunkStorage';

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  run(): Promise<{ meta?: { changes?: number } }>;
  all<T = unknown>(): Promise<{ results?: T[] }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]>;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function validateChunk(chunk: StoredProjectChunk): void {
  if (!chunk.id || typeof chunk.id !== 'string') {
    throw new ChunkValidationError('Chunk id is required.');
  }
  if (!chunk.ownerId || typeof chunk.ownerId !== 'string') {
    throw new ChunkValidationError('Chunk ownerId is required.');
  }
  if (!chunk.projectId || typeof chunk.projectId !== 'string') {
    throw new ChunkValidationError('Chunk projectId is required.');
  }
  if (!Number.isInteger(chunk.cloudRevision) || chunk.cloudRevision < 1) {
    throw new ChunkValidationError('Chunk cloudRevision must be an integer >= 1.');
  }
  if (!Number.isInteger(chunk.totalChunks) || chunk.totalChunks < 1) {
    throw new ChunkValidationError('Chunk totalChunks must be an integer >= 1.');
  }
  if (!Number.isInteger(chunk.chunkIndex) || chunk.chunkIndex < 0 || chunk.chunkIndex >= chunk.totalChunks) {
    throw new ChunkValidationError('Chunk chunkIndex must satisfy 0 <= chunkIndex < totalChunks.');
  }
  if (typeof chunk.chunkData !== 'string' || chunk.chunkData.length === 0) {
    throw new ChunkValidationError('Chunk chunkData must be a non-empty string.');
  }
  if (typeof chunk.checksum !== 'string' || !SHA256_HEX_RE.test(chunk.checksum)) {
    throw new ChunkValidationError('Chunk checksum must be a 64-character SHA-256 hex digest.');
  }
  if (!chunk.createdAt || typeof chunk.createdAt !== 'string') {
    throw new ChunkValidationError('Chunk createdAt is required.');
  }
}

/**
 * D1ChunkStorage - Hardened D1 implementation of ChunkStorageBackend.
 *
 * - Distinguishes identical duplicate chunks (idempotent no-op) from conflicting
 *   payloads/manifests at the same (projectId, cloudRevision, chunkIndex) (throws ChunkConflictError).
 * - Never overwrites existing immutable revisions.
 * - Verifies canonical ProjectSnapshot SHA-256 matching ProjectSnapshotManager.ts.
 */
export class D1ChunkStorage implements ChunkStorageBackend {
  public readonly backendName = 'd1' as const;

  constructor(private readonly db: D1DatabaseLike) {}

  public async putChunk(chunk: StoredProjectChunk): Promise<void> {
    await this.putChunks([chunk]);
  }

  public async putChunks(chunks: StoredProjectChunk[]): Promise<void> {
    if (chunks.length === 0) return;

    const first = chunks[0];
    const seenIndices = new Set<number>();

    for (const chunk of chunks) {
      validateChunk(chunk);
      if (
        chunk.projectId !== first.projectId ||
        chunk.cloudRevision !== first.cloudRevision ||
        chunk.ownerId !== first.ownerId ||
        chunk.totalChunks !== first.totalChunks ||
        chunk.checksum.toLowerCase() !== first.checksum.toLowerCase()
      ) {
        throw new ChunkValidationError(
          'All chunks in a batch must share projectId, cloudRevision, ownerId, totalChunks, and checksum.'
        );
      }
      if (seenIndices.has(chunk.chunkIndex)) {
        throw new ChunkValidationError(`Duplicate chunkIndex ${chunk.chunkIndex} within upload batch.`);
      }
      seenIndices.add(chunk.chunkIndex);
    }

    // Inspect existing rows for (project_id, cloud_revision) to distinguish
    // identical idempotent retries from conflicting payloads or manifest mismatches.
    const existingRes = await this.db
      .prepare(
        `SELECT
          owner_id AS ownerId,
          chunk_index AS chunkIndex,
          total_chunks AS totalChunks,
          chunk_data AS chunkData,
          checksum
        FROM project_chunks
        WHERE project_id = ? AND cloud_revision = ?`
      )
      .bind(first.projectId, first.cloudRevision)
      .all<{
        ownerId: string;
        chunkIndex: number;
        totalChunks: number;
        chunkData: string;
        checksum: string;
      }>();

    const existingByIndex = new Map<
      number,
      { ownerId: string; totalChunks: number; chunkData: string; checksum: string }
    >();

    for (const row of existingRes.results ?? []) {
      if (
        row.ownerId !== first.ownerId ||
        Number(row.totalChunks) !== first.totalChunks ||
        row.checksum.toLowerCase() !== first.checksum.toLowerCase()
      ) {
        throw new ChunkConflictError(
          `Existing revision ${first.projectId} r${first.cloudRevision} has a conflicting manifest or owner.`
        );
      }
      existingByIndex.set(Number(row.chunkIndex), row);
    }

    const chunksToInsert: StoredProjectChunk[] = [];
    for (const chunk of chunks) {
      const existing = existingByIndex.get(chunk.chunkIndex);
      if (existing) {
        if (existing.chunkData === chunk.chunkData) {
          // Identical idempotent retry: safe no-op
          continue;
        }
        throw new ChunkConflictError(
          `Conflicting chunk payload at ${chunk.projectId} r${chunk.cloudRevision} index ${chunk.chunkIndex}.`
        );
      }
      chunksToInsert.push(chunk);
    }

    if (chunksToInsert.length === 0) {
      return;
    }

    const stmt = this.db.prepare(
      `INSERT INTO project_chunks (
        id, owner_id, project_id, cloud_revision, chunk_index,
        total_chunks, chunk_data, checksum, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const statements = chunksToInsert.map((c) =>
      stmt.bind(
        c.id,
        c.ownerId,
        c.projectId,
        c.cloudRevision,
        c.chunkIndex,
        c.totalChunks,
        c.chunkData,
        c.checksum.toLowerCase(),
        c.createdAt
      )
    );

    await this.db.batch(statements);
  }

  public async getChunksForRevision(
    projectId: string,
    cloudRevision: number,
    ownerId: string
  ): Promise<StoredProjectChunk[]> {
    if (!projectId || !ownerId || !Number.isInteger(cloudRevision) || cloudRevision < 1) {
      throw new ChunkValidationError('Valid projectId, ownerId, and cloudRevision >= 1 are required.');
    }

    const res = await this.db
      .prepare(
        `SELECT
          id,
          owner_id AS ownerId,
          project_id AS projectId,
          cloud_revision AS cloudRevision,
          chunk_index AS chunkIndex,
          total_chunks AS totalChunks,
          chunk_data AS chunkData,
          checksum,
          created_at AS createdAt
        FROM project_chunks
        WHERE project_id = ? AND cloud_revision = ? AND owner_id = ?
        ORDER BY chunk_index ASC`
      )
      .bind(projectId, cloudRevision, ownerId)
      .all<StoredProjectChunk>();

    return res.results ?? [];
  }

  public async deleteChunksForRevision(
    projectId: string,
    cloudRevision: number,
    ownerId: string
  ): Promise<number> {
    if (!projectId || !ownerId || !Number.isInteger(cloudRevision) || cloudRevision < 1) {
      throw new ChunkValidationError('Valid projectId, ownerId, and cloudRevision >= 1 are required.');
    }

    const res = await this.db
      .prepare(
        `DELETE FROM project_chunks
        WHERE project_id = ? AND cloud_revision = ? AND owner_id = ?`
      )
      .bind(projectId, cloudRevision, ownerId)
      .run();

    return Number(res.meta?.changes ?? 0);
  }

  public async verifyRevisionChecksum(
    projectId: string,
    cloudRevision: number,
    ownerId: string,
    expectedChecksum: string,
    expectedTotalChunks: number
  ): Promise<ChunkVerificationResult> {
    if (!SHA256_HEX_RE.test(expectedChecksum)) {
      return { valid: false, chunkCount: 0, error: 'Invalid expectedChecksum format.' };
    }
    if (!Number.isInteger(expectedTotalChunks) || expectedTotalChunks < 1) {
      return { valid: false, chunkCount: 0, error: 'Invalid expectedTotalChunks.' };
    }

    const normalizedExpected = expectedChecksum.toLowerCase();
    const chunks = await this.getChunksForRevision(projectId, cloudRevision, ownerId);
    if (chunks.length !== expectedTotalChunks) {
      return {
        valid: false,
        chunkCount: chunks.length,
        error: `Chunk count mismatch: expected ${expectedTotalChunks}, found ${chunks.length}`,
      };
    }

    for (let i = 0; i < chunks.length; i++) {
      if (Number(chunks[i].chunkIndex) !== i) {
        return {
          valid: false,
          chunkCount: chunks.length,
          error: `Missing or out-of-order chunk at index ${i}`,
        };
      }
      if (Number(chunks[i].totalChunks) !== expectedTotalChunks) {
        return {
          valid: false,
          chunkCount: chunks.length,
          error: `Chunk ${i} totalChunks mismatch`,
        };
      }
      if (chunks[i].checksum.toLowerCase() !== normalizedExpected) {
        return {
          valid: false,
          chunkCount: chunks.length,
          error: `Chunk ${i} checksum mismatch`,
        };
      }
    }

    const assembledJson = chunks.map((c) => c.chunkData).join('');
    let parsedSnapshot: {
      projectId?: unknown;
      revision?: unknown;
      checksum?: unknown;
      project?: unknown;
    };
    try {
      parsedSnapshot = JSON.parse(assembledJson);
    } catch {
      return {
        valid: false,
        chunkCount: chunks.length,
        error: 'Assembled snapshot chunks do not form valid JSON.',
      };
    }

    if (
      !parsedSnapshot ||
      typeof parsedSnapshot !== 'object' ||
      parsedSnapshot.projectId !== projectId ||
      Number(parsedSnapshot.revision) !== cloudRevision ||
      typeof parsedSnapshot.checksum !== 'string' ||
      parsedSnapshot.checksum.toLowerCase() !== normalizedExpected ||
      !parsedSnapshot.project ||
      typeof parsedSnapshot.project !== 'object'
    ) {
      return {
        valid: false,
        chunkCount: chunks.length,
        error: 'Assembled snapshot metadata does not match expected projectId, revision, or checksum.',
      };
    }

    // Canonical SHA-256 matches ProjectSnapshotManager.ts:
    // sha256(JSON.stringify(snapshot.project))
    const computedChecksum = await sha256Hex(JSON.stringify(parsedSnapshot.project));
    if (computedChecksum !== normalizedExpected) {
      return {
        valid: false,
        chunkCount: chunks.length,
        computedChecksum,
        error: `Assembled project SHA-256 mismatch: expected ${normalizedExpected}, got ${computedChecksum}`,
      };
    }

    return {
      valid: true,
      chunkCount: chunks.length,
      computedChecksum,
    };
  }
}
