import { D1DatabaseLike } from '../storage/D1ChunkStorage';
import { EmailDeliveryProvider, OtpPurpose } from '../email/EmailDeliveryProvider';
import {
  generateRandomHex,
  generateSixDigitOtp,
  hmacSha256Hex,
  timingSafeEqualHex,
} from './crypto';

export const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const OTP_IN_FLIGHT_LEASE_MS = 15 * 1000; // 15 seconds
export const OTP_GRACE_OVERLAP_MS = 120 * 1000; // 120 seconds

export interface IssueOtpResult {
  status: 'sent' | 'cooldown_or_in_flight' | 'definitive_failure' | 'ambiguous_timeout';
  otpId?: string;
}

export interface VerifyOtpResult {
  valid: boolean;
  userId?: string;
  email?: string;
  name?: string | null;
  emailVerification?: boolean;
  reason?: 'invalid_or_expired' | 'locked';
}

interface CandidateOtpRow {
  id: string;
  user_id: string;
  email: string;
  code_hash: string;
  attempts: number;
  max_attempts: number;
  user_name: string | null;
  email_verification: number;
}

/**
 * Issues and delivers a 6-digit OTP using Phase 3A.7 atomic 3-statement reservation,
 * 128-bit CSPRNG `lock_token` fencing, and <= 2 valid OTPs invariant.
 */
export async function issueAndSendOtp(params: {
  db: D1DatabaseLike;
  otpPepper: string;
  mailer: EmailDeliveryProvider;
  userId: string;
  email: string;
  name?: string | null;
  purpose: OtpPurpose;
  nowMs?: number;
}): Promise<IssueOtpResult> {
  const nowMs = params.nowMs ?? Date.now();
  const lockToken = generateRandomHex(16);
  const newOtpId = `otp_${crypto.randomUUID()}`;
  const code = generateSixDigitOtp();
  const codeHash = await hmacSha256Hex(
    params.otpPepper,
    `${newOtpId}:${params.purpose}:${params.email}:${code}`
  );
  const idempotencyKey = `otp_${newOtpId}`;
  const cooldownUntil = nowMs + OTP_COOLDOWN_MS;
  const inFlightUntil = nowMs + OTP_IN_FLIGHT_LEASE_MS;
  const expiresAt = nowMs + OTP_TTL_MS;
  const createdAtIso = new Date(nowMs).toISOString();

  // Phase 3A.7 Atomic 3-Statement Send-Reservation Batch
  const reserveRes = await params.db.batch<{ results?: Array<{ lock_token?: string }> }>([
    params.db
      .prepare(
        `INSERT INTO otp_send_locks (user_id, purpose, lock_token, last_sent_at, cooldown_until, in_flight_until)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(user_id, purpose) DO UPDATE SET
           lock_token = excluded.lock_token,
           last_sent_at = excluded.last_sent_at,
           cooldown_until = excluded.cooldown_until,
           in_flight_until = excluded.in_flight_until
         WHERE otp_send_locks.cooldown_until <= ?4
           AND otp_send_locks.in_flight_until <= ?4
         RETURNING lock_token`
      )
      .bind(params.userId, params.purpose, lockToken, nowMs, cooldownUntil, inFlightUntil),

    params.db
      .prepare(
        `UPDATE email_otps
         SET consumed_at = ?4
         WHERE user_id = ?1 AND purpose = ?2 AND consumed_at IS NULL
           AND (superseded_at IS NOT NULL OR delivery_state IN ('pending', 'ambiguous'))
           AND EXISTS (
             SELECT 1 FROM otp_send_locks l
             WHERE l.user_id = ?1 AND l.purpose = ?2
               AND l.lock_token = ?3 AND l.in_flight_until > ?4
           )`
      )
      .bind(params.userId, params.purpose, lockToken, nowMs),

    params.db
      .prepare(
        `INSERT INTO email_otps (
           id, user_id, email, purpose, code_hash, expires_at,
           attempts, max_attempts, delivery_state, idempotency_key,
           consumed_at, created_at
         )
         SELECT ?5, ?1, ?6, ?2, ?7, ?8, 0, ${OTP_MAX_ATTEMPTS}, 'pending', ?9, NULL, ?10
         WHERE EXISTS (
           SELECT 1 FROM otp_send_locks l
           WHERE l.user_id = ?1 AND l.purpose = ?2
             AND l.lock_token = ?3 AND l.in_flight_until > ?4
         )`
      )
      .bind(
        params.userId,
        params.purpose,
        lockToken,
        nowMs,
        newOtpId,
        params.email,
        codeHash,
        expiresAt,
        idempotencyKey,
        createdAtIso
      ),
  ]);

  const acquiredRows = reserveRes[0]?.results ?? [];
  if (acquiredRows.length !== 1 || acquiredRows[0]?.lock_token !== lockToken) {
    return { status: 'cooldown_or_in_flight' };
  }

  // External delivery outside D1 transaction
  let deliveryResult;
  try {
    deliveryResult = await params.mailer.sendOtpEmail({
      to: params.email,
      name: params.name,
      code,
      purpose: params.purpose,
      expiresMinutes: Math.round(OTP_TTL_MS / 60_000),
      idempotencyKey,
    });
  } catch (err) {
    const rawName = err instanceof Error ? err.name : typeof err;
    const errorName = /^[A-Za-z0-9_.-]{1,64}$/.test(rawName) ? rawName : 'UnknownError';
    console.error(
      JSON.stringify({
        type: 'otp_mailer_exception',
        purpose: params.purpose,
        errorName,
      })
    );
    deliveryResult = { outcome: 'ambiguous_timeout' as const };
  }

  const finishNowMs = params.nowMs !== undefined ? params.nowMs : Date.now();
  const graceExpiry = finishNowMs + OTP_GRACE_OVERLAP_MS;

  if (deliveryResult.outcome === 'delivered') {
    // Fenced 4-statement activation batch (max 2 valid OTPs invariant)
    await params.db.batch([
      params.db
        .prepare(
          `UPDATE email_otps
           SET consumed_at = ?1
           WHERE user_id = ?2 AND purpose = ?3 AND id != ?4 AND consumed_at IS NULL
             AND (superseded_at IS NOT NULL OR delivery_state IN ('pending', 'ambiguous'))
             AND EXISTS (
               SELECT 1 FROM email_otps p
               WHERE p.id = ?4 AND p.user_id = ?2 AND p.purpose = ?3
                 AND p.delivery_state = 'pending' AND p.consumed_at IS NULL
             )
             AND EXISTS (
               SELECT 1 FROM otp_send_locks l
               WHERE l.user_id = ?2 AND l.purpose = ?3
                 AND l.lock_token = ?5 AND l.in_flight_until > ?1
             )`
        )
        .bind(finishNowMs, params.userId, params.purpose, newOtpId, lockToken),

      params.db
        .prepare(
          `UPDATE email_otps
           SET superseded_at = ?1,
               expires_at = MIN(expires_at, ?6)
           WHERE user_id = ?2 AND purpose = ?3 AND id != ?4
             AND consumed_at IS NULL AND delivery_state = 'delivered' AND superseded_at IS NULL
             AND EXISTS (
               SELECT 1 FROM email_otps p
               WHERE p.id = ?4 AND p.user_id = ?2 AND p.purpose = ?3
                 AND p.delivery_state = 'pending' AND p.consumed_at IS NULL
             )
             AND EXISTS (
               SELECT 1 FROM otp_send_locks l
               WHERE l.user_id = ?2 AND l.purpose = ?3
                 AND l.lock_token = ?5 AND l.in_flight_until > ?1
             )`
        )
        .bind(finishNowMs, params.userId, params.purpose, newOtpId, lockToken, graceExpiry),

      params.db
        .prepare(
          `UPDATE email_otps
           SET delivery_state = 'delivered',
               delivered_at = ?1,
               provider_message_id = COALESCE(?6, provider_message_id)
           WHERE id = ?4 AND user_id = ?2 AND purpose = ?3
             AND delivery_state = 'pending' AND consumed_at IS NULL
             AND EXISTS (
               SELECT 1 FROM otp_send_locks l
               WHERE l.user_id = ?2 AND l.purpose = ?3
                 AND l.lock_token = ?5 AND l.in_flight_until > ?1
             )`
        )
        .bind(
          finishNowMs,
          params.userId,
          params.purpose,
          newOtpId,
          lockToken,
          deliveryResult.messageId ?? null
        ),

      params.db
        .prepare(
          `UPDATE otp_send_locks
           SET in_flight_until = 0, lock_token = NULL
           WHERE user_id = ?1 AND purpose = ?2
             AND lock_token = ?3 AND in_flight_until > ?4`
        )
        .bind(params.userId, params.purpose, lockToken, finishNowMs),
    ]);

    return { status: 'sent', otpId: newOtpId };
  }

  if (deliveryResult.outcome === 'definitive_failure') {
    await params.db.batch([
      params.db
        .prepare(
          `UPDATE email_otps
           SET delivery_state = 'failed', consumed_at = ?1
           WHERE id = ?2 AND user_id = ?3 AND purpose = ?4
             AND delivery_state = 'pending' AND consumed_at IS NULL
             AND EXISTS (
               SELECT 1 FROM otp_send_locks l
               WHERE l.user_id = ?3 AND l.purpose = ?4
                 AND l.lock_token = ?5 AND l.in_flight_until > ?1
             )`
        )
        .bind(finishNowMs, newOtpId, params.userId, params.purpose, lockToken),

      params.db
        .prepare(
          `UPDATE otp_send_locks
           SET cooldown_until = 0, in_flight_until = 0, lock_token = NULL
           WHERE user_id = ?1 AND purpose = ?2
             AND lock_token = ?3 AND in_flight_until > ?4`
        )
        .bind(params.userId, params.purpose, lockToken, finishNowMs),
    ]);

    return { status: 'definitive_failure', otpId: newOtpId };
  }

  // Ambiguous timeout / network failure: preserve cooldown_until, mark 'ambiguous', release lease
  await params.db.batch([
    params.db
      .prepare(
        `UPDATE email_otps
         SET delivery_state = 'ambiguous'
         WHERE id = ?1 AND user_id = ?2 AND purpose = ?3
           AND delivery_state = 'pending' AND consumed_at IS NULL
           AND EXISTS (
             SELECT 1 FROM otp_send_locks l
             WHERE l.user_id = ?2 AND l.purpose = ?3
               AND l.lock_token = ?4 AND l.in_flight_until > ?5
           )`
      )
      .bind(newOtpId, params.userId, params.purpose, lockToken, finishNowMs),

    params.db
      .prepare(
        `UPDATE otp_send_locks
         SET in_flight_until = 0, lock_token = NULL
         WHERE user_id = ?1 AND purpose = ?2
           AND lock_token = ?3 AND in_flight_until > ?4`
      )
      .bind(params.userId, params.purpose, lockToken, finishNowMs),
  ]);

  return { status: 'ambiguous_timeout', otpId: newOtpId };
}

/**
 * Verifies and atomically consumes a 6-digit OTP for `verify_email` or `login`.
 * - Checks delivered, ambiguous, and expired-lease pending candidates (max 2).
 * - Rechecks full eligibility predicate + `code_hash` in final guarded batch.
 * - For `login`, requires `users.email_verification = 1`.
 */
export async function verifyAndConsumeOtp(params: {
  db: D1DatabaseLike;
  otpPepper: string;
  email: string;
  purpose: OtpPurpose;
  submittedCode: string;
  nowMs?: number;
}): Promise<VerifyOtpResult> {
  const nowMs = params.nowMs ?? Date.now();

  const candidatesRes = await params.db
    .prepare(
      `SELECT
         o.id, o.user_id, o.email, o.code_hash, o.attempts, o.max_attempts,
         u.name AS user_name, u.email_verification
       FROM email_otps o
       JOIN users u ON u.id = o.user_id
       WHERE o.email = ?1
         AND u.email = ?1
         AND u.status = 'active'
         AND o.purpose = ?2
         AND o.consumed_at IS NULL
         AND o.expires_at > ?3
         AND o.attempts < o.max_attempts
         AND (
           o.delivery_state IN ('delivered', 'ambiguous')
           OR (
             o.delivery_state = 'pending'
             AND NOT EXISTS (
               SELECT 1 FROM otp_send_locks l
               WHERE l.user_id = o.user_id
                 AND l.purpose = o.purpose
                 AND l.in_flight_until > ?3
             )
           )
         )
       ORDER BY o.created_at DESC
       LIMIT 2`
    )
    .bind(params.email, params.purpose, nowMs)
    .all<CandidateOtpRow>();

  const candidates = candidatesRes.results ?? [];
  if (candidates.length === 0) {
    return { valid: false, reason: 'invalid_or_expired' };
  }

  let matched: CandidateOtpRow | null = null;
  for (const cand of candidates) {
    const expectedHash = await hmacSha256Hex(
      params.otpPepper,
      `${cand.id}:${params.purpose}:${cand.email}:${params.submittedCode}`
    );
    if (timingSafeEqualHex(expectedHash, cand.code_hash)) {
      matched = cand;
      break;
    }
  }

  if (!matched) {
    // Increment attempts on the newest active candidate without consuming it
    const target = candidates[0];
    const incRes = await params.db
      .prepare(
        `UPDATE email_otps
         SET attempts = attempts + 1
         WHERE id = ?1 AND user_id = ?2 AND email = ?3 AND purpose = ?4
           AND consumed_at IS NULL AND expires_at > ?5 AND attempts < max_attempts
         RETURNING attempts, max_attempts`
      )
      .bind(target.id, target.user_id, target.email, params.purpose, nowMs)
      .all<{ attempts: number; max_attempts: number }>();

    const updated = incRes.results?.[0];
    if (updated && Number(updated.attempts) >= Number(updated.max_attempts)) {
      return { valid: false, reason: 'locked' };
    }
    return { valid: false, reason: 'invalid_or_expired' };
  }

  const nowIso = new Date(nowMs).toISOString();

  if (params.purpose === 'login') {
    // Login requires verified active user
    if (Number(matched.email_verification) !== 1) {
      return { valid: false, reason: 'invalid_or_expired' };
    }

    const batchRes = await params.db.batch<{ results?: Array<{ id: string }> }>([
      params.db
        .prepare(
          `UPDATE users
           SET last_login_at = ?1, updated_at = ?1
           WHERE id = ?2 AND email = ?3 AND status = 'active' AND email_verification = 1
             AND EXISTS (
               SELECT 1 FROM email_otps o
               WHERE o.id = ?4 AND o.user_id = ?2 AND o.email = ?3
                 AND o.purpose = 'login' AND o.code_hash = ?5
                 AND o.consumed_at IS NULL AND o.expires_at > ?6 AND o.attempts < o.max_attempts
                 AND (
                   o.delivery_state IN ('delivered', 'ambiguous')
                   OR (
                     o.delivery_state = 'pending'
                     AND NOT EXISTS (
                       SELECT 1 FROM otp_send_locks l
                       WHERE l.user_id = o.user_id AND l.purpose = o.purpose AND l.in_flight_until > ?6
                     )
                   )
                 )
             )`
        )
        .bind(nowIso, matched.user_id, matched.email, matched.id, matched.code_hash, nowMs),

      params.db
        .prepare(
          `UPDATE email_otps
           SET consumed_at = ?6
           WHERE id = ?4 AND user_id = ?2 AND email = ?3
             AND purpose = 'login' AND code_hash = ?5
             AND consumed_at IS NULL AND expires_at > ?6 AND attempts < max_attempts
             AND (
               delivery_state IN ('delivered', 'ambiguous')
               OR (
                 delivery_state = 'pending'
                 AND NOT EXISTS (
                   SELECT 1 FROM otp_send_locks l
                   WHERE l.user_id = email_otps.user_id AND l.purpose = email_otps.purpose AND l.in_flight_until > ?6
                 )
               )
             )
             AND EXISTS (
               SELECT 1 FROM users WHERE id = ?2 AND email = ?3 AND status = 'active' AND email_verification = 1
             )
           RETURNING id`
        )
        .bind(nowIso, matched.user_id, matched.email, matched.id, matched.code_hash, nowMs),
    ]);

    const consumed = batchRes[1]?.results ?? [];
    if (consumed.length !== 1) {
      return { valid: false, reason: 'invalid_or_expired' };
    }

    return {
      valid: true,
      userId: matched.user_id,
      email: matched.email,
      name: matched.user_name,
      emailVerification: true,
    };
  }

  // purpose === 'verify_email'
  const batchRes = await params.db.batch<{ results?: Array<{ id: string }> }>([
    params.db
      .prepare(
        `UPDATE users
         SET email_verification = 1, updated_at = ?1
         WHERE id = ?2 AND email = ?3 AND status = 'active'
           AND EXISTS (
             SELECT 1 FROM email_otps o
             WHERE o.id = ?4 AND o.user_id = ?2 AND o.email = ?3
               AND o.purpose = 'verify_email' AND o.code_hash = ?5
               AND o.consumed_at IS NULL AND o.expires_at > ?6 AND o.attempts < o.max_attempts
               AND (
                 o.delivery_state IN ('delivered', 'ambiguous')
                 OR (
                   o.delivery_state = 'pending'
                   AND NOT EXISTS (
                     SELECT 1 FROM otp_send_locks l
                     WHERE l.user_id = o.user_id AND l.purpose = o.purpose AND l.in_flight_until > ?6
                   )
                 )
               )
           )`
      )
      .bind(nowIso, matched.user_id, matched.email, matched.id, matched.code_hash, nowMs),

    params.db
      .prepare(
        `UPDATE email_otps
         SET consumed_at = ?6
         WHERE id = ?4 AND user_id = ?2 AND email = ?3
           AND purpose = 'verify_email' AND code_hash = ?5
           AND consumed_at IS NULL AND expires_at > ?6 AND attempts < max_attempts
           AND (
             delivery_state IN ('delivered', 'ambiguous')
             OR (
               delivery_state = 'pending'
               AND NOT EXISTS (
                 SELECT 1 FROM otp_send_locks l
                 WHERE l.user_id = email_otps.user_id AND l.purpose = email_otps.purpose AND l.in_flight_until > ?6
               )
             )
           )
           AND EXISTS (
             SELECT 1 FROM users WHERE id = ?2 AND email = ?3 AND status = 'active'
           )
         RETURNING id`
      )
      .bind(nowIso, matched.user_id, matched.email, matched.id, matched.code_hash, nowMs),
  ]);

  const consumed = batchRes[1]?.results ?? [];
  if (consumed.length !== 1) {
    return { valid: false, reason: 'invalid_or_expired' };
  }

  return {
    valid: true,
    userId: matched.user_id,
    email: matched.email,
    name: matched.user_name,
    emailVerification: true,
  };
}
