import { describe, it, expect, vi, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { D1DatabaseLike, D1PreparedStatementLike } from '../src/storage/D1ChunkStorage';
import { renderOtpEmail } from '../src/email/otpEmailTemplate';
import { ResendEmailProvider, RESEND_API_ENDPOINT } from '../src/email/ResendEmailProvider';
import { resolveEmailDeliveryProvider } from '../src/email/emailProviderFactory';
import { TestOutboxEmailProvider } from '../src/email/TestOutboxEmailProvider';
import { issueAndSendOtp } from '../src/auth/otpService';

function createAuthD1(): { db: Database.Database; d1: D1DatabaseLike } {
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
      params.push(bound[Number(numStr) - 1]);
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
      const out: T[] = [];
      for (const s of statements) out.push((await s.all()) as unknown as T);
      return out;
    },
  };

  return { db, d1 };
}

describe('Phase 3C.8B: Email Delivery Architecture, Resend Adapter & Templates', () => {
  it('enforces test outbox isolation and fail-closed production provider selection', () => {
    const { d1 } = createAuthD1();

    // Test environment defaults to TestOutboxEmailProvider
    const testProvider = resolveEmailDeliveryProvider({
      DB: d1,
      ENVIRONMENT: 'test',
      TEST_MAIL_ADMIN_KEY: 'test_only_admin_key',
    });
    expect(testProvider).toBeInstanceOf(TestOutboxEmailProvider);

    // Production never allows test_outbox, missing provider, unknown provider, or missing secrets
    expect(() =>
      resolveEmailDeliveryProvider({
        DB: d1,
        ENVIRONMENT: 'production',
        EMAIL_PROVIDER: 'test_outbox',
        TEST_MAIL_ADMIN_KEY: 'test_only_admin_key',
      })
    ).toThrow(/outside ENVIRONMENT=test/);

    expect(() =>
      resolveEmailDeliveryProvider({
        DB: d1,
        ENVIRONMENT: 'production',
      })
    ).toThrow(/not configured/);

    expect(() =>
      resolveEmailDeliveryProvider({
        DB: d1,
        ENVIRONMENT: 'production',
        EMAIL_PROVIDER: 'unknown_vendor',
      })
    ).toThrow(/Unsupported production EMAIL_PROVIDER/);

    expect(() =>
      resolveEmailDeliveryProvider({
        DB: d1,
        ENVIRONMENT: 'production',
        EMAIL_PROVIDER: 'resend',
        EMAIL_FROM: 'noreply@akharstudio.example',
      })
    ).toThrow(/RESEND_API_KEY/);

    expect(() =>
      resolveEmailDeliveryProvider({
        DB: d1,
        ENVIRONMENT: 'production',
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 're_fake_key_123',
      })
    ).toThrow(/EMAIL_FROM/);

    const prodProvider = resolveEmailDeliveryProvider({
      DB: d1,
      ENVIRONMENT: 'production',
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_fake_key_123',
      EMAIL_FROM: 'Akhar Studio <noreply@akharstudio.example>',
    });
    expect(prodProvider).toBeInstanceOf(ResendEmailProvider);
  });

  it('renders clean HTML and plain-text OTP emails without marketing or PII', () => {
    const verifyMail = renderOtpEmail({
      to: 'writer@example.invalid',
      name: 'Sensitive Name Not Needed',
      code: '482910',
      purpose: 'verify_email',
      expiresMinutes: 10,
      idempotencyKey: 'otp_1',
    });
    expect(verifyMail.subject).toContain('Akhar Studio');
    expect(verifyMail.text).toContain('482910');
    expect(verifyMail.text).toContain('10 minutes');
    expect(verifyMail.text).toContain('Do not share this code');
    expect(verifyMail.text).not.toContain('Sensitive Name Not Needed');
    expect(verifyMail.html).toContain('482910');
    expect(verifyMail.html).toContain('10 minutes');
    expect(verifyMail.html).not.toContain('Sensitive Name Not Needed');

    const loginMail = renderOtpEmail({
      to: 'writer@example.invalid',
      code: '193847',
      purpose: 'login',
      expiresMinutes: 10,
      idempotencyKey: 'otp_2',
    });
    expect(loginMail.subject).toContain('sign-in');
    expect(loginMail.text).toContain('sign in to Akhar Studio');
    expect(loginMail.html).toContain('193847');
  });

  it('sends correct HTTPS headers/idempotency key and maps 2xx, 4xx, 429, 5xx, timeout, and network errors without leaking secrets', async () => {
    const secretKey = 're_super_secret_do_not_leak_999';
    let lastUrl = '';
    let lastInit: RequestInit | undefined;

    // 1. 200 OK
    const okProvider = new ResendEmailProvider({
      apiKey: secretKey,
      from: 'Akhar Studio <noreply@akharstudio.example>',
      fetchFn: async (input, init) => {
        lastUrl = String(input);
        lastInit = init;
        return new Response(JSON.stringify({ id: 're_msg_abc123' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    const okRes = await okProvider.sendOtpEmail({
      to: 'u@example.invalid',
      code: '654321',
      purpose: 'login',
      expiresMinutes: 10,
      idempotencyKey: 'otp_idem_1',
    });
    expect(lastUrl).toBe(RESEND_API_ENDPOINT);
    expect((lastInit?.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${secretKey}`);
    expect((lastInit?.headers as Record<string, string>)['Idempotency-Key']).toBe('otp_idem_1');
    expect(okRes).toEqual({ outcome: 'delivered', messageId: 're_msg_abc123' });

    // 2. Definitive 4xx (400 / 401 / 422) -> definitive_failure without leaking secretKey
    for (const status of [400, 401, 422]) {
      const rejProvider = new ResendEmailProvider({
        apiKey: secretKey,
        from: 'noreply@akharstudio.example',
        fetchFn: async () => new Response(JSON.stringify({ message: `bad ${secretKey}` }), { status }),
      });
      const res = await rejProvider.sendOtpEmail({
        to: 'u@example.invalid',
        code: '654321',
        purpose: 'login',
        expiresMinutes: 10,
        idempotencyKey: 'otp_idem_2',
      });
      expect(res.outcome).toBe('definitive_failure');
      expect(res.error).not.toContain(secretKey);
      expect(res.error).not.toContain('654321');
    }

    // 3. 429 / 500 / 503 / AbortError / network reset -> ambiguous_timeout without leaking secretKey
    for (const status of [429, 500, 503]) {
      const ambProvider = new ResendEmailProvider({
        apiKey: secretKey,
        from: 'noreply@akharstudio.example',
        fetchFn: async () => new Response('rate or server err', { status }),
      });
      const res = await ambProvider.sendOtpEmail({
        to: 'u@example.invalid',
        code: '654321',
        purpose: 'login',
        expiresMinutes: 10,
        idempotencyKey: 'otp_idem_3',
      });
      expect(res.outcome).toBe('ambiguous_timeout');
      expect(res.error).not.toContain(secretKey);
    }

    const abortProvider = new ResendEmailProvider({
      apiKey: secretKey,
      from: 'noreply@akharstudio.example',
      timeoutMs: 10,
      fetchFn: async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const e: any = new Error('Aborted');
            e.name = 'AbortError';
            reject(e);
          });
        }),
    });
    const abortRes = await abortProvider.sendOtpEmail({
      to: 'u@example.invalid',
      code: '654321',
      purpose: 'login',
      expiresMinutes: 10,
      idempotencyKey: 'otp_idem_4',
    });
    expect(abortRes.outcome).toBe('ambiguous_timeout');
    expect(abortRes.error).toContain('timed out');

    const netProvider = new ResendEmailProvider({
      apiKey: secretKey,
      from: 'noreply@akharstudio.example',
      fetchFn: async () => {
        throw new Error(`ECONNRESET ${secretKey}`);
      },
    });
    const netRes = await netProvider.sendOtpEmail({
      to: 'u@example.invalid',
      code: '654321',
      purpose: 'login',
      expiresMinutes: 10,
      idempotencyKey: 'otp_idem_5',
    });
    expect(netRes.outcome).toBe('ambiguous_timeout');
    expect(netRes.error).not.toContain(secretKey);
  });

  it('preserves OTP cooldown and ambiguous state when Resend times out inside issueAndSendOtp', async () => {
    const { db, d1 } = createAuthD1();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, email, name, email_verification, created_at, updated_at)
       VALUES ('u1', 'u1@example.invalid', 'U1', 1, ?, ?)`
    ).run(nowIso, nowIso);

    const timeoutMailer = new ResendEmailProvider({
      apiKey: 're_test_key',
      from: 'noreply@akharstudio.example',
      fetchFn: async () => new Response('gateway timeout', { status: 504 }),
    });

    const first = await issueAndSendOtp({
      db: d1,
      otpPepper: 'pepper_1',
      mailer: timeoutMailer,
      userId: 'u1',
      email: 'u1@example.invalid',
      purpose: 'login',
      nowMs: 1_000_000,
    });
    expect(first.status).toBe('ambiguous_timeout');

    // Immediate resend while cooldown is active is blocked (no unsafe replacement)
    const second = await issueAndSendOtp({
      db: d1,
      otpPepper: 'pepper_1',
      mailer: timeoutMailer,
      userId: 'u1',
      email: 'u1@example.invalid',
      purpose: 'login',
      nowMs: 1_005_000,
    });
    expect(second.status).toBe('cooldown_or_in_flight');
  });
});

describe('Phase 4C.1.3: Resend Diagnostic Hardening & Configuration Validation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates RESEND_API_KEY format and rejects invalid HTTP header characters without leaking values', () => {
    const malformedKeys = [
      '',
      '   ',
      're_with_trailing_newline\n',
      '\nre_leading_newline',
      're_with_cr\rvalue',
      're_with_space value',
      're_non_ascii_é',
      'not_a_resend_prefix',
      're_',
    ];

    for (const badKey of malformedKeys) {
      let thrownMsg = '';
      try {
        new ResendEmailProvider({
          apiKey: badKey,
          from: 'Akhar Studio <no-reply@send.arshdsj.in>',
        });
      } catch (err: any) {
        thrownMsg = String(err?.message ?? '');
      }
      expect(thrownMsg.length).toBeGreaterThan(0);
      if (badKey.trim().length > 0 && badKey.trim() !== 're_') {
        expect(thrownMsg).not.toContain(badKey.trim());
      }
    }

    const valid = new ResendEmailProvider({
      apiKey: 're_valid_test_key_12345',
      from: 'Akhar Studio <no-reply@send.arshdsj.in>',
    });
    expect(valid).toBeInstanceOf(ResendEmailProvider);
  });

  it('rejects invalid request header values (Idempotency-Key) before calling fetch and logs sanitized diagnostic', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ id: 're_1' }), { status: 200 }));
    const secretKey = 're_secret_header_check_999';
    const provider = new ResendEmailProvider({
      apiKey: secretKey,
      from: 'Akhar Studio <no-reply@send.arshdsj.in>',
      fetchFn: fetchSpy as unknown as typeof fetch,
    });

    const res = await provider.sendOtpEmail({
      to: 'sensitive.user@example.invalid',
      code: '778899',
      purpose: 'login',
      expiresMinutes: 10,
      idempotencyKey: 'otp_bad\nheader',
    });

    expect(res.outcome).toBe('definitive_failure');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = String(errorSpy.mock.calls[0]?.[0] ?? '');
    const parsed = JSON.parse(logged);
    expect(parsed.provider).toBe('resend');
    expect(parsed.category).toBe('invalid_request_header');
    expect(parsed.hasMessageId).toBe(false);
    expect(logged).not.toContain(secretKey);
    expect(logged).not.toContain('sensitive.user@example.invalid');
    expect(logged).not.toContain('778899');
  });

  it('emits sanitized structured diagnostics for TypeError, network error, 429, 500/502/503, 401/403/422, malformed JSON, and missing messageId', async () => {
    const secretKey = 're_do_not_log_secret_key_42';
    const recipient = 'private.recipient@example.invalid';
    const otpCode = '918273';
    const sessionToken = 'sess_do_not_leak_token_xyz';

    const scenarios: Array<{
      name: string;
      fetchImpl: typeof fetch;
      expectedOutcome: 'delivered' | 'definitive_failure' | 'ambiguous_timeout';
      expectedCategory: string;
      expectedStatus?: number;
      expectedErrorName?: string;
    }> = [
      {
        name: 'fetch TypeError',
        fetchImpl: async () => {
          throw new TypeError(`Failed to execute fetch with ${secretKey} for ${recipient} ${sessionToken}`);
        },
        expectedOutcome: 'ambiguous_timeout',
        expectedCategory: 'fetch_exception',
        expectedErrorName: 'TypeError',
      },
      {
        name: 'network Error',
        fetchImpl: async () => {
          throw new Error(`TLS handshake failed ${secretKey} ${otpCode}`);
        },
        expectedOutcome: 'ambiguous_timeout',
        expectedCategory: 'fetch_exception',
        expectedErrorName: 'Error',
      },
      {
        name: 'HTTP 429',
        fetchImpl: async () => new Response(JSON.stringify({ message: `rate limit ${secretKey}` }), { status: 429 }),
        expectedOutcome: 'ambiguous_timeout',
        expectedCategory: 'http_429',
        expectedStatus: 429,
      },
      {
        name: 'HTTP 500',
        fetchImpl: async () => new Response('internal error', { status: 500 }),
        expectedOutcome: 'ambiguous_timeout',
        expectedCategory: 'http_5xx',
        expectedStatus: 500,
      },
      {
        name: 'HTTP 502',
        fetchImpl: async () => new Response('bad gateway', { status: 502 }),
        expectedOutcome: 'ambiguous_timeout',
        expectedCategory: 'http_5xx',
        expectedStatus: 502,
      },
      {
        name: 'HTTP 503',
        fetchImpl: async () => new Response('unavailable', { status: 503 }),
        expectedOutcome: 'ambiguous_timeout',
        expectedCategory: 'http_5xx',
        expectedStatus: 503,
      },
      {
        name: 'HTTP 401',
        fetchImpl: async () => new Response(JSON.stringify({ message: `bad ${secretKey}` }), { status: 401 }),
        expectedOutcome: 'definitive_failure',
        expectedCategory: 'http_4xx',
        expectedStatus: 401,
      },
      {
        name: 'HTTP 403',
        fetchImpl: async () => new Response(JSON.stringify({ message: `forbidden ${recipient}` }), { status: 403 }),
        expectedOutcome: 'definitive_failure',
        expectedCategory: 'http_4xx',
        expectedStatus: 403,
      },
      {
        name: 'HTTP 422',
        fetchImpl: async () => new Response(JSON.stringify({ message: `invalid ${otpCode}` }), { status: 422 }),
        expectedOutcome: 'definitive_failure',
        expectedCategory: 'http_4xx',
        expectedStatus: 422,
      },
      {
        name: 'HTTP 200 malformed JSON',
        fetchImpl: async () => new Response('<html>not json</html>', { status: 200 }),
        expectedOutcome: 'delivered',
        expectedCategory: 'response_parse_error',
        expectedStatus: 200,
      },
      {
        name: 'HTTP 200 missing messageId',
        fetchImpl: async () => new Response(JSON.stringify({ id: '   ' }), { status: 200 }),
        expectedOutcome: 'delivered',
        expectedCategory: 'missing_message_id',
        expectedStatus: 200,
      },
    ];

    for (const sc of scenarios) {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const provider = new ResendEmailProvider({
        apiKey: secretKey,
        from: 'Akhar Studio <no-reply@send.arshdsj.in>',
        fetchFn: sc.fetchImpl,
      });

      const result = await provider.sendOtpEmail({
        to: recipient,
        code: otpCode,
        purpose: 'login',
        expiresMinutes: 10,
        idempotencyKey: `otp_${sc.name.replace(/\s+/g, '_')}`,
      });

      expect(result.outcome).toBe(sc.expectedOutcome);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const rawLog = String(errorSpy.mock.calls[0]?.[0] ?? '');
      const parsed = JSON.parse(rawLog);
      expect(parsed.type).toBe('email_delivery_diagnostic');
      expect(parsed.provider).toBe('resend');
      expect(parsed.category).toBe(sc.expectedCategory);
      expect(typeof parsed.durationMs).toBe('number');
      expect(parsed.hasMessageId).toBe(false);
      if (sc.expectedStatus !== undefined) {
        expect(parsed.httpStatus).toBe(sc.expectedStatus);
      }
      if (sc.expectedErrorName !== undefined) {
        expect(parsed.errorName).toBe(sc.expectedErrorName);
      }

      // Assert no sensitive data ever appears in logs or returned error
      for (const sensitive of [secretKey, recipient, otpCode, sessionToken]) {
        expect(rawLog).not.toContain(sensitive);
        expect(result.error ?? '').not.toContain(sensitive);
      }
      errorSpy.mockRestore();
    }
  });

  it('preserves ambiguous OTP state in D1 and performs zero automatic retries', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db, d1 } = createAuthD1();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, email, name, email_verification, created_at, updated_at)
       VALUES ('u_amb', 'amb@example.invalid', 'Amb', 1, ?, ?)`
    ).run(nowIso, nowIso);

    const fetchSpy = vi.fn(async () => {
      throw new TypeError('Simulated fetch TypeError');
    });
    const mailer = new ResendEmailProvider({
      apiKey: 're_amb_test_key_123',
      from: 'Akhar Studio <no-reply@send.arshdsj.in>',
      fetchFn: fetchSpy as unknown as typeof fetch,
    });

    const first = await issueAndSendOtp({
      db: d1,
      otpPepper: 'pepper_amb',
      mailer,
      userId: 'u_amb',
      email: 'amb@example.invalid',
      purpose: 'login',
      nowMs: 2_000_000,
    });

    expect(first.status).toBe('ambiguous_timeout');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const otpRow = db
      .prepare(`SELECT delivery_state, provider_message_id, delivered_at, consumed_at FROM email_otps WHERE id = ?`)
      .get(first.otpId) as any;
    expect(otpRow.delivery_state).toBe('ambiguous');
    expect(otpRow.provider_message_id).toBeNull();
    expect(otpRow.delivered_at).toBeNull();
    expect(otpRow.consumed_at).toBeNull();

    const lockRow = db
      .prepare(`SELECT lock_token, in_flight_until, cooldown_until FROM otp_send_locks WHERE user_id = 'u_amb' AND purpose = 'login'`)
      .get() as any;
    expect(lockRow.lock_token).toBeNull();
    expect(lockRow.in_flight_until).toBe(0);
    expect(lockRow.cooldown_until).toBeGreaterThan(2_000_000);

    // Subsequent call during cooldown must not retry or call fetch again
    const second = await issueAndSendOtp({
      db: d1,
      otpPepper: 'pepper_amb',
      mailer,
      userId: 'u_amb',
      email: 'amb@example.invalid',
      purpose: 'login',
      nowMs: 2_010_000,
    });
    expect(second.status).toBe('cooldown_or_in_flight');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('invokes globalThis.fetch without binding this to the ResendEmailProvider instance (prevents workerd Illegal invocation TypeError)', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = function (this: unknown) {
        if (this !== globalThis && this !== undefined) {
          throw new TypeError('Illegal invocation');
        }
        return Promise.resolve(new Response(JSON.stringify({ id: 're_bound_ok_1' }), { status: 200 }));
      } as unknown as typeof fetch;

      const provider = new ResendEmailProvider({
        apiKey: 're_global_fetch_test_123',
        from: 'Akhar Studio <no-reply@send.arshdsj.in>',
      });
      const res = await provider.sendOtpEmail({
        to: 'u@example.invalid',
        code: '123456',
        purpose: 'login',
        expiresMinutes: 10,
        idempotencyKey: 'otp_global_fetch_1',
      });
      expect(res).toEqual({ outcome: 'delivered', messageId: 're_bound_ok_1' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
