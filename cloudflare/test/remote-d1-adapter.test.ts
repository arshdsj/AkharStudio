import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { planMigration } from '../src/migration/mapper';
import { verifySnapshotPayloads } from '../src/migration/payloadVerifier';
import { RemoteD1MigrationTarget } from '../src/migration/remoteD1Target';
import { runMigration } from '../src/migration/runner';
import { FileCheckpointStore } from '../src/migration/sqliteTarget';
import { AppwriteSnapshot } from '../src/migration/types';
import { runCliMigration } from '../scripts/migrate-appwrite-to-d1';

function openProdSchemaSqlite(): Database.Database {
  const abi = process.versions.modules;
  const targetName = `node-v${abi}-${process.platform}-${process.arch}`;
  const bindingPath = path.resolve(
    __dirname,
    `../../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`
  );
  const db = new Database(':memory:', fs.existsSync(bindingPath) ? { nativeBinding: bindingPath } : {});
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    );
  `);
  const prodMigDir = path.resolve(__dirname, '../migrations-prod');
  for (const f of fs.readdirSync(prodMigDir).filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(fs.readFileSync(path.join(prodMigDir, f), 'utf8'));
  }
  return db;
}

function makeSnapshotPayload(projectId: string, revision: number, bodyText: string) {
  const project = { title: 'Test', body: bodyText };
  const checksum = createHash('sha256').update(JSON.stringify(project)).digest('hex');
  const full = JSON.stringify({ projectId, revision, checksum, project });
  return { full, checksum };
}

function buildFixture(): AppwriteSnapshot {
  const r1 = makeSnapshotPayload('proj_1', 1, 'Gurmukhi text rev 1');
  const r2 = makeSnapshotPayload('proj_1', 2, 'Gurmukhi text rev 2 - longer');
  const half = Math.ceil(r2.full.length / 2);

  return {
    sourceProjectId: 'appwrite_test',
    sourceDatabaseId: 'akhar-main',
    capturedAt: '2026-12-14T09:00:00.000Z',
    users: [
      {
        $id: 'user_1',
        email: 'owner@domain.in',
        name: 'Owner',
        emailVerification: true,
        status: true,
        registration: '2026-12-01T10:00:00.000Z',
      },
      {
        $id: 'user_synth',
        email: 'synth@akharstudio.local',
        name: 'Synth',
        emailVerification: false,
        status: true,
        registration: '2026-11-26T10:00:00.000Z',
      },
    ],
    projects: [
      {
        $id: 'proj_1',
        ownerId: 'user_1',
        title: 'Screenplay 1',
        description: 'Desc',
        contentUpdatedAt: '2026-12-13T10:00:00.000Z',
        isArchived: false,
        cloudRevision: 2,
        headChecksum: r2.checksum,
        totalChunks: 2,
        fenceEpoch: 3,
        $createdAt: '2026-12-02T10:00:00.000Z',
        $updatedAt: '2026-12-13T10:00:00.000Z',
      },
      {
        $id: 'proj_del',
        ownerId: 'user_1',
        title: 'Deleted',
        description: '[DELETED]',
        contentUpdatedAt: '2026-12-10T10:00:00.000Z',
        isArchived: true,
        cloudRevision: 2,
        headChecksum: null,
        totalChunks: 0,
        fenceEpoch: 1,
        $createdAt: '2026-12-03T10:00:00.000Z',
        $updatedAt: '2026-12-10T10:00:00.000Z',
      },
    ],
    syncState: [
      {
        $id: 'ds_1',
        projectId: 'proj_1',
        userId: 'user_1',
        deviceId: 'dev_1',
        lastSyncedRevision: 2,
        lastSyncedAt: '2026-12-13T10:00:05.000Z',
        fenceEpoch: 3,
        headChecksum: r2.checksum,
      },
      {
        $id: 'cm_1',
        projectId: 'proj_1',
        userId: 'user_1',
        deviceId: '__SEALED__',
        lastSyncedRevision: 1,
        lastSyncedAt: '2026-12-02T10:05:00.000Z',
        fenceEpoch: 3,
        headChecksum: r1.checksum,
      },
      {
        $id: 'cm_2',
        projectId: 'proj_1',
        userId: 'user_1',
        deviceId: '__SEALED__',
        lastSyncedRevision: 2,
        lastSyncedAt: '2026-12-13T10:00:05.000Z',
        fenceEpoch: 3,
        headChecksum: r2.checksum,
      },
      {
        $id: 'cm_del_1',
        projectId: 'proj_del',
        userId: 'user_1',
        deviceId: '__SEALED__',
        lastSyncedRevision: 1,
        lastSyncedAt: '2026-12-03T10:05:00.000Z',
        fenceEpoch: 1,
        headChecksum: null,
      },
      {
        $id: 'cm_del_2',
        projectId: 'proj_del',
        userId: 'user_1',
        deviceId: '__SEALED__',
        lastSyncedRevision: 2,
        lastSyncedAt: '2026-12-10T10:00:00.000Z',
        fenceEpoch: 1,
        headChecksum: null,
      },
    ],
    chunks: [
      {
        $id: 'ck_1',
        ownerId: 'user_1',
        projectId: 'proj_1',
        cloudRevision: 1,
        chunkIndex: 0,
        totalChunks: 1,
        chunkData: r1.full,
        checksum: r1.checksum,
        createdAt: '2026-12-02T10:05:00.000Z',
      },
      {
        $id: 'ck_2_0',
        ownerId: 'user_1',
        projectId: 'proj_1',
        cloudRevision: 2,
        chunkIndex: 0,
        totalChunks: 2,
        chunkData: r2.full.slice(0, half),
        checksum: r2.checksum,
        createdAt: '2026-12-13T10:00:00.000Z',
      },
      {
        $id: 'ck_2_1',
        ownerId: 'user_1',
        projectId: 'proj_1',
        cloudRevision: 2,
        chunkIndex: 1,
        totalChunks: 2,
        chunkData: r2.full.slice(half),
        checksum: r2.checksum,
        createdAt: '2026-12-13T10:00:01.000Z',
      },
    ],
  };
}

function createMockD1Fetch(
  db: Database.Database,
  meta: { uuid: string; name: string },
  options: { failNextWriteWith?: 'timeout' | 429 | 500 } = {}
) {
  return (async (url: string, init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string>)?.Authorization || '';
    expect(auth).toBe('Bearer super-secret-token');

    if (init?.method === 'GET' && /\/d1\/database\/[^/]+$/.test(url)) {
      return new Response(JSON.stringify({ success: true, result: meta }), { status: 200 });
    }

    if (init?.method === 'POST' && url.endsWith('/query')) {
      const body = JSON.parse(String(init.body || '{}')) as { sql: string; params?: unknown[] };
      const stmt = db.prepare(body.sql);
      const isWrite = !stmt.reader;

      if (isWrite && options.failNextWriteWith) {
        const mode = options.failNextWriteWith;
        options.failNextWriteWith = undefined;
        if (mode === 'timeout') {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          throw err;
        }
        return new Response(JSON.stringify({ success: false }), { status: mode });
      }

      if (stmt.reader) {
        const results = stmt.all(...(body.params || []));
        return new Response(JSON.stringify({ success: true, result: [{ success: true, results }] }), {
          status: 200,
        });
      }
      stmt.run(...(body.params || []));
      return new Response(JSON.stringify({ success: true, result: [{ success: true, results: [] }] }), {
        status: 200,
      });
    }

    return new Response('Not found', { status: 404 });
  }) as typeof fetch;
}

describe('Phase 4B.3: Remote D1 Adapter, Payload Verifier & Skipped-Record Accounting', () => {
  it('verifies chunk payloads via D1ChunkStorage contract and tracks skipped tombstone markers explicitly', () => {
    const fixture = buildFixture();
    const report = verifySnapshotPayloads(fixture.projects, fixture.chunks);
    expect(report.verifiedRevisionsCount).toBe(2);
    expect(report.failedRevisionsCount).toBe(0);
    expect(report.maxChunksInRevision).toBe(2);
    expect(report.actualTotalChunkBytes).toBeGreaterThan(0);
    expect(report.actualReconstructedProjectBytes).toBeGreaterThan(0);

    const plan = planMigration(fixture, { policy: 'exclude-synthetic' });
    expect(plan.skippedRecords).toEqual(
      expect.arrayContaining([
        { entity: 'user', sourceId: 'user_synth', reason: 'policy:exclude-synthetic:synthetic_domain' },
        {
          entity: 'revision',
          sourceId: 'cm_del_1',
          projectId: 'proj_del',
          reason: 'deleted_tombstone_purged_chunks_no_checksum',
        },
        {
          entity: 'revision',
          sourceId: 'cm_del_2',
          projectId: 'proj_del',
          reason: 'deleted_tombstone_purged_chunks_no_checksum',
        },
      ])
    );
  });

  it('executes full migration, idempotent re-run, conflict rejection, and recovery over RemoteD1MigrationTarget', async () => {
    const db = openProdSchemaSqlite();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-remote-d1-'));
    const cpPath = path.join(tmpDir, 'cp.json');
    const store = new FileCheckpointStore(cpPath);

    try {
      const target = new RemoteD1MigrationTarget({
        identity: { targetName: 'akhar-test-db', environment: 'test' },
        accountId: 'acc_1',
        databaseId: 'db_test_1',
        apiToken: 'super-secret-token',
        fetchImpl: createMockD1Fetch(db, { uuid: 'db_test_1', name: 'akhar-test-db' }),
      });

      const fixture = buildFixture();
      const first = await runMigration(fixture, target, {
        policy: 'exclude-synthetic',
        dryRun: false,
        confirmExecute: true,
        batchSize: 1,
        checkpointStore: store,
        interruptAfterChunkBatches: 1,
      });
      expect(first.interrupted).toBe(true);

      const resumed = await runMigration(fixture, target, {
        policy: 'exclude-synthetic',
        dryRun: false,
        confirmExecute: true,
        batchSize: 1,
        checkpointStore: store,
      });
      expect(resumed.aborted).toBe(false);
      expect(resumed.resumedFromCheckpoint).toBe(true);
      expect(resumed.reconciliation?.chunksCount).toBe(3);
      expect(resumed.reconciliation?.tombstonesCount).toBe(1);
      expect(resumed.reconciliation?.foreignKeyErrors).toBe(0);

      // Re-run after completion (idempotency)
      const rerun = await runMigration(fixture, target, {
        policy: 'exclude-synthetic',
        dryRun: false,
        confirmExecute: true,
        batchSize: 1,
        checkpointStore: store,
      });
      expect(rerun.aborted).toBe(false);
      expect(rerun.reconciliation?.chunksCount).toBe(3);

      // Conflict detection
      db.prepare('UPDATE users SET email = ? WHERE id = ?').run('tampered@domain.in', 'user_1');
      fs.unlinkSync(cpPath);
      await expect(
        runMigration(fixture, target, {
          policy: 'exclude-synthetic',
          dryRun: false,
          confirmExecute: true,
          checkpointStore: store,
        })
      ).rejects.toThrow(/Target conflict/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles target identity mismatch, 429 rate limits, 500 ambiguous errors, and timeouts without leaking secrets', async () => {
    const db = openProdSchemaSqlite();
    const mismatchTarget = new RemoteD1MigrationTarget({
      identity: { targetName: 'akhar-test-db', environment: 'test' },
      accountId: 'acc_1',
      databaseId: 'db_test_1',
      apiToken: 'super-secret-token',
      fetchImpl: createMockD1Fetch(db, { uuid: 'db_other', name: 'akhar-prod-db' }),
    });
    await expect(mismatchTarget.verifyTargetIdentity()).rejects.toThrow(/identity mismatch/);

    const failState: { failNextWriteWith?: 'timeout' | 429 | 500 } = { failNextWriteWith: 429 };
    const rateLimitedTarget = new RemoteD1MigrationTarget({
      identity: { targetName: 'akhar-test-db', environment: 'test' },
      accountId: 'acc_1',
      databaseId: 'db_test_1',
      apiToken: 'super-secret-token',
      fetchImpl: createMockD1Fetch(db, { uuid: 'db_test_1', name: 'akhar-test-db' }, failState),
    });
    await expect(
      rateLimitedTarget.executeBatch([{ sql: 'INSERT INTO auth_rate_limits (id, window_start, count) VALUES (?, ?, ?)', params: ['k1', 1, 1] }])
    ).rejects.toThrow(/HTTP 429/);

    failState.failNextWriteWith = 500;
    await expect(
      rateLimitedTarget.executeBatch([{ sql: 'INSERT INTO auth_rate_limits (id, window_start, count) VALUES (?, ?, ?)', params: ['k1', 1, 1] }])
    ).rejects.toThrow(/ambiguous outcome/);

    failState.failNextWriteWith = 'timeout';
    try {
      await rateLimitedTarget.executeBatch([
        { sql: 'INSERT INTO auth_rate_limits (id, window_start, count) VALUES (?, ?, ?)', params: ['secret_param', 1, 1] },
      ]);
      expect.unreachable('should have thrown timeout');
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toMatch(/timed out/);
      expect(msg).not.toContain('super-secret-token');
      expect(msg).not.toContain('secret_param');
    }
  });

  it('integrates RemoteD1MigrationTarget into runCliMigration with strict target selection and production gates', async () => {
    const db = openProdSchemaSqlite();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-cli-remote-'));
    const fixturePath = path.join(tmpDir, 'synthetic-fixture.json');
    const cpPath = path.join(tmpDir, 'cp.json');
    fs.writeFileSync(fixturePath, JSON.stringify(buildFixture()), 'utf8');

    try {
      // 1. Refuse credentials on CLI arguments
      await expect(
        runCliMigration(['--target-name', 'akhar-test-db', '--api-token', 'bad'], {
          env: {},
        })
      ).rejects.toThrow(/Refusing credentials on CLI arguments/);

      // 2. Refuse remote-d1 without CLOUDFLARE_API_TOKEN (never fall back to SQLite)
      await expect(
        runCliMigration([
          '--target-mode', 'remote-d1',
          '--target-name', 'akhar-test-db',
          '--target-env', 'test',
          '--database-id', '9f34d78a-4061-4ef0-8792-af83db697474',
          '--account-id', 'f021a0e81f79e4f73e70f9f338b5d52d',
          '--fixture', fixturePath,
        ], { env: {} })
      ).rejects.toThrow(/Missing CLOUDFLARE_API_TOKEN/);

      // 3. Refuse --sqlite + --target-mode remote-d1
      await expect(
        runCliMigration([
          '--target-mode', 'remote-d1',
          '--sqlite', ':memory:',
          '--target-name', 'akhar-test-db',
          '--target-env', 'test',
          '--database-id', '9f34d78a-4061-4ef0-8792-af83db697474',
          '--account-id', 'f021a0e81f79e4f73e70f9f338b5d52d',
          '--fixture', fixturePath,
        ], { env: { CLOUDFLARE_API_TOKEN: 'super-secret-token' } })
      ).rejects.toThrow(/Conflicting flags/);

      // 4. Refuse production target without full production confirmation flags
      await expect(
        runCliMigration([
          '--target-mode', 'remote-d1',
          '--target-name', 'akhar-prod-db',
          '--target-env', 'production',
          '--database-id', 'd5ea4c08-85b8-42a9-b37a-0b76beef9e07',
          '--account-id', 'f021a0e81f79e4f73e70f9f338b5d52d',
          '--execute',
          '--confirm',
          '--fixture', fixturePath,
        ], { env: { CLOUDFLARE_API_TOKEN: 'super-secret-token' } })
      ).rejects.toThrow(/Refusing production target/);

      // 5. Dry-run default against remote-d1 writes 0 rows
      const mockFetch = createMockD1Fetch(db, {
        uuid: '9f34d78a-4061-4ef0-8792-af83db697474',
        name: 'akhar-test-db',
      });
      const dry = await runCliMigration([
        '--target-mode', 'remote-d1',
        '--target-name', 'akhar-test-db',
        '--target-env', 'test',
        '--database-id', '9f34d78a-4061-4ef0-8792-af83db697474',
        '--account-id', 'f021a0e81f79e4f73e70f9f338b5d52d',
        '--policy', 'exclude-synthetic',
        '--fixture', fixturePath,
      ], {
        env: { CLOUDFLARE_API_TOKEN: 'super-secret-token' },
        fetchImpl: mockFetch,
      });
      expect(dry.dryRun).toBe(true);
      expect(db.prepare('SELECT COUNT(*) AS c FROM users').get()).toEqual({ c: 0 });

      // 6. Execute synthetic migration against remote-d1 test target + idempotent rerun
      const execArgs = [
        '--target-mode', 'remote-d1',
        '--target-name', 'akhar-test-db',
        '--target-env', 'test',
        '--database-id', '9f34d78a-4061-4ef0-8792-af83db697474',
        '--account-id', 'f021a0e81f79e4f73e70f9f338b5d52d',
        '--policy', 'exclude-synthetic',
        '--checkpoint', cpPath,
        '--batch-size', '1',
        '--execute',
        '--confirm',
        '--fixture', fixturePath,
      ];
      const execRes = await runCliMigration(execArgs, {
        env: { CLOUDFLARE_API_TOKEN: 'super-secret-token' },
        fetchImpl: mockFetch,
      });
      expect(execRes.aborted).toBe(false);
      expect(execRes.reconciliation?.chunksCount).toBe(3);
      expect(execRes.reconciliation?.tombstonesCount).toBe(1);
      expect(execRes.reconciliation?.foreignKeyErrors).toBe(0);

      const rerunRes = await runCliMigration(execArgs, {
        env: { CLOUDFLARE_API_TOKEN: 'super-secret-token' },
        fetchImpl: mockFetch,
      });
      expect(rerunRes.resumedFromCheckpoint).toBe(true);
      expect(rerunRes.reconciliation?.chunksCount).toBe(3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
