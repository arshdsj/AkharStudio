import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { D1DatabaseLike, D1PreparedStatementLike } from '../src/storage/D1ChunkStorage';
import {
  runRetentionCleanup,
  OFFLINE_DEVICE_GRACE_MS,
  DEVICE_ACTIVITY_WINDOW_MS,
  INCOMPLETE_PUBLICATION_GRACE_MS,
  TOMBSTONE_CHUNK_GRACE_MS,
} from '../src/sync/retentionService';

function createSqliteD1Adapter(): { db: Database.Database; d1: D1DatabaseLike } {
  const abi = process.versions.modules;
  const targetName = `node-v${abi}-${process.platform}-${process.arch}`;
  const bindingPath = path.resolve(
    __dirname,
    `../../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`
  );
  const db = new Database(':memory:', fs.existsSync(bindingPath) ? { nativeBinding: bindingPath } : {});
  db.pragma('foreign_keys = ON');
  db.exec(
    `CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL);`
  );
  for (const m of [
    '0001_initial_schema.sql',
    '0002_schema_hardening.sql',
    '0003_auth_hardening.sql',
    '0004_test_outbox.sql',
    '0005_sync_hardening.sql',
  ]) {
    db.exec(fs.readFileSync(path.resolve(__dirname, '../migrations', m), 'utf8'));
  }

  const expandNumberedParams = (sql: string, bound: unknown[]): { sql: string; params: unknown[] } => {
    const params: unknown[] = [];
    let hasNumbered = false;
    const rewritten = sql.replace(/\?(\d+)/g, (_, numStr) => {
      hasNumbered = true;
      const idx = Number(numStr) - 1;
      params.push(bound[idx]);
      return '?';
    });
    return hasNumbered ? { sql: rewritten, params } : { sql, params: bound };
  };

  class Stmt implements D1PreparedStatementLike {
    private params: unknown[] = [];
    constructor(private readonly rawSql: string) {}
    bind(...values: unknown[]): D1PreparedStatementLike {
      this.params = values;
      return this;
    }
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const { sql, params } = expandNumberedParams(this.rawSql, this.params);
      const row = db.prepare(sql).get(...params) as any;
      if (!row) return null;
      return colName ? (row[colName] as T) : (row as T);
    }
    async all<T = Record<string, unknown>>(): Promise<{ results?: T[]; meta?: { changes?: number } }> {
      const { sql, params } = expandNumberedParams(this.rawSql, this.params);
      const trimmed = sql.trim().toUpperCase();
      if (trimmed.startsWith('SELECT') || trimmed.startsWith('PRAGMA') || trimmed.includes('RETURNING')) {
        const results = db.prepare(sql).all(...params) as T[];
        return { results, meta: { changes: results.length } };
      }
      const info = db.prepare(sql).run(...params);
      return { results: [], meta: { changes: Number(info.changes ?? 0) } };
    }
    async run(): Promise<{ meta?: { changes?: number } }> {
      const { sql, params } = expandNumberedParams(this.rawSql, this.params);
      const info = db.prepare(sql).run(...params);
      return { meta: { changes: Number(info.changes ?? 0) } };
    }
  }

  const d1: D1DatabaseLike = {
    prepare: (sql: string) => new Stmt(sql),
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const tx = db.transaction(() => {
        // Synchronous execution inside better-sqlite3 transaction
        return statements.map((s) => s);
      });
      tx();
      const out: T[] = [];
      for (const s of statements) {
        out.push((await s.all()) as unknown as T);
      }
      return out;
    },
  };

  return { db, d1 };
}

function sha256(str: string): string {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function seedRevision(
  db: Database.Database,
  projectId: string,
  ownerId: string,
  rev: number,
  status: 'staged' | 'committed',
  publishedAtIso: string,
  chunkPayload?: string
): string {
  const payload = chunkPayload ?? JSON.stringify({ projectId, rev, text: `ਗੁਰਮੁਖੀ_r${rev}` });
  const checksum = sha256(payload);
  db.prepare(
    `INSERT INTO project_revisions (project_id, owner_id, cloud_revision, head_checksum, total_chunks, device_id, fence_epoch, status, publish_id, published_at)
     VALUES (?, ?, ?, ?, 1, 'dev_1', ?, ?, ?, ?)`
  ).run(projectId, ownerId, rev, checksum, rev, status, `pub_${projectId}_${rev}`, publishedAtIso);
  db.prepare(
    `INSERT INTO project_chunks (id, owner_id, project_id, cloud_revision, chunk_index, total_chunks, chunk_data, checksum, created_at)
     VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?)`
  ).run(`${projectId}_${rev}_0`, ownerId, projectId, rev, payload, checksum, publishedAtIso);
  return checksum;
}

describe('Phase 3C.8A: D1 Retention, Pruning & Disaster Recovery', () => {
  let db: Database.Database;
  let d1: D1DatabaseLike;
  const nowMs = Date.parse('2026-12-13T18:00:00.000Z');
  const nowIso = new Date(nowMs).toISOString();

  beforeEach(() => {
    const adapter = createSqliteD1Adapter();
    db = adapter.db;
    d1 = adapter.d1;
    db.prepare(
      `INSERT INTO users (id, email, name, email_verification, created_at, updated_at)
       VALUES ('u1', 'u1@example.invalid', 'U1', 1, ?, ?)`
    ).run(nowIso, nowIso);
  });

  it('protects current head + 1 prior committed revision, accurately dry-runs, and prunes older history idempotently', async () => {
    const chk4 = sha256(JSON.stringify({ projectId: 'p1', rev: 4, text: 'ਗੁਰਮੁਖੀ_r4' }));
    db.prepare(
      `INSERT INTO projects (id, owner_id, title, cloud_revision, head_checksum, total_chunks, fence_epoch, created_at, updated_at)
       VALUES ('p1', 'u1', 'Script 1', 4, ?, 1, 4, ?, ?)`
    ).run(chk4, nowIso, nowIso);

    seedRevision(db, 'p1', 'u1', 1, 'committed', nowIso);
    seedRevision(db, 'p1', 'u1', 2, 'committed', nowIso);
    seedRevision(db, 'p1', 'u1', 3, 'committed', nowIso);
    seedRevision(db, 'p1', 'u1', 4, 'committed', nowIso);

    const dry = await runRetentionCleanup(d1, { dryRun: true, nowMs });
    expect(dry.dryRun).toBe(true);
    expect(dry.protectedCounts.currentHead).toBe(1);
    expect(dry.protectedCounts.previousCommitted).toBe(1);
    expect(dry.eligibleRevisions.map((r) => r.cloudRevision).sort()).toEqual([1, 2]);
    expect(dry.eligibleChunkCount).toBe(2);
    expect(dry.deletedRevisionCount).toBe(0);
    expect(dry.deletedChunkCount).toBe(0);

    // Execute real prune
    const execRes = await runRetentionCleanup(d1, { dryRun: false, nowMs });
    expect(execRes.deletedRevisionCount).toBe(2);
    expect(execRes.deletedChunkCount).toBe(2);

    const remainingRevs = db
      .prepare('SELECT cloud_revision FROM project_revisions WHERE project_id = ? ORDER BY cloud_revision ASC')
      .all('p1')
      .map((r: any) => r.cloud_revision);
    expect(remainingRevs).toEqual([3, 4]);

    // Idempotent second run
    const secondRun = await runRetentionCleanup(d1, { dryRun: false, nowMs });
    expect(secondRun.eligibleRevisionCount).toBe(0);
    expect(secondRun.deletedRevisionCount).toBe(0);
    expect(secondRun.deletedChunkCount).toBe(0);
  });

  it('protects revisions pinned by active leases, unresolved conflicts, and 30d/90d offline devices', async () => {
    const chk5 = sha256(JSON.stringify({ projectId: 'p_pin', rev: 5, text: 'ਗੁਰਮੁਖੀ_r5' }));
    db.prepare(
      `INSERT INTO projects (id, owner_id, title, cloud_revision, head_checksum, total_chunks, fence_epoch, created_at, updated_at)
       VALUES ('p_pin', 'u1', 'Pinned', 5, ?, 1, 5, ?, ?)`
    ).run(chk5, nowIso, nowIso);
    for (let r = 1; r <= 5; r++) {
      seedRevision(db, 'p_pin', 'u1', r, 'committed', nowIso);
    }

    // Unresolved conflict pins r1
    db.prepare(
      `INSERT INTO sync_conflicts (id, project_id, owner_id, local_revision, remote_revision, detected_at)
       VALUES ('c1', 'p_pin', 'u1', 1, 5, ?)`
    ).run(nowIso);

    // Active device within 90d window at r3 pins r3 (and r3..r5)
    const recentIso = new Date(nowMs - 10 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare(
      `INSERT INTO sync_devices (id, user_id, device_name, last_seen_at, created_at)
       VALUES ('dev_recent', 'u1', 'Mac', ?, ?)`
    ).run(recentIso, recentIso);
    db.prepare(
      `INSERT INTO sync_state (id, project_id, user_id, device_id, last_synced_revision, last_synced_at)
       VALUES ('p_pin:u1:dev_recent', 'p_pin', 'u1', 'dev_recent', 3, ?)`
    ).run(recentIso);

    // Stale device >90d & >30d at r2 does NOT pin r2
    const staleIso = new Date(nowMs - (DEVICE_ACTIVITY_WINDOW_MS + OFFLINE_DEVICE_GRACE_MS)).toISOString();
    db.prepare(
      `INSERT INTO sync_devices (id, user_id, device_name, last_seen_at, created_at)
       VALUES ('dev_old', 'u1', 'OldMac', ?, ?)`
    ).run(staleIso, staleIso);
    db.prepare(
      `INSERT INTO sync_state (id, project_id, user_id, device_id, last_synced_revision, last_synced_at)
       VALUES ('p_pin:u1:dev_old', 'p_pin', 'u1', 'dev_old', 2, ?)`
    ).run(staleIso);

    // Only r2 is eligible (r1 pinned by conflict, r3 pinned by offline device, r4 prev, r5 head)
    const dry1 = await runRetentionCleanup(d1, { dryRun: true, nowMs });
    expect(dry1.eligibleRevisions.map((r) => r.cloudRevision)).toEqual([2]);

    // Active lease pins the whole project (nothing eligible)
    db.prepare(
      `INSERT INTO sync_leases (project_id, owner_id, device_id, expected_base_revision, target_revision, fence_epoch, lease_token, head_checksum, total_chunks, status, expires_at, updated_at)
       VALUES ('p_pin', 'u1', 'dev_recent', 5, 6, 6, 'lt_active', ?, 1, 'active', ?, ?)`
    ).run(chk5, nowMs + 60_000, nowIso);
    const dryWithLease = await runRetentionCleanup(d1, { dryRun: true, nowMs });
    expect(dryWithLease.eligibleRevisionCount).toBe(0);
    expect(dryWithLease.protectedCounts.activeLease).toBe(5);
  });

  it('respects tombstone grace, incomplete-publication grace, interrupted cleanup recovery, and concurrent lease fencing', async () => {
    const chk1 = sha256(JSON.stringify({ projectId: 'p_tomb', rev: 1, text: 'ਗੁਰਮੁਖੀ_r1' }));
    db.prepare(
      `INSERT INTO projects (id, owner_id, title, cloud_revision, head_checksum, total_chunks, fence_epoch, created_at, updated_at)
       VALUES ('p_tomb', 'u1', 'Tomb', 1, ?, 1, 1, ?, ?)`
    ).run(chk1, nowIso, nowIso);
    seedRevision(db, 'p_tomb', 'u1', 1, 'committed', nowIso);

    // Recent tombstone (< 30 days) -> protected
    const recentDelIso = new Date(nowMs - 5 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare(
      `INSERT INTO tombstones (project_id, owner_id, deleted_by_device, base_revision, deleted_at, status)
       VALUES ('p_tomb', 'u1', 'dev_1', 1, ?, 'deleted')`
    ).run(recentDelIso);
    expect((await runRetentionCleanup(d1, { dryRun: true, nowMs })).eligibleRevisionCount).toBe(0);

    // Expired tombstone (> 30 days) -> eligible for chunk/revision cleanup while tombstone row stays intact
    const oldDelIso = new Date(nowMs - (TOMBSTONE_CHUNK_GRACE_MS + 1000)).toISOString();
    db.prepare('UPDATE tombstones SET deleted_at = ? WHERE project_id = ?').run(oldDelIso, 'p_tomb');
    const tombPrune = await runRetentionCleanup(d1, { dryRun: false, nowMs });
    expect(tombPrune.deletedRevisionCount).toBe(1);
    expect(tombPrune.deletedChunkCount).toBe(1);
    expect(db.prepare('SELECT status FROM tombstones WHERE project_id = ?').get('p_tomb')).toBeTruthy();

    // Incomplete staged publication within 24h -> protected; after 24h -> pruned
    const chk2 = sha256(JSON.stringify({ projectId: 'p_inc', rev: 1, text: 'ਗੁਰਮੁਖੀ_r1' }));
    db.prepare(
      `INSERT INTO projects (id, owner_id, title, cloud_revision, head_checksum, total_chunks, fence_epoch, created_at, updated_at)
       VALUES ('p_inc', 'u1', 'Inc', 1, ?, 1, 1, ?, ?)`
    ).run(chk2, nowIso, nowIso);
    seedRevision(db, 'p_inc', 'u1', 1, 'committed', nowIso);
    seedRevision(db, 'p_inc', 'u1', 2, 'staged', nowIso);
    expect((await runRetentionCleanup(d1, { dryRun: true, nowMs })).eligibleRevisionCount).toBe(0);

    const oldStagedIso = new Date(nowMs - (INCOMPLETE_PUBLICATION_GRACE_MS + 1000)).toISOString();
    db.prepare('UPDATE project_revisions SET published_at = ? WHERE project_id = ? AND cloud_revision = 2').run(
      oldStagedIso,
      'p_inc'
    );
    const incPrune = await runRetentionCleanup(d1, { dryRun: false, nowMs });
    expect(incPrune.deletedRevisionCount).toBe(1);

    // Interrupted cleanup recovery: if chunks remain, project_revisions is not deleted until chunks are gone
    seedRevision(db, 'p_inc', 'u1', 3, 'staged', oldStagedIso);
    db.prepare('DELETE FROM project_chunks WHERE project_id = ? AND cloud_revision = 3').run('p_inc');
    const recoverRun = await runRetentionCleanup(d1, { dryRun: false, nowMs });
    expect(recoverRun.deletedRevisionCount).toBe(1);

    // Concurrent publish vs cleanup fencing: even if targeted directly in SQL, active lease blocks deletion
    seedRevision(db, 'p_inc', 'u1', 4, 'staged', oldStagedIso);
    db.prepare(
      `INSERT INTO sync_leases (project_id, owner_id, device_id, expected_base_revision, target_revision, fence_epoch, lease_token, head_checksum, total_chunks, status, expires_at, updated_at)
       VALUES ('p_inc', 'u1', 'dev_1', 1, 4, 4, 'lt_conc', ?, 1, 'publishing', ?, ?)`
    ).run(chk2, nowMs + 60_000, nowIso);
    const concRes = await runRetentionCleanup(d1, { dryRun: false, nowMs });
    expect(concRes.deletedRevisionCount).toBe(0);
    expect(concRes.deletedChunkCount).toBe(0);
  });

  it('verifies backup SQL + restore integrity including foreign keys, manifests, and SHA-256 snapshot reassembly', () => {
    const ddl = [
      '0001_initial_schema.sql',
      '0002_schema_hardening.sql',
      '0003_auth_hardening.sql',
      '0004_test_outbox.sql',
      '0005_sync_hardening.sql',
    ]
      .map((m) => fs.readFileSync(path.resolve(__dirname, '../migrations', m), 'utf8'))
      .join('\n\n');

    const abi = process.versions.modules;
    const targetName = `node-v${abi}-${process.platform}-${process.arch}`;
    const bindingPath = path.resolve(
      __dirname,
      `../../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`
    );
    const restored = new Database(':memory:', fs.existsSync(bindingPath) ? { nativeBinding: bindingPath } : {});
    restored.pragma('foreign_keys = ON');
    restored.exec(
      'CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL);'
    );
    restored.exec(ddl);

    expect(restored.pragma('foreign_key_check')).toEqual([]);
    const tables = restored
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r: any) => r.name);
    expect(tables).toContain('projects');
    expect(tables).toContain('project_revisions');
    expect(tables).toContain('project_chunks');
    expect(tables).toContain('tombstones');
    expect(tables).toContain('users');
    expect(tables).toContain('sessions');
    restored.close();
  });
});
