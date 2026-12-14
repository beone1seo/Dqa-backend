import { getPublicSlugPaths, publicServicePathById, SERVICES_BASE_PATH } from '../catalog/services.service.js';
import { publicPagePathById } from '../content/content.service.js';
import { ContentPageModel } from '../content/content-page.model.js';
import { ServiceModel } from '../catalog/service.model.js';
import { ArticleModel } from '../articles/article.model.js';
import { ARTICLES_BASE_PATH } from '../articles/article.constants.js';
import { SlugRedirectModel, type RedirectKind } from './slug-redirect.model.js';
import { normalizePath } from './slug-redirects.store.js';

/** At most this many hops (an old address inside another old address); stops any pathological case. */
const MAX_HOPS = 5;
const MAX_SEGMENTS = 12;

export interface ResolvedRedirect {
  /** Current address to open instead (always a live page: a public service, a published page or article). */
  path: string;
  kind: RedirectKind;
}

/** Every live service address ("/services/a/b"). */
async function liveServicePaths(): Promise<Set<string>> {
  const paths = await getPublicSlugPaths();
  return new Set([...paths.values()].map((parts) => `${SERVICES_BASE_PATH}/${parts.join('/')}`));
}

/**
 * One step for a service address. Service slugs are unique across the whole catalogue, so the last
 * segment identifies the service on its own, whatever happened to its parents:
 *  1. a service lives under that slug now -> its current path (parents renamed or moved);
 *  2. otherwise an old address ending in that slug -> its service's current path (the service
 *     itself was renamed), the most recent owner first;
 *  3. otherwise the longest old prefix, plus the rest (e.g. a parent renamed, with a child slug
 *     that is resolved in the next step).
 */
async function resolveServiceStep(path: string): Promise<string | null> {
  const segments = path.split('/').filter(Boolean).slice(1); // without "services"
  if (segments.length === 0 || segments.length > MAX_SEGMENTS) return null;
  const last = segments[segments.length - 1]!;

  const live = await ServiceModel.findOne({ slug: last }, { _id: 1 }).lean();
  if (live) {
    const current = await publicServicePathById(live._id);
    if (current) return current;
  }

  const bySlug = await SlugRedirectModel.find({ kind: 'service', fromPath: { $regex: `/${last}$` } }, { target: 1 })
    .sort({ updatedAt: -1 })
    .limit(20)
    .lean();
  for (const entry of bySlug) {
    const current = await publicServicePathById(entry.target);
    if (current) return current;
  }

  const prefixes = segments.slice(0, -1).map((_, index) => `${SERVICES_BASE_PATH}/${segments.slice(0, index + 1).join('/')}`).reverse();
  const entries = prefixes.length ? await SlugRedirectModel.find({ kind: 'service', fromPath: { $in: prefixes } }, { fromPath: 1, target: 1 }).lean() : [];
  const byPath = new Map(entries.map((entry) => [entry.fromPath, entry]));
  for (const prefix of prefixes) {
    const entry = byPath.get(prefix);
    if (!entry) continue;
    const current = await publicServicePathById(entry.target);
    if (current) return `${current}${path.slice(prefix.length)}`;
  }
  return null;
}

async function resolvePageStep(path: string): Promise<string | null> {
  const entry = await SlugRedirectModel.findOne({ kind: 'page', fromPath: path }, { target: 1 }).lean();
  return entry ? publicPagePathById(entry.target) : null;
}

/** True when a top-level address is a published page right now. */
async function isLivePage(path: string): Promise<boolean> {
  const slug = path.slice(1);
  return Boolean(await ContentPageModel.exists({ published: { $ne: null }, $or: [{ slug }, { key: slug, slug: { $exists: false } }] }));
}

/** Current address of a published article, by id (null for a draft or a deleted article). */
async function publishedArticlePathById(id: unknown): Promise<string | null> {
  const doc = await ArticleModel.findOne({ _id: id, status: 'published', slug: { $type: 'string' } }, { slug: 1 }).lean();
  return doc?.slug ? `${ARTICLES_BASE_PATH}/${doc.slug}` : null;
}

/**
 * An old article address: the article it belonged to, at its current address when published.
 * Article addresses are flat and the entry names the article itself, so this is always one hop.
 */
async function resolveArticle(path: string): Promise<ResolvedRedirect | null> {
  const entry = await SlugRedirectModel.findOne({ kind: 'article', fromPath: path }, { target: 1 }).lean();
  const current = entry ? await publishedArticlePathById(entry.target) : null;
  return current && current !== path ? { path: current, kind: 'article' } : null;
}

/**
 * Where an old address leads now, or null. Old addresses always resolve through the target's id to
 * its current address, never to another stored path, and every hop must change the address and
 * never revisit one: a redirect loop is impossible. The result is a live address, or null.
 */
export async function resolveRedirect(rawPath: string): Promise<ResolvedRedirect | null> {
  const start = normalizePath(rawPath);
  if (/^\/articles\/[a-z0-9-]+$/.test(start)) return resolveArticle(start);
  const isService = start.startsWith(`${SERVICES_BASE_PATH}/`);
  const isTopLevel = !isService && /^\/[a-z0-9-]+$/.test(start);
  if (!isService && !isTopLevel) return null;

  const seen = new Set<string>([start]);
  const live = isService ? await liveServicePaths() : null;
  let path = start;
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const next = isService ? await resolveServiceStep(path) : await resolvePageStep(path);
    if (!next || seen.has(next)) return null;
    seen.add(next);
    const reached = isService ? live!.has(next) : await isLivePage(next);
    if (reached) return { path: next, kind: isService ? 'service' : 'page' };
    path = next; // part of the rest is itself an old address: one more hop
  }
  return null;
}
