/**
 * crypto.ts - Web Crypto helpers for passwordless OTP auth & sessions.
 *
 * - Uniform 6-digit OTP generation (000000-999999) via rejection sampling (zero modulo bias).
 * - CSPRNG 128-bit lock tokens & 32-byte session tokens.
 * - HMAC-SHA256 & SHA-256 digests.
 * - Constant-time comparison using Workers `crypto.subtle.timingSafeEqual` with safe fallback.
 */

const textEncoder = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function generateRandomHex(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

export function generateSessionToken(): string {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return `ak_sess_${bytesToBase64Url(buf)}`;
}

/**
 * Generates a uniform 6-digit numerical OTP in "000000".."999999"
 * using rejection sampling over 32-bit unsigned integers (zero modulo bias).
 */
export function generateSixDigitOtp(): string {
  const MAX_MULTIPLE = 4_294_000_000; // floor(2^32 / 1_000_000) * 1_000_000
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    const val = buf[0];
    if (val < MAX_MULTIPLE) {
      return String(val % 1_000_000).padStart(6, '0');
    }
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  const subtleAny = crypto.subtle as unknown as {
    timingSafeEqual?: (x: BufferSource, y: BufferSource) => boolean;
  };
  if (typeof subtleAny.timingSafeEqual === 'function') {
    return subtleAny.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function timingSafeEqualHex(aHex: string, bHex: string): boolean {
  const a = hexToBytes(aHex);
  const b = hexToBytes(bHex);
  if (!a || !b) return false;
  return constantTimeEqualBytes(a, b);
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = textEncoder.encode(a);
  const bb = textEncoder.encode(b);
  return constantTimeEqualBytes(ab, bb);
}
