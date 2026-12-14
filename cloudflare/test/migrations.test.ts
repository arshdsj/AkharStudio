import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

function openMemorySqlite() {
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
  return db;
}

function loadMigration(name: string): string {
  return fs.readFileSync(path.resolve(__dirname, '../migrations', name), 'utf8');
}

describe('Phase 3B.2: D1 Migrations (0001 -> 0004)', () => {
  it('applies cleanly to an empty database and enforces constraints', () => {
    const db = openMemorySqlite();
    db.exec(loadMigration('0001_initial_schema.sql'));
    db.exec(loadMigration('0002_schema_hardening.sql'));
    db.exec(loadMigration('0003_auth_hardening.sql'));
    db.exec(loadMigration('0004_test_outbox.sql'));

    const fkErrors = db.pragma('foreign_key_check') as unknown[];
    expect(fkErrors).toHaveLength(0);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as Array<{ name: string }>;
    const names = tables.map((t) => t.name);
    expect(names).toContain('otp_send_locks');
    expect(names).toContain('test_email_outbox');
    expect(names).toContain('email_otps');
    expect(names).toContain('sessions');
    expect(names).toContain('auth_challenges');

    // Enforce partial unique index on email_otps (at most 1 active delivered OTP)
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO users (id, email, name, email_verification, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'
    ).run('u1', 'u1@example.invalid', 'U1', now, now);

    db.prepare(
      `INSERT INTO email_otps (id, user_id, email, purpose, code_hash, expires_at, delivery_state, delivered_at, created_at)
       VALUES ('otp1', 'u1', 'u1@example.invalid', 'login', 'h1', 9999999999999, 'delivered', 1000, ?)`
    ).run(now);

    expect(() =>
      db
        .prepare(
          `INSERT INTO email_otps (id, user_id, email, purpose, code_hash, expires_at, delivery_state, delivered_at, created_at)
           VALUES ('otp2', 'u1', 'u1@example.invalid', 'login', 'h2', 9999999999999, 'delivered', 1001, ?)`
        )
        .run(now)
    ).toThrow();
  });

  it('migrates a populated database safely, preserving rows, backfills, and foreign keys', () => {
    const db = openMemorySqlite();
    db.exec(loadMigration('0001_initial_schema.sql'));
    db.exec(loadMigration('0002_schema_hardening.sql'));

    const now = '2026-12-01T10:00:00.000Z';
    const exp = '2026-12-31T10:00:00.000Z';
    db.prepare(
      'INSERT INTO users (id, email, name, email_verification, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('u_pop_1', 'pop1@example.invalid', 'Pop One', 1, now, now);

    db.prepare(
      'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run('s_pop_1', 'u_pop_1', 'tokhash_1', exp, now);

    db.prepare(
      'INSERT INTO email_otps (id, user_id, code_hash, expires_at, attempts, consumed_at, created_at) VALUES (?, ?, ?, ?, 0, NULL, ?)'
    ).run('otp_pop_1', 'u_pop_1', 'otphash_1', 9999999999999, now);

    db.prepare(
      'INSERT INTO auth_challenges (id, challenge, expires_at, consumed_at) VALUES (?, ?, ?, ?)'
    ).run('ch_pop_1', 'deadbeef', 9999999999999, 1700000000000);

    // Run 0003 and 0004 on populated DB
    db.exec(loadMigration('0003_auth_hardening.sql'));
    db.exec(loadMigration('0004_test_outbox.sql'));

    const fkErrors = db.pragma('foreign_key_check') as unknown[];
    expect(fkErrors).toHaveLength(0);

    const user = db.prepare('SELECT id, status FROM users WHERE id = ?').get('u_pop_1') as { id: string; status: string };
    expect(user.status).toBe('active');

    const sess = db
      .prepare('SELECT id, idle_expires_at, last_seen_at FROM sessions WHERE id = ?')
      .get('s_pop_1') as { id: string; idle_expires_at: string; last_seen_at: string };
    expect(sess.idle_expires_at).toBe(exp);
    expect(sess.last_seen_at).toBe(now);

    const otp = db
      .prepare('SELECT id, email, purpose, max_attempts, delivery_state FROM email_otps WHERE id = ?')
      .get('otp_pop_1') as { id: string; email: string; purpose: string; max_attempts: number; delivery_state: string };
    expect(otp.email).toBe('pop1@example.invalid');
    expect(otp.purpose).toBe('verify_email');
    expect(otp.max_attempts).toBe(5);
    expect(otp.delivery_state).toBe('pending');

    // Verify nullable consumed_at works on rebuilt auth_challenges
    db.prepare(
      "INSERT INTO auth_challenges (id, challenge, purpose, expires_at, consumed_at) VALUES ('ch_new', 'abc', 'register', 9999999999999, NULL)"
    ).run();
    const ch = db.prepare('SELECT consumed_at FROM auth_challenges WHERE id = ?').get('ch_new') as { consumed_at: number | null };
    expect(ch.consumed_at).toBeNull();
  });
});

describe('Stage 3C.5B.1: D1 Sync Migration (0005_sync_hardening.sql)', () => {
  it('applies cleanly to an empty database and enforces sync ownership & manifest constraints', () => {
    const db = openMemorySqlite();
    db.exec(loadMigration('0001_initial_schema.sql'));
    db.exec(loadMigration('0002_schema_hardening.sql'));
    db.exec(loadMigration('0003_auth_hardening.sql'));
    db.exec(loadMigration('0004_test_outbox.sql'));
    db.exec(loadMigration('0005_sync_hardening.sql'));

    expect(db.pragma('foreign_key_check')).toHaveLength(0);

    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{ name: string }>
    ).map((t) => t.name);
    expect(tables).toContain('project_revisions');
    expect(tables).toContain('sync_leases');
    expect(tables).toContain('sync_devices');
    expect(tables).toContain('sync_rate_limits');

    const now = '2026-12-13T10:00:00.000Z';
    db.prepare(
      'INSERT INTO users (id, email, name, email_verification, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'
    ).run('u1', 'u1@example.invalid', 'U1', now, now);
    db.prepare(
      'INSERT INTO users (id, email, name, email_verification, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'
    ).run('u2', 'u2@example.invalid', 'U2', now, now);

    db.prepare(
      `INSERT INTO projects (id, owner_id, title, cloud_revision, created_at, updated_at)
       VALUES ('p1', 'u1', 'Script 1', 1, ?, ?)`
    ).run(now, now);

    // Composite FK rejects sync_state referencing wrong owner (u2 instead of u1)
    expect(() =>
      db
        .prepare(
          `INSERT INTO sync_state (id, project_id, user_id, device_id, last_synced_revision)
           VALUES ('ss_bad', 'p1', 'u2', 'dev1', 1)`
        )
        .run()
    ).toThrow();

    // Composite FK rejects tombstone referencing wrong owner
    expect(() =>
      db
        .prepare(
          `INSERT INTO tombstones (project_id, owner_id, deleted_by_device, base_revision, deleted_at)
           VALUES ('p1', 'u2', 'dev1', 1, ?)`
        )
        .run(now)
    ).toThrow();

    // Revision manifest uniqueness on (project_id, cloud_revision)
    const sha = 'a'.repeat(64);
    db.prepare(
      `INSERT INTO project_revisions
       (project_id, owner_id, cloud_revision, head_checksum, total_chunks, device_id, fence_epoch, status, publish_id, published_at)
       VALUES ('p1', 'u1', 1, ?, 1, 'dev1', 1, 'committed', 'pub1', ?)`
    ).run(sha, now);

    expect(() =>
      db
        .prepare(
          `INSERT INTO project_revisions
           (project_id, owner_id, cloud_revision, head_checksum, total_chunks, device_id, fence_epoch, status, publish_id, published_at)
           VALUES ('p1', 'u1', 1, ?, 1, 'dev1', 2, 'staged', 'pub2', ?)`
        )
        .run(sha, now)
    ).toThrow();
  });

  it('migrates populated projects, sync_state, and tombstones preserving all rows and indexes', () => {
    const db = openMemorySqlite();
    db.exec(loadMigration('0001_initial_schema.sql'));
    db.exec(loadMigration('0002_schema_hardening.sql'));
    db.exec(loadMigration('0003_auth_hardening.sql'));
    db.exec(loadMigration('0004_test_outbox.sql'));

    const now = '2026-12-10T10:00:00.000Z';
    const sha = 'b'.repeat(64);
    db.prepare(
      'INSERT INTO users (id, email, name, email_verification, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'
    ).run('u_pop', 'pop@example.invalid', 'Pop', now, now);

    db.prepare(
      `INSERT INTO projects (id, owner_id, title, description, is_archived, cloud_revision, head_checksum, total_chunks, fence_epoch, created_at, updated_at)
       VALUES ('p_pop', 'u_pop', 'Pop Script', 'Desc', 0, 3, ?, 2, 4, ?, ?)`
    ).run(sha, now, now);

    db.prepare(
      `INSERT INTO sync_state (id, project_id, user_id, device_id, last_synced_revision, last_synced_at, fence_epoch, head_checksum, total_chunks)
       VALUES ('ss_1', 'p_pop', 'u_pop', 'dev_a', 3, ?, 4, ?, 2)`
    ).run(now, sha);

    db.prepare(
      `INSERT INTO tombstones (project_id, owner_id, deleted_by_device, base_revision, deleted_at)
       VALUES ('p_pop', 'u_pop', 'dev_a', 3, ?)`
    ).run(now);

    db.exec(loadMigration('0005_sync_hardening.sql'));

    expect(db.pragma('foreign_key_check')).toHaveLength(0);

    const proj = db.prepare('SELECT id, owner_id, cloud_revision, head_checksum, fence_epoch FROM projects WHERE id = ?').get('p_pop') as any;
    expect(proj).toEqual({
      id: 'p_pop',
      owner_id: 'u_pop',
      cloud_revision: 3,
      head_checksum: sha,
      fence_epoch: 4,
    });

    const ss = db.prepare('SELECT id, project_id, user_id, device_id, last_synced_revision FROM sync_state WHERE id = ?').get('ss_1') as any;
    expect(ss).toEqual({
      id: 'ss_1',
      project_id: 'p_pop',
      user_id: 'u_pop',
      device_id: 'dev_a',
      last_synced_revision: 3,
    });

    const tomb = db.prepare('SELECT project_id, owner_id, status, base_revision FROM tombstones WHERE project_id = ?').get('p_pop') as any;
    expect(tomb).toEqual({
      project_id: 'p_pop',
      owner_id: 'u_pop',
      status: 'deleted',
      base_revision: 3,
    });

    // Verify UNIQUE(project_id, user_id, device_id) on rebuilt sync_state
    expect(() =>
      db
        .prepare(
          `INSERT INTO sync_state (id, project_id, user_id, device_id, last_synced_revision)
           VALUES ('ss_dup', 'p_pop', 'u_pop', 'dev_a', 4)`
        )
        .run()
    ).toThrow();
  });

  it('keeps cloudflare/migrations-prod synchronized with canonical migrations (excluding 0004 and ledger inserts)', () => {
    const canonicalDir = path.resolve(__dirname, '../migrations');
    const prodDir = path.resolve(__dirname, '../migrations-prod');

    const canonicalFiles = fs
      .readdirSync(canonicalDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const prodFiles = fs
      .readdirSync(prodDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const expectedProdFiles = canonicalFiles.filter((f) => f !== '0004_test_outbox.sql');
    expect(prodFiles).toEqual(expectedProdFiles);
    expect(prodFiles).not.toContain('0004_test_outbox.sql');

    const stripManualLedgerInsert = (sql: string) =>
      sql
        .split('\n')
        .filter((line) => !line.includes('INSERT OR IGNORE INTO d1_migrations'))
        .join('\n')
        .trimEnd();

    for (const file of expectedProdFiles) {
      const canonicalSql = fs.readFileSync(path.join(canonicalDir, file), 'utf8');
      const prodSql = fs.readFileSync(path.join(prodDir, file), 'utf8');

      expect(prodSql).not.toContain('test_email_outbox');
      expect(prodSql).not.toContain('INSERT OR IGNORE INTO d1_migrations');
      expect(prodSql.trimEnd()).toEqual(stripManualLedgerInsert(canonicalSql));
    }
  });
});
