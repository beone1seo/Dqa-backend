import type { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { generateNumericCode, hmacSecret, safeEqualHex } from '../../utils/crypto.js';
import { OTP_LENGTH } from './auth.rules.js';
import { OtpModel, type OtpPurpose } from './models/otp.model.js';

/** OTP policy. */
export const OTP_POLICY = Object.freeze({
  ttlSeconds: 5 * 60,
  maxAttempts: 5,
  resendCooldownSeconds: 60,
  maxSendsPerHour: 5,
});

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** The purpose and user are part of the keyed hash, so a code is only valid for its own flow and account. */
const hashCode = (userId: Types.ObjectId, purpose: OtpPurpose, code: string) => hmacSecret('otp', purpose, userId.toString(), code);

const secondsUntil = (date: Date, now: number) => Math.max(0, Math.ceil((date.getTime() - now) / 1000));

export interface IssuedOtp {
  /** Plain code: only ever handed to the email template, never logged or returned to clients. */
  code: string;
  expiresInSeconds: number;
  resendAvailableInSeconds: number;
}

export class OtpThrottledError extends ApiError {
  constructor(retryAfterSeconds: number) {
    super(429, `يرجى الانتظار ${retryAfterSeconds} ثانية قبل طلب رمز جديد`, {
      code: 'OTP_RESEND_COOLDOWN',
      details: { retryAfterSeconds },
    });
  }
}

/**
 * Generates a new code for (user, purpose), replacing (and thereby invalidating) the previous one.
 * Enforces the resend cooldown and the hourly send cap.
 */
export async function issueOtp(userId: Types.ObjectId, purpose: OtpPurpose): Promise<IssuedOtp> {
  const now = Date.now();
  const existing = await OtpModel.findOne({ user: userId, purpose }).lean();

  let windowStartedAt = new Date(now);
  let sendsInWindow = 1;
  if (existing) {
    const cooldownEndsAt = existing.lastSentAt.getTime() + OTP_POLICY.resendCooldownSeconds * 1000;
    if (cooldownEndsAt > now) throw new OtpThrottledError(Math.ceil((cooldownEndsAt - now) / 1000));

    if (now - existing.windowStartedAt.getTime() < HOUR_MS) {
      if (existing.sendsInWindow >= OTP_POLICY.maxSendsPerHour) {
        throw new OtpThrottledError(Math.ceil((existing.windowStartedAt.getTime() + HOUR_MS - now) / 1000));
      }
      windowStartedAt = existing.windowStartedAt;
      sendsInWindow = existing.sendsInWindow + 1;
    }
  }

  const code = generateNumericCode(OTP_LENGTH);
  const expiresAt = new Date(now + OTP_POLICY.ttlSeconds * 1000);
  await OtpModel.updateOne(
    { user: userId, purpose },
    {
      $set: {
        codeHash: hashCode(userId, purpose, code),
        expiresAt,
        attempts: 0,
        consumedAt: null,
        lastSentAt: new Date(now),
        windowStartedAt,
        sendsInWindow,
        purgeAt: new Date(now + DAY_MS),
      },
    },
    { upsert: true },
  );

  return { code, expiresInSeconds: OTP_POLICY.ttlSeconds, resendAvailableInSeconds: OTP_POLICY.resendCooldownSeconds };
}

/** Called when the email carrying a freshly issued code could not be sent: the code is void and the user may retry at once. */
export async function revokeUndeliveredOtp(userId: Types.ObjectId, purpose: OtpPurpose): Promise<void> {
  await OtpModel.updateOne(
    { user: userId, purpose },
    { $set: { expiresAt: new Date(0), lastSentAt: new Date(0) }, $inc: { sendsInWindow: -1 } },
  );
}

export type OtpCheck =
  | { ok: true }
  | { ok: false; reason: 'missing' | 'expired' | 'used' | 'locked' }
  | { ok: false; reason: 'invalid'; remainingAttempts: number };

/**
 * Verifies and consumes a code. Single use and race-safe: the code is consumed with an atomic
 * conditional update, so two concurrent requests cannot both succeed.
 */
export async function verifyOtp(userId: Types.ObjectId, purpose: OtpPurpose, code: string): Promise<OtpCheck> {
  const now = new Date();
  const otp = await OtpModel.findOne({ user: userId, purpose });
  if (!otp) return { ok: false, reason: 'missing' };
  if (otp.consumedAt) return { ok: false, reason: 'used' };
  if (otp.attempts >= OTP_POLICY.maxAttempts) return { ok: false, reason: 'locked' };
  if (otp.expiresAt <= now) return { ok: false, reason: 'expired' };

  if (!safeEqualHex(otp.codeHash, hashCode(userId, purpose, code))) {
    const updated = await OtpModel.findOneAndUpdate(
      { _id: otp._id, consumedAt: null },
      { $inc: { attempts: 1 } },
      { new: true, projection: { attempts: 1 } },
    ).lean();
    const attempts = updated?.attempts ?? OTP_POLICY.maxAttempts;
    if (attempts >= OTP_POLICY.maxAttempts) return { ok: false, reason: 'locked' };
    return { ok: false, reason: 'invalid', remainingAttempts: OTP_POLICY.maxAttempts - attempts };
  }

  const consumed = await OtpModel.updateOne(
    { _id: otp._id, codeHash: otp.codeHash, consumedAt: null, attempts: { $lt: OTP_POLICY.maxAttempts }, expiresAt: { $gt: now } },
    { $set: { consumedAt: now } },
  );
  return consumed.modifiedCount === 1 ? { ok: true } : { ok: false, reason: 'used' };
}

/** Remaining validity / cooldown of the current code, for the OTP screens' countdowns. */
export async function getOtpTimers(userId: Types.ObjectId, purpose: OtpPurpose) {
  const now = Date.now();
  const otp = await OtpModel.findOne({ user: userId, purpose }).lean();
  if (!otp) return { expiresInSeconds: 0, resendAvailableInSeconds: 0 };
  const usable = !otp.consumedAt && otp.attempts < OTP_POLICY.maxAttempts;
  return {
    expiresInSeconds: usable ? secondsUntil(otp.expiresAt, now) : 0,
    resendAvailableInSeconds: secondsUntil(new Date(otp.lastSentAt.getTime() + OTP_POLICY.resendCooldownSeconds * 1000), now),
  };
}

/** Invalidates any outstanding code of this purpose (e.g. after the password was reset). */
export async function invalidateOtp(userId: Types.ObjectId, purpose: OtpPurpose, options: { session?: import('mongoose').ClientSession } = {}) {
  await OtpModel.updateOne({ user: userId, purpose, consumedAt: null }, { $set: { consumedAt: new Date() } }, options);
}
