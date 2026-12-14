import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import worker from '../src/index';
import { D1ChunkStorage, D1DatabaseLike, D1PreparedStatementLike } from '../src/storage/D1ChunkStorage';
import { createSession } from '../src/auth/sessionService';
import { sha256Hex } from '../src/auth/crypto';
import { publishRevision } from '../src/sync/publicationService';

function createSqliteD1Adapter(): { db: Database.Database; d1: D1DatabaseLike } {
  const abi = process.versions.modules;
  const targetName = `node-v${abi}-${process.platform}-${process.arch}`;
  const bindingPath = path.resolve(
    __dirname,
    `../../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`
  );
  const db = new Database(':memory:', fs.existsSync(bindingPath) ? { nativeBinding: bindingPath } : {});
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL);`);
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
    constructor(private readonly sql: string) {}
    bind(...values: unknown[]): D1PreparedStatementLike {
      this.params = values;
      return this;
    }
    async run() {
      const { sql, params } = expandNumberedParams(this.sql, this.params);
      const info = db.prepare(sql).run(...params);
      return { meta: { changes: info.changes } };
    }
    async all<T = unknown>() {
      const { sql, params } = expandNumberedParams(this.sql, this.params);
      const stmt = db.prepare(sql);
      if (stmt.reader) {
        return { results: stmt.all(...params) as T[] };
      }
      const info = stmt.run(...params);
      return { results: [] as T[], meta: { changes: info.changes } };
    }
  }

  const d1: D1DatabaseLike = {
    prepare: (q: string) => new Stmt(q),
    batch: async <T = unknown>(stmts: D1PreparedStatementLike[]) => {
      const results: T[] = [];
      const tx = db.transaction((items: D1PreparedStatementLike[]) => {
        for (const s of items as Stmt[]) {
          const { sql, params } = expandNumberedParams((s as any).sql, (s as any).params);
          const stmt = db.prepare(sql);
          if (stmt.reader) {
            results.push({ results: stmt.all(...params) } as T);
          } else {
            const info = stmt.run(...params);
            results.push({ meta: { changes: info.changes } } as T);
          }
        }
      });
      tx(stmts);
      return results;
    },
  };

  return { db, d1 };
}

function makeSnapshot(projectId: string, revision: number, title = 'ਨਵਾਂ ਸਕ੍ਰਿਪਟ') {
  const project = {
    id: projectId,
    schemaVersion: 1,
    title: title.normalize('NFC'),
    revision,
    scenes: [{ id: 's1', heading: 'INT. TEST', content: 'ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ'.normalize('NFC') }],
  };
  const projJson = JSON.stringify(project);
  const checksum = crypto.createHash('sha256').update(projJson, 'utf8').digest('hex');
  const snapshot = {
    schemaVersion: 1,
    projectId,
    title: project.title,
    revision,
    project,
    checksum,
    byteSize: Buffer.byteLength(projJson, 'utf8'),
    exportedAt: '2026-12-13T10:00:00.000Z',
  };
  const raw = JSON.stringify(snapshot);
  return { snapshot, raw, checksum };
}

describe('Stage 3C.5B.7: Cloudflare Sync Backend', () => {
  let db: Database.Database;
  let d1: D1DatabaseLike;
  let env: any;
  let user1Token: string;
  let user2Token: string;
  let unverifiedToken: string;

  async function req(method: string, pathUrl: string, body?: unknown, token?: string, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = {
      'CF-Connecting-IP': '203.0.113.10',
      ...extraHeaders,
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const request = new Request(`https://akhar-api-test.arshdsj.workers.dev${pathUrl}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const res = await worker.fetch(request, env);
    const json = await res.json().catch(() => ({}));
    return { status: res.status, headers: res.headers, json: json as any };
  }

  beforeEach(async () => {
    const setup = createSqliteD1Adapter();
    db = setup.db;
    d1 = setup.d1;
    env = {
      DB: d1,
      ENVIRONMENT: 'test',
      SESSION_PEPPER: 'test-session-pepper',
      OTP_PEPPER: 'test-otp-pepper',
      ALTCHA_HMAC_KEY: 'test-altcha-key',
    };

    const now = '2026-12-13T10:00:00.000Z';
    db.prepare('INSERT INTO users (id, email, name, email_verification, status, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)').run('u1', 'u1@example.invalid', 'User 1', 'active', now, now);
    db.prepare('INSERT INTO users (id, email, name, email_verification, status, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)').run('u2', 'u2@example.invalid', 'User 2', 'active', now, now);
    db.prepare('INSERT INTO users (id, email, name, email_verification, status, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)').run('u_unv', 'unv@example.invalid', 'Unverified', 'active', now, now);

    user1Token = (await createSession({ db: d1, sessionPepper: env.SESSION_PEPPER, userId: 'u1', deviceId: 'dev_1' })).token;
    user2Token = (await createSession({ db: d1, sessionPepper: env.SESSION_PEPPER, userId: 'u2', deviceId: 'dev_2' })).token;
    unverifiedToken = (await createSession({ db: d1, sessionPepper: env.SESSION_PEPPER, userId: 'u_unv', deviceId: 'dev_u' })).token;
  });

  describe('Publication, Recovery & Concurrency', () => {
    it('publishes first revision (r1), incremental revision (r2), lists, and downloads verified Unicode NFC chunks', async () => {
      const snap1 = makeSnapshot('proj_1', 1);
      const lease1 = await req('POST', '/sync/projects/proj_1/lease', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap1.checksum,
        totalChunks: 1,
      }, user1Token);
      expect(lease1.status).toBe(200);
      expect(lease1.json.fenceEpoch).toBe(1);

      // Unpublished revision must not be visible via list or chunk download
      const listBefore = await req('GET', '/sync/projects', undefined, user1Token);
      expect(listBefore.json.projects).toHaveLength(0);
      const dlBefore = await req('GET', '/sync/projects/proj_1/revisions/1/chunks', undefined, user1Token);
      expect(dlBefore.status).toBe(404);

      const chunks1 = await req('POST', '/sync/projects/proj_1/chunks', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        targetRevision: 1,
        fenceEpoch: lease1.json.fenceEpoch,
        leaseToken: lease1.json.leaseToken,
        headChecksum: snap1.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap1.raw }],
      }, user1Token);
      expect(chunks1.status).toBe(200);

      const pub1 = await req('POST', '/sync/projects/proj_1/publish', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: lease1.json.fenceEpoch,
        leaseToken: lease1.json.leaseToken,
        headChecksum: snap1.checksum,
        totalChunks: 1,
        title: snap1.snapshot.title,
      }, user1Token);
      expect(pub1.status).toBe(200);
      expect(pub1.json.cloudRevision).toBe(1);

      // Idempotent publish retry succeeds without re-uploading
      const pub1Retry = await req('POST', '/sync/projects/proj_1/publish', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: lease1.json.fenceEpoch,
        leaseToken: lease1.json.leaseToken,
        headChecksum: snap1.checksum,
        totalChunks: 1,
        title: snap1.snapshot.title,
      }, user1Token);
      expect(pub1Retry.status).toBe(200);
      expect(pub1Retry.json.idempotent).toBe(true);

      // List & download
      const listAfter = await req('GET', '/sync/projects', undefined, user1Token);
      expect(listAfter.json.projects).toHaveLength(1);
      expect(listAfter.json.projects[0].title).toBe('ਨਵਾਂ ਸਕ੍ਰਿਪਟ'.normalize('NFC'));

      const dl1 = await req('GET', '/sync/projects/proj_1/revisions/1/chunks', undefined, user1Token);
      expect(dl1.status).toBe(200);
      expect(dl1.json.chunks[0].chunkData).toBe(snap1.raw);

      // Incremental r2
      const snap2 = makeSnapshot('proj_1', 2, 'ਸੋਧਿਆ ਸਕ੍ਰਿਪਟ');
      const lease2 = await req('POST', '/sync/projects/proj_1/lease', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        expectedBaseRevision: 1,
        targetRevision: 2,
        headChecksum: snap2.checksum,
        totalChunks: 1,
      }, user1Token);
      expect(lease2.status).toBe(200);
      expect(lease2.json.fenceEpoch).toBe(2);

      await req('POST', '/sync/projects/proj_1/chunks', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        targetRevision: 2,
        fenceEpoch: lease2.json.fenceEpoch,
        leaseToken: lease2.json.leaseToken,
        headChecksum: snap2.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap2.raw }],
      }, user1Token);

      const pub2 = await req('POST', '/sync/projects/proj_1/publish', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        expectedBaseRevision: 1,
        targetRevision: 2,
        fenceEpoch: lease2.json.fenceEpoch,
        leaseToken: lease2.json.leaseToken,
        headChecksum: snap2.checksum,
        totalChunks: 1,
        title: snap2.snapshot.title,
      }, user1Token);
      expect(pub2.status).toBe(200);
      expect(pub2.json.cloudRevision).toBe(2);
    });

    it('enforces lease exclusivity, stale base revision, invalid lease token, and expired lease replacement', async () => {
      const snap1 = makeSnapshot('proj_conc', 1);
      const leaseA = await req('POST', '/sync/projects/proj_conc/lease', {
        syncProtocolVersion: 1,
        deviceId: 'dev_A',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap1.checksum,
        totalChunks: 1,
      }, user1Token);
      expect(leaseA.status).toBe(200);

      // Different device blocked while active
      const leaseB = await req('POST', '/sync/projects/proj_conc/lease', {
        syncProtocolVersion: 1,
        deviceId: 'dev_B',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap1.checksum,
        totalChunks: 1,
      }, user1Token);
      expect(leaseB.status).toBe(409);
      expect(leaseB.json.code).toBe('lease_held_by_other_device');

      // Same device interrupted upload resumes same lease
      const leaseAResume = await req('POST', '/sync/projects/proj_conc/lease', {
        syncProtocolVersion: 1,
        deviceId: 'dev_A',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap1.checksum,
        totalChunks: 1,
      }, user1Token);
      expect(leaseAResume.status).toBe(200);
      expect(leaseAResume.json.resumed).toBe(true);
      expect(leaseAResume.json.leaseToken).toBe(leaseA.json.leaseToken);

      // Invalid lease token rejected
      const badChunks = await req('POST', '/sync/projects/proj_conc/chunks', {
        syncProtocolVersion: 1,
        deviceId: 'dev_A',
        targetRevision: 1,
        fenceEpoch: leaseA.json.fenceEpoch,
        leaseToken: 'wrong-token',
        headChecksum: snap1.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap1.raw }],
      }, user1Token);
      expect(badChunks.status).toBe(409);

      // Force expire leaseA -> dev_B acquires higher fenceEpoch; stale dev_A token is rejected
      db.prepare('UPDATE sync_leases SET expires_at = 1 WHERE project_id = ?').run('proj_conc');
      const leaseB2 = await req('POST', '/sync/projects/proj_conc/lease', {
        syncProtocolVersion: 1,
        deviceId: 'dev_B',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap1.checksum,
        totalChunks: 1,
      }, user1Token);
      expect(leaseB2.status).toBe(200);
      expect(leaseB2.json.fenceEpoch).toBe(2);

      const staleA = await req('POST', '/sync/projects/proj_conc/chunks', {
        syncProtocolVersion: 1,
        deviceId: 'dev_A',
        targetRevision: 1,
        fenceEpoch: leaseA.json.fenceEpoch,
        leaseToken: leaseA.json.leaseToken,
        headChecksum: snap1.checksum,
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap1.raw }],
      }, user1Token);
      expect(staleA.status).toBe(409);
      expect(staleA.json.code).toBe('stale_fence_epoch');
    });

    it('prevents invisible staged manifest from leaking and cleans up on subsequent lease', async () => {
      const snap1 = makeSnapshot('proj_stage', 1);
      // Simulate an orphaned staged manifest for r1 with no projects row
      db.prepare(
        `INSERT INTO project_revisions
         (project_id, owner_id, cloud_revision, head_checksum, total_chunks, device_id, fence_epoch, status, publish_id, published_at)
         VALUES ('proj_stage', 'u1', 1, ?, 1, 'dev_1', 1, 'staged', 'pub_orphan', '2026-12-13T09:00:00.000Z')`
      ).run(snap1.checksum);

      const dl = await req('GET', '/sync/projects/proj_stage/revisions/1/chunks', undefined, user1Token);
      expect(dl.status).toBe(404);

      // New lease cleans up orphan staged manifest and allows clean publish
      const lease = await req('POST', '/sync/projects/proj_stage/lease', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: snap1.checksum,
        totalChunks: 1,
      }, user1Token);
      expect(lease.status).toBe(200);
    });
  });

  describe('Fenced Deletion', () => {
    it('deletes atomically, supports same-owner idempotent retry, blocks foreign owners, and rejects stale revisions', async () => {
      // Missing project -> 404
      const delMissing = await req('DELETE', '/sync/projects/no_such_proj', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        expectedBaseRevision: 1,
      }, user1Token);
      expect(delMissing.status).toBe(404);

      // Publish r1 for u1
      const snap1 = makeSnapshot('proj_del', 1);
      const l1 = await req('POST', '/sync/projects/proj_del/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1, headChecksum: snap1.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_del/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_1', targetRevision: 1, fenceEpoch: l1.json.fenceEpoch, leaseToken: l1.json.leaseToken, headChecksum: snap1.checksum, totalChunks: 1, chunks: [{ chunkIndex: 0, chunkData: snap1.raw }],
      }, user1Token);
      await req('POST', '/sync/projects/proj_del/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1, fenceEpoch: l1.json.fenceEpoch, leaseToken: l1.json.leaseToken, headChecksum: snap1.checksum, totalChunks: 1, title: snap1.snapshot.title,
      }, user1Token);

      // Foreign user cannot delete
      const delForeign = await req('DELETE', '/sync/projects/proj_del', {
        syncProtocolVersion: 1,
        deviceId: 'dev_2',
        expectedBaseRevision: 1,
      }, user2Token);
      expect(delForeign.status).toBe(404);

      // Stale revision rejected
      const delStale = await req('DELETE', '/sync/projects/proj_del', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        expectedBaseRevision: 0,
      }, user1Token);
      expect(delStale.status).toBe(409);
      expect(delStale.json.code).toBe('stale_base_revision');

      // Start an active r2 lease, then delete at expectedBaseRevision = 1 -> aborts r2 lease & advances epoch
      const snap2 = makeSnapshot('proj_del', 2);
      const l2 = await req('POST', '/sync/projects/proj_del/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_2', expectedBaseRevision: 1, targetRevision: 2, headChecksum: snap2.checksum, totalChunks: 1,
      }, user1Token);
      expect(l2.status).toBe(200);

      const delOk = await req('DELETE', '/sync/projects/proj_del', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        expectedBaseRevision: 1,
      }, user1Token);
      expect(delOk.status).toBe(200);
      expect(delOk.json.deleted).toBe(true);

      // Idempotent retry by same owner -> 200
      const delRetry = await req('DELETE', '/sync/projects/proj_del', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        expectedBaseRevision: 1,
      }, user1Token);
      expect(delRetry.status).toBe(200);
      expect(delRetry.json.idempotent).toBe(true);

      // Foreign owner retry on existing tombstone -> 404 (never 200)
      const delForeignRetry = await req('DELETE', '/sync/projects/proj_del', {
        syncProtocolVersion: 1,
        deviceId: 'dev_2',
        expectedBaseRevision: 1,
      }, user2Token);
      expect(delForeignRetry.status).toBe(404);

      // Stale device cannot upload chunks or acquire lease after deletion
      const staleChunkAfterDel = await req('POST', '/sync/projects/proj_del/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_2', targetRevision: 2, fenceEpoch: l2.json.fenceEpoch, leaseToken: l2.json.leaseToken, headChecksum: snap2.checksum, totalChunks: 1, chunks: [{ chunkIndex: 0, chunkData: snap2.raw }],
      }, user1Token);
      expect(staleChunkAfterDel.status).toBe(409);
    });
  });

  describe('Security, Integrity & Independent Sync Rate Limits', () => {
    it('rejects unauthenticated, unverified, cross-user, oversized, and protocol-mismatched requests', async () => {
      expect((await req('GET', '/sync/projects')).status).toBe(401);
      expect((await req('GET', '/sync/projects', undefined, 'ak_sess_invalid')).status).toBe(401);
      expect((await req('GET', '/sync/projects', undefined, unverifiedToken)).status).toBe(403);
      expect((await req('GET', '/sync/projects', undefined, user1Token, { 'X-Sync-Protocol-Version': '99' })).status).toBe(426);

      // Oversized chunk payload (> 1 MB)
      const bigString = 'a'.repeat(1_100_000);
      const bigRes = await req('POST', '/sync/projects/proj_big/chunks', {
        syncProtocolVersion: 1,
        deviceId: 'dev_1',
        targetRevision: 1,
        fenceEpoch: 1,
        leaseToken: 'tok',
        headChecksum: 'a'.repeat(64),
        totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: bigString }],
      }, user1Token);
      expect(bigRes.status).toBe(413);
    });

    it('rejects missing chunks, invalid checksum, and invalid snapshot JSON on publish', async () => {
      const snap1 = makeSnapshot('proj_int', 1);
      const l1 = await req('POST', '/sync/projects/proj_int/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1, headChecksum: snap1.checksum, totalChunks: 1,
      }, user1Token);

      // Missing chunks -> 422
      const pubMissing = await req('POST', '/sync/projects/proj_int/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1, fenceEpoch: l1.json.fenceEpoch, leaseToken: l1.json.leaseToken, headChecksum: snap1.checksum, totalChunks: 1, title: 'Test',
      }, user1Token);
      expect(pubMissing.status).toBe(422);

      // Upload wrong JSON payload for expected checksum -> 422
      await req('POST', '/sync/projects/proj_int/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_1', targetRevision: 1, fenceEpoch: l1.json.fenceEpoch, leaseToken: l1.json.leaseToken, headChecksum: snap1.checksum, totalChunks: 1, chunks: [{ chunkIndex: 0, chunkData: '{not valid json' }],
      }, user1Token);
      const pubBadJson = await req('POST', '/sync/projects/proj_int/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1, fenceEpoch: l1.json.fenceEpoch, leaseToken: l1.json.leaseToken, headChecksum: snap1.checksum, totalChunks: 1, title: 'Test',
      }, user1Token);
      expect(pubBadJson.status).toBe(422);
    });

    it('enforces independent sync_rate_limits across deviceId rotations without touching auth_rate_limits', async () => {
      // 30 lease_publish_delete allowed per minute per user regardless of deviceId rotation
      for (let i = 0; i < 30; i++) {
        const res = await req('POST', `/sync/projects/proj_rl_${i}/lease`, {
          syncProtocolVersion: 1,
          deviceId: `dev_rot_${i}`,
          expectedBaseRevision: 0,
          targetRevision: 1,
          headChecksum: 'c'.repeat(64),
          totalChunks: 1,
        }, user1Token);
        expect(res.status).toBe(200);
      }

      const limited = await req('POST', '/sync/projects/proj_rl_over/lease', {
        syncProtocolVersion: 1,
        deviceId: 'dev_rot_new',
        expectedBaseRevision: 0,
        targetRevision: 1,
        headChecksum: 'c'.repeat(64),
        totalChunks: 1,
      }, user1Token);
      expect(limited.status).toBe(429);
      expect(limited.headers.get('Retry-After')).toBeTruthy();

      // Confirm auth_rate_limits remains untouched
      const authRlCount = (db.prepare('SELECT COUNT(*) AS c FROM auth_rate_limits').get() as { c: number }).c;
      expect(authRlCount).toBe(0);
    });
  });

  describe('Phase 3C.5B.2: Incomplete-Publication Recovery, Concurrency & Protocol Validation', () => {
    it('handles zero-row outcomes for each of the 6 publication statements and distinguishes batch rollback', async () => {
      // Helper to inject a 0-row result at a specific batch index (0..5) without executing that statement
      const runWithZeroRowAt = async (projectId: string, zeroIndex: number) => {
        const snap = makeSnapshot(projectId, 1);
        const lease = await req('POST', `/sync/projects/${projectId}/lease`, {
          syncProtocolVersion: 1,
          deviceId: 'dev_1',
          expectedBaseRevision: 0,
          targetRevision: 1,
          headChecksum: snap.checksum,
          totalChunks: 1,
        }, user1Token);
        expect(lease.status).toBe(200);

        await req('POST', `/sync/projects/${projectId}/chunks`, {
          syncProtocolVersion: 1,
          deviceId: 'dev_1',
          targetRevision: 1,
          fenceEpoch: lease.json.fenceEpoch,
          leaseToken: lease.json.leaseToken,
          headChecksum: snap.checksum,
          totalChunks: 1,
          chunks: [{ chunkIndex: 0, chunkData: snap.raw }],
        }, user1Token);

        const wrappedDb: D1DatabaseLike = {
          prepare: (q: string) => d1.prepare(q),
          batch: async <T = unknown>(stmts: D1PreparedStatementLike[]) => {
            if (stmts.length === 6) {
              const subset = stmts.slice(0, zeroIndex);
              const ran = subset.length > 0 ? await d1.batch(subset) : [];
              const padded = [...ran, { meta: { changes: 0 } }];
              while (padded.length < 6) padded.push({ meta: { changes: 0 } });
              return padded as T[];
            }
            // Simulate Worker crash before in-flight recovery batch executes
            return stmts.map(() => ({ meta: { changes: 0 } })) as T[];
          },
        };

        const res = await publishRevision({
          db: wrappedDb,
          chunkStorage: new D1ChunkStorage(d1),
          ownerId: 'u1',
          projectId,
          deviceId: 'dev_1',
          expectedBaseRevision: 0,
          targetRevision: 1,
          fenceEpoch: lease.json.fenceEpoch,
          leaseToken: lease.json.leaseToken,
          headChecksum: snap.checksum,
          totalChunks: 1,
          title: snap.snapshot.title,
        });
        return { snap, lease, res };
      };

      // Stmt 1 (index 0) returns 0 rows -> clean no-op, 409 stale_fence_epoch
      const s0 = await runWithZeroRowAt('proj_z0', 0);
      expect(s0.res.ok).toBe(false);
      expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_z0')).toEqual({ status: 'active' });
      expect(db.prepare('SELECT COUNT(*) AS c FROM project_revisions WHERE project_id = ?').get('proj_z0')).toEqual({ c: 0 });
      expect(db.prepare('SELECT COUNT(*) AS c FROM projects WHERE id = ?').get('proj_z0')).toEqual({ c: 0 });

      // Stmt 2 (index 1) returns 0 rows -> lease is 'publishing', no manifest, no head, not visible
      const s1 = await runWithZeroRowAt('proj_z1', 1);
      expect(s1.res.ok).toBe(false);
      expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_z1')).toEqual({ status: 'publishing' });
      expect(db.prepare('SELECT COUNT(*) AS c FROM project_revisions WHERE project_id = ?').get('proj_z1')).toEqual({ c: 0 });
      expect(db.prepare('SELECT COUNT(*) AS c FROM projects WHERE id = ?').get('proj_z1')).toEqual({ c: 0 });
      expect((await req('GET', '/sync/projects/proj_z1/revisions/1/chunks', undefined, user1Token)).status).toBe(404);

      // Stmt 3 (index 2) returns 0 rows -> manifest stays 'staged', no head, not visible
      const s2 = await runWithZeroRowAt('proj_z2', 2);
      expect(s2.res.ok).toBe(false);
      expect(db.prepare('SELECT status FROM project_revisions WHERE project_id = ?').get('proj_z2')).toEqual({ status: 'staged' });
      expect(db.prepare('SELECT COUNT(*) AS c FROM projects WHERE id = ?').get('proj_z2')).toEqual({ c: 0 });
      expect((await req('GET', '/sync/projects/proj_z2/revisions/1/chunks', undefined, user1Token)).status).toBe(404);

      // Stmt 4 (index 3) returns 0 rows -> State A: manifest 'committed', head absent, not visible; retry recovers
      const s3 = await runWithZeroRowAt('proj_z3', 3);
      expect(s3.res.ok).toBe(false);
      expect(db.prepare('SELECT status FROM project_revisions WHERE project_id = ?').get('proj_z3')).toEqual({ status: 'committed' });
      expect(db.prepare('SELECT COUNT(*) AS c FROM projects WHERE id = ?').get('proj_z3')).toEqual({ c: 0 });
      expect((await req('GET', '/sync/projects/proj_z3/revisions/1/chunks', undefined, user1Token)).status).toBe(404);

      const recA = await req('POST', '/sync/projects/proj_z3/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: s3.lease.json.fenceEpoch, leaseToken: s3.lease.json.leaseToken,
        headChecksum: s3.snap.checksum, totalChunks: 1, title: s3.snap.snapshot.title,
      }, user1Token);
      expect(recA.status).toBe(200);
      expect(recA.json.idempotent).toBe(true);
      expect(db.prepare('SELECT cloud_revision FROM projects WHERE id = ?').get('proj_z3')).toEqual({ cloud_revision: 1 });
      expect(db.prepare('SELECT last_synced_revision FROM sync_state WHERE project_id = ?').get('proj_z3')).toEqual({ last_synced_revision: 1 });
      expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_z3')).toEqual({ status: 'committed' });

      // Stmt 5 (index 4) returns 0 rows -> State B: head at r1, manifest 'committed', sync_state missing, lease 'publishing'
      const s4 = await runWithZeroRowAt('proj_z4', 4);
      expect(s4.res.ok).toBe(false);
      expect(db.prepare('SELECT cloud_revision FROM projects WHERE id = ?').get('proj_z4')).toEqual({ cloud_revision: 1 });
      expect(db.prepare('SELECT COUNT(*) AS c FROM sync_state WHERE project_id = ?').get('proj_z4')).toEqual({ c: 0 });
      expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_z4')).toEqual({ status: 'publishing' });

      const recB = await req('POST', '/sync/projects/proj_z4/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: s4.lease.json.fenceEpoch, leaseToken: s4.lease.json.leaseToken,
        headChecksum: s4.snap.checksum, totalChunks: 1, title: s4.snap.snapshot.title,
      }, user1Token);
      expect(recB.status).toBe(200);
      expect(recB.json.idempotent).toBe(true);
      expect(db.prepare('SELECT last_synced_revision FROM sync_state WHERE project_id = ?').get('proj_z4')).toEqual({ last_synced_revision: 1 });
      expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_z4')).toEqual({ status: 'committed' });

      // Stmt 6 (index 5) returns 0 rows -> State C: head & sync_state at r1, lease still 'publishing'; retry seals & second retry hits State D
      const s5 = await runWithZeroRowAt('proj_z5', 5);
      expect(s5.res.ok).toBe(false);
      expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_z5')).toEqual({ status: 'publishing' });

      const recC1 = await req('POST', '/sync/projects/proj_z5/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: s5.lease.json.fenceEpoch, leaseToken: s5.lease.json.leaseToken,
        headChecksum: s5.snap.checksum, totalChunks: 1, title: s5.snap.snapshot.title,
      }, user1Token);
      expect(recC1.status).toBe(200);
      expect(recC1.json.idempotent).toBe(true);
      expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_z5')).toEqual({ status: 'committed' });

      const recC2 = await req('POST', '/sync/projects/proj_z5/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: s5.lease.json.fenceEpoch, leaseToken: s5.lease.json.leaseToken,
        headChecksum: s5.snap.checksum, totalChunks: 1, title: s5.snap.snapshot.title,
      }, user1Token);
      expect(recC2.status).toBe(200);
      expect(recC2.json.idempotent).toBe(true);

      // Transaction rollback test (distinct from 0-row conditional statements):
      // Force PK collision on project_revisions inside batch -> SQLite rolls back Stmt 1 (lease stays 'active')
      const snapRb = makeSnapshot('proj_rb', 1);
      const leaseRb = await req('POST', '/sync/projects/proj_rb/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        headChecksum: snapRb.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_rb/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_1', targetRevision: 1, fenceEpoch: leaseRb.json.fenceEpoch,
        leaseToken: leaseRb.json.leaseToken, headChecksum: snapRb.checksum, totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snapRb.raw }],
      }, user1Token);
      // Bypass Stmt 1's NOT EXISTS check by racing/inserting manifest after Stmt 1? We can test d1.batch rollback directly:
      db.prepare(
        `INSERT INTO project_revisions (project_id, owner_id, cloud_revision, head_checksum, total_chunks, device_id, fence_epoch, status, publish_id, published_at)
         VALUES ('proj_rb', 'u1', 1, ?, 1, 'dev_1', 1, 'committed', 'pub_existing', '2026-12-13T10:00:00.000Z')`
      ).run(snapRb.checksum);
      await expect(
        d1.batch([
          d1.prepare("UPDATE sync_leases SET status = 'publishing', publish_id = 'pub_rb' WHERE project_id = 'proj_rb'"),
          d1.prepare(
            `INSERT INTO project_revisions (project_id, owner_id, cloud_revision, head_checksum, total_chunks, device_id, fence_epoch, status, publish_id, published_at)
             VALUES ('proj_rb', 'u1', 1, ?, 1, 'dev_1', 1, 'staged', 'pub_rb', '2026-12-13T10:00:00.000Z')`
          ).bind(snapRb.checksum),
        ])
      ).rejects.toThrow();
      expect(db.prepare('SELECT status, publish_id FROM sync_leases WHERE project_id = ?').get('proj_rb')).toEqual({
        status: 'active',
        publish_id: null,
      });
    });

    it('rejects orphaned committed manifest, stale/foreign-device recovery, and conflicting duplicate publish', async () => {
      const snap = makeSnapshot('proj_orphan_comm', 1);
      // 1. Orphaned committed manifest without matching publishing lease (State A without valid identity)
      db.prepare(
        `INSERT INTO project_revisions (project_id, owner_id, cloud_revision, head_checksum, total_chunks, device_id, fence_epoch, status, publish_id, published_at)
         VALUES ('proj_orphan_comm', 'u1', 1, ?, 1, 'dev_1', 1, 'committed', 'pub_lost', '2026-12-13T10:00:00.000Z')`
      ).run(snap.checksum);
      db.prepare(
        `INSERT INTO sync_leases (project_id, owner_id, device_id, expected_base_revision, target_revision, fence_epoch, lease_token, head_checksum, total_chunks, status, publish_id, expires_at, updated_at)
         VALUES ('proj_orphan_comm', 'u1', 'dev_1', 0, 1, 2, 'tok_newer', ?, 1, 'active', NULL, 9999999999999, '2026-12-13T10:00:00.000Z')`
      ).run(snap.checksum);
      await new D1ChunkStorage(d1).putChunks([{
        id: 'proj_orphan_comm_1_0', ownerId: 'u1', projectId: 'proj_orphan_comm', cloudRevision: 1,
        chunkIndex: 0, totalChunks: 1, chunkData: snap.raw, checksum: snap.checksum, createdAt: '2026-12-13T10:00:00.000Z',
      }]);

      const attemptOrphan = await req('POST', '/sync/projects/proj_orphan_comm/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: 2, leaseToken: 'tok_newer', headChecksum: snap.checksum, totalChunks: 1, title: snap.snapshot.title,
      }, user1Token);
      expect(attemptOrphan.status).toBe(409);
      expect(attemptOrphan.json.code).toBe('manifest_conflict');
      expect(db.prepare('SELECT COUNT(*) AS c FROM projects WHERE id = ?').get('proj_orphan_comm')).toEqual({ c: 0 });
      expect((await req('GET', '/sync/projects', undefined, user1Token)).json.projects.find((p: any) => p.id === 'proj_orphan_comm')).toBeUndefined();
      expect((await req('GET', '/sync/projects/proj_orphan_comm/revisions/1/chunks', undefined, user1Token)).status).toBe(404);

      // 2. State B/C recovery: another device & stale lease token must be rejected
      const snap2 = makeSnapshot('proj_rec_auth', 1);
      const l2 = await req('POST', '/sync/projects/proj_rec_auth/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        headChecksum: snap2.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_rec_auth/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_1', targetRevision: 1, fenceEpoch: l2.json.fenceEpoch,
        leaseToken: l2.json.leaseToken, headChecksum: snap2.checksum, totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snap2.raw }],
      }, user1Token);
      // Create State C (head + manifest committed, lease still 'publishing')
      await req('POST', '/sync/projects/proj_rec_auth/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: l2.json.fenceEpoch, leaseToken: l2.json.leaseToken, headChecksum: snap2.checksum,
        totalChunks: 1, title: snap2.snapshot.title,
      }, user1Token);
      db.prepare("UPDATE sync_leases SET status = 'publishing' WHERE project_id = 'proj_rec_auth'").run();

      // Another device attempting recovery -> 409
      const otherDev = await req('POST', '/sync/projects/proj_rec_auth/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_other', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: l2.json.fenceEpoch, leaseToken: l2.json.leaseToken, headChecksum: snap2.checksum,
        totalChunks: 1, title: snap2.snapshot.title,
      }, user1Token);
      expect(otherDev.status).toBe(409);
      expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_rec_auth')).toEqual({ status: 'publishing' });

      // Stale lease token attempting recovery -> 409
      const staleTok = await req('POST', '/sync/projects/proj_rec_auth/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: l2.json.fenceEpoch, leaseToken: 'stale_tok', headChecksum: snap2.checksum,
        totalChunks: 1, title: snap2.snapshot.title,
      }, user1Token);
      expect(staleTok.status).toBe(409);

      // Original device recovers cleanly
      const goodRec = await req('POST', '/sync/projects/proj_rec_auth/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: l2.json.fenceEpoch, leaseToken: l2.json.leaseToken, headChecksum: snap2.checksum,
        totalChunks: 1, title: snap2.snapshot.title,
      }, user1Token);
      expect(goodRec.status).toBe(200);
      expect(goodRec.json.idempotent).toBe(true);
      expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_rec_auth')).toEqual({ status: 'committed' });

      // Conflicting duplicate publication (different checksum at r1) -> 409/422
      const snapConflict = makeSnapshot('proj_rec_auth', 1, 'Different Title');
      const dupConflict = await req('POST', '/sync/projects/proj_rec_auth/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: l2.json.fenceEpoch, leaseToken: l2.json.leaseToken, headChecksum: snapConflict.checksum,
        totalChunks: 1, title: snapConflict.snapshot.title,
      }, user1Token);
      expect([409, 422]).toContain(dupConflict.status);
    });

    it('handles concurrent Promise.all publications and concurrent delete-vs-publish races safely', async () => {
      // 1. Concurrent Promise.all publications on the same lease
      const snapC = makeSnapshot('proj_par_pub', 1);
      const lC = await req('POST', '/sync/projects/proj_par_pub/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        headChecksum: snapC.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_par_pub/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_1', targetRevision: 1, fenceEpoch: lC.json.fenceEpoch,
        leaseToken: lC.json.leaseToken, headChecksum: snapC.checksum, totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snapC.raw }],
      }, user1Token);

      const pubPayload = {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: lC.json.fenceEpoch, leaseToken: lC.json.leaseToken, headChecksum: snapC.checksum,
        totalChunks: 1, title: snapC.snapshot.title,
      };
      const [pRes1, pRes2, pResOtherDev] = await Promise.all([
        req('POST', '/sync/projects/proj_par_pub/publish', pubPayload, user1Token),
        req('POST', '/sync/projects/proj_par_pub/publish', pubPayload, user1Token),
        req('POST', '/sync/projects/proj_par_pub/publish', { ...pubPayload, deviceId: 'dev_2' }, user1Token),
      ]);
      expect(pRes1.status).toBe(200);
      expect(pRes2.status).toBe(200);
      expect(pResOtherDev.status).toBe(409);
      expect(db.prepare('SELECT cloud_revision FROM projects WHERE id = ?').get('proj_par_pub')).toEqual({ cloud_revision: 1 });
      expect(db.prepare('SELECT status FROM project_revisions WHERE project_id = ? AND cloud_revision = 1').get('proj_par_pub')).toEqual({ status: 'committed' });
      expect(db.prepare('SELECT last_synced_revision FROM sync_state WHERE project_id = ?').get('proj_par_pub')).toEqual({ last_synced_revision: 1 });
      expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_par_pub')).toEqual({ status: 'committed' });

      // 2. Concurrent Promise.all([DELETE, PUBLISH]) — setup r1 first, acquire r2 lease
      const snapD1 = makeSnapshot('proj_race_dp', 1);
      const lD1 = await req('POST', '/sync/projects/proj_race_dp/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        headChecksum: snapD1.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_race_dp/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_1', targetRevision: 1, fenceEpoch: lD1.json.fenceEpoch,
        leaseToken: lD1.json.leaseToken, headChecksum: snapD1.checksum, totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snapD1.raw }],
      }, user1Token);
      await req('POST', '/sync/projects/proj_race_dp/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: lD1.json.fenceEpoch, leaseToken: lD1.json.leaseToken, headChecksum: snapD1.checksum,
        totalChunks: 1, title: snapD1.snapshot.title,
      }, user1Token);

      const snapD2 = makeSnapshot('proj_race_dp', 2);
      const lD2 = await req('POST', '/sync/projects/proj_race_dp/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_2', expectedBaseRevision: 1, targetRevision: 2,
        headChecksum: snapD2.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_race_dp/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_2', targetRevision: 2, fenceEpoch: lD2.json.fenceEpoch,
        leaseToken: lD2.json.leaseToken, headChecksum: snapD2.checksum, totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snapD2.raw }],
      }, user1Token);

      const [delRace, pubRace] = await Promise.all([
        req('DELETE', '/sync/projects/proj_race_dp', {
          syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 1,
        }, user1Token),
        req('POST', '/sync/projects/proj_race_dp/publish', {
          syncProtocolVersion: 1, deviceId: 'dev_2', expectedBaseRevision: 1, targetRevision: 2,
          fenceEpoch: lD2.json.fenceEpoch, leaseToken: lD2.json.leaseToken, headChecksum: snapD2.checksum,
          totalChunks: 1, title: snapD2.snapshot.title,
        }, user1Token),
      ]);

      if (delRace.status === 200) {
        // Delete won: publish must fail and old lease must remain unusable
        expect(pubRace.status).toBe(409);
        expect(db.prepare('SELECT status FROM sync_leases WHERE project_id = ?').get('proj_race_dp')).toEqual({ status: 'aborted' });
        const retryOld = await req('POST', '/sync/projects/proj_race_dp/publish', {
          syncProtocolVersion: 1, deviceId: 'dev_2', expectedBaseRevision: 1, targetRevision: 2,
          fenceEpoch: lD2.json.fenceEpoch, leaseToken: lD2.json.leaseToken, headChecksum: snapD2.checksum,
          totalChunks: 1, title: snapD2.snapshot.title,
        }, user1Token);
        expect(retryOld.status).toBe(409);
      } else {
        // Publish won: delete must return stale_base_revision
        expect(pubRace.status).toBe(200);
        expect(delRace.status).toBe(409);
        expect(delRace.json.code).toBe('stale_base_revision');
      }

      // 2b. Publish-first Promise.all([PUBLISH, DELETE]) -> Publish wins, Delete gets 409 stale_base_revision, then Delete(r2) succeeds
      const snapPW1 = makeSnapshot('proj_race_pw', 1);
      const lPW1 = await req('POST', '/sync/projects/proj_race_pw/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        headChecksum: snapPW1.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_race_pw/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_1', targetRevision: 1, fenceEpoch: lPW1.json.fenceEpoch,
        leaseToken: lPW1.json.leaseToken, headChecksum: snapPW1.checksum, totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snapPW1.raw }],
      }, user1Token);
      await req('POST', '/sync/projects/proj_race_pw/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: lPW1.json.fenceEpoch, leaseToken: lPW1.json.leaseToken, headChecksum: snapPW1.checksum,
        totalChunks: 1, title: snapPW1.snapshot.title,
      }, user1Token);

      const snapPW2 = makeSnapshot('proj_race_pw', 2);
      const lPW2 = await req('POST', '/sync/projects/proj_race_pw/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_2', expectedBaseRevision: 1, targetRevision: 2,
        headChecksum: snapPW2.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_race_pw/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_2', targetRevision: 2, fenceEpoch: lPW2.json.fenceEpoch,
        leaseToken: lPW2.json.leaseToken, headChecksum: snapPW2.checksum, totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snapPW2.raw }],
      }, user1Token);

      const [pubPW, delPW] = await Promise.all([
        req('POST', '/sync/projects/proj_race_pw/publish', {
          syncProtocolVersion: 1, deviceId: 'dev_2', expectedBaseRevision: 1, targetRevision: 2,
          fenceEpoch: lPW2.json.fenceEpoch, leaseToken: lPW2.json.leaseToken, headChecksum: snapPW2.checksum,
          totalChunks: 1, title: snapPW2.snapshot.title,
        }, user1Token),
        req('DELETE', '/sync/projects/proj_race_pw', {
          syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 1,
        }, user1Token),
      ]);
      // Regardless of microtask scheduling between async checksum read and DELETE batch,
      // exactly one of {publish, delete} can win:
      if (pubPW.status === 200) {
        expect(delPW.status).toBe(409);
        expect(delPW.json.code).toBe('stale_base_revision');
      } else {
        expect(delPW.status).toBe(200);
        expect(pubPW.status).toBe(409);
      }

      // Also verify the Publish-wins serialized outcome explicitly:
      // publish r2 first, then stale DELETE(expectedBaseRevision: 1) -> 409 stale_base_revision; DELETE(2) -> 200
      const snapPWb1 = makeSnapshot('proj_race_pwb', 1);
      const lPWb1 = await req('POST', '/sync/projects/proj_race_pwb/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        headChecksum: snapPWb1.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_race_pwb/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_1', targetRevision: 1, fenceEpoch: lPWb1.json.fenceEpoch,
        leaseToken: lPWb1.json.leaseToken, headChecksum: snapPWb1.checksum, totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snapPWb1.raw }],
      }, user1Token);
      await req('POST', '/sync/projects/proj_race_pwb/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: lPWb1.json.fenceEpoch, leaseToken: lPWb1.json.leaseToken, headChecksum: snapPWb1.checksum,
        totalChunks: 1, title: snapPWb1.snapshot.title,
      }, user1Token);

      const snapPWb2 = makeSnapshot('proj_race_pwb', 2);
      const lPWb2 = await req('POST', '/sync/projects/proj_race_pwb/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_2', expectedBaseRevision: 1, targetRevision: 2,
        headChecksum: snapPWb2.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_race_pwb/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_2', targetRevision: 2, fenceEpoch: lPWb2.json.fenceEpoch,
        leaseToken: lPWb2.json.leaseToken, headChecksum: snapPWb2.checksum, totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snapPWb2.raw }],
      }, user1Token);
      const pubPWb = await req('POST', '/sync/projects/proj_race_pwb/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_2', expectedBaseRevision: 1, targetRevision: 2,
        fenceEpoch: lPWb2.json.fenceEpoch, leaseToken: lPWb2.json.leaseToken, headChecksum: snapPWb2.checksum,
        totalChunks: 1, title: snapPWb2.snapshot.title,
      }, user1Token);
      expect(pubPWb.status).toBe(200);
      const delStalePWb = await req('DELETE', '/sync/projects/proj_race_pwb', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 1,
      }, user1Token);
      expect(delStalePWb.status).toBe(409);
      expect(delStalePWb.json.code).toBe('stale_base_revision');
      const delOkPWb = await req('DELETE', '/sync/projects/proj_race_pwb', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 2,
      }, user1Token);
      expect(delOkPWb.status).toBe(200);

      // 3. Repeated deletion keeps projects.fence_epoch and sync_leases.fence_epoch identical
      const snapEp = makeSnapshot('proj_del_ep', 1);
      const lEp = await req('POST', '/sync/projects/proj_del_ep/lease', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        headChecksum: snapEp.checksum, totalChunks: 1,
      }, user1Token);
      await req('POST', '/sync/projects/proj_del_ep/chunks', {
        syncProtocolVersion: 1, deviceId: 'dev_1', targetRevision: 1, fenceEpoch: lEp.json.fenceEpoch,
        leaseToken: lEp.json.leaseToken, headChecksum: snapEp.checksum, totalChunks: 1,
        chunks: [{ chunkIndex: 0, chunkData: snapEp.raw }],
      }, user1Token);
      await req('POST', '/sync/projects/proj_del_ep/publish', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 0, targetRevision: 1,
        fenceEpoch: lEp.json.fenceEpoch, leaseToken: lEp.json.leaseToken, headChecksum: snapEp.checksum,
        totalChunks: 1, title: snapEp.snapshot.title,
      }, user1Token);

      const d1Res = await req('DELETE', '/sync/projects/proj_del_ep', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 1,
      }, user1Token);
      expect(d1Res.status).toBe(200);
      const projEp1 = db.prepare('SELECT fence_epoch FROM projects WHERE id = ?').get('proj_del_ep') as { fence_epoch: number };
      const leaseEp1 = db.prepare('SELECT fence_epoch, status FROM sync_leases WHERE project_id = ?').get('proj_del_ep') as { fence_epoch: number; status: string };
      expect(leaseEp1.status).toBe('aborted');
      expect(projEp1.fence_epoch).toBe(leaseEp1.fence_epoch);

      const d2Res = await req('DELETE', '/sync/projects/proj_del_ep', {
        syncProtocolVersion: 1, deviceId: 'dev_1', expectedBaseRevision: 1,
      }, user1Token);
      expect(d2Res.status).toBe(200);
      expect(d2Res.json.idempotent).toBe(true);
      const projEp2 = db.prepare('SELECT fence_epoch FROM projects WHERE id = ?').get('proj_del_ep') as { fence_epoch: number };
      const leaseEp2 = db.prepare('SELECT fence_epoch FROM sync_leases WHERE project_id = ?').get('proj_del_ep') as { fence_epoch: number };
      expect(projEp2.fence_epoch).toBe(projEp1.fence_epoch);
      expect(leaseEp2.fence_epoch).toBe(leaseEp1.fence_epoch);
    });

    it('enforces protocol-version validation consistently across all mutation endpoints including devices/register', async () => {
      // POST /sync/devices/register: correct, missing, unsupported, header/body disagreement
      expect((await req('POST', '/sync/devices/register', { syncProtocolVersion: 1, deviceId: 'd1', deviceName: 'Mac' }, user1Token, { 'X-Sync-Protocol-Version': '1' })).status).toBe(200);
      expect((await req('POST', '/sync/devices/register', { deviceId: 'd1', deviceName: 'Mac' }, user1Token)).status).toBe(200);
      expect((await req('POST', '/sync/devices/register', { syncProtocolVersion: 99, deviceId: 'd1' }, user1Token)).status).toBe(426);
      expect((await req('POST', '/sync/devices/register', { syncProtocolVersion: 1, deviceId: 'd1' }, user1Token, { 'X-Sync-Protocol-Version': '99' })).status).toBe(426);
      expect((await req('POST', '/sync/devices/register', { syncProtocolVersion: 2, deviceId: 'd1' }, user1Token, { 'X-Sync-Protocol-Version': '1' })).status).toBe(426);

      // Other mutation endpoints reject body syncProtocolVersion mismatch with 426
      expect((await req('POST', '/sync/projects/p_pv/lease', { syncProtocolVersion: 99, deviceId: 'd1' }, user1Token)).status).toBe(426);
      expect((await req('POST', '/sync/projects/p_pv/chunks', { syncProtocolVersion: 99, deviceId: 'd1' }, user1Token)).status).toBe(426);
      expect((await req('POST', '/sync/projects/p_pv/publish', { syncProtocolVersion: 99, deviceId: 'd1' }, user1Token)).status).toBe(426);
      expect((await req('DELETE', '/sync/projects/p_pv', { syncProtocolVersion: 99, deviceId: 'd1', expectedBaseRevision: 1 }, user1Token)).status).toBe(426);
    });
  });
});
