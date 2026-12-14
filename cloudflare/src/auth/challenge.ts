import { D1DatabaseLike } from '../storage/D1ChunkStorage';
import { generateRandomHex, hmacSha256Hex, sha256Hex, timingSafeEqualHex } from './crypto';

export const CHALLENGE_MAX_NUMBER = 20_000;
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const CHALLENGE_MIN_ELAPSED_MS = 1_500;

export interface IssuedChallenge {
  challengeId: string;
  algorithm: 'SHA-256';
  challenge: string;
  salt: string;
  maxnumber: number;
  purpose: 'register';
  signature: string;
  expiresAt: number;
}

export async function createChallenge(
  db: D1DatabaseLike,
  hmacKey: string,
  nowMs: number = Date.now()
): Promise<IssuedChallenge> {
  const challengeId = `ch_${generateRandomHex(12)}`;
  const salt = generateRandomHex(12);

  // Uniform random integer in [100, CHALLENGE_MAX_NUMBER)
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const secretNumber = 100 + (buf[0] % (CHALLENGE_MAX_NUMBER - 100));

  const expiresAt = nowMs + CHALLENGE_TTL_MS;
  const challenge = await sha256Hex(`${salt}${secretNumber}`);
  const signature = await hmacSha256Hex(
    hmacKey,
    `${challengeId}:${challenge}:${salt}:${CHALLENGE_MAX_NUMBER}:register:${expiresAt}`
  );

  await db
    .prepare(
      `INSERT INTO auth_challenges (id, challenge, purpose, expires_at, consumed_at)
       VALUES (?1, ?2, 'register', ?3, NULL)`
    )
    .bind(challengeId, challenge, expiresAt)
    .run();

  return {
    challengeId,
    algorithm: 'SHA-256',
    challenge,
    salt,
    maxnumber: CHALLENGE_MAX_NUMBER,
    purpose: 'register',
    signature,
    expiresAt,
  };
}

function parseHumanToken(humanToken: unknown): Record<string, unknown> | null {
  if (typeof humanToken !== 'string' || humanToken.trim().length === 0) return null;
  try {
    const raw = humanToken.trim();
    const jsonStr = raw.startsWith('{') ? raw : atob(raw);
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function verifyAndConsumeChallenge(
  db: D1DatabaseLike,
  hmacKey: string,
  input: { humanToken?: unknown; hp?: unknown; elapsedMs?: unknown },
  nowMs: number = Date.now()
): Promise<{ ok: boolean; status: number; code?: string }> {
  // 1. Honeypot
  if (typeof input.hp === 'string' && input.hp.trim().length > 0) {
    return { ok: false, status: 400, code: 'human_check_required' };
  }

  // 2. Minimum elapsed time
  if (
    typeof input.elapsedMs !== 'number' ||
    !Number.isFinite(input.elapsedMs) ||
    input.elapsedMs < CHALLENGE_MIN_ELAPSED_MS
  ) {
    return { ok: false, status: 400, code: 'human_check_required' };
  }

  // 3. Parse & validate payload
  const payload = parseHumanToken(input.humanToken);
  if (
    !payload ||
    payload.algorithm !== 'SHA-256' ||
    (payload.purpose !== undefined && payload.purpose !== 'register') ||
    typeof payload.challengeId !== 'string' ||
    !/^ch_[0-9a-f]{24}$/.test(payload.challengeId) ||
    typeof payload.challenge !== 'string' ||
    typeof payload.salt !== 'string' ||
    typeof payload.signature !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(payload.signature) ||
    typeof payload.number !== 'number' ||
    !Number.isInteger(payload.number) ||
    payload.number < 0 ||
    payload.number > CHALLENGE_MAX_NUMBER ||
    typeof payload.expiresAt !== 'number' ||
    !Number.isFinite(payload.expiresAt)
  ) {
    return { ok: false, status: 400, code: 'human_check_required' };
  }

  if (nowMs > payload.expiresAt) {
    return { ok: false, status: 410, code: 'human_check_required' };
  }

  // 4. Verify HMAC signature (constant-time)
  const expectedSig = await hmacSha256Hex(
    hmacKey,
    `${payload.challengeId}:${payload.challenge}:${payload.salt}:${CHALLENGE_MAX_NUMBER}:register:${payload.expiresAt}`
  );
  if (!timingSafeEqualHex(payload.signature, expectedSig)) {
    return { ok: false, status: 400, code: 'human_check_required' };
  }

  // 5. Verify PoW solution
  const computedHash = await sha256Hex(`${payload.salt}${payload.number}`);
  if (!timingSafeEqualHex(computedHash, payload.challenge)) {
    return { ok: false, status: 400, code: 'human_check_required' };
  }

  // 6. Atomically consume existing challenge row
  const consumed = await db
    .prepare(
      `UPDATE auth_challenges
       SET consumed_at = ?1
       WHERE id = ?2
         AND challenge = ?3
         AND purpose = 'register'
         AND consumed_at IS NULL
         AND expires_at > ?1
       RETURNING id`
    )
    .bind(nowMs, payload.challengeId, payload.challenge)
    .all<{ id: string }>();

  if (!consumed.results || consumed.results.length !== 1) {
    return { ok: false, status: 409, code: 'human_check_required' };
  }

  // Opportunistic bounded cleanup of expired challenges
  await db
    .prepare('DELETE FROM auth_challenges WHERE expires_at <= ?1')
    .bind(nowMs)
    .run()
    .catch(() => {});

  return { ok: true, status: 200 };
}
