import { D1DatabaseLike } from '../storage/D1ChunkStorage';
import { sha256Hex } from '../auth/crypto';

export const SYNC_RATE_WINDOW_MS = 60 * 1000; // 1 minute

export type SyncRateBucket =
  | 'meta_read'
  | 'chunk_read'
  | 'chunk_write'
  | 'lease_publish_delete';

export const SYNC_BUCKET_LIMITS: Record<SyncRateBucket, { userMax: number; ipMax: number }> = {
  meta_read: { userMax: 120, ipMax: 600 },
  chunk_read: { userMax: 180, ipMax: 900 },
  chunk_write: { userMax: 120, ipMax: 600 },
  lease_publish_delete: { userMax: 30, ipMax: 150 },
};

export interface SyncRateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

export async function syncRateBucketKey(
  dimension: 'user' | 'ip',
  bucket: SyncRateBucket,
  identifier: string
): Promise<string> {
  const hash = (await sha256Hex(`${dimension}:${bucket}:${identifier}`)).slice(0, 24);
  return `srl_${dimension}_${bucket}_${hash}`;
}

export async function checkAndIncrementSyncRateLimit(
  db: D1DatabaseLike,
  bucketId: string,
  maxAllowed: number,
  nowMs: number = Date.now(),
  windowMs: number = SYNC_RATE_WINDOW_MS
): Promise<SyncRateLimitResult> {
  const res = await db
    .prepare(
      `INSERT INTO sync_rate_limits (id, window_start, count)
       VALUES (?1, ?2, 1)
       ON CONFLICT(id) DO UPDATE SET
         count = CASE
           WHEN (?2 - sync_rate_limits.window_start) >= ?3 THEN 1
           ELSE sync_rate_limits.count + 1
         END,
         window_start = CASE
           WHEN (?2 - sync_rate_limits.window_start) >= ?3 THEN ?2
           ELSE sync_rate_limits.window_start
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

export async function enforceSyncRateLimits(params: {
  db: D1DatabaseLike;
  userId: string;
  ip: string;
  bucket: SyncRateBucket;
  nowMs?: number;
}): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  const nowMs = params.nowMs ?? Date.now();
  const limits = SYNC_BUCKET_LIMITS[params.bucket];

  // User-scoped limit (prevents device_id rotation bypass)
  const userKey = await syncRateBucketKey('user', params.bucket, params.userId);
  const userRes = await checkAndIncrementSyncRateLimit(params.db, userKey, limits.userMax, nowMs);
  if (!userRes.allowed) {
    return { allowed: false, retryAfterSeconds: userRes.retryAfterSeconds };
  }

  // Higher IP-scoped backstop (prevents shared-IP starvation of individual users)
  const ipKey = await syncRateBucketKey('ip', params.bucket, params.ip);
  const ipRes = await checkAndIncrementSyncRateLimit(params.db, ipKey, limits.ipMax, nowMs);
  if (!ipRes.allowed) {
    return { allowed: false, retryAfterSeconds: ipRes.retryAfterSeconds };
  }

  return { allowed: true };
}
