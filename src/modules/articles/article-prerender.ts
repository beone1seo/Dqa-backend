import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../../config/env.js';
import { createLogger, serializeError } from '../../utils/logger.js';
import { listPublicSeoPages } from '../seo/seo.service.js';
import { websiteRoot } from '../slugs/redirect-sync.js';
import { allPublishedArticles, publicArticleView } from './article.service.js';
import { injectIntoTemplate, renderArticle, renderArticleList, type ListPageSeo, type RenderedPage } from './article-render.js';

/**
 * Prerendered article pages, so search engines and link previews get each article's metadata and
 * text in the HTML itself, not only after JavaScript runs.
 *
 * The website is a static build on LiteSpeed / Apache (Hostinger). For every published article a
 * file prerender/articles/<slug>.html (and prerender/articles.html for the list) is the website's
 * own index.html with the article's <head> tags and content inserted. The website's .htaccess serves
 * that file for /articles/<slug> when it exists (and refuses direct requests to /prerender/), and
 * falls back to the normal app otherwise. React then starts as on any page.
 *
 * Kept current two ways, like the redirect rules (modules/slugs/redirect-sync.ts):
 *  - when the API can reach the website's folder (WEBSITE_HTACCESS_PATH, or the standard Hostinger
 *    location): files are written after every article change (debounced), at startup and every
 *    10 minutes (repairs after a website deployment), and files of unpublished / deleted / renamed
 *    articles are removed;
 *  - the website build fetches GET /api/articles/prerender and writes the same files into dist/.
 * Writes are atomic (temporary file + rename) and skipped when nothing changed.
 */

const log = createLogger('article-prerender');

const DEBOUNCE_MS = 1_500;
const SYNC_INTERVAL_MS = 10 * 60_000;
/** The list page shows (and links) the newest articles; older ones are found through the sitemap. */
const LIST_LIMIT = 50;

export const PRERENDER_FOLDER = 'prerender';
const LIST_FILE = `${PRERENDER_FOLDER}/articles.html`;
const ARTICLES_FOLDER = `${PRERENDER_FOLDER}/articles`;

export type PrerenderStatus = 'disabled' | 'pending' | 'synced' | 'failed';

const FAILURE_MESSAGES = {
  NO_ORIGIN: 'عنوان الموقع أو الخادم غير مضبوط (SITE_URL / API_PUBLIC_URL)',
  TEMPLATE_MISSING: 'ملف index.html الخاص بالموقع غير موجود أو غير صالح. انشر نسخة الموقع الحالية',
  NOT_WRITABLE: 'لا يملك الخادم صلاحية الكتابة في مجلد الموقع',
  BUILD_FAILED: 'تعذر تجهيز صفحات المقالات من قاعدة البيانات',
} as const;
type FailureCode = keyof typeof FAILURE_MESSAGES;

class PrerenderFailure extends Error {
  constructor(readonly code: FailureCode, cause?: unknown) {
    super(code, { cause });
  }
}

const state = {
  status: 'pending' as PrerenderStatus,
  files: 0,
  lastSuccessAt: null as Date | null,
  failure: null as FailureCode | null,
};

/** Origin of this API seen on an authenticated Dashboard request (when API_PUBLIC_URL is not set). */
let observedApiOrigin: string | null = null;

const apiOrigin = () => env.apiPublicUrl ?? observedApiOrigin;

export function getPrerenderState() {
  return {
    status: state.status,
    files: state.files,
    lastSuccessAt: state.lastSuccessAt?.toISOString() ?? null,
    failure: state.failure ? { code: state.failure, message: FAILURE_MESSAGES[state.failure] } : null,
  };
}

/** Effective SEO values of the list page ("المقالات" in "إدارة SEO"). */
async function listPageSeo(): Promise<ListPageSeo> {
  const page = (await listPublicSeoPages()).find((entry) => entry.key === 'articles');
  const c = page?.custom;
  const d = page?.defaults;
  return {
    metaTitle: c?.metaTitle || '',
    metaDescription: c?.metaDescription || d?.metaDescription || '',
    keywords: c?.keywords || d?.keywords || '',
    canonicalUrl: c?.canonicalUrl || d?.canonicalUrl || '',
    index: c ? c.robotsIndex : d?.robotsIndex !== false,
    ogTitle: c?.ogTitle || d?.ogTitle || '',
    ogDescription: c?.ogDescription || d?.ogDescription || '',
    ogImageUrl: c?.ogImageUrl || d?.ogImageUrl || '',
  };
}

export interface PrerenderFile extends RenderedPage {
  /** Path inside the website's folder ("prerender/articles/<slug>.html"). */
  path: string;
}

/** Every prerendered page: the list and each published article. */
export async function buildPrerenderFiles(origin: string, api: string): Promise<PrerenderFile[]> {
  const [articles, seo] = await Promise.all([allPublishedArticles(), listPageSeo()]);
  const views = articles.map(publicArticleView);
  const files: PrerenderFile[] = [{ path: LIST_FILE, ...renderArticleList(views.slice(0, LIST_LIMIT), seo, origin, api) }];
  for (const view of views) files.push({ path: `${ARTICLES_FOLDER}/${view.slug}.html`, ...renderArticle(view, origin, api) });
  return files;
}

async function writeAtomically(target: string, content: string): Promise<void> {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, content, { encoding: 'utf8', flag: 'wx' });
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function syncOnce(): Promise<void> {
  const root = await websiteRoot();
  if (!root) {
    state.status = 'disabled';
    return;
  }
  try {
    const api = apiOrigin();
    if (!env.siteUrl || !api) throw new PrerenderFailure('NO_ORIGIN');

    let template: string;
    try {
      template = await readFile(path.join(root, 'index.html'), 'utf8');
    } catch (error) {
      throw new PrerenderFailure('TEMPLATE_MISSING', error);
    }
    if (!injectIntoTemplate(template, { head: '', body: '' })) throw new PrerenderFailure('TEMPLATE_MISSING');

    let files: PrerenderFile[];
    try {
      files = await buildPrerenderFiles(env.siteUrl, api);
    } catch (error) {
      throw new PrerenderFailure('BUILD_FAILED', error);
    }

    try {
      await mkdir(path.join(root, ARTICLES_FOLDER), { recursive: true });
      let written = 0;
      for (const file of files) {
        const target = path.join(root, file.path);
        const html = injectIntoTemplate(template, file)!;
        const current = await readFile(target, 'utf8').catch(() => null);
        if (current !== html) {
          await writeAtomically(target, html);
          written += 1;
        }
      }
      // Files of articles that are no longer published (or changed address).
      const wanted = new Set(files.map((file) => path.basename(file.path)));
      let removed = 0;
      for (const name of await readdir(path.join(root, ARTICLES_FOLDER))) {
        if (name.endsWith('.html') && !wanted.has(name)) {
          await unlink(path.join(root, ARTICLES_FOLDER, name)).catch(() => undefined);
          removed += 1;
        }
      }
      if (written || removed) log.info('Article pages prerendered', { written, removed, total: files.length });
    } catch (error) {
      throw new PrerenderFailure('NOT_WRITABLE', error);
    }
    Object.assign(state, { status: 'synced', files: files.length, lastSuccessAt: new Date(), failure: null });
  } catch (error) {
    const failure = error instanceof PrerenderFailure ? error.code : 'BUILD_FAILED';
    Object.assign(state, { status: 'failed', failure });
    log.error('Article pages could not be prerendered', { failure, error: serializeError(error instanceof PrerenderFailure ? error.cause : error) });
  }
}

let running: Promise<void> | null = null;
let again = false;

export function runArticlePrerender(): Promise<void> {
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

export function scheduleArticlePrerender(): void {
  if (state.status === 'disabled') return;
  Object.assign(state, { status: 'pending', failure: null });
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void runArticlePrerender();
  }, DEBOUNCE_MS);
  timer.unref();
}

export function startArticlePrerender(): void {
  void runArticlePrerender().then(() => {
    if (state.status === 'disabled') log.info('Article prerendering into the website folder is off (website folder not reachable): pages are prerendered by the website build');
  });
  setInterval(() => void runArticlePrerender(), SYNC_INTERVAL_MS).unref();
}

/**
 * Dashboard hook on the articles routes: remembers this API's public origin when API_PUBLIC_URL is
 * not set (any authenticated admin request, reads included, behind the trusted proxy) and, once a
 * change succeeded, refreshes the prerendered pages. SEO changes of the list page ("إدارة SEO" >
 * المقالات) are picked up the same way. The run at server start comes before any request, so when it
 * stopped for lack of an origin it is repeated as soon as the origin is known.
 */
export function prerenderAfterArticleWrites(req: Request, res: Response, next: NextFunction): void {
  if (!env.apiPublicUrl) {
    const host = req.get('host');
    if (host && /^[A-Za-z0-9.-]+(:\d+)?$/.test(host)) observedApiOrigin = `${req.protocol}://${host}`;
    if (observedApiOrigin && env.siteUrl && state.failure === 'NO_ORIGIN') scheduleArticlePrerender();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && /^\/(articles|seo\/pages\/articles)(\/|$)/.test(req.path)) {
    res.once('finish', () => {
      if (res.statusCode < 400) scheduleArticlePrerender();
    });
  }
  next();
}
