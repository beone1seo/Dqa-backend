import 'dotenv/config';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createLogger } from '../utils/logger.js';

/**
 * Validates and exposes environment variables.
 * The process fails fast at startup if a required variable is missing or invalid.
 */
const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined));

const booleanString = z
  .enum(['true', 'false', ''])
  .optional()
  .transform((value) => (value === 'true' ? true : value === 'false' ? false : undefined));

const secret = (name: string) =>
  z.string().trim().min(32, `${name} must be at least 32 characters (use a long random string)`);

/** Splits the comma-separated WEB_URL into origins without trailing slashes. */
function parseOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().default(5000),
    MONGO_URI: z
      .string()
      .trim()
      .min(1, 'MONGO_URI is required')
      .refine((uri) => !/<[^>]+>/.test(uri), 'MONGO_URI still contains a placeholder such as <db_password>'),
    WEB_URL: z.string().trim().default(''),
    /** Public website origin used in the sitemap's absolute URLs. Default: the first WEB_URL origin. */
    SITE_URL: z.string().trim().default(''),
    // Reverse proxies in front of the app. Unset: 1 in production (Hostinger and most hosts use one), else 0.
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).optional(),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).optional(),

    // Authentication
    JWT_ACCESS_SECRET: secret('JWT_ACCESS_SECRET'),
    OTP_HASH_SECRET: secret('OTP_HASH_SECRET'),
    ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
    COOKIE_SECURE: booleanString,

    // Email (SMTP)
    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: booleanString,
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    EMAIL_FROM: optionalString,
    EMAIL_DEV_OUTBOX_DIR: optionalString,
    /** Monitored mailbox for replies to automatic emails (optional; the sender address otherwise). */
    EMAIL_REPLY_TO: optionalString,

    // Web Push (VAPID). Optional: without them the push endpoints answer 503.
    VAPID_PUBLIC_KEY: optionalString,
    VAPID_PRIVATE_KEY: optionalString,
    VAPID_SUBJECT: optionalString,

    // Admin uploads (service images). Optional: defaults to ./uploads next to the running app.
    UPLOADS_DIR: optionalString,

    // Customer documents (private files, never served statically). Defaults to ./private-documents
    // next to the running app (development only): in production it must be an absolute path to a
    // persistent folder OUTSIDE the deployed app folder, or uploads are refused (see env.documents).
    DOCUMENTS_DIR: optionalString,
    /** Largest accepted customer document, in megabytes. */
    DOCUMENT_MAX_MB: z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().int().min(1).max(50).default(10)),

    // Server-side 301 redirects of old service / page addresses: absolute path of the website's
    // .htaccess (its public_html) when the API runs on the same hosting account and may write it.
    // Optional: when empty, the rules are served at GET /api/redirects/htaccess and the website build
    // bakes them into dist/.htaccess instead.
    WEBSITE_HTACCESS_PATH: optionalString,
    /** Public origin of this API (https://api.example.com): absolute image addresses in prerendered article pages. */
    API_PUBLIC_URL: optionalString,
  })
  .superRefine((value, ctx) => {
    const production = value.NODE_ENV === 'production';

    // WEB_URL: comma-separated browser origins (scheme + host [+ port], nothing else).
    const origins = parseOrigins(value.WEB_URL);
    for (const origin of origins) {
      let parsedOrigin: string | undefined;
      try {
        parsedOrigin = new URL(origin).origin;
      } catch {
        parsedOrigin = undefined;
      }
      if (parsedOrigin !== origin) {
        ctx.addIssue({ code: 'custom', path: ['WEB_URL'], message: `"${origin}" is not an origin (use e.g. https://dqaaccounting.com, no path)` });
      } else if (production && !origin.startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: ['WEB_URL'], message: `"${origin}" must use https:// in production` });
      }
    }
    if (value.SITE_URL) {
      let siteOrigin: string | undefined;
      try {
        siteOrigin = new URL(value.SITE_URL).origin;
      } catch {
        siteOrigin = undefined;
      }
      if (siteOrigin !== value.SITE_URL.replace(/\/+$/, '')) {
        ctx.addIssue({ code: 'custom', path: ['SITE_URL'], message: 'must be an origin such as https://dqaaccounting.com (no path)' });
      } else if (production && !siteOrigin.startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: ['SITE_URL'], message: 'must use https:// in production' });
      }
    }
    if (value.API_PUBLIC_URL) {
      let apiOrigin: string | undefined;
      try {
        apiOrigin = new URL(value.API_PUBLIC_URL).origin;
      } catch {
        apiOrigin = undefined;
      }
      if (apiOrigin !== value.API_PUBLIC_URL.replace(/\/+$/, '')) {
        ctx.addIssue({ code: 'custom', path: ['API_PUBLIC_URL'], message: 'must be an origin such as https://api.dqaaccounting.com (no path)' });
      } else if (production && !apiOrigin.startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: ['API_PUBLIC_URL'], message: 'must use https:// in production' });
      }
    }
    if (production && origins.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['WEB_URL'], message: 'is required in production (the website origin, e.g. https://dqaaccounting.com)' });
    }
    if (production && value.COOKIE_SECURE === false) {
      ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'cannot be false in production (session cookies must be HTTPS-only)' });
    }

    if (value.JWT_ACCESS_SECRET === value.OTP_HASH_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['OTP_HASH_SECRET'], message: 'must differ from JWT_ACCESS_SECRET' });
    }
    if (value.NODE_ENV === 'production' && value.EMAIL_DEV_OUTBOX_DIR) {
      ctx.addIssue({ code: 'custom', path: ['EMAIL_DEV_OUTBOX_DIR'], message: 'is development-only; remove it in production' });
    }
    if (value.SMTP_HOST && !value.EMAIL_FROM) {
      ctx.addIssue({ code: 'custom', path: ['EMAIL_FROM'], message: 'is required when SMTP_HOST is set' });
    }
    if (Boolean(value.VAPID_PUBLIC_KEY) !== Boolean(value.VAPID_PRIVATE_KEY)) {
      ctx.addIssue({ code: 'custom', path: ['VAPID_PRIVATE_KEY'], message: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together' });
    }
    if (value.VAPID_SUBJECT && !/^(mailto:|https:\/\/)/.test(value.VAPID_SUBJECT)) {
      ctx.addIssue({ code: 'custom', path: ['VAPID_SUBJECT'], message: 'must start with mailto: or https://' });
    }
    // Customer documents must never sit inside the publicly served uploads folder (/uploads).
    const uploadsRoot = path.resolve(value.UPLOADS_DIR ?? 'uploads');
    const documentsRoot = path.resolve(value.DOCUMENTS_DIR ?? 'private-documents');
    const fromUploads = path.relative(uploadsRoot, documentsRoot);
    if (fromUploads === '' || (!fromUploads.startsWith('..') && !path.isAbsolute(fromUploads))) {
      ctx.addIssue({ code: 'custom', path: ['DOCUMENTS_DIR'], message: 'must not be UPLOADS_DIR or inside it (UPLOADS_DIR is served publicly at /uploads)' });
    }
    // A relative path depends on the folder the process is started from: ambiguous in production.
    if (production && value.DOCUMENTS_DIR && !path.isAbsolute(value.DOCUMENTS_DIR)) {
      ctx.addIssue({ code: 'custom', path: ['DOCUMENTS_DIR'], message: 'must be an absolute path in production (a persistent folder outside the app folder)' });
    }
    if (value.WEBSITE_HTACCESS_PATH && (!path.isAbsolute(value.WEBSITE_HTACCESS_PATH) || path.basename(value.WEBSITE_HTACCESS_PATH) !== '.htaccess')) {
      ctx.addIssue({ code: 'custom', path: ['WEBSITE_HTACCESS_PATH'], message: 'must be the absolute path of the website .htaccess file (e.g. /home/<user>/domains/<domain>/public_html/.htaccess)' });
    }
    const secure = value.COOKIE_SECURE ?? value.NODE_ENV === 'production';
    if (value.COOKIE_SAMESITE === 'none' && !secure) {
      ctx.addIssue({ code: 'custom', path: ['COOKIE_SAMESITE'], message: '"none" requires COOKIE_SECURE=true' });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  // Only variable names and rule messages are logged, never the values.
  createLogger('env').error('Invalid environment configuration', {
    issues: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
  });
  process.exit(1);
}

const raw = parsed.data;
const isProduction = raw.NODE_ENV === 'production';
const documentsDir = path.resolve(raw.DOCUMENTS_DIR ?? 'private-documents');

/**
 * The deployed app folder: the backend package root (the folder holding package.json and dist/),
 * found from this module's own location (src/config or dist/config -> two levels up). It must NOT be
 * process.cwd(): process managers (Hostinger / LiteSpeed lsnode, Passenger, PM2 with another cwd) may
 * start the app from the home folder or from "/", which made every DOCUMENTS_DIR look "inside the
 * app folder" and refused every document upload (503 DOCUMENT_STORAGE_UNAVAILABLE).
 */
export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** True when `target` is `folder` itself or somewhere inside it. */
function isInside(target: string, folder: string): boolean {
  const relative = path.relative(path.resolve(folder), target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Public website origin: SITE_URL, else the first WEB_URL origin, else '' (unknown). */
const siteUrl = (raw.SITE_URL || parseOrigins(raw.WEB_URL)[0] || '').replace(/\/+$/, '');

/**
 * Where Hostinger keeps the website's .htaccess when the API runs on the same account:
 * /home/<user>/domains/<site domain>/public_html/.htaccess. Only a candidate, used when
 * WEBSITE_HTACCESS_PATH is not set and only if the file exists (redirect-sync.ts).
 */
function defaultHtaccessPath(): string | null {
  if (!isProduction || !siteUrl) return null;
  const home = [APP_ROOT, os.homedir()].map((folder) => /^\/home\/[^/]+/.exec(folder)?.[0]).find(Boolean);
  const domain = new URL(siteUrl).hostname.replace(/^www\./, '');
  return home ? path.posix.join(home, 'domains', domain, 'public_html', '.htaccess') : null;
}

export const env = Object.freeze({
  nodeEnv: raw.NODE_ENV,
  isProduction,
  isDevelopment: raw.NODE_ENV === 'development',
  port: raw.PORT,
  mongoUri: raw.MONGO_URI,
  trustProxy: raw.TRUST_PROXY ?? (isProduction ? 1 : 0),
  /** Allowed browser origins, parsed from the comma-separated WEB_URL. */
  webOrigins: parseOrigins(raw.WEB_URL),
  /** Public website origin (sitemap URLs): SITE_URL, else the first WEB_URL origin, else '' (unknown). */
  siteUrl,
  /** Public origin of this API, or null (then the origin of the last admin request is used). */
  apiPublicUrl: raw.API_PUBLIC_URL ? raw.API_PUBLIC_URL.replace(/\/+$/, '') : null,
  /** Absolute folder for files uploaded from the Admin Dashboard (served at /uploads). */
  uploadsDir: path.resolve(raw.UPLOADS_DIR ?? 'uploads'),

  /** Customer documents: private storage, only streamed by the authenticated document endpoints. */
  /** Server-side redirects of old addresses (see modules/slugs/redirect-sync.ts). */
  redirects: Object.freeze({
    /** Absolute path of the website's .htaccess, or null (rules served for the build only). Never sent to clients. */
    htaccessPath: raw.WEBSITE_HTACCESS_PATH ?? null,
    /** Standard Hostinger location, tried when htaccessPath is null. Never sent to clients. */
    defaultHtaccessPath: defaultHtaccessPath(),
  }),

  documents: Object.freeze({
    /** Absolute folder (outside the public uploads folder, see validation above). Never sent to clients. */
    dir: documentsDir,
    /** False when DOCUMENTS_DIR is not set: files then live next to the app (lost on redeploys on most hosts). */
    dirConfigured: Boolean(raw.DOCUMENTS_DIR),
    /**
     * True when the folder is the app folder or inside it (the folder a deployment replaces, e.g.
     * ./private-documents). The app folder is the backend package root (APP_ROOT), not the
     * process's working folder.
     */
    insideAppDir: isInside(documentsDir, APP_ROOT),
    maxFileBytes: raw.DOCUMENT_MAX_MB * 1024 * 1024,
  }),

  auth: Object.freeze({
    accessTokenSecret: raw.JWT_ACCESS_SECRET,
    otpHashSecret: raw.OTP_HASH_SECRET,
    accessTokenTtlSeconds: raw.ACCESS_TOKEN_TTL_MINUTES * 60,
    refreshTokenTtlSeconds: raw.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60,
    cookieSameSite: raw.COOKIE_SAMESITE,
    cookieSecure: raw.COOKIE_SECURE ?? isProduction,
  }),

  email: Object.freeze({
    smtp: raw.SMTP_HOST
      ? Object.freeze({
          host: raw.SMTP_HOST,
          port: raw.SMTP_PORT,
          secure: raw.SMTP_SECURE ?? raw.SMTP_PORT === 465,
          user: raw.SMTP_USER,
          pass: raw.SMTP_PASS,
        })
      : undefined,
    from: raw.EMAIL_FROM,
    replyTo: raw.EMAIL_REPLY_TO,
    /** Development-only local outbox (never enabled in production, see validation above). */
    devOutboxDir: isProduction ? undefined : raw.EMAIL_DEV_OUTBOX_DIR,
  }),

  webPush:
    raw.VAPID_PUBLIC_KEY && raw.VAPID_PRIVATE_KEY
      ? Object.freeze({
          publicKey: raw.VAPID_PUBLIC_KEY,
          privateKey: raw.VAPID_PRIVATE_KEY,
          subject: raw.VAPID_SUBJECT ?? 'mailto:no-reply@dqa.local',
        })
      : undefined,
});
