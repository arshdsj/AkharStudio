import { MigrationTargetDb, TargetIdentity } from './types';

export interface RemoteD1Config {
  identity: TargetIdentity;
  accountId: string;
  databaseId: string;
  apiToken: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
  maxReadRetries?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const MAX_D1_REQUEST_BYTES = 900 * 1024; // Safety margin under 1 MB

interface CfD1MetaResponse {
  success: boolean;
  result?: { uuid?: string; name?: string };
  errors?: Array<{ code?: number; message?: string }>;
}

interface CfD1QueryResponse<T = Record<string, unknown>> {
  success: boolean;
  result?: Array<{ success?: boolean; results?: T[] }>;
  errors?: Array<{ code?: number; message?: string }>;
}

export class RemoteD1MigrationTarget implements MigrationTargetDb {
  public readonly identity: TargetIdentity;
  public readonly targetName: string;
  public readonly isProduction: boolean;
  private identityVerified = false;

  private readonly apiBase: string;
  private readonly timeoutMs: number;
  private readonly maxReadRetries: number;
  private readonly fetcher: typeof fetch;

  constructor(private readonly cfg: RemoteD1Config) {
    if (!cfg.accountId || !cfg.databaseId || !cfg.apiToken) {
      throw new Error('RemoteD1MigrationTarget requires accountId, databaseId, and apiToken.');
    }
    this.identity = {
      ...cfg.identity,
      accountId: cfg.accountId,
      databaseId: cfg.databaseId,
    };
    this.targetName = this.identity.targetName;
    this.isProduction = this.identity.environment === 'production';
    this.apiBase = (cfg.apiBaseUrl || DEFAULT_CF_API_BASE).replace(/\/+$/, '');
    this.timeoutMs = cfg.timeoutMs ?? 15_000;
    this.maxReadRetries = cfg.maxReadRetries ?? 2;
    this.fetcher = cfg.fetchImpl || fetch;
  }

  private async requestWithTimeout(path: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetcher(`${this.apiBase}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.cfg.apiToken}`,
          'Content-Type': 'application/json',
          ...(init.headers || {}),
        },
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(`Cloudflare D1 API request timed out after ${this.timeoutMs}ms (ambiguous outcome).`);
      }
      throw new Error('Cloudflare D1 API network failure (ambiguous outcome).');
    } finally {
      clearTimeout(timer);
    }
  }

  public async verifyTargetIdentity(): Promise<void> {
    const res = await this.requestWithTimeout(
      `/accounts/${encodeURIComponent(this.cfg.accountId)}/d1/database/${encodeURIComponent(this.cfg.databaseId)}`,
      { method: 'GET' }
    );
    if (!res.ok) {
      throw new Error(`D1 target identity check failed with HTTP ${res.status}.`);
    }
    const data = (await res.json()) as CfD1MetaResponse;
    if (!data.success || !data.result) {
      throw new Error('D1 target identity response was unsuccessful.');
    }
    if (data.result.uuid !== this.cfg.databaseId || data.result.name !== this.targetName) {
      throw new Error(
        `D1 target identity mismatch: expected ${this.targetName} (${this.cfg.databaseId}), got ${data.result.name} (${data.result.uuid}).`
      );
    }
    this.identityVerified = true;
  }

  async executeBatch(statements: Array<{ sql: string; params: unknown[] }>): Promise<void> {
    if (!this.identityVerified) {
      await this.verifyTargetIdentity();
    }
    if (statements.length === 0) return;

    for (const stmt of statements) {
      const bodyStr = JSON.stringify({ sql: stmt.sql, params: stmt.params });
      if (Buffer.byteLength(bodyStr, 'utf8') > MAX_D1_REQUEST_BYTES) {
        throw new Error(
          `D1 statement payload exceeds safe ${MAX_D1_REQUEST_BYTES}-byte request limit.`
        );
      }

      const res = await this.requestWithTimeout(
        `/accounts/${encodeURIComponent(this.cfg.accountId)}/d1/database/${encodeURIComponent(this.cfg.databaseId)}/query`,
        { method: 'POST', body: bodyStr }
      );

      if (res.status === 429) {
        throw new Error('Cloudflare D1 rate limit (HTTP 429) during write; safe to resume from checkpoint.');
      }
      if (res.status >= 500) {
        throw new Error(
          `Cloudflare D1 write returned HTTP ${res.status} (ambiguous outcome; resume with conflict check).`
        );
      }
      if (!res.ok) {
        throw new Error(`Cloudflare D1 write rejected with HTTP ${res.status}.`);
      }

      const data = (await res.json()) as CfD1QueryResponse;
      if (!data.success || data.result?.[0]?.success === false) {
        throw new Error('Cloudflare D1 write query returned unsuccessful status.');
      }
    }
  }

  async queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const bodyStr = JSON.stringify({ sql, params });
    let lastErr: Error | null = null;

    for (let attempt = 0; attempt <= this.maxReadRetries; attempt++) {
      try {
        const res = await this.requestWithTimeout(
          `/accounts/${encodeURIComponent(this.cfg.accountId)}/d1/database/${encodeURIComponent(this.cfg.databaseId)}/query`,
          { method: 'POST', body: bodyStr }
        );
        if ((res.status === 429 || res.status >= 500) && attempt < this.maxReadRetries) {
          continue;
        }
        if (!res.ok) {
          throw new Error(`Cloudflare D1 read failed with HTTP ${res.status}.`);
        }
        const data = (await res.json()) as CfD1QueryResponse<T>;
        if (!data.success || !data.result?.[0]) {
          throw new Error('Cloudflare D1 read returned unsuccessful response.');
        }
        return data.result[0].results || [];
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        if (attempt >= this.maxReadRetries) break;
      }
    }

    throw lastErr || new Error('Cloudflare D1 read failed.');
  }
}
