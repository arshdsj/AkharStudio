import { D1DatabaseLike } from '../storage/D1ChunkStorage';
import { sha256Hex } from './crypto';

export const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/**
 * Atomic single-statement sliding-window rate limiter on `auth_rate_limits`.
 * Eliminates read-then-write race conditions under concurrent requests.
 */
export async function checkAndIncrementRateLimit(
  db: D1DatabaseLike,
  bucketId: string,
  maxAllowed: number,
  nowMs: number = Date.now(),
  windowMs: number = RATE_WINDOW_MS
): Promise<RateLimitResult> {
  const res = await db
    .prepare(
      `INSERT INTO auth_rate_limits (id, window_start, count)
       VALUES (?1, ?2, 1)
       ON CONFLICT(id) DO UPDATE SET
         count = CASE
           WHEN (?2 - auth_rate_limits.window_start) >= ?3 THEN 1
           ELSE auth_rate_limits.count + 1
         END,
         window_start = CASE
           WHEN (?2 - auth_rate_limits.window_start) >= ?3 THEN ?2
           ELSE auth_rate_limits.window_start
         END
       RETURNING window_start, count`
    )
    .bind(bucketId, nowMs, windowMs)
    .all<{ window_start: number; count: number }>();

  const row = res.results?.[0];
  const count = Number(row?.count ?? 1);
  const windowStart = Number(row?.window_start ?? nowMs);
  const remainingMs = Math.max(1000, windowMs - (nowMs - windowStart));

  return {
    allowed: count <= maxAllowed,
    count,
    retryAfterSeconds: Math.ceil(remainingMs / 1000),
  };
}

export async function rateBucketKey(scope: string, identifier: string): Promise<string> {
  const hash = (await sha256Hex(`${scope}:${identifier}`)).slice(0, 24);
  return `rl_${scope}_${hash}`;
}
