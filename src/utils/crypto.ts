import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';

/** Cryptographically random numeric code, e.g. "042817". */
export function generateNumericCode(length: number): string {
  return String(randomInt(0, 10 ** length)).padStart(length, '0');
}

/** Opaque URL-safe random token (refresh tokens, reset grants, verification tokens). */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** SHA-256 of a high-entropy token. Enough for random tokens (no brute force possible). */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Keyed hash for low-entropy secrets such as 6-digit OTPs. A plain hash of a 6-digit code could
 * be reversed offline in milliseconds; the server-side secret (OTP_HASH_SECRET) prevents that.
 */
export function hmacSecret(...parts: string[]): string {
  return createHmac('sha256', env.auth.otpHashSecret).update(parts.join(':')).digest('hex');
}

/** Constant-time comparison of two hex digests. */
export function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

/** "mohamed@gmail.com" -> "m***@gmail.com" (for display; never used for lookups). */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}
