import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit, type Options } from 'express-rate-limit';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Rate limiting for authentication endpoints.
 *
 * Two layers per sensitive operation:
 *  - IP limiter:      caps how much one client address can hammer an endpoint.
 *  - Account limiter: caps attempts against one account (email / phone), whatever the IP,
 *                     which stops distributed brute force on a single target.
 * In addition, the services enforce per-account state in MongoDB (OTP attempt counters, resend
 * cooldowns, login lockout), which survives restarts and works across instances.
 *
 * Note: the counters below use the in-memory store. When running more than one API instance,
 * plug a shared store (e.g. rate-limit-redis) into `store`.
 */
const MINUTE = 60_000;

function limiter(name: string, windowMs: number, limit: number, keyGenerator?: Options['keyGenerator']): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipFailedRequests: false,
    identifier: name,
    ...(keyGenerator && { keyGenerator }),
    handler: (_req, _res, next, options) => {
      next(ApiError.tooManyRequests('محاولات كثيرة جداً، يرجى الانتظار قليلاً ثم المحاولة مرة أخرى', Math.ceil(options.windowMs / 1000)));
    },
  });
}

const ip = (req: Request) => ipKeyGenerator(req.ip ?? 'unknown');

/** Normalized account identifier taken from the already-validated body. */
function accountKey(req: Request): string {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const identifier = body.identifier as { value?: unknown } | undefined;
  const value = body.email ?? identifier?.value ?? body.verificationToken;
  return typeof value === 'string' && value ? `acct:${value.toLowerCase()}` : `ip:${ip(req)}`;
}

// Looser limits in development so manual testing is not blocked; production values are the real policy.
const scale = env.isProduction ? 1 : 3;

export const rateLimiters = {
  register: { ip: limiter('register-ip', 60 * MINUTE, 10 * scale) },
  login: {
    ip: limiter('login-ip', 15 * MINUTE, 20 * scale),
    account: limiter('login-account', 15 * MINUTE, 10 * scale, accountKey),
  },
  verifyOtp: {
    ip: limiter('verify-otp-ip', 15 * MINUTE, 30 * scale),
    account: limiter('verify-otp-account', 15 * MINUTE, 15, accountKey),
  },
  resendOtp: {
    ip: limiter('resend-otp-ip', 60 * MINUTE, 15 * scale),
    account: limiter('resend-otp-account', 60 * MINUTE, 6, accountKey),
  },
  forgotPassword: {
    ip: limiter('forgot-ip', 60 * MINUTE, 10 * scale),
    account: limiter('forgot-account', 60 * MINUTE, 6, accountKey),
  },
  resetPassword: { ip: limiter('reset-ip', 15 * MINUTE, 10 * scale) },
  changePassword: { ip: limiter('change-password-ip', 15 * MINUTE, 10 * scale) },
  /** Deleting the signed-in user's own account. */
  deleteAccount: { ip: limiter('delete-account-ip', 15 * MINUTE, 10 * scale) },
  session: { ip: limiter('session-ip', 15 * MINUTE, 120 * scale) },
  /** The signed-in user's own profile: reading, and saving changes. */
  profile: { ip: limiter('profile-ip', 15 * MINUTE, 300 * scale) },
  profileWrites: { ip: limiter('profile-writes-ip', 15 * MINUTE, 30 * scale) },
  pushSubscriptions: { ip: limiter('push-subscriptions-ip', 15 * MINUTE, 30 * scale) },
  /** Inbox reads and actions (badge refresh, paging, mark read / delete). */
  inbox: { ip: limiter('inbox-ip', 15 * MINUTE, 600 * scale) },
  /** Real-time stream (re)connections: each tab / app reconnects about once per access-token lifetime. */
  inboxStream: { ip: limiter('inbox-stream-ip', 15 * MINUTE, 120 * scale) },
  /** Public service catalogue and health-check flow (read-only, loaded on every app / site visit). */
  catalog: { ip: limiter('catalog-ip', 15 * MINUTE, 900 * scale) },
  /** Calculator results (public, guests included): one request per "احسب". */
  calculate: { ip: limiter('calculate-ip', 15 * MINUTE, 300 * scale) },
  /** Admin Dashboard API (signed-in admins only). */
  admin: { ip: limiter('admin-ip', 15 * MINUTE, 1500 * scale) },
  adminUploads: { ip: limiter('admin-uploads-ip', 60 * MINUTE, 60 * scale) },
  /** Customer documents: list / details / rename / delete. */
  documents: { ip: limiter('documents-ip', 15 * MINUTE, 600 * scale) },
  /** Customer document uploads (each up to DOCUMENT_MAX_MB). */
  documentUploads: { ip: limiter('document-uploads-ip', 60 * MINUTE, 60 * scale) },
  /** Document file streams (view / download), customers and admins. */
  documentFiles: { ip: limiter('document-files-ip', 15 * MINUTE, 300 * scale) },
  /** Review requests: reading (list, details, summary). */
  reviews: { ip: limiter('reviews-ip', 15 * MINUTE, 600 * scale) },
  /** Review requests: creating, replying, adding documents, deciding on quotations. */
  reviewWrites: { ip: limiter('review-writes-ip', 60 * MINUTE, 60 * scale) },
  /** Contact form (open to guests): submissions. */
  contactSubmit: { ip: limiter('contact-submit-ip', 60 * MINUTE, 15 * scale) },
  /** The customer's own conversations: reading, and follow-up messages. */
  contact: { ip: limiter('contact-ip', 15 * MINUTE, 600 * scale) },
  contactReplies: { ip: limiter('contact-replies-ip', 60 * MINUTE, 60 * scale) },
};
