/**
 * syncErrorClassifier.ts - Centralized Error Classification & Backoff Calculation (Phase 5.6)
 *
 * Classifies sync errors into actionable categories (retryable, terminal, conflict,
 * auth_required, ambiguous, local_db) and computes bounded jittered backoff with Retry-After support.
 */

export type SyncErrorCategory =
  | 'transient_network'
  | 'dns_socket_connection'
  | 'request_timeout'
  | 'rate_limited'
  | 'server_error'
  | 'auth_expired'
  | 'permission_ownership'
  | 'stale_revision_fencing'
  | 'manifest_checksum_mismatch'
  | 'missing_incomplete_remote'
  | 'invalid_request_permanent'
  | 'protocol_incompatible'
  | 'ambiguous_publish'
  | 'sqlite_failure';

export type SyncErrorDisposition =
  | 'retryable'
  | 'terminal'
  | 'conflict'
  | 'auth_required'
  | 'protocol_incompatible'
  | 'ambiguous'
  | 'local_db';

export interface ClassifiedSyncError {
  category: SyncErrorCategory;
  disposition: SyncErrorDisposition;
  httpStatus: number;
  code: string;
  retryAfterMs: number | null;
  message: string;
}

export class SyncTimeoutError extends Error {
  public readonly operation: string;
  public readonly timeoutMs: number;
  constructor(operation: string, timeoutMs: number) {
    super(`Sync operation "${operation}" timed out after ${timeoutMs}ms`);
    this.name = 'SyncTimeoutError';
    this.operation = operation;
    this.timeoutMs = timeoutMs;
  }
}

export function parseRetryAfterMs(errOrRes: any, nowMs: number = Date.now()): number | null {
  if (!errOrRes || typeof errOrRes !== 'object') return null;

  const rawNumeric =
    errOrRes.retryAfterMs ??
    errOrRes.body?.retryAfterMs ??
    errOrRes.retryAfter ??
    errOrRes.body?.retryAfter;

  if (typeof rawNumeric === 'number' && Number.isFinite(rawNumeric) && rawNumeric > 0) {
    // Values under 1000 passed as `retryAfter` (not `retryAfterMs`) are treated as seconds
    if (errOrRes.retryAfterMs !== undefined || errOrRes.body?.retryAfterMs !== undefined) {
      return Math.min(300_000, Math.round(rawNumeric));
    }
    return Math.min(300_000, Math.round(rawNumeric * 1000));
  }

  const headers = errOrRes.headers || errOrRes.response?.headers || errOrRes.body?.headers;
  let headerVal: string | null = null;
  if (headers) {
    if (typeof headers.get === 'function') {
      headerVal = headers.get('retry-after') || headers.get('Retry-After');
    } else if (typeof headers === 'object') {
      headerVal = headers['retry-after'] ?? headers['Retry-After'] ?? null;
    }
  }

  if (typeof headerVal === 'string' && headerVal.trim().length > 0) {
    const trimmed = headerVal.trim();
    const asSeconds = Number(trimmed);
    if (Number.isFinite(asSeconds) && asSeconds > 0) {
      return Math.min(300_000, Math.round(asSeconds * 1000));
    }
    const asDate = Date.parse(trimmed);
    if (Number.isFinite(asDate) && asDate > nowMs) {
      return Math.min(300_000, asDate - nowMs);
    }
  }

  return null;
}

export function classifySyncError(
  errOrRes: any,
  context?: { phase?: 'publish' | 'lease' | 'upload_chunks' | 'download' | 'delete' | 'reconcile' | 'general' }
): ClassifiedSyncError {
  const phase = context?.phase ?? 'general';
  const httpStatus = Number(
    errOrRes?.statusCode ?? errOrRes?.code ?? errOrRes?.status ?? 0
  ) || 0;
  const code = String(
    errOrRes?.body?.code ?? errOrRes?.type ?? errOrRes?.code ?? ''
  ).toLowerCase();
  const message = String(
    errOrRes?.body?.error ?? errOrRes?.message ?? (typeof errOrRes === 'string' ? errOrRes : 'Unknown sync error')
  );
  const lower = message.toLowerCase();
  const retryAfterMs = parseRetryAfterMs(errOrRes);

  // 1. Local SQLite failures (never acknowledge cloud work)
  if (
    code.startsWith('sqlite_') ||
    lower.includes('sqlite') ||
    lower.includes('database is locked') ||
    lower.includes('database connection is not open')
  ) {
    return {
      category: 'sqlite_failure',
      disposition: 'local_db',
      httpStatus,
      code,
      retryAfterMs: null,
      message,
    };
  }

  // 2. Request timeouts
  if (
    errOrRes instanceof SyncTimeoutError ||
    errOrRes?.name === 'SyncTimeoutError' ||
    errOrRes?.name === 'AbortError' ||
    httpStatus === 408 ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return {
      category: phase === 'publish' ? 'ambiguous_publish' : 'request_timeout',
      disposition: phase === 'publish' ? 'ambiguous' : 'retryable',
      httpStatus,
      code,
      retryAfterMs,
      message,
    };
  }

  // 3. Ownership / permission failures (terminal, never retry indefinitely)
  if (
    lower.includes('access denied:') ||
    lower.includes('ownership mismatch:') ||
    lower.includes('ownership error:') ||
    httpStatus === 403 ||
    code.includes('forbidden') ||
    code.includes('user_blocked')
  ) {
    return {
      category: 'permission_ownership',
      disposition: 'terminal',
      httpStatus,
      code,
      retryAfterMs: null,
      message,
    };
  }

  // 3.5. Protocol version incompatibility (must not retry indefinitely or trigger auth recovery)
  if (
    httpStatus === 426 ||
    code === 'sync_protocol_version_required' ||
    code === 'sync_protocol_upgrade_required' ||
    code === 'sync_protocol_unsupported' ||
    code === 'invalid_sync_protocol_version' ||
    code === 'unsupported_protocol_version'
  ) {
    return {
      category: 'protocol_incompatible',
      disposition: 'protocol_incompatible',
      httpStatus: httpStatus || 426,
      code,
      retryAfterMs: null,
      message,
    };
  }

  // 4. Authentication expiry / invalid session
  if (
    httpStatus === 401 ||
    code === 'user_session_not_found' ||
    code === 'user_unauthorized' ||
    code === 'general_unauthorized_scope' ||
    lower.includes('verified cloud account required')
  ) {
    return {
      category: 'auth_expired',
      disposition: 'auth_required',
      httpStatus,
      code,
      retryAfterMs: null,
      message,
    };
  }

  // 5. Rate limiting (HTTP 429)
  if (httpStatus === 429 || code.includes('rate_limit') || code.includes('too_many_requests')) {
    return {
      category: 'rate_limited',
      disposition: 'retryable',
      httpStatus: httpStatus || 429,
      code,
      retryAfterMs: retryAfterMs ?? 5000,
      message,
    };
  }

  // 6. Stale revision / fencing conflicts
  if (
    httpStatus === 409 &&
    (code === 'stale_base_revision' ||
      code === 'lease_fenced' ||
      code === 'revision_conflict' ||
      code === 'stale_fence_epoch' ||
      code === 'already_published' ||
      code === 'lease_held_by_other_device')
  ) {
    return {
      category: 'stale_revision_fencing',
      disposition: 'conflict',
      httpStatus,
      code,
      retryAfterMs: null,
      message,
    };
  }

  // 7. Manifest / checksum / integrity mismatches
  if (
    code === 'manifest_mismatch' ||
    lower.includes('checksum mismatch') ||
    lower.includes('totalchunks mismatch') ||
    lower.includes('integrity failed')
  ) {
    return {
      category: 'manifest_checksum_mismatch',
      disposition: 'conflict',
      httpStatus,
      code,
      retryAfterMs: null,
      message,
    };
  }

  // 8. Missing or incomplete remote data (context-sensitive)
  const isIncompleteSnapshotError =
    lower.includes('missing or invalid headchecksum') ||
    lower.includes('missing or invalid totalchunks') ||
    lower.includes('no snapshot chunks found') ||
    lower.includes('chunk count mismatch');

  if (isIncompleteSnapshotError) {
    return {
      category: 'missing_incomplete_remote',
      disposition: 'retryable',
      httpStatus: httpStatus || 404,
      code,
      retryAfterMs: null,
      message,
    };
  }

  if (httpStatus === 404 || code.includes('not_found')) {
    let disposition: SyncErrorDisposition = 'retryable';
    if (phase === 'delete') {
      // Expected absence: remote project is already gone or was never published
      disposition = 'terminal';
    } else if (phase === 'reconcile') {
      // Remote project row absent during ambiguous publish reconciliation -> publish did not commit
      disposition = 'retryable';
    } else if (phase === 'download') {
      // Chunk-level 404 during download is incomplete remote snapshot (retryable),
      // whereas missing remote project head is terminal.
      const isChunkMissing = lower.includes('chunk');
      disposition = isChunkMissing ? 'retryable' : 'terminal';
    } else if (phase === 'lease' || phase === 'upload_chunks' || phase === 'publish') {
      // Unexpected missing project/lease/endpoint during upload pipeline must not retry forever
      disposition = 'terminal';
    }

    return {
      category: 'missing_incomplete_remote',
      disposition,
      httpStatus: httpStatus || 404,
      code,
      retryAfterMs: null,
      message,
    };
  }

  // 9. Permanent client/validation errors (4xx except 401/403/404/408/409/429)
  if (
    (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 409) ||
    code.includes('invalid_structure') ||
    code.includes('argument_invalid')
  ) {
    return {
      category: 'invalid_request_permanent',
      disposition: 'terminal',
      httpStatus,
      code,
      retryAfterMs: null,
      message,
    };
  }

  // 10. HTTP 5xx server failures
  if (httpStatus >= 500 && httpStatus < 600) {
    return {
      category: phase === 'publish' ? 'ambiguous_publish' : 'server_error',
      disposition: phase === 'publish' ? 'ambiguous' : 'retryable',
      httpStatus,
      code,
      retryAfterMs,
      message,
    };
  }

  // 11. DNS / socket / connection failures
  if (
    code === 'enotfound' ||
    code === 'econnrefused' ||
    code === 'econnreset' ||
    code === 'ehostunreach' ||
    code === 'epipe' ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('econnreset') ||
    lower.includes('socket') ||
    lower.includes('dns')
  ) {
    return {
      category: phase === 'publish' ? 'ambiguous_publish' : 'dns_socket_connection',
      disposition: phase === 'publish' ? 'ambiguous' : 'retryable',
      httpStatus,
      code,
      retryAfterMs: null,
      message,
    };
  }

  // 12. Transient network / fallback
  if (phase === 'publish') {
    return {
      category: 'ambiguous_publish',
      disposition: 'ambiguous',
      httpStatus,
      code,
      retryAfterMs,
      message,
    };
  }

  return {
    category: 'transient_network',
    disposition: 'retryable',
    httpStatus,
    code,
    retryAfterMs,
    message,
  };
}

export function computeBackoffMs(
  retryCount: number,
  options?: {
    baseMs?: number;
    maxMs?: number;
    retryAfterMs?: number | null;
    jitterFactor?: number;
    randomFn?: () => number;
  }
): number {
  const baseMs = options?.baseMs ?? 1000;
  const maxMs = options?.maxMs ?? 60_000;
  const jitterFactor = options?.jitterFactor ?? 0.25;
  const rand = options?.randomFn ?? Math.random;

  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, retryCount)));
  const jitterSpan = exp * jitterFactor;
  const jittered = exp + (rand() * 2 - 1) * jitterSpan;
  const bounded = Math.max(250, Math.min(maxMs, Math.round(jittered)));

  if (typeof options?.retryAfterMs === 'number' && options.retryAfterMs > 0) {
    return Math.min(300_000, Math.max(bounded, Math.round(options.retryAfterMs)));
  }

  return bounded;
}
