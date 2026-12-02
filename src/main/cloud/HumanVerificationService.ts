/**
 * HumanVerificationService.ts - Self-Hosted ALTCHA-Compatible Proof-of-Work Verification
 *
 * Generates HMAC-SHA256 signed PoW challenges and verifies submitted solutions
 * server/main-process-side with single-use replay protection, expiration,
 * honeypot rejection, and minimum elapsed-time validation.
 *
 * Secret HMAC key is strictly confined to the main process / server environment
 * and is never exposed to the renderer bundle.
 */

import crypto from 'crypto';

export interface HumanChallenge {
  challengeId?: string;
  algorithm: 'SHA-256';
  challenge: string;
  salt: string;
  maxnumber: number;
  signature: string;
  expiresAt: number;
}

export interface HumanSolutionPayload {
  algorithm: 'SHA-256';
  challenge: string;
  number: number;
  salt: string;
  signature: string;
  expiresAt: number;
}

export interface HumanVerifyInput {
  humanToken?: string | null;
  hp?: string;
  elapsedMs?: number;
}

export interface HumanVerifyResult {
  valid: boolean;
  code?: 'missing' | 'invalid' | 'expired' | 'reused' | 'bot_detected';
  error?: string;
}

const DEFAULT_MAX_NUMBER = 20_000;
const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MIN_ELAPSED_MS = 1_500; // 1.5s minimum human interaction time

export class HumanVerificationService {
  private readonly hmacKey: string;
  private readonly maxNumber: number;
  private readonly ttlMs: number;
  private readonly minElapsedMs: number;
  private readonly usedChallenges: Map<string, number> = new Map();

  constructor(options?: {
    hmacKey?: string;
    maxNumber?: number;
    ttlMs?: number;
    minElapsedMs?: number;
  }) {
    this.hmacKey =
      options?.hmacKey ||
      process.env.ALTCHA_HMAC_KEY ||
      crypto.randomBytes(32).toString('hex');
    this.maxNumber = options?.maxNumber ?? DEFAULT_MAX_NUMBER;
    this.ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
    this.minElapsedMs = options?.minElapsedMs ?? MIN_ELAPSED_MS;
  }

  public createChallenge(): HumanChallenge {
    this.pruneExpired();

    const salt = crypto.randomBytes(12).toString('hex');
    const secretNumber = crypto.randomInt(100, this.maxNumber);
    const expiresAt = Date.now() + this.ttlMs;
    const challenge = crypto
      .createHash('sha256')
      .update(`${salt}${secretNumber}`)
      .digest('hex');

    const signature = this.signChallenge(challenge, salt, this.maxNumber, expiresAt);

    return {
      algorithm: 'SHA-256',
      challenge,
      salt,
      maxnumber: this.maxNumber,
      signature,
      expiresAt,
    };
  }

  public verifySolution(input: HumanVerifyInput): HumanVerifyResult {
    this.pruneExpired();

    // Layer 1: Honeypot check
    if (typeof input.hp === 'string' && input.hp.trim().length > 0) {
      return {
        valid: false,
        code: 'bot_detected',
        error: 'human_check_required',
      };
    }

    // Layer 2: Minimum time-to-submit check (reject missing, non-finite, or implausibly fast submissions)
    if (
      typeof input.elapsedMs !== 'number' ||
      !Number.isFinite(input.elapsedMs) ||
      input.elapsedMs < this.minElapsedMs
    ) {
      return {
        valid: false,
        code: 'bot_detected',
        error: 'human_check_required',
      };
    }

    // Layer 3: Token presence & parsing
    if (!input.humanToken || typeof input.humanToken !== 'string') {
      return {
        valid: false,
        code: 'missing',
        error: 'human_check_required',
      };
    }

    let payload: HumanSolutionPayload;
    try {
      const raw = input.humanToken.trim();
      const jsonStr = raw.startsWith('{')
        ? raw
        : Buffer.from(raw, 'base64').toString('utf8');
      payload = JSON.parse(jsonStr) as HumanSolutionPayload;
    } catch {
      return {
        valid: false,
        code: 'invalid',
        error: 'human_check_required',
      };
    }

    if (
      !payload ||
      payload.algorithm !== 'SHA-256' ||
      typeof payload.challenge !== 'string' ||
      typeof payload.salt !== 'string' ||
      typeof payload.signature !== 'string' ||
      typeof payload.number !== 'number' ||
      typeof payload.expiresAt !== 'number' ||
      !Number.isInteger(payload.number) ||
      payload.number < 0 ||
      payload.number > this.maxNumber
    ) {
      return {
        valid: false,
        code: 'invalid',
        error: 'human_check_required',
      };
    }

    // Check expiration
    if (Date.now() > payload.expiresAt) {
      return {
        valid: false,
        code: 'expired',
        error: 'human_check_required',
      };
    }

    // Check single-use replay protection
    if (this.usedChallenges.has(payload.challenge)) {
      return {
        valid: false,
        code: 'reused',
        error: 'human_check_required',
      };
    }

    // Verify HMAC signature (timing-safe)
    const expectedSig = this.signChallenge(
      payload.challenge,
      payload.salt,
      this.maxNumber,
      payload.expiresAt
    );

    const sigBuf = Buffer.from(payload.signature, 'hex');
    const expectedBuf = Buffer.from(expectedSig, 'hex');
    if (
      sigBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expectedBuf)
    ) {
      return {
        valid: false,
        code: 'invalid',
        error: 'human_check_required',
      };
    }

    // Verify PoW solution hash
    const computedHash = crypto
      .createHash('sha256')
      .update(`${payload.salt}${payload.number}`)
      .digest('hex');

    if (computedHash !== payload.challenge) {
      return {
        valid: false,
        code: 'invalid',
        error: 'human_check_required',
      };
    }

    // Consume challenge so it cannot be reused
    this.usedChallenges.set(payload.challenge, payload.expiresAt);

    return { valid: true };
  }

  private signChallenge(
    challenge: string,
    salt: string,
    maxnumber: number,
    expiresAt: number
  ): string {
    return crypto
      .createHmac('sha256', this.hmacKey)
      .update(`${challenge}:${salt}:${maxnumber}:${expiresAt}`)
      .digest('hex');
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [key, exp] of this.usedChallenges.entries()) {
      if (now > exp) {
        this.usedChallenges.delete(key);
      }
    }
  }
}
