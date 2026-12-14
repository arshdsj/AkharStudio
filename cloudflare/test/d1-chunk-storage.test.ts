import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { D1ChunkStorage, D1DatabaseLike, D1PreparedStatementLike } from '../src/storage/D1ChunkStorage';
import { ChunkConflictError, ChunkValidationError, sha256Hex } from '../src/storage/ChunkStorage';
import worker from '../src/index';

function createInMemoryD1(): D1DatabaseLike {
  const abi = process.versions.modules;
  const targetName = `node-v${abi}-${process.platform}-${process.arch}`;
  const bindingPath = path.resolve(
    __dirname,
    `../../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`
  );
  const sqlite = new Database(':memory:', fs.existsSync(bindingPath) ? { nativeBinding: bindingPath } : {});
  const mig1 = fs.readFileSync(
    path.resolve(__dirname, '../migrations/0001_initial_schema.sql'),
    'utf8'
  );
  const mig2 = fs.readFileSync(
    path.resolve(__dirname, '../migrations/0002_schema_hardening.sql'),
    'utf8'
  );
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    );
  `);
  sqlite.exec(mig1);
  sqlite.exec(mig2);

  const makeStmt = (query: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return makeStmt(query, values);
    },
    async run() {
      const info = sqlite.prepare(query).run(...bound);
      return { meta: { changes: info.changes } };
    },
    async all<T = unknown>() {
      const results = sqlite.prepare(query).all(...bound) as T[];
      return { results };
    },
  });

  return {
    prepare: (query: string) => makeStmt(query),
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const tx = sqlite.transaction(() => {
        // Execute statements synchronously inside better-sqlite3 transaction
        return statements.map((s) => s.run());
      });
      return Promise.all(tx()) as Promise<T[]>;
    },
  };
}

describe('Phase 2C: D1ChunkStorage & Worker Hardening', () => {
  let db: D1DatabaseLike;
  let storage: D1ChunkStorage;

  beforeEach(() => {
    db = createInMemoryD1();
    storage = new D1ChunkStorage(db);
  });

  it('stores multi-chunk canonical ProjectSnapshot and verifies SHA-256 matching ProjectSnapshotManager', async () => {
    const project = {
      schemaVersion: 1,
      id: 'proj_1',
      title: 'ਅੱਖਰ ਸਟੂਡੀਓ',
      drafts: [{ id: 'd1', name: 'Main', isMain: true, blocks: [{ id: 'b1', type: 'scene', text: 'INT. ROOM - NIGHT' }] }],
      activeDraftId: 'd1',
      revision: 3,
    };
    const projectChecksum = await sha256Hex(JSON.stringify(project));
    const snapshotJson = JSON.stringify({
      schemaVersion: 1,
      projectId: 'proj_1',
      title: 'ਅੱਖਰ ਸਟੂਡੀਓ',
      revision: 3,
      project,
      checksum: projectChecksum,
      byteSize: Buffer.byteLength(JSON.stringify(project), 'utf8'),
      exportedAt: '2026-12-10T10:00:00.000Z',
    });

    const mid = Math.floor(snapshotJson.length / 2);
    const c0 = snapshotJson.slice(0, mid);
    const c1 = snapshotJson.slice(mid);

    await storage.putChunks([
      {
        id: 'ck_0',
        ownerId: 'user_1',
        projectId: 'proj_1',
        cloudRevision: 3,
        chunkIndex: 0,
        totalChunks: 2,
        chunkData: c0,
        checksum: projectChecksum,
        createdAt: '2026-12-10T10:00:00.000Z',
      },
      {
        id: 'ck_1',
        ownerId: 'user_1',
        projectId: 'proj_1',
        cloudRevision: 3,
        chunkIndex: 1,
        totalChunks: 2,
        chunkData: c1,
        checksum: projectChecksum,
        createdAt: '2026-12-10T10:00:00.000Z',
      },
    ]);

    const res = await storage.verifyRevisionChecksum('proj_1', 3, 'user_1', projectChecksum, 2);
    expect(res.valid).toBe(true);
    expect(res.chunkCount).toBe(2);
    expect(res.computedChecksum).toBe(projectChecksum);
  });

  it('treats identical duplicate chunk as idempotent no-op, but rejects conflicting payload with ChunkConflictError', async () => {
    const checksum = 'a'.repeat(64);
    const baseChunk = {
      id: 'ck_dup',
      ownerId: 'user_1',
      projectId: 'proj_1',
      cloudRevision: 1,
      chunkIndex: 0,
      totalChunks: 1,
      chunkData: '{"ok":true}',
      checksum,
      createdAt: '2026-12-10T10:00:00.000Z',
    };

    await storage.putChunk(baseChunk);

    // Identical retry succeeds idempotently
    await expect(storage.putChunk({ ...baseChunk, id: 'ck_dup_retry' })).resolves.toBeUndefined();

    // Conflicting payload at same (projectId, cloudRevision, chunkIndex) throws ChunkConflictError
    await expect(
      storage.putChunk({ ...baseChunk, id: 'ck_conflict', chunkData: '{"ok":false}' })
    ).rejects.toThrow(ChunkConflictError);

    // Conflicting owner at same revision throws ChunkConflictError
    await expect(
      storage.putChunk({ ...baseChunk, id: 'ck_owner_conflict', ownerId: 'user_2' })
    ).rejects.toThrow(ChunkConflictError);
  });

  it('detects missing chunks and isolates deletion by projectId and ownerId', async () => {
    const checksum = 'b'.repeat(64);
    await storage.putChunks([
      {
        id: 'ck_m0',
        ownerId: 'user_1',
        projectId: 'proj_a',
        cloudRevision: 1,
        chunkIndex: 0,
        totalChunks: 2,
        chunkData: 'part0',
        checksum,
        createdAt: '2026-12-10T10:00:00.000Z',
      },
    ]);

    const verifyMissing = await storage.verifyRevisionChecksum('proj_a', 1, 'user_1', checksum, 2);
    expect(verifyMissing.valid).toBe(false);
    expect(verifyMissing.error).toContain('Chunk count mismatch');

    // Deleting with wrong ownerId deletes 0 rows
    const deletedWrongOwner = await storage.deleteChunksForRevision('proj_a', 1, 'user_2');
    expect(deletedWrongOwner).toBe(0);

    // Deleting with matching ownerId deletes 1 row
    const deletedRightOwner = await storage.deleteChunksForRevision('proj_a', 1, 'user_1');
    expect(deletedRightOwner).toBe(1);
  });

  it('rejects malformed chunk metadata via validation', async () => {
    await expect(
      storage.putChunk({
        id: 'ck_bad',
        ownerId: 'user_1',
        projectId: 'proj_1',
        cloudRevision: 0,
        chunkIndex: 0,
        totalChunks: 1,
        chunkData: 'x',
        checksum: 'c'.repeat(64),
        createdAt: '2026-12-10T10:00:00.000Z',
      })
    ).rejects.toThrow(ChunkValidationError);
  });

  it('Worker exposes only minimal /health and returns 404 for removed /__test/d1-smoke', async () => {
    const healthRes = await worker.fetch(new Request('https://example.com/health'), { DB: db });
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    expect(healthBody.ok).toBe(true);
    expect(healthBody.status).toBe('healthy');
    expect(healthBody).not.toHaveProperty('environment');
    expect(healthBody).not.toHaveProperty('d1');

    const smokeRes = await worker.fetch(
      new Request('https://example.com/__test/d1-smoke', { method: 'POST' }),
      { DB: db }
    );
    expect(smokeRes.status).toBe(404);
  });
});
