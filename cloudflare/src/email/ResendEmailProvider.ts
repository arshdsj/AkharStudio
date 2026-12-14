import { EmailDeliveryProvider, EmailDeliveryResult, OtpEmailRequest } from './EmailDeliveryProvider';
import { renderOtpEmail } from './otpEmailTemplate';

export const RESEND_API_ENDPOINT = 'https://api.resend.com/emails';
const DEFAULT_TIMEOUT_MS = 10_000;
const VISIBLE_ASCII_RE = /^[\x21-\x7E]+$/;

export type ResendDiagnosticCategory =
  | 'invalid_request_header'
  | 'request_timeout'
  | 'fetch_exception'
  | 'http_429'
  | 'http_5xx'
  | 'http_4xx'
  | 'response_parse_error'
  | 'missing_message_id';

export interface ResendDiagnosticEvent {
  type: 'email_delivery_diagnostic';
  provider: 'resend';
  category: ResendDiagnosticCategory;
  httpStatus?: number;
  errorName?: string;
  durationMs: number;
  hasMessageId: boolean;
  responseParsed?: boolean;
}

export interface ResendEmailProviderOptions {
  apiKey: string;
  from: string;
  endpoint?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  onDiagnostic?: (event: ResendDiagnosticEvent) => void;
}

function sanitizeErrorName(err: unknown): string {
  const raw = err instanceof Error ? err.name : typeof err;
  return /^[A-Za-z0-9_.-]{1,64}$/.test(raw) ? raw : 'UnknownError';
}

export function validateResendApiKey(rawApiKey: unknown): string {
  if (typeof rawApiKey !== 'string') {
    throw new Error('ResendEmailProvider requires a non-empty RESEND_API_KEY.');
  }
  const trimmed = rawApiKey.trim();
  if (!trimmed) {
    throw new Error('ResendEmailProvider requires a non-empty RESEND_API_KEY.');
  }
  if (rawApiKey !== trimmed || !VISIBLE_ASCII_RE.test(trimmed)) {
    throw new Error('ResendEmailProvider RESEND_API_KEY contains invalid HTTP header characters.');
  }
  if (!trimmed.startsWith('re_') || trimmed.length <= 3) {
    throw new Error('ResendEmailProvider requires a valid RESEND_API_KEY starting with "re_".');
  }
  return trimmed;
}

/**
 * ResendEmailProvider - Direct HTTPS transactional OTP delivery via Resend.
 *
 * Uses zero vendor SDK dependencies, enforces 10s timeouts, sends
 * `Idempotency-Key` on every submission, and maps 429/5xx/timeouts/network
 * errors to `ambiguous_timeout` so potentially delivered OTPs are never
 * unsafely replaced.
 */
export class ResendEmailProvider implements EmailDeliveryProvider {
  private readonly apiKey: string;
  private readonly from: string;
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly onDiagnostic: (event: ResendDiagnosticEvent) => void;

  constructor(options: ResendEmailProviderOptions) {
    const apiKey = validateResendApiKey(options.apiKey);
    const from = options.from?.trim();
    if (!from || !from.includes('@') || !/^[\x20-\x7E]+$/.test(from)) {
      throw new Error('ResendEmailProvider requires a valid EMAIL_FROM address.');
    }
    const endpoint = options.endpoint ?? RESEND_API_ENDPOINT;
    let parsed: URL;
    try {
      parsed = new URL(endpoint);
    } catch {
      throw new Error('Invalid Resend API endpoint URL.');
    }
    if (parsed.protocol !== 'https:') {
      throw new Error('Resend API endpoint must use HTTPS.');
    }

    this.apiKey = apiKey;
    this.from = from;
    this.endpoint = endpoint;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchFn =
      options.fetchFn ??
      ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
    this.onDiagnostic =
      options.onDiagnostic ??
      ((event) => {
        console.error(JSON.stringify(event));
      });
  }

  private emitDiagnostic(event: Omit<ResendDiagnosticEvent, 'type' | 'provider'>): void {
    this.onDiagnostic({
      type: 'email_delivery_diagnostic',
      provider: 'resend',
      ...event,
    });
  }

  public async sendOtpEmail(params: OtpEmailRequest): Promise<EmailDeliveryResult> {
    const startedAtMs = Date.now();
    const idempotencyKey = params.idempotencyKey;
    if (typeof idempotencyKey !== 'string' || !VISIBLE_ASCII_RE.test(idempotencyKey)) {
      this.emitDiagnostic({
        category: 'invalid_request_header',
        durationMs: Math.max(0, Date.now() - startedAtMs),
        hasMessageId: false,
      });
      return {
        outcome: 'definitive_failure',
        error: 'Invalid email request header configuration.',
      };
    }

    const rendered = renderOtpEmail(params);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const requestHeaders = {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      };
      try {
        new Headers(requestHeaders);
      } catch (headerErr) {
        this.emitDiagnostic({
          category: 'invalid_request_header',
          errorName: sanitizeErrorName(headerErr),
          durationMs: Math.max(0, Date.now() - startedAtMs),
          hasMessageId: false,
        });
        return {
          outcome: 'definitive_failure',
          error: 'Invalid email request header configuration.',
        };
      }

      const response = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify({
          from: this.from,
          to: [params.to],
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
        }),
        signal: controller.signal,
      });

      let parsedBody: any = null;
      let responseParsed = false;
      try {
        parsedBody = await response.json();
        responseParsed = true;
      } catch {
        parsedBody = null;
        responseParsed = false;
      }

      const durationMs = Math.max(0, Date.now() - startedAtMs);

      if (response.ok) {
        const messageId =
          typeof parsedBody?.id === 'string' && parsedBody.id.trim().length > 0
            ? parsedBody.id.trim()
            : undefined;
        if (!responseParsed) {
          this.emitDiagnostic({
            category: 'response_parse_error',
            httpStatus: response.status,
            durationMs,
            hasMessageId: false,
            responseParsed: false,
          });
        } else if (!messageId) {
          this.emitDiagnostic({
            category: 'missing_message_id',
            httpStatus: response.status,
            durationMs,
            hasMessageId: false,
            responseParsed: true,
          });
        }
        return {
          outcome: 'delivered',
          messageId,
        };
      }

      // 429 rate-limit and 5xx outages may resolve ambiguously or be transient;
      // preserve lock cooldown and ambiguous state rather than discarding a potentially sent OTP.
      if (response.status === 429 || response.status >= 500) {
        this.emitDiagnostic({
          category: response.status === 429 ? 'http_429' : 'http_5xx',
          httpStatus: response.status,
          durationMs,
          hasMessageId: false,
          responseParsed,
        });
        return {
          outcome: 'ambiguous_timeout',
          error: `Email provider temporary failure (HTTP ${response.status}).`,
        };
      }

      // Definitive 4xx rejection (excluding 429)
      this.emitDiagnostic({
        category: 'http_4xx',
        httpStatus: response.status,
        durationMs,
        hasMessageId: false,
        responseParsed,
      });
      return {
        outcome: 'definitive_failure',
        error: `Email provider rejected request (HTTP ${response.status}).`,
      };
    } catch (err: any) {
      const isAbort = err?.name === 'AbortError';
      this.emitDiagnostic({
        category: isAbort ? 'request_timeout' : 'fetch_exception',
        errorName: sanitizeErrorName(err),
        durationMs: Math.max(0, Date.now() - startedAtMs),
        hasMessageId: false,
      });
      return {
        outcome: 'ambiguous_timeout',
        error: isAbort
          ? 'Email provider request timed out.'
          : 'Email provider network error.',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
