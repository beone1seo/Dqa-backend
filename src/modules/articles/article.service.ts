import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { getPublicServiceTree, SERVICES_BASE_PATH, type PublicServiceNode } from '../catalog/services.service.js';
import { listPublicPages } from '../content/content.service.js';
import { recordRedirect, releasePaths, removeRedirectsTo } from '../slugs/slug-redirects.store.js';
import { ARTICLES_BASE_PATH, ARTICLES_PAGE_SIZE, linkKind, type ArticleStatus } from './article.constants.js';
import { ArticleModel, type Article, type ArticleBlock, type ArticleImageRef, type ArticleRun } from './article.model.js';
import { articleImageKeys, ensureThumbnail, imageUrl, releaseArticleImages, storedImage, thumbUrl } from './article-images.js';
import type { ArticleBlockInput, ArticleInput } from './article.validation.js';

/**
 * Articles ("المقالات"): Dashboard management and the public website views.
 *
 *  - Draft / published: only published articles exist publicly (list, page, sitemap, prerendered
 *    HTML). Editing a published article updates it live; it must stay complete (see
 *    publishProblems). Unpublishing keeps the first publication date.
 *  - Slugs are unique (database index); a taken slug is refused with a clear message. Changing the
 *    slug of an article that has been published keeps its old address working: it answers 301 to
 *    the current address (old-address table, website .htaccess and in-app fallback), as for
 *    services and pages.
 *  - Images are image-store keys checked against the real files; their dimensions come from the
 *    files, never from the client. Images an article stops using are released (deleted when nothing
 *    else uses them).
 */

export const articlePath = (slug: string) => `${ARTICLES_BASE_PATH}/${slug}`;

const IMAGE_MISSING = 'الصورة غير موجودة على الخادم، ارفعها مرة أخرى';

// ================================================================ input -> stored document

/** Merges neighbouring runs with the same formatting and trims the paragraph's outer spaces. */
function normalizeRuns(runs: readonly { t: string; b?: boolean | undefined; l?: string | undefined }[]): ArticleRun[] {
  const out: ArticleRun[] = [];
  for (const run of runs) {
    if (!run.t) continue;
    const next: ArticleRun = { t: run.t, ...(run.b && { b: true }), ...(run.l && { l: run.l }) };
    const last = out[out.length - 1];
    if (last && Boolean(last.b) === Boolean(next.b) && (last.l ?? '') === (next.l ?? '')) last.t += next.t;
    else out.push(next);
  }
  if (out.length) {
    out[0]!.t = out[0]!.t.replace(/^\s+/, '');
    out[out.length - 1]!.t = out[out.length - 1]!.t.replace(/\s+$/, '');
  }
  return out.filter((run) => run.t.length > 0);
}

/** Every image of the input, checked against the store (field errors name the failing image). */
async function resolveImages(input: ArticleInput): Promise<Map<string, ArticleImageRef>> {
  const wanted = new Map<string, string>();
  if (input.cover) wanted.set(input.cover.key, 'cover');
  if (input.seo.ogImage) wanted.set(input.seo.ogImage, 'seo.ogImage');
  input.content.forEach((block, index) => {
    if (block.type === 'image' && !wanted.has(block.key)) wanted.set(block.key, `content.${index}`);
  });
  const found = new Map<string, ArticleImageRef>();
  const errors: Record<string, string> = {};
  await Promise.all(
    [...wanted].map(async ([key, field]) => {
      const image = await storedImage(key);
      if (image) found.set(key, image);
      else errors[field] = IMAGE_MISSING;
    }),
  );
  if (Object.keys(errors).length) throw ApiError.validation(errors, 'بعض الصور غير موجودة');
  return found;
}

function storedBlock(block: ArticleBlockInput, images: Map<string, ArticleImageRef>): ArticleBlock | null {
  switch (block.type) {
    case 'heading':
      return { type: 'heading', text: block.text };
    case 'paragraph': {
      const runs = normalizeRuns(block.runs);
      return runs.length ? { type: 'paragraph', runs } : null;
    }
    case 'image':
      return { type: 'image', image: images.get(block.key)!, ...(block.alt && { alt: block.alt }), ...(block.caption && { caption: block.caption }) };
  }
}

/** The stored fields of an input (empty optional values omitted). */
function toFields(input: ArticleInput, images: Map<string, ArticleImageRef>) {
  const s = input.seo;
  const seo = {
    ...(s.metaTitle && { metaTitle: s.metaTitle }),
    ...(s.metaDescription && { metaDescription: s.metaDescription }),
    ...(s.keywords && { keywords: s.keywords }),
    ...(s.canonicalUrl && { canonicalUrl: s.canonicalUrl }),
    ...(s.ogTitle && { ogTitle: s.ogTitle }),
    ...(s.ogDescription && { ogDescription: s.ogDescription }),
    ...(s.ogImage && { ogImage: images.get(s.ogImage)! }),
    ...(!s.index && { index: false }),
  };
  return {
    set: {
      title: input.title,
      content: input.content.map((block) => storedBlock(block, images)).filter((block): block is ArticleBlock => block !== null),
      ...(input.h1 && { h1: input.h1 }),
      ...(input.slug && { slug: input.slug }),
      ...(input.excerpt && { excerpt: input.excerpt }),
      ...(input.cover && { cover: { ...images.get(input.cover.key)!, ...(input.cover.alt && { alt: input.cover.alt }) } }),
      ...(Object.keys(seo).length && { seo }),
    },
    /** Optional fields cleared by this save. */
    unset: Object.fromEntries(
      (
        [
          ['h1', input.h1],
          ['slug', input.slug],
          ['excerpt', input.excerpt],
          ['cover', input.cover],
          ['seo', Object.keys(seo).length ? 'x' : ''],
        ] as const
      )
        .filter(([, value]) => !value)
        .map(([field]) => [field, 1]),
    ),
  };
}

type StoredFields = ReturnType<typeof toFields>['set'];

/** What a published article must have (field errors in the Dashboard form). */
function publishProblems(fields: Pick<StoredFields, 'slug' | 'excerpt' | 'cover' | 'content'>): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!fields.slug) errors.slug = 'اكتب رابط المقال (Slug) قبل النشر';
  if (!fields.excerpt) errors.excerpt = 'اكتب وصفاً مختصراً قبل النشر';
  if (!fields.cover) errors.cover = 'اختر صورة الغلاف قبل النشر';
  if (!fields.content?.length) errors.content = 'أضف محتوى المقال قبل النشر';
  return errors;
}

const slugTaken = () => ApiError.conflict('هذا الرابط مستخدم لمقال آخر', { code: 'ARTICLE_SLUG_TAKEN', errors: { slug: 'هذا الرابط مستخدم لمقال آخر، اختر رابطاً مختلفاً' } });

async function assertSlugFree(slug: string | undefined, exceptId?: Types.ObjectId): Promise<void> {
  if (!slug) return;
  const clash = await ArticleModel.exists({ slug, ...(exceptId && { _id: { $ne: exceptId } }) });
  if (clash) throw slugTaken();
}

/** A concurrent save took the slug between the check and the write: same clear message. */
function rethrowDuplicate(error: unknown): never {
  if ((error as { code?: number }).code === 11000) throw slugTaken();
  throw error;
}

const notFound = () => ApiError.notFound('المقال غير موجود', { code: 'ARTICLE_NOT_FOUND' });

async function findArticle(id: string): Promise<Article> {
  const doc = (await ArticleModel.findById(id).lean()) as Article | null;
  if (!doc) throw notFound();
  return doc;
}

// ================================================================ views

export interface ImageView {
  key: string;
  url: string;
  width: number;
  height: number;
}

const imageView = (ref: ArticleImageRef): ImageView => ({ key: ref.key, url: imageUrl(ref.key), width: ref.w, height: ref.h });

/** The Dashboard form of an article (same shape as the input, with image addresses). */
export function adminArticleView(doc: Article) {
  return {
    id: doc._id.toString(),
    status: doc.status,
    path: doc.slug ? articlePath(doc.slug) : null,
    publishedAt: doc.publishedAt?.toISOString() ?? null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    title: doc.title,
    h1: doc.h1 ?? '',
    slug: doc.slug ?? '',
    excerpt: doc.excerpt ?? '',
    cover: doc.cover ? { ...imageView(doc.cover), alt: doc.cover.alt ?? '' } : null,
    content: doc.content.map((block) =>
      block.type === 'image'
        ? { type: 'image' as const, ...imageView(block.image), alt: block.alt ?? '', caption: block.caption ?? '' }
        : block.type === 'paragraph'
          ? { type: 'paragraph' as const, runs: block.runs.map((run) => ({ t: run.t, b: Boolean(run.b), l: run.l ?? '' })) }
          : { type: 'heading' as const, text: block.text },
    ),
    seo: {
      metaTitle: doc.seo?.metaTitle ?? '',
      metaDescription: doc.seo?.metaDescription ?? '',
      keywords: doc.seo?.keywords ?? '',
      canonicalUrl: doc.seo?.canonicalUrl ?? '',
      ogTitle: doc.seo?.ogTitle ?? '',
      ogDescription: doc.seo?.ogDescription ?? '',
      ogImage: doc.seo?.ogImage ? imageView(doc.seo.ogImage) : null,
      index: doc.seo?.index !== false,
    },
  };
}

/** One published article as the website shows it (no ids, no Dashboard data). */
export interface PublicArticle {
  slug: string;
  path: string;
  title: string;
  h1: string;
  excerpt: string;
  cover: { url: string; thumbUrl: string; alt: string; width: number; height: number } | null;
  content: (
    | { type: 'heading'; text: string }
    | { type: 'paragraph'; runs: { text: string; bold: boolean; href: string; external: boolean }[] }
    | { type: 'image'; url: string; alt: string; caption: string; width: number; height: number }
  )[];
  publishedAt: string;
  updatedAt: string;
  /** The article's own SEO values ('' = default: title, short description, cover). */
  seo: { metaTitle: string; metaDescription: string; keywords: string; canonicalUrl: string; ogTitle: string; ogDescription: string; ogImageUrl: string; index: boolean };
}

const coverView = (cover: Article['cover']) =>
  cover ? { url: imageUrl(cover.key), thumbUrl: thumbUrl(cover.key), alt: cover.alt ?? '', width: cover.w, height: cover.h } : null;

export function publicArticleView(doc: Article): PublicArticle {
  return {
    slug: doc.slug!,
    path: articlePath(doc.slug!),
    title: doc.title,
    h1: doc.h1 || doc.title,
    excerpt: doc.excerpt ?? '',
    cover: coverView(doc.cover),
    content: doc.content.map((block) => {
      if (block.type === 'heading') return { type: 'heading', text: block.text };
      if (block.type === 'image') return { type: 'image', url: imageUrl(block.image.key), alt: block.alt ?? '', caption: block.caption ?? '', width: block.image.w, height: block.image.h };
      return { type: 'paragraph', runs: block.runs.map((run) => ({ text: run.t, bold: Boolean(run.b), href: run.l ?? '', external: run.l ? linkKind(run.l) === 'external' : false })) };
    }),
    publishedAt: (doc.publishedAt ?? doc.createdAt).toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    seo: {
      metaTitle: doc.seo?.metaTitle ?? '',
      metaDescription: doc.seo?.metaDescription ?? '',
      keywords: doc.seo?.keywords ?? '',
      canonicalUrl: doc.seo?.canonicalUrl ?? '',
      ogTitle: doc.seo?.ogTitle ?? '',
      ogDescription: doc.seo?.ogDescription ?? '',
      ogImageUrl: doc.seo?.ogImage ? imageUrl(doc.seo.ogImage.key) : '',
      index: doc.seo?.index !== false,
    },
  };
}

export interface PublicArticleCard {
  slug: string;
  path: string;
  title: string;
  excerpt: string;
  cover: PublicArticle['cover'];
  publishedAt: string;
}

const CARD_FIELDS = { slug: 1, title: 1, excerpt: 1, cover: 1, publishedAt: 1, createdAt: 1 } as const;

const cardView = (doc: Pick<Article, 'slug' | 'title' | 'excerpt' | 'cover' | 'publishedAt' | 'createdAt'>): PublicArticleCard => ({
  slug: doc.slug!,
  path: articlePath(doc.slug!),
  title: doc.title,
  excerpt: doc.excerpt ?? '',
  cover: coverView(doc.cover),
  publishedAt: (doc.publishedAt ?? doc.createdAt).toISOString(),
});

const PUBLISHED = { status: 'published', slug: { $type: 'string' } } as const;

// ================================================================ public website

/** GET /api/articles: published articles, newest first, one page at a time. */
export async function listPublishedArticles(page: number) {
  const [docs, total] = await Promise.all([
    ArticleModel.find(PUBLISHED, CARD_FIELDS).sort({ publishedAt: -1, _id: -1 }).skip((page - 1) * ARTICLES_PAGE_SIZE).limit(ARTICLES_PAGE_SIZE).lean(),
    ArticleModel.countDocuments(PUBLISHED),
  ]);
  return {
    articles: (docs as unknown as Article[]).map(cardView),
    pagination: { page, limit: ARTICLES_PAGE_SIZE, total, pages: Math.max(1, Math.ceil(total / ARTICLES_PAGE_SIZE)) },
  };
}

/** GET /api/articles/:slug: a published article (404 for a draft or an unknown address). */
export async function getPublishedArticle(slug: string): Promise<PublicArticle> {
  const doc = (await ArticleModel.findOne({ ...PUBLISHED, slug }).lean()) as Article | null;
  if (!doc) throw notFound();
  return publicArticleView(doc);
}

/** Every published article, full (prerendering) or as cards (sitemap, list page). */
export async function allPublishedArticles(): Promise<Article[]> {
  return (await ArticleModel.find(PUBLISHED).sort({ publishedAt: -1, _id: -1 }).limit(5000).lean()) as Article[];
}

// ================================================================ Dashboard

export async function adminListArticles(query: { page: number; status?: ArticleStatus | undefined; q?: string | undefined }) {
  const limit = 20;
  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;
  if (query.q) {
    const pattern = new RegExp(query.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ title: pattern }, { slug: pattern }];
  }
  const [docs, total, counts] = await Promise.all([
    ArticleModel.find(filter, { title: 1, slug: 1, excerpt: 1, cover: 1, status: 1, publishedAt: 1, updatedAt: 1, createdAt: 1 })
      .sort({ updatedAt: -1 })
      .skip((query.page - 1) * limit)
      .limit(limit)
      .lean(),
    ArticleModel.countDocuments(filter),
    ArticleModel.aggregate<{ _id: ArticleStatus; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);
  return {
    articles: (docs as unknown as Article[]).map((doc) => ({
      id: doc._id.toString(),
      title: doc.title,
      slug: doc.slug ?? '',
      path: doc.slug ? articlePath(doc.slug) : null,
      excerpt: doc.excerpt ?? '',
      coverUrl: doc.cover ? thumbUrl(doc.cover.key) : null,
      status: doc.status,
      publishedAt: doc.publishedAt?.toISOString() ?? null,
      updatedAt: doc.updatedAt.toISOString(),
    })),
    counts: { draft: counts.find((c) => c._id === 'draft')?.count ?? 0, published: counts.find((c) => c._id === 'published')?.count ?? 0 },
    pagination: { page: query.page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  };
}

export async function adminGetArticle(id: string) {
  return adminArticleView(await findArticle(id));
}

/** A new article is always a draft. */
export async function createArticle(input: ArticleInput, adminId: string) {
  const images = await resolveImages(input);
  const { set } = toFields(input, images);
  await assertSlugFree(set.slug);
  if (set.cover) await ensureThumbnail(set.cover.key);
  const admin = new Types.ObjectId(adminId);
  const doc = await ArticleModel.create({ ...set, status: 'draft', createdBy: admin, updatedBy: admin }).catch(rethrowDuplicate);
  // An address now used by live content is no longer an old address of something else.
  if (set.slug) await releasePaths([articlePath(set.slug)]);
  return adminArticleView(doc.toObject() as unknown as Article);
}

/** Saves the whole article. A published article stays published and must stay complete. */
export async function updateArticle(id: string, input: ArticleInput, adminId: string) {
  const current = await findArticle(id);
  const images = await resolveImages(input);
  const { set, unset } = toFields(input, images);
  if (current.status === 'published') {
    const problems = publishProblems(set);
    if (Object.keys(problems).length) throw ApiError.validation(problems, 'المقال منشور: أكمل البيانات المطلوبة أو ألغِ النشر أولاً');
  }
  await assertSlugFree(set.slug, current._id);
  if (set.cover) await ensureThumbnail(set.cover.key);
  const doc = (await ArticleModel.findByIdAndUpdate(
    current._id,
    { $set: { ...set, updatedBy: new Types.ObjectId(adminId) }, ...(Object.keys(unset).length && { $unset: unset }) },
    { new: true, runValidators: true },
  )
    .lean()
    .catch(rethrowDuplicate)) as Article | null;
  if (!doc) throw notFound();
  if (doc.slug && doc.slug !== current.slug) {
    // The old address was public if the article was ever published: it keeps leading here.
    if (current.slug && current.publishedAt) await recordRedirect('article', articlePath(current.slug), current._id);
    await releasePaths([articlePath(doc.slug)]);
  }
  const before = articleImageKeys(current);
  const after = articleImageKeys(doc);
  // Images this article stopped using; a former cover may also leave its thumbnail behind.
  const released = [...before].filter((key) => !after.has(key) || (key === current.cover?.key && key !== doc.cover?.key));
  void releaseArticleImages(released);
  return adminArticleView(doc);
}

export async function publishArticle(id: string, adminId: string) {
  const current = await findArticle(id);
  const problems = publishProblems(current as unknown as StoredFields);
  if (Object.keys(problems).length) throw ApiError.validation(problems, 'أكمل بيانات المقال قبل النشر');
  const doc = (await ArticleModel.findByIdAndUpdate(
    current._id,
    { $set: { status: 'published', publishedAt: current.publishedAt ?? new Date(), updatedBy: new Types.ObjectId(adminId) } },
    { new: true },
  ).lean()) as Article | null;
  if (!doc) throw notFound();
  return adminArticleView(doc);
}

export async function unpublishArticle(id: string, adminId: string) {
  const current = await findArticle(id);
  const doc = (await ArticleModel.findByIdAndUpdate(current._id, { $set: { status: 'draft', updatedBy: new Types.ObjectId(adminId) } }, { new: true }).lean()) as Article | null;
  if (!doc) throw notFound();
  return adminArticleView(doc);
}

/** Deletes the article and its old addresses; its images are removed unless other content still uses them. */
export async function deleteArticle(id: string): Promise<{ deleted: true }> {
  const current = await findArticle(id);
  await ArticleModel.deleteOne({ _id: current._id });
  await removeRedirectsTo([current._id]);
  void releaseArticleImages(articleImageKeys(current));
  return { deleted: true };
}

// ================================================================ internal link picker

export interface LinkTarget {
  group: 'pages' | 'services' | 'articles';
  label: string;
  path: string;
}

const FIXED_LINKS: readonly Omit<LinkTarget, 'group'>[] = [
  { label: 'الرئيسية', path: '/' },
  { label: 'جميع الخدمات', path: SERVICES_BASE_PATH },
  { label: 'الفحص السريع', path: '/health-check' },
  { label: 'أسعارنا', path: '/pricing' },
  { label: 'الآلة الحاسبة', path: '/calculator' },
  { label: 'تواصل معانا', path: '/contact' },
  { label: 'المقالات', path: ARTICLES_BASE_PATH },
];

/** Website pages an article can link to: fixed pages, content pages, services, published articles. */
export async function linkTargets(): Promise<LinkTarget[]> {
  const [pages, services, articles] = await Promise.all([
    listPublicPages(),
    getPublicServiceTree({ includeSeo: false }),
    ArticleModel.find(PUBLISHED, { title: 1, slug: 1 }).sort({ publishedAt: -1 }).limit(500).lean(),
  ]);
  const targets: LinkTarget[] = FIXED_LINKS.map((link) => ({ group: 'pages', ...link }));
  for (const page of pages) targets.push({ group: 'pages', label: page.title, path: page.path });
  const walk = (nodes: readonly PublicServiceNode[], parents: string[], trail: string[]) => {
    for (const node of nodes) {
      const parts = [...parents, node.slug];
      const names = [...trail, node.title];
      targets.push({ group: 'services', label: names.join(' ← '), path: `${SERVICES_BASE_PATH}/${parts.join('/')}` });
      walk((node as PublicServiceNode & { children?: PublicServiceNode[] }).children ?? [], parts, names);
    }
  };
  walk(services, [], []);
  for (const article of articles) targets.push({ group: 'articles', label: article.title, path: articlePath(article.slug!) });
  return targets;
}
