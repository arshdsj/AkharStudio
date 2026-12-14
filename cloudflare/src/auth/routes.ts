import { D1DatabaseLike } from '../storage/D1ChunkStorage';
import { EmailDeliveryProvider } from '../email/EmailDeliveryProvider';
import { resolveEmailDeliveryProvider } from '../email/emailProviderFactory';
import { TestDeliverySimulationMode } from '../email/TestOutboxEmailProvider';
import { createChallenge, verifyAndConsumeChallenge } from './challenge';
import { timingSafeEqualStrings } from './crypto';
import { issueAndSendOtp, verifyAndConsumeOtp } from './otpService';
import { checkAndIncrementRateLimit, rateBucketKey } from './rateLimit';
import {
  AuthenticatedUser,
  createSession,
  listUserSessions,
  revokeAllUserSessions,
  revokeSession,
  validateSession,
} from './sessionService';

export interface AuthEnv {
  DB: D1DatabaseLike;
  ENVIRONMENT?: string;
  ALLOWED_ORIGINS?: string;
  ALTCHA_HMAC_KEY?: string;
  OTP_PEPPER?: string;
  SESSION_PEPPER?: string;
  TEST_MAIL_ADMIN_KEY?: string;
  EMAIL_PROVIDER?: string;
  EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
}

const MAX_BODY_BYTES = 16 * 1024; // 16 KB
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const OTP_RE = /^\d{6}$/;
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

function logOtpDispatchFailure(purpose: 'verify_email' | 'login', err: unknown): void {
  const rawName = err instanceof Error ? err.name : typeof err;
  const errorName = /^[A-Za-z0-9_.-]{1,64}$/.test(rawName) ? rawName : 'UnknownError';
  console.error(
    JSON.stringify({
      type: 'otp_dispatch_error',
      purpose,
      errorName,
    })
  );
}

export function buildCorsHeaders(request: Request, env: AuthEnv): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin) {
    // Headless Electron main-process fetch() does not send an Origin header.
    return {};
  }
  const allowlist = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (allowlist.includes(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device-Id',
      Vary: 'Origin',
    };
  }
  return {};
}

export function jsonResponse(
  body: unknown,
  status: number = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function getClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp && cfIp.trim().length > 0) return cfIp.trim();
  const fwd = request.headers.get('X-Forwarded-For');
  if (fwd && fwd.trim().length > 0) return fwd.split(',')[0].trim();
  return 'unknown';
}

async function parseJsonBody(
  request: Request
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; code: string }> {
  const contentLength = Number(request.headers.get('Content-Length') || '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return { ok: false, status: 413, code: 'payload_too_large' };
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return { ok: false, status: 400, code: 'bad_request' };
  }

  if (new TextEncoder().encode(rawText).byteLength > MAX_BODY_BYTES) {
    return { ok: false, status: 413, code: 'payload_too_large' };
  }

  if (rawText.trim().length === 0) {
    return { ok: true, data: {} };
  }

  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, code: 'bad_request' };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, code: 'bad_request' };
  }
}

function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

function normalizeName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().normalize('NFC').slice(0, 128);
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeDeviceId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return DEVICE_ID_RE.test(trimmed) ? trimmed : null;
}

function normalizeDeviceName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().normalize('NFC').slice(0, 64);
  return cleaned.length > 0 ? cleaned : null;
}

function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get('Authorization');
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token.length > 0 ? token : null;
}

function isAuthorizedTestOutboxRequest(request: Request, env: AuthEnv): boolean {
  if (env.ENVIRONMENT !== 'test') return false;
  if (!env.TEST_MAIL_ADMIN_KEY || env.TEST_MAIL_ADMIN_KEY.trim().length === 0) return false;
  const provided = request.headers.get('X-Test-Mail-Key');
  if (!provided) return false;
  return timingSafeEqualStrings(provided, env.TEST_MAIL_ADMIN_KEY);
}

function createEmailProvider(request: Request, env: AuthEnv): EmailDeliveryProvider {
  let simMode: TestDeliverySimulationMode = 'normal';
  if (isAuthorizedTestOutboxRequest(request, env)) {
    const simHeader = request.headers.get('X-Test-Mail-Sim');
    if (simHeader === 'definitive_failure' || simHeader === 'ambiguous_timeout') {
      simMode = simHeader;
    }
  }
  return resolveEmailDeliveryProvider(env, simMode);
}

export async function requireVerifiedUser(
  request: Request,
  env: AuthEnv
): Promise<{ ok: true; sessionId: string; user: AuthenticatedUser } | { ok: false; response: Response }> {
  if (!env.SESSION_PEPPER) {
    return { ok: false, response: jsonResponse({ success: false, code: 'server_error' }, 500) };
  }
  const token = extractBearerToken(request);
  if (!token) {
    return {
      ok: false,
      response: jsonResponse({ success: false, code: 'session_invalid', error: 'Authentication required.' }, 401),
    };
  }
  const session = await validateSession({ db: env.DB, sessionPepper: env.SESSION_PEPPER, rawToken: token });
  if (!session) {
    return {
      ok: false,
      response: jsonResponse({ success: false, code: 'session_invalid', error: 'Invalid or expired session.' }, 401),
    };
  }
  if (!session.user.emailVerification) {
    return {
      ok: false,
      response: jsonResponse(
        { success: false, code: 'email_verification_required', error: 'Verified email required.' },
        403
      ),
    };
  }
  return { ok: true, sessionId: session.sessionId, user: session.user };
}

export async function handleAuthRequest(
  request: Request,
  env: AuthEnv,
  customMailer?: EmailDeliveryProvider
): Promise<Response | null> {
  const url = new URL(request.url);
  const cors = buildCorsHeaders(request, env);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  // =========================================================================
  // TEST-ONLY OUTBOX ENDPOINT (Strictly ENVIRONMENT=test + X-Test-Mail-Key)
  // Returns 404 everywhere else and on unauthorized requests.
  // =========================================================================
  if (url.pathname === '/__test/outbox') {
    if (!isAuthorizedTestOutboxRequest(request, env)) {
      return jsonResponse({ ok: false, error: 'Not found' }, 404, cors);
    }
    if (request.method === 'GET') {
      const email = normalizeEmail(url.searchParams.get('email'));
      if (!email) {
        return jsonResponse({ success: false, code: 'invalid_email' }, 400, cors);
      }
      const rows = await env.DB.prepare(
        `SELECT id, recipient_email AS recipientEmail, purpose, otp_code AS otpCode, created_at AS createdAt
         FROM test_email_outbox
         WHERE recipient_email = ?1
         ORDER BY created_at DESC
         LIMIT 10`
      )
        .bind(email)
        .all();
      return jsonResponse({ success: true, messages: rows.results ?? [] }, 200, cors);
    }
    if (request.method === 'DELETE') {
      const email = url.searchParams.get('email');
      if (email) {
        const norm = normalizeEmail(email);
        if (!norm) return jsonResponse({ success: false, code: 'invalid_email' }, 400, cors);
        await env.DB.prepare('DELETE FROM test_email_outbox WHERE recipient_email = ?1').bind(norm).run();
      } else {
        await env.DB.prepare('DELETE FROM test_email_outbox').run();
      }
      return jsonResponse({ success: true }, 200, cors);
    }
    return jsonResponse({ ok: false, error: 'Not found' }, 404, cors);
  }

  if (!url.pathname.startsWith('/auth/')) {
    return null;
  }

  if (!env.ALTCHA_HMAC_KEY || !env.OTP_PEPPER || !env.SESSION_PEPPER) {
    return jsonResponse({ success: false, code: 'server_misconfigured' }, 500, cors);
  }

  const ip = getClientIp(request);

  // -------------------------------------------------------------------------
  // GET /auth/challenge
  // -------------------------------------------------------------------------
  if (request.method === 'GET' && url.pathname === '/auth/challenge') {
    const ipRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('ch_ip', ip), 30);
    if (!ipRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many requests.' },
        429,
        { ...cors, 'Retry-After': String(ipRl.retryAfterSeconds) }
      );
    }
    const challenge = await createChallenge(env.DB, env.ALTCHA_HMAC_KEY);
    return jsonResponse({ success: true, challenge }, 200, cors);
  }

  // -------------------------------------------------------------------------
  // POST /auth/register (Passwordless, Anti-Enumeration 202)
  // -------------------------------------------------------------------------
  if (request.method === 'POST' && url.pathname === '/auth/register') {
    const ipRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('reg_ip', ip), 10);
    if (!ipRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many requests.' },
        429,
        { ...cors, 'Retry-After': String(ipRl.retryAfterSeconds) }
      );
    }

    const bodyRes = await parseJsonBody(request);
    if (!bodyRes.ok) {
      return jsonResponse({ success: false, code: bodyRes.code }, bodyRes.status, cors);
    }
    const body = bodyRes.data;

    const email = normalizeEmail(body.email);
    if (!email) {
      return jsonResponse({ success: false, code: 'invalid_email', error: 'Invalid email address.' }, 400, cors);
    }

    const challengeCheck = await verifyAndConsumeChallenge(env.DB, env.ALTCHA_HMAC_KEY, {
      humanToken: body.humanToken,
      hp: body.hp,
      elapsedMs: body.elapsedMs,
    });
    if (!challengeCheck.ok) {
      return jsonResponse(
        { success: false, code: 'human_check_required', error: 'human_check_required' },
        challengeCheck.status,
        cors
      );
    }

    const emRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('reg_em', email), 5);
    if (!emRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many requests.' },
        429,
        { ...cors, 'Retry-After': String(emRl.retryAfterSeconds) }
      );
    }

    const name = normalizeName(body.name);
    const newUserId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    const insertRes = await env.DB.prepare(
      `INSERT INTO users (id, email, name, password_hash, email_verification, status, created_at, updated_at)
       VALUES (?1, ?2, ?3, NULL, 0, 'active', ?4, ?4)
       ON CONFLICT(email) DO NOTHING
       RETURNING id`
    )
      .bind(newUserId, email, name, nowIso)
      .all<{ id: string }>();

    if (insertRes.results && insertRes.results.length === 1) {
      try {
        const mailer = customMailer ?? createEmailProvider(request, env);
        await issueAndSendOtp({
          db: env.DB,
          otpPepper: env.OTP_PEPPER,
          mailer,
          userId: newUserId,
          email,
          name,
          purpose: 'verify_email',
        });
      } catch (err) {
        logOtpDispatchFailure('verify_email', err);
      }
    }

    // Identical public response for new, existing, and concurrent duplicate emails
    return jsonResponse(
      {
        success: true,
        message: 'If this email is eligible, a verification code has been sent.',
      },
      202,
      cors
    );
  }

  // -------------------------------------------------------------------------
  // POST /auth/otp/send (Resend `verify_email` OTP, Anti-Enumeration 200)
  // -------------------------------------------------------------------------
  if (request.method === 'POST' && url.pathname === '/auth/otp/send') {
    const ipRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('otp_send_ip', ip), 3);
    if (!ipRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many requests.' },
        429,
        { ...cors, 'Retry-After': String(ipRl.retryAfterSeconds) }
      );
    }

    const bodyRes = await parseJsonBody(request);
    if (!bodyRes.ok) {
      return jsonResponse({ success: false, code: bodyRes.code }, bodyRes.status, cors);
    }

    const email = normalizeEmail(bodyRes.data.email);
    if (!email) {
      return jsonResponse({ success: false, code: 'invalid_email' }, 400, cors);
    }

    const emRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('otp_send_em', email), 3);
    if (!emRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many requests.' },
        429,
        { ...cors, 'Retry-After': String(emRl.retryAfterSeconds) }
      );
    }

    const userRow = await env.DB.prepare(
      `SELECT id, name, email_verification FROM users WHERE email = ?1 AND status = 'active' LIMIT 1`
    )
      .bind(email)
      .all<{ id: string; name: string | null; email_verification: number }>();

    const user = userRow.results?.[0];
    if (user && Number(user.email_verification) === 0) {
      try {
        const mailer = customMailer ?? createEmailProvider(request, env);
        await issueAndSendOtp({
          db: env.DB,
          otpPepper: env.OTP_PEPPER,
          mailer,
          userId: user.id,
          email,
          name: user.name,
          purpose: 'verify_email',
        });
      } catch (err) {
        logOtpDispatchFailure('verify_email', err);
      }
    }

    return jsonResponse(
      {
        success: true,
        message: 'If an eligible account exists, a verification code has been sent.',
      },
      200,
      cors
    );
  }

  // -------------------------------------------------------------------------
  // POST /auth/otp/verify (Verifies `verify_email` OTP, does NOT issue session)
  // -------------------------------------------------------------------------
  if (request.method === 'POST' && url.pathname === '/auth/otp/verify') {
    const ipRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('otp_ver_ip', ip), 10);
    if (!ipRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many verification attempts.' },
        429,
        { ...cors, 'Retry-After': String(ipRl.retryAfterSeconds) }
      );
    }

    const bodyRes = await parseJsonBody(request);
    if (!bodyRes.ok) {
      return jsonResponse({ success: false, code: bodyRes.code }, bodyRes.status, cors);
    }

    const email = normalizeEmail(bodyRes.data.email);
    const otp = typeof bodyRes.data.otp === 'string' ? bodyRes.data.otp.trim() : '';
    if (!email || !OTP_RE.test(otp)) {
      return jsonResponse({ success: false, code: 'invalid_or_expired_otp' }, 400, cors);
    }

    // Persistent verification budget per email (never reset on OTP resend)
    const emRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('otp_ver_em', email), 10);
    if (!emRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many verification attempts.' },
        429,
        { ...cors, 'Retry-After': String(emRl.retryAfterSeconds) }
      );
    }

    const result = await verifyAndConsumeOtp({
      db: env.DB,
      otpPepper: env.OTP_PEPPER,
      email,
      purpose: 'verify_email',
      submittedCode: otp,
    });

    if (!result.valid) {
      return jsonResponse(
        { success: false, code: 'invalid_or_expired_otp', error: 'Invalid or expired verification code.' },
        401,
        cors
      );
    }

    return jsonResponse({ success: true, verified: true }, 200, cors);
  }

  // -------------------------------------------------------------------------
  // POST /auth/login/start (Requests `login` OTP for existing account; anti-enum 200)
  // -------------------------------------------------------------------------
  if (request.method === 'POST' && url.pathname === '/auth/login/start') {
    const ipRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('otp_send_ip', ip), 3);
    if (!ipRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many requests.' },
        429,
        { ...cors, 'Retry-After': String(ipRl.retryAfterSeconds) }
      );
    }

    const bodyRes = await parseJsonBody(request);
    if (!bodyRes.ok) {
      return jsonResponse({ success: false, code: bodyRes.code }, bodyRes.status, cors);
    }

    const email = normalizeEmail(bodyRes.data.email);
    if (!email) {
      return jsonResponse({ success: false, code: 'invalid_email' }, 400, cors);
    }

    const emRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('otp_send_em', email), 3);
    if (!emRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many requests.' },
        429,
        { ...cors, 'Retry-After': String(emRl.retryAfterSeconds) }
      );
    }

    const userRow = await env.DB.prepare(
      `SELECT id, name, email_verification FROM users WHERE email = ?1 AND status = 'active' LIMIT 1`
    )
      .bind(email)
      .all<{ id: string; name: string | null; email_verification: number }>();

    const user = userRow.results?.[0];
    if (user && Number(user.email_verification) === 1) {
      try {
        const mailer = customMailer ?? createEmailProvider(request, env);
        await issueAndSendOtp({
          db: env.DB,
          otpPepper: env.OTP_PEPPER,
          mailer,
          userId: user.id,
          email,
          name: user.name,
          purpose: 'login',
        });
      } catch (err) {
        logOtpDispatchFailure('login', err);
      }
    }

    return jsonResponse(
      {
        success: true,
        message: 'If an eligible account exists, a verification code has been sent.',
      },
      200,
      cors
    );
  }

  // -------------------------------------------------------------------------
  // POST /auth/login/verify (Verifies `login` OTP; issues session ONLY for verified users)
  // -------------------------------------------------------------------------
  if (request.method === 'POST' && url.pathname === '/auth/login/verify') {
    const ipRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('otp_ver_ip', ip), 10);
    if (!ipRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many verification attempts.' },
        429,
        { ...cors, 'Retry-After': String(ipRl.retryAfterSeconds) }
      );
    }

    const bodyRes = await parseJsonBody(request);
    if (!bodyRes.ok) {
      return jsonResponse({ success: false, code: bodyRes.code }, bodyRes.status, cors);
    }

    const email = normalizeEmail(bodyRes.data.email);
    const otp = typeof bodyRes.data.otp === 'string' ? bodyRes.data.otp.trim() : '';
    if (!email || !OTP_RE.test(otp)) {
      return jsonResponse({ success: false, code: 'invalid_or_expired_otp' }, 400, cors);
    }

    const emRl = await checkAndIncrementRateLimit(env.DB, await rateBucketKey('otp_ver_em', email), 10);
    if (!emRl.allowed) {
      return jsonResponse(
        { success: false, code: 'rate_limited', error: 'Too many verification attempts.' },
        429,
        { ...cors, 'Retry-After': String(emRl.retryAfterSeconds) }
      );
    }

    const verified = await verifyAndConsumeOtp({
      db: env.DB,
      otpPepper: env.OTP_PEPPER,
      email,
      purpose: 'login',
      submittedCode: otp,
    });

    if (!verified.valid || !verified.userId || !verified.emailVerification) {
      return jsonResponse(
        { success: false, code: 'invalid_or_expired_otp', error: 'Invalid or expired verification code.' },
        401,
        cors
      );
    }

    const deviceId = normalizeDeviceId(bodyRes.data.deviceId ?? request.headers.get('X-Device-Id'));
    const deviceName = normalizeDeviceName(bodyRes.data.deviceName);
    const session = await createSession({
      db: env.DB,
      sessionPepper: env.SESSION_PEPPER,
      userId: verified.userId,
      deviceId,
      deviceName,
    });

    return jsonResponse(
      {
        success: true,
        token: session.token,
        expiresAt: session.expiresAt,
        idleExpiresAt: session.idleExpiresAt,
        user: {
          id: verified.userId,
          email: verified.email,
          name: verified.name ?? null,
          emailVerification: true,
        },
      },
      200,
      cors
    );
  }

  // -------------------------------------------------------------------------
  // Authenticated Session Routes
  // -------------------------------------------------------------------------
  const bearer = extractBearerToken(request);
  const validated = bearer
    ? await validateSession({ db: env.DB, sessionPepper: env.SESSION_PEPPER, rawToken: bearer })
    : null;

  if (!validated) {
    return jsonResponse(
      { success: false, code: 'session_invalid', error: 'Invalid or expired session.' },
      401,
      cors
    );
  }

  if (request.method === 'GET' && url.pathname === '/auth/me') {
    return jsonResponse({ success: true, user: validated.user }, 200, cors);
  }

  if (request.method === 'GET' && url.pathname === '/auth/sessions') {
    if (!validated.user.emailVerification) {
      return jsonResponse({ success: false, code: 'email_verification_required' }, 403, cors);
    }
    const sessions = await listUserSessions(env.DB, validated.user.id, validated.sessionId);
    return jsonResponse({ success: true, sessions }, 200, cors);
  }

  if (request.method === 'POST' && url.pathname === '/auth/logout') {
    const bodyRes = await parseJsonBody(request);
    if (!bodyRes.ok) {
      return jsonResponse({ success: false, code: bodyRes.code }, bodyRes.status, cors);
    }
    const targetSessionId =
      typeof bodyRes.data.sessionId === 'string' && bodyRes.data.sessionId.trim().length > 0
        ? bodyRes.data.sessionId.trim()
        : validated.sessionId;
    await revokeSession(env.DB, validated.user.id, targetSessionId);
    return jsonResponse({ success: true }, 200, cors);
  }

  if (request.method === 'POST' && url.pathname === '/auth/logout-all') {
    const revokedCount = await revokeAllUserSessions(env.DB, validated.user.id);
    return jsonResponse({ success: true, revokedCount }, 200, cors);
  }

  return jsonResponse({ ok: false, error: 'Not found' }, 404, cors);
}
