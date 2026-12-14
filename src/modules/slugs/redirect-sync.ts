import type { NextFunction, Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../../config/env.js';
import { createLogger, serializeError } from '../../utils/logger.js';
import { blockHash, buildRedirectRules, renderRedirectBlock, replaceRedirectBlock } from './redirect-rules.js';

/**
 * Keeps the website's server-side 301 rules in step with the redirect records.
 *
 * When WEBSITE_HTACCESS_PATH is set (the API runs on the same hosting account as the website, so it
 * can reach public_html/.htaccess), the managed block of that file is rewritten:
 *  - after every successful admin change of services or pages (slug change, move, publish,
 *    deletion...: scheduleRedirectSync, debounced), so a new old address answers 301 within seconds;
 *  - at startup, and every SYNC_INTERVAL_MS: repairs the block after a website deployment replaced
 *    .htaccess, and follows changes of destinations that touch no redirect record.
 * The write is atomic (temporary file in the same folder, then rename) and read back to verify;
 * the file is left untouched when nothing changed. Everything outside the markers is kept.
 *
 * Without WEBSITE_HTACCESS_PATH the standard Hostinger location of the website is used when that
 * file exists (env.redirects.defaultHtaccessPath). Otherwise the status is "disabled": the same
 * block is still served at GET /api/redirects/htaccess and baked into dist/.htaccess by the website
 * build, so a new old address answers 301 only after the next website deployment.
 *
 * The status (GET /api/admin/redirects/sync) says what really happened: "synced" only after the
 * file was written and read back with the expected block; a failure is "failed" with a reason.
 */

const log = createLogger('redirect-sync');

const DEBOUNCE_MS = 1_500;
const SYNC_INTERVAL_MS = 10 * 60_000;

export type RedirectSyncStatus = 'disabled' | 'pending' | 'synced' | 'failed';

/** Reasons shown to admins (no paths or internals). */
const FAILURE_MESSAGES = {
  FILE_MISSING: 'ملف ‎.htaccess‎ الخاص بالموقع غير موجود في المسار المحدد على الخادم',
  MARKERS_MISSING: 'ملف ‎.htaccess‎ الخاص بالموقع لا يحتوي على قسم التحويلات (BEGIN/END DQA-REDIRECTS). انشر نسخة الموقع الحالية ثم أعد المحاولة',
  NOT_WRITABLE: 'لا يملك الخادم صلاحية الكتابة على ملف ‎.htaccess‎ الخاص بالموقع',
  VERIFY_FAILED: 'تمت الكتابة لكن التحقق من محتوى الملف فشل',
  BUILD_FAILED: 'تعذر تجهيز قواعد التحويل من قاعدة البيانات',
} as const;
type FailureCode = keyof typeof FAILURE_MESSAGES;

class SyncFailure extends Error {
  constructor(readonly code: FailureCode, cause?: unknown) {
    super(code, { cause });
  }
}

interface SyncState {
  status: RedirectSyncStatus;
  rules: number;
  hash: string | null;
  lastAttemptAt: Date | null;
  lastSuccessAt: Date | null;
  failure: FailureCode | null;
}

const state: SyncState = {
  status: env.redirects.htaccessPath ? 'pending' : 'disabled',
  rules: 0,
  hash: null,
  lastAttemptAt: null,
  lastSuccessAt: null,
  failure: null,
};

/** True when there is a file to look for at all (set by hand, or the standard location). */
const syncPossible = Boolean(env.redirects.htaccessPath ?? env.redirects.defaultHtaccessPath);
/** The standard location was found (WEBSITE_HTACCESS_PATH not set). */
let detected = false;

/** The website's .htaccess: the configured path, else the standard location if the file is there. */
async function resolveTarget(): Promise<string | null> {
  if (env.redirects.htaccessPath) return env.redirects.htaccessPath;
  const candidate = env.redirects.defaultHtaccessPath;
  const exists = candidate ? await stat(candidate).then((info) => info.isFile(), () => false) : false;
  if (exists && !detected) log.info('Website .htaccess found at the standard hosting location: redirect rules are kept current');
  // Found before and missing now (a deployment is replacing it): keep it, so the failure is reported.
  detected ||= exists;
  return detected ? candidate : null;
}

/**
 * The website's web root (the folder of its .htaccess) when the API can reach it, else null. Used
 * by the article prerenderer (modules/articles/article-prerender.ts). Never sent to clients.
 */
export async function websiteRoot(): Promise<string | null> {
  const target = await resolveTarget();
  return target ? path.dirname(target) : null;
}

/** What admins see (GET /api/admin/redirects/sync). */
export function getRedirectSyncState() {
  return {
    status: state.status,
    /** True when the API writes the website's .htaccess itself (path set or found). */
    configured: Boolean(env.redirects.htaccessPath) || detected,
    rules: state.rules,
    hash: state.hash,
    lastAttemptAt: state.lastAttemptAt?.toISOString() ?? null,
    lastSuccessAt: state.lastSuccessAt?.toISOString() ?? null,
    failure: state.failure ? { code: state.failure, message: FAILURE_MESSAGES[state.failure] } : null,
  };
}

/** The current managed block (also served to the website build). */
export async function currentRedirectBlock(): Promise<{ block: string; rules: number; hash: string }> {
  const rules = await buildRedirectRules();
  const block = renderRedirectBlock(rules);
  return { block, rules: rules.length, hash: blockHash(block) };
}

async function writeAtomically(target: string, content: string): Promise<void> {
  const info = await stat(target);
  const temp = path.join(path.dirname(target), `.htaccess.dqa-${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, content, { encoding: 'utf8', mode: info.mode & 0o777, flag: 'wx' });
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function syncOnce(): Promise<void> {
  const target = await resolveTarget();
  if (!target) {
    state.status = 'disabled';
    return;
  }
  state.lastAttemptAt = new Date();
  try {
    let current: Awaited<ReturnType<typeof currentRedirectBlock>>;
    try {
      current = await currentRedirectBlock();
    } catch (error) {
      throw new SyncFailure('BUILD_FAILED', error);
    }

    let content: string;
    try {
      content = await readFile(target, 'utf8');
    } catch (error) {
      throw new SyncFailure((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'FILE_MISSING' : 'NOT_WRITABLE', error);
    }
    const next = replaceRedirectBlock(content, current.block);
    if (next === null) throw new SyncFailure('MARKERS_MISSING');

    if (next !== content) {
      try {
        await writeAtomically(target, next);
      } catch (error) {
        throw new SyncFailure('NOT_WRITABLE', error);
      }
      const written = await readFile(target, 'utf8').catch(() => '');
      if (written !== next) throw new SyncFailure('VERIFY_FAILED');
      log.info('Website redirect rules updated', { rules: current.rules, hash: current.hash });
    }

    Object.assign(state, { status: 'synced', rules: current.rules, hash: current.hash, lastSuccessAt: new Date(), failure: null });
  } catch (error) {
    const failure = error instanceof SyncFailure ? error.code : 'BUILD_FAILED';
    Object.assign(state, { status: 'failed', failure });
    // The path itself is never logged.
    log.error('Website redirect rules could not be synchronized', { failure, error: serializeError(error instanceof SyncFailure ? error.cause : error) });
  }
}

/** Runs one synchronization at a time; a request made meanwhile runs once more afterwards. */
let running: Promise<void> | null = null;
let again = false;

export function runRedirectSync(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await syncOnce();
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

let timer: NodeJS.Timeout | null = null;

/** After an admin change: synchronize shortly (several quick changes make one write). */
export function scheduleRedirectSync(): void {
  if (!syncPossible) return;
  state.status = 'pending';
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void runRedirectSync();
  }, DEBOUNCE_MS);
  timer.unref();
}

/** Startup: first synchronization, then the periodic repair. */
export function startRedirectSync(): void {
  if (!syncPossible) {
    log.info('Website .htaccess synchronization is off (WEBSITE_HTACCESS_PATH not set): redirect rules are served for the website build');
    return;
  }
  void runRedirectSync().then(() => {
    if (state.status === 'disabled') log.warn('Website .htaccess not found at the standard location: set WEBSITE_HTACCESS_PATH, or old addresses answer 301 only after the next website deployment');
  });
  setInterval(() => void runRedirectSync(), SYNC_INTERVAL_MS).unref();
}

/**
 * Admin write hook: once a non-GET request on services, pages or articles succeeded, the rules are
 * synchronized (slug changes, moves, publish / unpublish and deletions all change them).
 */
export function syncRedirectsAfterAdminWrites(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== 'GET' && req.method !== 'HEAD' && /^\/(services|pages|articles)(\/|$)/.test(req.path)) {
    res.once('finish', () => {
      if (res.statusCode < 400) scheduleRedirectSync();
    });
  }
  next();
}
