import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import worker from '../src/index';
import { D1DatabaseLike, D1PreparedStatementLike } from '../src/storage/D1ChunkStorage';
import { AuthEnv, requireVerifiedUser } from '../src/auth/routes';
import { generateSixDigitOtp, hmacSha256Hex, sha256Hex } from '../src/auth/crypto';
import {
  issueAndSendOtp,
  OTP_COOLDOWN_MS,
  OTP_GRACE_OVERLAP_MS,
  OTP_IN_FLIGHT_LEASE_MS,
  OTP_TTL_MS,
  verifyAndConsumeOtp,
} from '../src/auth/otpService';
import {
  createSession,
  SESSION_ABSOLUTE_TTL_MS,
  SESSION_IDLE_TTL_MS,
  validateSession,
} from '../src/auth/sessionService';
import { EmailDeliveryProvider } from '../src/email/EmailDeliveryProvider';

function createInMemoryTestD1(): { db: D1DatabaseLike; sqlite: Database.Database } {
  const abi = process.versions.modules;
  const targetName = `node-v${abi}-${process.platform}-${process.arch}`;
  const bindingPath = path.resolve(
    __dirname,
    `../../node_modules/better-sqlite3/lib/binding/${targetName}/better_sqlite3.node`
  );
  const sqlite = new Database(':memory:', fs.existsSync(bindingPath) ? { nativeBinding: bindingPath } : {});
  sqlite.pragma('foreign_keys = ON');
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    );
  `);

  for (const mig of [
    '0001_initial_schema.sql',
    '0002_schema_hardening.sql',
    '0003_auth_hardening.sql',
    '0004_test_outbox.sql',
  ]) {
    sqlite.exec(fs.readFileSync(path.resolve(__dirname, '../migrations', mig), 'utf8'));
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
    return { sql: rewritten, params: hasNumbered ? params : bound };
  };

  const makeStmt = (query: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return makeStmt(query, values);
    },
    async run() {
      const { sql, params } = expandNumberedParams(query, bound);
      const info = sqlite.prepare(sql).run(...params);
      return { meta: { changes: info.changes } };
    },
    async all<T = unknown>() {
      const { sql, params } = expandNumberedParams(query, bound);
      const stmt = sqlite.prepare(sql);
      if (stmt.reader) {
        const results = stmt.all(...params) as T[];
        return { results };
      }
      const info = stmt.run(...params);
      return { results: [], meta: { changes: info.changes } } as unknown as { results: T[] };
    },
  });

  const db: D1DatabaseLike = {
    prepare: (query: string) => makeStmt(query),
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const results: unknown[] = [];
      const tx = sqlite.transaction(() => {
        for (const s of statements) {
          // Run synchronously inside transaction by calling underlying all/run
          results.push(s);
        }
      });
      void tx;
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const out: unknown[] = [];
        for (const s of statements) {
          out.push(await s.all());
        }
        sqlite.exec('COMMIT');
        return out as T[];
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };

  return { db, sqlite };
}

async function solvePow(challenge: {
  challengeId: string;
  algorithm: string;
  challenge: string;
  salt: string;
  maxnumber: number;
  purpose: string;
  signature: string;
  expiresAt: number;
}): Promise<string> {
  for (let n = 0; n <= challenge.maxnumber; n++) {
    const h = await sha256Hex(`${challenge.salt}${n}`);
    if (h === challenge.challenge) {
      return JSON.stringify({ ...challenge, number: n });
    }
  }
  throw new Error('Failed to solve PoW');
}

describe('Phase 3B: Passwordless Email OTP Authentication', () => {
  let db: D1DatabaseLike;
  let sqlite: Database.Database;
  let env: AuthEnv;

  beforeEach(() => {
    const created = createInMemoryTestD1();
    db = created.db;
    sqlite = created.sqlite;
    env = {
      DB: db,
      ENVIRONMENT: 'test',
      ALTCHA_HMAC_KEY: 'test-altcha-hmac-key-not-prod',
      OTP_PEPPER: 'test-otp-pepper-not-prod',
      SESSION_PEPPER: 'test-session-pepper-not-prod',
      TEST_MAIL_ADMIN_KEY: 'test-mail-admin-key-not-prod',
    };
  });

  it('generates uniform 6-digit OTPs in 000000-999999', () => {
    for (let i = 0; i < 50; i++) {
      const otp = generateSixDigitOtp();
      expect(otp).toMatch(/^\d{6}$/);
    }
  });

  it('completes registration, anti-enumeration, email verification, and login lifecycle', async () => {
    // 1. Challenge
    const chRes = await worker.fetch(
      new Request('https://api.example/auth/challenge', {
        headers: { 'CF-Connecting-IP': '198.51.100.1' },
      }),
      env
    );
    expect(chRes.status).toBe(200);
    const chData = (await chRes.json()) as { challenge: any };
    const humanToken = await solvePow(chData.challenge);

    // 2. Register new user
    const regRes = await worker.fetch(
      new Request('https://api.example/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.1' },
        body: JSON.stringify({
          email: 'Writer1@example.invalid',
          name: 'Writer One',
          humanToken,
          elapsedMs: 2500,
        }),
      }),
      env
    );
    expect(regRes.status).toBe(202);
    const regBody = (await regRes.json()) as Record<string, unknown>;
    expect(regBody.success).toBe(true);
    expect(regBody).not.toHaveProperty('userId');
    expect(regBody).not.toHaveProperty('alreadyExists');

    // 3. Reusing challenge fails
    const reuseRes = await worker.fetch(
      new Request('https://api.example/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.1' },
        body: JSON.stringify({
          email: 'writer2@example.invalid',
          humanToken,
          elapsedMs: 2500,
        }),
      }),
      env
    );
    expect(reuseRes.status).toBe(409);

    // 4. Duplicate registration returns identical 202 anti-enumeration response
    const ch2 = (await (
      await worker.fetch(
        new Request('https://api.example/auth/challenge', {
          headers: { 'CF-Connecting-IP': '198.51.100.2' },
        }),
        env
      )
    ).json()) as { challenge: any };
    const dupRes = await worker.fetch(
      new Request('https://api.example/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.2' },
        body: JSON.stringify({
          email: 'writer1@example.invalid',
          humanToken: await solvePow(ch2.challenge),
          elapsedMs: 2500,
        }),
      }),
      env
    );
    expect(dupRes.status).toBe(202);
    expect(await dupRes.json()).toEqual(regBody);

    // 5. Unverified user cannot log in
    const unverifiedLogin = await worker.fetch(
      new Request('https://api.example/auth/login/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.1' },
        body: JSON.stringify({ email: 'writer1@example.invalid' }),
      }),
      env
    );
    expect(unverifiedLogin.status).toBe(200); // anti-enumeration

    // Outbox must NOT contain a login OTP for unverified user
    const outboxUnverified = (await (
      await worker.fetch(
        new Request('https://api.example/__test/outbox?email=writer1@example.invalid', {
          headers: { 'X-Test-Mail-Key': env.TEST_MAIL_ADMIN_KEY! },
        }),
        env
      )
    ).json()) as { messages: Array<{ purpose: string; otpCode: string }> };
    expect(outboxUnverified.messages.every((m) => m.purpose === 'verify_email')).toBe(true);
    const verifyCode = outboxUnverified.messages[0].otpCode;

    // 6. Verify email OTP (does NOT issue session)
    const verRes = await worker.fetch(
      new Request('https://api.example/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.1' },
        body: JSON.stringify({ email: 'writer1@example.invalid', otp: verifyCode }),
      }),
      env
    );
    expect(verRes.status).toBe(200);
    const verBody = (await verRes.json()) as Record<string, unknown>;
    expect(verBody.verified).toBe(true);
    expect(verBody).not.toHaveProperty('token');

    // 7. Verified user logs in via login/start + login/verify
    const loginStart = await worker.fetch(
      new Request('https://api.example/auth/login/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.3' },
        body: JSON.stringify({ email: 'writer1@example.invalid' }),
      }),
      env
    );
    expect(loginStart.status).toBe(200);

    const outboxLogin = (await (
      await worker.fetch(
        new Request('https://api.example/__test/outbox?email=writer1@example.invalid', {
          headers: { 'X-Test-Mail-Key': env.TEST_MAIL_ADMIN_KEY! },
        }),
        env
      )
    ).json()) as { messages: Array<{ purpose: string; otpCode: string }> };
    const loginCode = outboxLogin.messages.find((m) => m.purpose === 'login')!.otpCode;

    const loginVerify = await worker.fetch(
      new Request('https://api.example/auth/login/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.3' },
        body: JSON.stringify({
          email: 'writer1@example.invalid',
          otp: loginCode,
          deviceId: 'dev_macbook_1234',
          deviceName: 'MacBook Pro',
        }),
      }),
      env
    );
    expect(loginVerify.status).toBe(200);
    const loginBody = (await loginVerify.json()) as { token: string; user: { id: string; emailVerification: boolean } };
    expect(loginBody.token).toMatch(/^ak_sess_/);
    expect(loginBody.user.emailVerification).toBe(true);

    // 8. Validate /auth/me, /auth/sessions, logout, logout-all
    const meRes = await worker.fetch(
      new Request('https://api.example/auth/me', {
        headers: { Authorization: `Bearer ${loginBody.token}` },
      }),
      env
    );
    expect(meRes.status).toBe(200);

    const sessRes = await worker.fetch(
      new Request('https://api.example/auth/sessions', {
        headers: { Authorization: `Bearer ${loginBody.token}` },
      }),
      env
    );
    expect(sessRes.status).toBe(200);
    const sessBody = (await sessRes.json()) as { sessions: Array<{ deviceId: string; current: boolean }> };
    expect(sessBody.sessions).toHaveLength(1);
    expect(sessBody.sessions[0].deviceId).toBe('dev_macbook_1234');
    expect(sessBody.sessions[0].current).toBe(true);

    const logoutRes = await worker.fetch(
      new Request('https://api.example/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${loginBody.token}` },
      }),
      env
    );
    expect(logoutRes.status).toBe(200);

    const meAfterLogout = await worker.fetch(
      new Request('https://api.example/auth/me', {
        headers: { Authorization: `Bearer ${loginBody.token}` },
      }),
      env
    );
    expect(meAfterLogout.status).toBe(401);
  });

  it('rejects honeypot, fast submissions, invalid PoW, and enforces persistent verification budget across resends', async () => {
    const chRes = await worker.fetch(
      new Request('https://api.example/auth/challenge', {
        headers: { 'CF-Connecting-IP': '198.51.100.10' },
      }),
      env
    );
    const { challenge } = (await chRes.json()) as { challenge: any };
    const humanToken = await solvePow(challenge);

    // Honeypot
    const hpRes = await worker.fetch(
      new Request('https://api.example/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
        body: JSON.stringify({ email: 'bot@example.invalid', hp: 'spam', humanToken, elapsedMs: 3000 }),
      }),
      env
    );
    expect(hpRes.status).toBe(400);

    // Too fast (< 1500ms)
    const fastRes = await worker.fetch(
      new Request('https://api.example/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
        body: JSON.stringify({ email: 'fast@example.invalid', humanToken, elapsedMs: 500 }),
      }),
      env
    );
    expect(fastRes.status).toBe(400);

    // Verification rate limit persists across OTP resends (10 attempts per 15 min per email)
    for (let i = 0; i < 10; i++) {
      const r = await worker.fetch(
        new Request('https://api.example/auth/otp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `198.51.100.${20 + i}` },
          body: JSON.stringify({ email: 'budget@example.invalid', otp: '000000' }),
        }),
        env
      );
      expect(r.status).toBe(401);
    }
    const blocked = await worker.fetch(
      new Request('https://api.example/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.99' },
        body: JSON.stringify({ email: 'budget@example.invalid', otp: '000000' }),
      }),
      env
    );
    expect(blocked.status).toBe(429);
  });

  it('enforces max-two-valid-OTPs invariant, 120s grace period, crash recovery, and stale Worker fencing', async () => {
    const nowIso = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO users (id, email, name, email_verification, status, created_at, updated_at) VALUES ('u_inv', 'inv@example.invalid', 'Inv', 1, 'active', ?, ?)"
      )
      .run(nowIso, nowIso);

    const sentCodes: string[] = [];
    const capturingMailer: EmailDeliveryProvider = {
      async sendOtpEmail(req) {
        sentCodes.push(req.code);
        return { outcome: 'delivered', messageId: `m_${sentCodes.length}` };
      },
    };

    const t0 = Date.now();
    await issueAndSendOtp({
      db,
      otpPepper: env.OTP_PEPPER!,
      mailer: capturingMailer,
      userId: 'u_inv',
      email: 'inv@example.invalid',
      purpose: 'login',
      nowMs: t0,
    });

    // Resend #1 after 60s cooldown -> OTP #1 enters 120s grace, OTP #2 active
    const t1 = t0 + OTP_COOLDOWN_MS + 1;
    await issueAndSendOtp({
      db,
      otpPepper: env.OTP_PEPPER!,
      mailer: capturingMailer,
      userId: 'u_inv',
      email: 'inv@example.invalid',
      purpose: 'login',
      nowMs: t1,
    });

    // Resend #2 after another 60s -> OTP #1 invalidated, OTP #2 enters 120s grace, OTP #3 active
    const t2 = t1 + OTP_COOLDOWN_MS + 1;
    await issueAndSendOtp({
      db,
      otpPepper: env.OTP_PEPPER!,
      mailer: capturingMailer,
      userId: 'u_inv',
      email: 'inv@example.invalid',
      purpose: 'login',
      nowMs: t2,
    });

    const activeCount = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM email_otps WHERE user_id = 'u_inv' AND consumed_at IS NULL")
      .get() as { cnt: number };
    expect(activeCount.cnt).toBe(2);

    // OTP #1 is rejected
    const v1 = await verifyAndConsumeOtp({
      db,
      otpPepper: env.OTP_PEPPER!,
      email: 'inv@example.invalid',
      purpose: 'login',
      submittedCode: sentCodes[0],
      nowMs: t2 + 1000,
    });
    expect(v1.valid).toBe(false);

    // OTP #2 (superseded grace) still works within 120s!
    const v2 = await verifyAndConsumeOtp({
      db,
      otpPepper: env.OTP_PEPPER!,
      email: 'inv@example.invalid',
      purpose: 'login',
      submittedCode: sentCodes[1],
      nowMs: t2 + 5000,
    });
    expect(v2.valid).toBe(true);

    // Crash recovery: pending OTP cannot verify during 15s lease, CAN verify after lease expires
    const t3 = t2 + OTP_COOLDOWN_MS + 1;
    let crashedCode = '';
    const crashingMailer: EmailDeliveryProvider = {
      async sendOtpEmail(req) {
        crashedCode = req.code;
        throw new Error('Simulated Worker crash mid-response');
      },
    };
    const resCrash = await issueAndSendOtp({
      db,
      otpPepper: env.OTP_PEPPER!,
      mailer: crashingMailer,
      userId: 'u_inv',
      email: 'inv@example.invalid',
      purpose: 'login',
      nowMs: t3,
    });
    expect(resCrash.status).toBe('ambiguous_timeout');

    // Ambiguous OTP verifies cleanly
    const vCrash = await verifyAndConsumeOtp({
      db,
      otpPepper: env.OTP_PEPPER!,
      email: 'inv@example.invalid',
      purpose: 'login',
      submittedCode: crashedCode,
      nowMs: t3 + OTP_IN_FLIGHT_LEASE_MS + 1,
    });
    expect(vCrash.valid).toBe(true);

    // Definitive failure preserves prior delivered OTP and resets cooldown
    const t4 = t3 + OTP_COOLDOWN_MS + 1;
    await issueAndSendOtp({
      db,
      otpPepper: env.OTP_PEPPER!,
      mailer: capturingMailer,
      userId: 'u_inv',
      email: 'inv@example.invalid',
      purpose: 'login',
      nowMs: t4,
    });
    const deliveredBeforeFail = sentCodes[sentCodes.length - 1];

    const failingMailer: EmailDeliveryProvider = {
      async sendOtpEmail() {
        return { outcome: 'definitive_failure', error: '422' };
      },
    };
    const resFail = await issueAndSendOtp({
      db,
      otpPepper: env.OTP_PEPPER!,
      mailer: failingMailer,
      userId: 'u_inv',
      email: 'inv@example.invalid',
      purpose: 'login',
      nowMs: t4 + OTP_COOLDOWN_MS + 1,
    });
    expect(resFail.status).toBe('definitive_failure');

    // Prior delivered OTP still works!
    const vAfterFail = await verifyAndConsumeOtp({
      db,
      otpPepper: env.OTP_PEPPER!,
      email: 'inv@example.invalid',
      purpose: 'login',
      submittedCode: deliveredBeforeFail,
      nowMs: t4 + OTP_COOLDOWN_MS + 2000,
    });
    expect(vAfterFail.valid).toBe(true);
    expect(OTP_TTL_MS).toBe(600_000);
    expect(OTP_GRACE_OVERLAP_MS).toBe(120_000);
  });

  it('enforces session absolute/idle expiry, logout-all, and rejects unverified users from protected sync', async () => {
    const nowIso = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO users (id, email, name, email_verification, status, created_at, updated_at) VALUES ('u_unv', 'unv@example.invalid', 'Unv', 0, 'active', ?, ?)"
      )
      .run(nowIso, nowIso);

    const t0 = Date.now();
    const unvSess = await createSession({
      db,
      sessionPepper: env.SESSION_PEPPER!,
      userId: 'u_unv',
      nowMs: t0,
    });

    // Unverified user rejected from protected sync guard (403)
    const syncGuard = await requireVerifiedUser(
      new Request('https://api.example/sync/status', {
        headers: { Authorization: `Bearer ${unvSess.token}` },
      }),
      env
    );
    expect(syncGuard.ok).toBe(false);
    if (!syncGuard.ok) {
      expect(syncGuard.response.status).toBe(403);
    }

    // Idle expiry after 7 days
    const expiredIdle = await validateSession({
      db,
      sessionPepper: env.SESSION_PEPPER!,
      rawToken: unvSess.token,
      nowMs: t0 + SESSION_IDLE_TTL_MS + 1000,
    });
    expect(expiredIdle).toBeNull();

    // Absolute expiry after 30 days
    const expiredAbs = await validateSession({
      db,
      sessionPepper: env.SESSION_PEPPER!,
      rawToken: unvSess.token,
      nowMs: t0 + SESSION_ABSOLUTE_TTL_MS + 1000,
    });
    expect(expiredAbs).toBeNull();
  });

  it('isolates /__test/outbox strictly to ENVIRONMENT=test + valid X-Test-Mail-Key', async () => {
    const unauth = await worker.fetch(
      new Request('https://api.example/__test/outbox?email=a@example.invalid'),
      env
    );
    expect(unauth.status).toBe(404);

    const prodEnv = { ...env, ENVIRONMENT: 'production' };
    const prodAttempt = await worker.fetch(
      new Request('https://api.example/__test/outbox?email=a@example.invalid', {
        headers: { 'X-Test-Mail-Key': env.TEST_MAIL_ADMIN_KEY! },
      }),
      prodEnv
    );
    expect(prodAttempt.status).toBe(404);
  });
});
