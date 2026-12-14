import { D1DatabaseLike } from '../storage/D1ChunkStorage';
import { generateSessionToken, hmacSha256Hex } from './crypto';

export const SESSION_ABSOLUTE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const SESSION_IDLE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const SESSION_IDLE_SLIDE_THRESHOLD_MS = 60 * 60 * 1000; // extend at most once per hour

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string | null;
  emailVerification: boolean;
}

export interface SessionInfo {
  id: string;
  deviceId: string | null;
  deviceName: string | null;
  lastSeenAt: string | null;
  idleExpiresAt: string;
  expiresAt: string;
  createdAt: string;
  current?: boolean;
}

export async function createSession(params: {
  db: D1DatabaseLike;
  sessionPepper: string;
  userId: string;
  deviceId?: string | null;
  deviceName?: string | null;
  nowMs?: number;
}): Promise<{ sessionId: string; token: string; expiresAt: string; idleExpiresAt: string }> {
  const nowMs = params.nowMs ?? Date.now();
  const sessionId = `sess_${crypto.randomUUID()}`;
  const rawToken = generateSessionToken();
  const tokenHash = await hmacSha256Hex(params.sessionPepper, rawToken);
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + SESSION_ABSOLUTE_TTL_MS).toISOString();
  const idleExpiresAt = new Date(nowMs + SESSION_IDLE_TTL_MS).toISOString();

  await params.db
    .prepare(
      `INSERT INTO sessions (
         id, user_id, token_hash, device_id, device_name,
         last_seen_at, idle_expires_at, expires_at, created_at, revoked_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?6, NULL)`
    )
    .bind(
      sessionId,
      params.userId,
      tokenHash,
      params.deviceId ?? null,
      params.deviceName ?? null,
      createdAt,
      idleExpiresAt,
      expiresAt
    )
    .run();

  return { sessionId, token: rawToken, expiresAt, idleExpiresAt };
}

export async function validateSession(params: {
  db: D1DatabaseLike;
  sessionPepper: string;
  rawToken: string;
  nowMs?: number;
}): Promise<{ sessionId: string; user: AuthenticatedUser } | null> {
  if (!params.rawToken || !params.rawToken.startsWith('ak_sess_')) {
    return null;
  }

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const tokenHash = await hmacSha256Hex(params.sessionPepper, params.rawToken);

  const res = await params.db
    .prepare(
      `SELECT
         s.id AS session_id, s.user_id, s.last_seen_at, s.idle_expires_at, s.expires_at,
         u.email, u.name, u.email_verification, u.status
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?1
         AND s.revoked_at IS NULL
         AND s.expires_at > ?2
         AND s.idle_expires_at > ?2
         AND u.status = 'active'
       LIMIT 1`
    )
    .bind(tokenHash, nowIso)
    .all<{
      session_id: string;
      user_id: string;
      last_seen_at: string | null;
      idle_expires_at: string;
      expires_at: string;
      email: string;
      name: string | null;
      email_verification: number;
      status: string;
    }>();

  const row = res.results?.[0];
  if (!row) return null;

  // Controlled idle-expiry extension (at most once per hour, capped at absolute expires_at)
  const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : 0;
  if (!Number.isFinite(lastSeenMs) || nowMs - lastSeenMs >= SESSION_IDLE_SLIDE_THRESHOLD_MS) {
    const nextIdleMs = Math.min(Date.parse(row.expires_at), nowMs + SESSION_IDLE_TTL_MS);
    const nextIdleIso = new Date(nextIdleMs).toISOString();
    await params.db
      .prepare(
        `UPDATE sessions
         SET last_seen_at = ?1, idle_expires_at = ?2
         WHERE id = ?3 AND revoked_at IS NULL`
      )
      .bind(nowIso, nextIdleIso, row.session_id)
      .run()
      .catch(() => {});
  }

  return {
    sessionId: row.session_id,
    user: {
      id: row.user_id,
      email: row.email,
      name: row.name,
      emailVerification: Number(row.email_verification) === 1,
    },
  };
}

export async function listUserSessions(
  db: D1DatabaseLike,
  userId: string,
  currentSessionId: string,
  nowMs: number = Date.now()
): Promise<SessionInfo[]> {
  const nowIso = new Date(nowMs).toISOString();
  const res = await db
    .prepare(
      `SELECT id, device_id, device_name, last_seen_at, idle_expires_at, expires_at, created_at
       FROM sessions
       WHERE user_id = ?1 AND revoked_at IS NULL AND expires_at > ?2 AND idle_expires_at > ?2
       ORDER BY created_at DESC`
    )
    .bind(userId, nowIso)
    .all<{
      id: string;
      device_id: string | null;
      device_name: string | null;
      last_seen_at: string | null;
      idle_expires_at: string;
      expires_at: string;
      created_at: string;
    }>();

  return (res.results ?? []).map((r) => ({
    id: r.id,
    deviceId: r.device_id,
    deviceName: r.device_name,
    lastSeenAt: r.last_seen_at,
    idleExpiresAt: r.idle_expires_at,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    current: r.id === currentSessionId,
  }));
}

export async function revokeSession(
  db: D1DatabaseLike,
  userId: string,
  sessionId: string,
  nowMs: number = Date.now()
): Promise<boolean> {
  const nowIso = new Date(nowMs).toISOString();
  const res = await db
    .prepare(
      `UPDATE sessions
       SET revoked_at = ?1
       WHERE id = ?2 AND user_id = ?3 AND revoked_at IS NULL`
    )
    .bind(nowIso, sessionId, userId)
    .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

export async function revokeAllUserSessions(
  db: D1DatabaseLike,
  userId: string,
  nowMs: number = Date.now()
): Promise<number> {
  const nowIso = new Date(nowMs).toISOString();
  const res = await db
    .prepare(
      `UPDATE sessions
       SET revoked_at = ?1
       WHERE user_id = ?2 AND revoked_at IS NULL`
    )
    .bind(nowIso, userId)
    .run();
  return Number(res.meta?.changes ?? 0);
}
