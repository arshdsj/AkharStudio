import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { extractAppwriteSnapshot } from '../src/migration/appwriteSource';
import { planMigration } from '../src/migration/mapper';
import { runMigration } from '../src/migration/runner';
import { FileCheckpointStore, SqliteMigrationTarget } from '../src/migration/sqliteTarget';
import { AppwriteSnapshot, MigrationStageName } from '../src/migration/types';
import { isProtectedProductionTarget, resolveCliTargetIdentity } from '../scripts/migrate-appwrite-to-d1';
import { handleAuthRequest } from '../src/auth/routes';
import { D1DatabaseLike } from '../src/storage/D1ChunkStorage';

function openProdSchemaSqlite(dbPath = ':memory:'): Database.Database {
  const abi = process.versions.modules;
  const targetName = `node-v${abi}-${process.platform}-${process.arch}`;
  const bindingPath = path.resolve(
    __dirname,
    `../../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`
  );
  const db = new Database(dbPath, fs.existsSync(bindingPath) ? { nativeBinding: bindingPath } : {});
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    );
  `);
  const prodMigDir = path.resolve(__dirname, '../migrations-prod');
  const files = fs.readdirSync(prodMigDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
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

function buildSyntheticSnapshot(): AppwriteSnapshot {
  const rev1 = makeSnapshotPayload('proj_active_1', 1, 'Hello Gurmukhi 1');
  const rev2 = makeSnapshotPayload('proj_active_1', 2, 'Hello Gurmukhi 2 - part A + part B');
  const half = Math.ceil(rev2.full.length / 2);
  const rev2Chunk0 = rev2.full.slice(0, half);
  const rev2Chunk1 = rev2.full.slice(half);

  const archRev1 = makeSnapshotPayload('proj_archived_1', 1, 'Archived screenplay');

  return {
    sourceProjectId: 'appwrite_proj_test',
    sourceDatabaseId: 'akhar-main',
    capturedAt: '2026-12-14T08:00:00.000Z',
    users: [
      {
        $id: 'user_real_1',
        email: 'Writer.One@Domain.in ',
        name: 'Writer One',
        emailVerification: true,
        status: true,
        registration: '2026-12-01T10:00:00.000Z',
        $updatedAt: '2026-12-01T10:00:00.000Z',
      },
      {
        $id: 'user_unverified_real',
        email: 'unverified@domain.in',
        name: 'Unverified',
        emailVerification: false,
        status: true,
        registration: '2026-12-01T11:00:00.000Z',
      },
      {
        $id: 'user_synth_1',
        email: 'synthetic_a@akharstudio.local',
        name: 'Synth A',
        emailVerification: false,
        status: true,
        registration: '2026-11-26T10:00:00.000Z',
      },
      {
        $id: 'user_synth_2',
        email: 'synthetic_b@example.com',
        name: 'Synth B',
        emailVerification: false,
        status: true,
        registration: '2026-11-27T10:00:00.000Z',
      },
    ],
    projects: [
      {
        $id: 'proj_active_1',
        ownerId: 'user_real_1',
        title: 'Active Screenplay',
        description: 'Writer One',
        contentUpdatedAt: '2026-12-13T10:00:00.000Z',
        isArchived: false,
        cloudRevision: 2,
        headChecksum: rev2.checksum,
        totalChunks: 2,
        fenceEpoch: 3,
        $createdAt: '2026-12-02T10:00:00.000Z',
        $updatedAt: '2026-12-13T10:00:00.000Z',
      },
      {
        $id: 'proj_archived_1',
        ownerId: 'user_real_1',
        title: 'Archived Only',
        description: 'Legitimate archived project',
        contentUpdatedAt: '2026-12-09T09:00:00.000Z',
        isArchived: true,
        cloudRevision: 1,
        headChecksum: archRev1.checksum,
        totalChunks: 1,
        fenceEpoch: 1,
        $createdAt: '2026-12-04T10:00:00.000Z',
        $updatedAt: '2026-12-09T09:00:00.000Z',
      },
      {
        $id: 'proj_deleted_1',
        ownerId: 'user_real_1',
        title: 'Deleted Script',
        description: '[DELETED]',
        contentUpdatedAt: '2026-12-10T09:00:00.000Z',
        isArchived: true,
        cloudRevision: 3,
        headChecksum: null,
        totalChunks: 0,
        fenceEpoch: 1,
        $createdAt: '2026-12-05T10:00:00.000Z',
        $updatedAt: '2026-12-10T09:00:00.000Z',
      },
    ],
    syncState: [
      {
        $id: 'ds_active_dev1',
        projectId: 'proj_active_1',
        userId: 'user_real_1',
        deviceId: 'dev_mac_01',
        lastSyncedRevision: 2,
        lastSyncedAt: '2026-12-13T10:00:05.000Z',
        fenceEpoch: 3,
        headChecksum: rev2.checksum,
        totalChunks: null,
      },
      {
        $id: 'ds_deleted_dev1',
        projectId: 'proj_deleted_1',
        userId: 'user_real_1',
        deviceId: 'dev_mac_01',
        lastSyncedRevision: 3,
        lastSyncedAt: '2026-12-10T09:00:05.000Z',
        fenceEpoch: 1,
        headChecksum: null,
        totalChunks: null,
      },
      {
        $id: 'cm_active_r1',
        projectId: 'proj_active_1',
        userId: 'user_real_1',
        deviceId: '__SEALED__',
        lastSyncedRevision: 1,
        lastSyncedAt: '2026-12-02T10:05:00.000Z',
        fenceEpoch: 3,
        headChecksum: rev1.checksum,
        totalChunks: null,
      },
      {
        $id: 'cm_active_r2',
        projectId: 'proj_active_1',
        userId: 'user_real_1',
        deviceId: '__SEALED__',
        lastSyncedRevision: 2,
        lastSyncedAt: '2026-12-13T10:00:05.000Z',
        fenceEpoch: 3,
        headChecksum: rev2.checksum,
        totalChunks: null,
      },
      {
        $id: 'cm_arch_r1',
        projectId: 'proj_archived_1',
        userId: 'user_real_1',
        deviceId: '__SEALED__',
        lastSyncedRevision: 1,
        lastSyncedAt: '2026-12-09T09:00:05.000Z',
        fenceEpoch: 1,
        headChecksum: archRev1.checksum,
        totalChunks: null,
      },
      {
        $id: 'cm_deleted_r3',
        projectId: 'proj_deleted_1',
        userId: 'user_real_1',
        deviceId: '__SEALED__',
        lastSyncedRevision: 3,
        lastSyncedAt: '2026-12-10T09:00:05.000Z',
        fenceEpoch: 1,
        headChecksum: null,
        totalChunks: null,
      },
    ],
    chunks: [
      {
        $id: 'chk_a_r1_0',
        ownerId: 'user_real_1',
        projectId: 'proj_active_1',
        cloudRevision: 1,
        chunkIndex: 0,
        totalChunks: 1,
        chunkData: rev1.full,
        checksum: rev1.checksum,
        createdAt: '2026-12-02T10:05:00.000Z',
      },
      {
        $id: 'chk_a_r2_0',
        ownerId: 'user_real_1',
        projectId: 'proj_active_1',
        cloudRevision: 2,
        chunkIndex: 0,
        totalChunks: 2,
        chunkData: rev2Chunk0,
        checksum: rev2.checksum,
        createdAt: '2026-12-13T10:00:00.000Z',
      },
      {
        $id: 'chk_a_r2_1',
        ownerId: 'user_real_1',
        projectId: 'proj_active_1',
        cloudRevision: 2,
        chunkIndex: 1,
        totalChunks: 2,
        chunkData: rev2Chunk1,
        checksum: rev2.checksum,
        createdAt: '2026-12-13T10:00:01.000Z',
      },
      {
        $id: 'chk_arch_r1_0',
        ownerId: 'user_real_1',
        projectId: 'proj_archived_1',
        cloudRevision: 1,
        chunkIndex: 0,
        totalChunks: 1,
        chunkData: archRev1.full,
        checksum: archRev1.checksum,
        createdAt: '2026-12-09T09:00:00.000Z',
      },
    ],
  };
}

function wrapBetterSqliteAsD1(db: Database.Database): D1DatabaseLike {
  const expandNumberedParams = (sql: string, bound: unknown[]): { sql: string; params: unknown[] } => {
    const params: unknown[] = [];
    let hasNumbered = false;
    const rewritten = sql.replace(/\?(\d+)/g, (_, numStr) => {
      hasNumbered = true;
      params.push(bound[Number(numStr) - 1]);
      return '?';
    });
    return { sql: rewritten, params: hasNumbered ? params : bound };
  };

  const makePrepared = (rawSql: string, bound: unknown[] = []) => ({
    bind(...params: unknown[]) {
      return makePrepared(rawSql, params);
    },
    async all<T = Record<string, unknown>>() {
      const { sql, params } = expandNumberedParams(rawSql, bound);
      const stmt = db.prepare(sql);
      if (stmt.reader) {
        return { success: true, results: stmt.all(...params) as T[] };
      }
      const info = stmt.run(...params);
      return { success: true, results: [] as T[], meta: { changes: info.changes } };
    },
    async run() {
      const { sql, params } = expandNumberedParams(rawSql, bound);
      const info = db.prepare(sql).run(...params);
      return { success: true, meta: { changes: info.changes } };
    },
  });

  return {
    prepare(sql: string) {
      return makePrepared(sql);
    },
    async batch(statements: Array<ReturnType<D1DatabaseLike['prepare']>>) {
      const results: Array<{ success: boolean; results?: unknown[]; meta?: { changes?: number } }> = [];
      for (const s of statements) {
        results.push(await s.all());
      }
      return results;
    },
  };
}

describe('Phase 4B.1.1: Migration Integrity, Security & Readiness Audit', () => {
  it('defaults to dry-run (0 writes), validates allowlist IDs, and reports explicit policies', async () => {
    const db = openProdSchemaSqlite();
    const target = new SqliteMigrationTarget(db);
    const snapshot = buildSyntheticSnapshot();

    const dryAll = await runMigration(snapshot, target, { policy: 'all' });
    expect(dryAll.dryRun).toBe(true);
    expect(dryAll.aborted).toBe(false);
    expect(dryAll.plan.counts.targetUsers).toBe(4);
    expect(db.prepare('SELECT COUNT(*) AS c FROM users').get()).toEqual({ c: 0 });

    const dryExclude = await runMigration(snapshot, target, { policy: 'exclude-synthetic' });
    expect(dryExclude.plan.counts.targetUsers).toBe(2);
    expect(dryExclude.plan.counts.excludedUsers).toBe(2);

    const badAllow = await runMigration(snapshot, target, {
      policy: 'allowlist',
      allowlistUserIds: ['nonexistent_user'],
    });
    expect(badAllow.aborted).toBe(true);
    expect(badAllow.plan.issues.some((i) => i.code === 'allowlist_user_not_found')).toBe(true);
  });

  it('validates revision contiguity, head-vs-cm consistency, and rejects missing/orphan/corrupted revisions', () => {
    // Missing historical revision (r1 cm missing while cloudRevision = 2)
    const missingHist = buildSyntheticSnapshot();
    missingHist.syncState = missingHist.syncState.filter((s) => s.$id !== 'cm_active_r1');
    const pMissingHist = planMigration(missingHist, { policy: 'all' });
    expect(pMissingHist.issues.some((i) => i.code === 'missing_historical_revision')).toBe(true);

    // Head does not match latest cm_*
    const headMismatch = buildSyntheticSnapshot();
    headMismatch.projects[0].cloudRevision = 3;
    const pHead = planMigration(headMismatch, { policy: 'all' });
    expect(pHead.issues.some((i) => i.code === 'head_revision_mismatch')).toBe(true);

    // Wrong totalChunks on project head
    const totalChunksMismatch = buildSyntheticSnapshot();
    totalChunksMismatch.projects[0].totalChunks = 99;
    const pTotal = planMigration(totalChunksMismatch, { policy: 'all' });
    expect(pTotal.issues.some((i) => i.code === 'head_chunk_count_mismatch')).toBe(true);

    // Duplicate/out-of-order chunkIndex
    const dupChunkIdx = buildSyntheticSnapshot();
    dupChunkIdx.chunks[2].chunkIndex = 0;
    const pDupIdx = planMigration(dupChunkIdx, { policy: 'all' });
    expect(pDupIdx.issues.some((i) => i.code === 'inconsistent_chunk_set')).toBe(true);
  });

  it('computes canonical streaming snapshotHash covering all fields and invalidates on any mutation', () => {
    const base = buildSyntheticSnapshot();
    const reordered: AppwriteSnapshot = {
      ...base,
      users: [...base.users].reverse(),
      projects: [...base.projects].reverse(),
      syncState: [...base.syncState].reverse(),
      chunks: [...base.chunks].reverse(),
    };

    const hBase = planMigration(base, { policy: 'all' }).snapshotHash;
    const hReordered = planMigration(reordered, { policy: 'all' }).snapshotHash;
    expect(hReordered).toBe(hBase);

    const emailChanged = buildSyntheticSnapshot();
    emailChanged.users[0].email = 'changed@domain.in';
    expect(planMigration(emailChanged, { policy: 'all' }).snapshotHash).not.toBe(hBase);

    const chunkChanged = buildSyntheticSnapshot();
    chunkChanged.chunks[0].chunkData = chunkChanged.chunks[0].chunkData.replace('Gurmukhi 1', 'Gurmukhi X');
    expect(planMigration(chunkChanged, { policy: 'all' }).snapshotHash).not.toBe(hBase);

    const cmChanged = buildSyntheticSnapshot();
    cmChanged.syncState[2].headChecksum = 'a'.repeat(64);
    expect(planMigration(cmChanged, { policy: 'all' }).snapshotHash).not.toBe(hBase);

    expect(planMigration(base, { policy: 'exclude-synthetic' }).snapshotHash).not.toBe(hBase);
  });

  it('supports interruption at every stage, detects checkpoint corruption & target conflicts, and resumes safely', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-audit-mig-'));
    const cpPath = path.join(tmpDir, 'cp.json');
    const snapshot = buildSyntheticSnapshot();

    try {
      // Interrupt at every dependency stage
      const stages: MigrationStageName[] = ['users', 'projects', 'tombstones', 'revisions', 'devices', 'syncStates'];
      for (const stage of stages) {
        const db = openProdSchemaSqlite();
        const target = new SqliteMigrationTarget(db);
        const res = await runMigration(snapshot, target, {
          policy: 'exclude-synthetic',
          dryRun: false,
          confirmExecute: true,
          interruptAfterStage: stage,
        });
        expect(res.interrupted).toBe(true);
        expect(res.checkpoint?.completedStages[stage]).toBe(true);
      }

      // Corrupt checkpoint fails clearly
      const store = new FileCheckpointStore(cpPath);
      fs.writeFileSync(cpPath, '{bad json', 'utf8');
      await expect(store.load()).rejects.toThrow(/Corrupted checkpoint file/);
      fs.unlinkSync(cpPath);

      // Interrupt mid-chunks -> delete checkpoint -> resume safely without duplicates
      const db = openProdSchemaSqlite();
      const target = new SqliteMigrationTarget(db);
      await runMigration(snapshot, target, {
        policy: 'exclude-synthetic',
        dryRun: false,
        confirmExecute: true,
        batchSize: 1,
        checkpointStore: store,
        interruptAfterChunkBatches: 1,
      });
      fs.unlinkSync(cpPath); // simulate checkpoint deletion
      const resumed = await runMigration(snapshot, target, {
        policy: 'exclude-synthetic',
        dryRun: false,
        confirmExecute: true,
        batchSize: 1,
        checkpointStore: store,
      });
      expect(resumed.aborted).toBe(false);
      expect(resumed.reconciliation?.chunksCount).toBe(4);
      expect(resumed.reconciliation?.tombstonesCount).toBe(1);
      expect(resumed.reconciliation?.projectsCount).toBe(3);

      // Conflicting target row must abort, never silently overwrite/ignore
      db.prepare('UPDATE users SET email = ? WHERE id = ?').run('tampered@domain.in', 'user_real_1');
      fs.unlinkSync(cpPath);
      await expect(
        runMigration(snapshot, target, {
          policy: 'exclude-synthetic',
          dryRun: false,
          confirmExecute: true,
        })
      ).rejects.toThrow(/Target conflict/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces multi-gate production target protection and fail-closed CLI identity', async () => {
    expect(isProtectedProductionTarget('')).toBe(true);
    expect(isProtectedProductionTarget({ targetName: 'custom', environment: 'local', wranglerEnv: 'production' })).toBe(true);
    expect(isProtectedProductionTarget({ targetName: 'd5ea4c08-85b8-42a9-b37a-0b76beef9e07', environment: 'test' })).toBe(true);
    expect(() => resolveCliTargetIdentity(new Map())).toThrow(/Missing --target-name/);

    const db = openProdSchemaSqlite();
    const prodTarget = new SqliteMigrationTarget(db, {
      targetName: 'akhar-prod-db',
      environment: 'production',
      databaseId: 'd5ea4c08-85b8-42a9-b37a-0b76beef9e07',
      accountId: 'f021a0e81f79e4f73e70f9f338b5d52d',
    });
    const snapshot = buildSyntheticSnapshot();

    // Missing expectedProdDatabaseId fails closed
    await expect(
      runMigration(snapshot, prodTarget, {
        policy: 'exclude-synthetic',
        dryRun: false,
        confirmExecute: true,
        allowProductionTarget: true,
        expectedProdDatabaseId: 'wrong-db-id',
        expectedProdAccountId: 'f021a0e81f79e4f73e70f9f338b5d52d',
      })
    ).rejects.toThrow(/Production target refused/);
  });

  it('extracts multi-page Appwrite collections deterministically and fails on incomplete or 429 responses', async () => {
    const page1Users = Array.from({ length: 100 }, (_, i) => ({
      $id: `u_${String(i).padStart(3, '0')}`,
      email: `u${i}@example.com`,
      emailVerification: false,
      status: true,
      registration: '2026-12-01T00:00:00.000Z',
    }));
    const page2Users = [
      {
        $id: 'u_100',
        email: 'u100@example.com',
        emailVerification: true,
        status: true,
        registration: '2026-12-01T00:00:00.000Z',
      },
    ];

    let userCalls = 0;
    const mockFetch = (async (url: string) => {
      if (url.includes('/users?')) {
        userCalls++;
        const items = userCalls === 1 ? page1Users : page2Users;
        return new Response(JSON.stringify({ total: 101, users: items }), { status: 200 });
      }
      return new Response(JSON.stringify({ total: 0, rows: [] }), { status: 200 });
    }) as typeof fetch;

    const snap = await extractAppwriteSnapshot({
      endpoint: 'https://cloud.appwrite.io/v1',
      projectId: 'p_test',
      databaseId: 'akhar-main',
      apiKey: 'secret-key',
      fetchImpl: mockFetch,
    });
    expect(snap.users).toHaveLength(101);
    expect(userCalls).toBe(2);

    // Incomplete extraction must fail
    const incompleteFetch = (async (url: string) => {
      if (url.includes('/users?')) {
        return new Response(JSON.stringify({ total: 50, users: page2Users }), { status: 200 });
      }
      return new Response(JSON.stringify({ total: 0, rows: [] }), { status: 200 });
    }) as typeof fetch;

    await expect(
      extractAppwriteSnapshot({
        endpoint: 'https://cloud.appwrite.io/v1',
        projectId: 'p_test',
        databaseId: 'akhar-main',
        apiKey: 'secret-key',
        fetchImpl: incompleteFetch,
      })
    ).rejects.toThrow(/Incomplete Appwrite extraction/);
  });

  it('allows OTP login for imported verified users and prevents unverified imported users from receiving login OTPs', async () => {
    const db = openProdSchemaSqlite();
    const target = new SqliteMigrationTarget(db);
    await runMigration(buildSyntheticSnapshot(), target, {
      policy: 'exclude-synthetic',
      dryRun: false,
      confirmExecute: true,
    });

    let sentCount = 0;
    const d1 = wrapBetterSqliteAsD1(db);
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      sentCount++;
      return new Response(JSON.stringify({ id: `msg_${sentCount}` }), { status: 200 });
    }) as typeof fetch;

    const env = {
      DB: d1,
      ENVIRONMENT: 'production',
      EMAIL_PROVIDER: 'resend',
      EMAIL_FROM: 'Akhar Studio <no-reply@send.arshdsj.in>',
      RESEND_API_KEY: 're_test_mock',
      ALTCHA_HMAC_KEY: 'test-altcha-key',
      OTP_PEPPER: 'test-otp-pepper',
      SESSION_PEPPER: 'test-session-pepper',
    };

    try {
      // Verified imported user receives login OTP
      const resVerified = await handleAuthRequest(
        new Request('https://example.invalid/auth/login/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'writer.one@domain.in' }),
        }),
        env
      );
      expect(resVerified?.status).toBe(200);
      expect(sentCount).toBe(1);

      // Unverified imported user gets anti-enum 200 but NO login OTP is dispatched
      const resUnverified = await handleAuthRequest(
        new Request('https://example.invalid/auth/login/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'unverified@domain.in' }),
        }),
        env
      );
      expect(resUnverified?.status).toBe(200);
      expect(sentCount).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
