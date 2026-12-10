import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { SeoPageModel } from '../seo/seo.model.js';
import { RESERVED_PAGE_SLUGS, invalidSlugMessage, reservedSlugMessage, SLUG_MAX_LENGTH, SLUG_PATTERN } from '../slugs/reserved-routes.js';
import { isRedirectPath, recordRedirect, releasePaths, removeRedirectsTo } from '../slugs/slug-redirects.store.js';
import { UserModel } from '../users/user.model.js';
import { ContentPageModel, type ContentPage } from './content-page.model.js';
import {
  CONTENT_BLOCK_TYPES,
  CONTENT_ICONS,
  CONTENT_LIMITS,
  CONTENT_PAGE_LABELS,
  CONTENT_TONES,
  CTA_TARGETS,
  INITIAL_LEGAL_VERSION,
  isLegalPage,
  isSystemPage,
  LIST_STYLES,
  MAX_CUSTOM_PAGES,
  PAGE_LAYOUTS,
  SECTION_TYPES_BY_LAYOUT,
  SYSTEM_PAGE_SETTINGS,
  type ContentPageKey,
  type LegalPageKey,
  type PageLayout,
} from './content.constants.js';
import type { CreatePageInput, PageContentInput, PageSettingsInput, PublishInput, ReorderPagesInput, SaveDraftInput } from './content.validation.js';

/** Published page as both clients render it (GET /api/pages/:key, /api/pages/by-slug/:slug). */
export interface PublicContentPage {
  key: ContentPageKey;
  slug: string;
  /** Website address ("/" + slug). */
  path: string;
  layout: PageLayout;
  /** Terms of Use / Privacy Policy: the documents accepted at registration. */
  legal: boolean;
  title: string;
  heading: string;
  intro: string;
  summary: string;
  statusNote: string;
  tocHeading: string;
  sections: unknown[];
  /** Publication number: changes every time the page is published. */
  revision: number;
  publishedAt: string | null;
  /** Legal pages: the version a registration must accept; null for other pages. */
  version: string | null;
}

/** A published page in the public list (menus, footers, links, sitemap). */
export interface PublicPageSummary {
  key: ContentPageKey;
  slug: string;
  path: string;
  layout: PageLayout;
  legal: boolean;
  system: boolean;
  title: string;
  summary: string;
  showInMenu: boolean;
  order: number;
  publishedAt: string | null;
}

const pageNotFound = () => ApiError.notFound('الصفحة غير متاحة حالياً', { code: 'CONTENT_PAGE_NOT_FOUND' });
const conflict = () =>
  ApiError.conflict('تم تعديل هذه الصفحة من جلسة أخرى. أعد تحميل الصفحة لرؤية آخر نسخة قبل الحفظ.', { code: 'CONTENT_PAGE_CONFLICT' });
const slugTaken = () =>
  ApiError.conflict('هذا المعرّف مستخدم لصفحة أخرى، اختر معرّفاً مختلفاً', { code: 'SLUG_TAKEN', errors: { slug: 'هذا المعرّف مستخدم بالفعل' } });

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
const duplicateKey = (error: unknown) => typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;

/** JSON copy without undefined / null leftovers and with sorted keys (stable comparison + output). */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item === undefined || item === null) continue;
      out[key] = canonical(item);
    }
    return out;
  }
  return value;
}
const sameContent = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

type StoredContent = NonNullable<ContentPage['published']>;

function contentView(content: StoredContent | PageContentInput) {
  const c = canonical(content) as Record<string, unknown>;
  return {
    title: String(c.title ?? ''),
    heading: String(c.heading ?? ''),
    intro: String(c.intro ?? ''),
    summary: String(c.summary ?? ''),
    statusNote: String(c.statusNote ?? ''),
    tocHeading: String(c.tocHeading ?? ''),
    sections: (c.sections as unknown[] | undefined) ?? [],
  };
}

/** Address segment of a page (pages created before slugs existed: their key, which was their address). */
const slugOf = (doc: Pick<ContentPage, 'key' | 'slug'>) => doc.slug || doc.key;
export const pagePathOf = (doc: Pick<ContentPage, 'key' | 'slug'>) => `/${slugOf(doc)}`;
const layoutOf = (doc: Pick<ContentPage, 'key' | 'layout'>): PageLayout =>
  (PAGE_LAYOUTS as readonly string[]).includes(doc.layout ?? '') ? (doc.layout as PageLayout) : isLegalPage(doc.key) ? 'legal' : 'sections';

function toPublic(doc: ContentPage): PublicContentPage {
  const key = doc.key;
  return {
    key,
    slug: slugOf(doc),
    path: pagePathOf(doc),
    layout: layoutOf(doc),
    legal: isLegalPage(key),
    ...contentView(doc.published as StoredContent),
    revision: doc.publishedRevision,
    publishedAt: iso(doc.publishedAt),
    version: isLegalPage(key) ? doc.legalVersion ?? INITIAL_LEGAL_VERSION : null,
  };
}

function toSummary(doc: ContentPage): PublicPageSummary {
  const published = contentView(doc.published as StoredContent);
  return {
    key: doc.key,
    slug: slugOf(doc),
    path: pagePathOf(doc),
    layout: layoutOf(doc),
    legal: isLegalPage(doc.key),
    system: isSystemPage(doc.key),
    title: published.title,
    summary: published.summary,
    showInMenu: doc.showInMenu === true,
    order: doc.order ?? 0,
    publishedAt: iso(doc.publishedAt),
  };
}

const byOrder = (a: ContentPage, b: ContentPage) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt.getTime() - b.createdAt.getTime();

/** The published content of a page; 404 while it has never been published. */
export async function getPublishedPage(key: ContentPageKey): Promise<PublicContentPage> {
  const doc = (await ContentPageModel.findOne({ key, published: { $ne: null } }).lean()) as ContentPage | null;
  if (!doc?.published) throw pageNotFound();
  return toPublic(doc);
}

/** The published page at an address ("/<slug>"). Pages without a stored slug answer to their key. */
export async function getPublishedPageBySlug(slug: string): Promise<PublicContentPage> {
  const value = slug.toLowerCase();
  const doc = ((await ContentPageModel.findOne({ slug: value, published: { $ne: null } }).lean()) ??
    (await ContentPageModel.findOne({ key: value, slug: { $exists: false }, published: { $ne: null } }).lean())) as ContentPage | null;
  if (!doc?.published) throw pageNotFound();
  return toPublic(doc);
}

/** Every published page, in the admin's order (website and app menus, links, sitemap). */
export async function listPublicPages(): Promise<PublicPageSummary[]> {
  const docs = (await ContentPageModel.find({ published: { $ne: null } }).lean()) as ContentPage[];
  return docs.sort(byOrder).map(toSummary);
}

/** Current address of a published page by key, or null (notification links). */
export async function publicPagePathByKey(key: string): Promise<string | null> {
  const doc = (await ContentPageModel.findOne({ key, published: { $ne: null } }, { key: 1, slug: 1 }).lean()) as ContentPage | null;
  return doc ? pagePathOf(doc) : null;
}

/** Current address of a published page by id, or null (old-address redirects). */
export async function publicPagePathById(id: Types.ObjectId): Promise<string | null> {
  const doc = (await ContentPageModel.findOne({ _id: id, published: { $ne: null } }, { key: 1, slug: 1 }).lean()) as ContentPage | null;
  return doc ? pagePathOf(doc) : null;
}

/**
 * Versions of the legal documents in force: the published ones, or the version the documents had
 * before they were managed here when a document was never published.
 */
export async function getLegalVersions(): Promise<Record<LegalPageKey, string>> {
  const docs = await ContentPageModel.find({ key: { $in: ['terms', 'privacy'] }, published: { $ne: null } }, { key: 1, legalVersion: 1 }).lean();
  const byKey = new Map(docs.map((doc) => [doc.key, doc.legalVersion ?? INITIAL_LEGAL_VERSION]));
  return { terms: byKey.get('terms') ?? INITIAL_LEGAL_VERSION, privacy: byKey.get('privacy') ?? INITIAL_LEGAL_VERSION };
}

export interface LegalDocumentLink {
  key: LegalPageKey;
  /** Published title (the link label of the registration consent and the footers). */
  title: string;
  slug: string;
  path: string;
  version: string;
}

/** The documents accepted at registration, with the labels and addresses the clients link to. */
export async function getLegalDocuments(): Promise<LegalDocumentLink[]> {
  const docs = (await ContentPageModel.find({ key: { $in: ['terms', 'privacy'] } }).lean()) as ContentPage[];
  const byKey = new Map(docs.map((doc) => [doc.key, doc]));
  return (['terms', 'privacy'] as const).map((key) => {
    const doc = byKey.get(key);
    const published = doc?.published ? contentView(doc.published as StoredContent) : null;
    return {
      key,
      title: published?.title || CONTENT_PAGE_LABELS[key],
      slug: doc ? slugOf(doc) : SYSTEM_PAGE_SETTINGS[key].slug,
      path: doc ? pagePathOf(doc) : `/${SYSTEM_PAGE_SETTINGS[key].slug}`,
      version: doc?.published ? doc.legalVersion ?? INITIAL_LEGAL_VERSION : INITIAL_LEGAL_VERSION,
    };
  });
}

/** First paragraph of the page (system-generated SEO description). */
function firstParagraph(sections: unknown[]): string {
  for (const section of sections as { type?: string; subtitle?: string; blocks?: { type?: string; text?: string }[] }[]) {
    if (section?.type === 'hero' && section.subtitle) return section.subtitle;
    const paragraph = section?.blocks?.find((block) => block?.type === 'paragraph' && block.text);
    if (paragraph?.text) return paragraph.text;
  }
  return '';
}

export interface ContentPageSeoSource {
  key: string;
  path: string;
  label: string;
  legal: boolean;
  layout: PageLayout;
  published: boolean;
  publishedAt: Date | null;
  /** System-generated SEO from the page's name and content. */
  generated: { metaTitle: string; metaDescription: string };
}

/** Every page as the SEO module needs it (registry entries + generated defaults). */
export async function listContentPagesForSeo(): Promise<ContentPageSeoSource[]> {
  const docs = (await ContentPageModel.find().lean()) as ContentPage[];
  return docs.sort(byOrder).map((doc) => {
    const content = contentView((doc.published ?? doc.draft) as StoredContent);
    const description = (content.summary || content.intro || firstParagraph(content.sections)).replace(/\s+/g, ' ').trim();
    return {
      key: doc.key,
      path: pagePathOf(doc),
      label: content.title || (isSystemPage(doc.key) ? CONTENT_PAGE_LABELS[doc.key] : doc.key),
      legal: isLegalPage(doc.key),
      layout: layoutOf(doc),
      published: Boolean(doc.published),
      publishedAt: doc.publishedAt ?? null,
      generated: { metaTitle: content.title, metaDescription: description.length > 300 ? `${description.slice(0, 299).trimEnd()}…` : description },
    };
  });
}

// ---------------------------------------------------------------- Dashboard

async function editorNames(ids: (Types.ObjectId | null | undefined)[]) {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map<string, string>();
  const users = await UserModel.find({ _id: { $in: unique.map((id) => new Types.ObjectId(id)) } }, { firstName: 1, secondName: 1, thirdName: 1 }).lean();
  return new Map(users.map((user) => [user._id.toString(), [user.firstName, user.secondName, user.thirdName].filter(Boolean).join(' ')]));
}

/** What the editor needs to know about the allowed content (limits, icons, types). */
export const contentEditorConfig = () => ({
  limits: CONTENT_LIMITS,
  icons: CONTENT_ICONS,
  blockTypes: CONTENT_BLOCK_TYPES,
  listStyles: LIST_STYLES,
  tones: CONTENT_TONES,
  ctaTargets: CTA_TARGETS,
  layouts: PAGE_LAYOUTS,
  sectionTypesByLayout: SECTION_TYPES_BY_LAYOUT,
  maxCustomPages: MAX_CUSTOM_PAGES,
});

const labelOf = (doc: ContentPage) => (isSystemPage(doc.key) ? CONTENT_PAGE_LABELS[doc.key] : doc.draft?.title || doc.key);

/** Every managed page with its publication state (Dashboard list, in the admin's order). */
export async function listAdminPages() {
  const docs = ((await ContentPageModel.find().lean()) as ContentPage[]).sort(byOrder);
  const names = await editorNames(docs.flatMap((doc) => [doc.publishedBy, doc.draftUpdatedBy]));
  return {
    pages: docs.map((doc) => ({
      key: doc.key,
      label: labelOf(doc),
      slug: slugOf(doc),
      path: pagePathOf(doc),
      layout: layoutOf(doc),
      system: isSystemPage(doc.key),
      legal: isLegalPage(doc.key),
      showInMenu: doc.showInMenu === true,
      order: doc.order ?? 0,
      exists: true,
      title: doc.draft.title,
      sectionCount: doc.draft.sections?.length ?? 0,
      published: Boolean(doc.published),
      publishedRevision: doc.publishedRevision ?? 0,
      publishedAt: iso(doc.publishedAt),
      publishedBy: doc.publishedBy ? names.get(doc.publishedBy.toString()) ?? null : null,
      draftUpdatedAt: iso(doc.draftUpdatedAt),
      draftUpdatedBy: doc.draftUpdatedBy ? names.get(doc.draftUpdatedBy.toString()) ?? null : null,
      hasUnpublishedChanges: doc.hasUnpublishedChanges ?? false,
      legalVersion: isLegalPage(doc.key) ? doc.legalVersion ?? INITIAL_LEGAL_VERSION : null,
    })),
    config: contentEditorConfig(),
  };
}

async function adminView(doc: ContentPage) {
  const key = doc.key;
  const names = await editorNames([doc.publishedBy, doc.draftUpdatedBy]);
  const layout = layoutOf(doc);
  return {
    key,
    label: labelOf(doc),
    slug: slugOf(doc),
    path: pagePathOf(doc),
    layout,
    system: isSystemPage(key),
    legal: isLegalPage(key),
    showInMenu: doc.showInMenu === true,
    order: doc.order ?? 0,
    sectionTypes: SECTION_TYPES_BY_LAYOUT[layout],
    draft: contentView(doc.draft as StoredContent),
    draftRevision: doc.draftRevision,
    draftUpdatedAt: iso(doc.draftUpdatedAt),
    draftUpdatedBy: doc.draftUpdatedBy ? names.get(doc.draftUpdatedBy.toString()) ?? null : null,
    published: doc.published ? contentView(doc.published as StoredContent) : null,
    publishedRevision: doc.publishedRevision,
    publishedAt: iso(doc.publishedAt),
    publishedBy: doc.publishedBy ? names.get(doc.publishedBy.toString()) ?? null : null,
    hasUnpublishedChanges: doc.hasUnpublishedChanges,
    legalVersion: isLegalPage(key) ? doc.legalVersion ?? INITIAL_LEGAL_VERSION : null,
  };
}

async function findPage(key: ContentPageKey): Promise<ContentPage> {
  const doc = (await ContentPageModel.findOne({ key }).lean()) as ContentPage | null;
  if (!doc) throw pageNotFound();
  return doc;
}

export async function getAdminPage(key: ContentPageKey) {
  return { page: await adminView(await findPage(key)), config: contentEditorConfig() };
}

/** Section types outside the page's design (e.g. a hero on a legal page) are refused. */
function assertSectionTypes(doc: ContentPage, content: PageContentInput) {
  const allowed = SECTION_TYPES_BY_LAYOUT[layoutOf(doc)];
  const errors: Record<string, string> = {};
  content.sections.forEach((section, index) => {
    if (!allowed.includes(section.type)) errors[`content.sections.${index}.type`] = 'هذا النوع من الأقسام غير متاح في هذه الصفحة';
  });
  if (Object.keys(errors).length) throw ApiError.validation(errors);
}

/** Saves the draft (invisible to visitors until published). */
export async function saveDraft(key: ContentPageKey, input: SaveDraftInput, adminId: string) {
  const current = await findPage(key);
  assertSectionTypes(current, input.content);
  if (current.draftRevision !== input.expectedRevision) throw conflict();
  const draft = canonical(input.content);
  const saved = (await ContentPageModel.findOneAndUpdate(
    { key, draftRevision: input.expectedRevision },
    {
      $set: {
        draft,
        draftUpdatedAt: new Date(),
        draftUpdatedBy: new Types.ObjectId(adminId),
        hasUnpublishedChanges: !current.published || !sameContent(draft, current.published),
      },
      $inc: { draftRevision: 1 },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean()) as ContentPage | null;
  if (!saved) throw conflict();
  return { page: await adminView(saved) };
}

/** "1.0" -> "1.1", "2.9" -> "2.10"; anything else gets ".1" appended. */
export function nextLegalVersion(version: string): string {
  const match = /^(\d+)\.(\d+)$/.exec(version);
  if (match) return `${match[1]}.${Number(match[2]) + 1}`;
  return `${version}.1`.slice(0, 16);
}

/**
 * Publishes the draft as it is at `expectedRevision` (what the admin reviewed). Legal pages can
 * issue a new version at the same time: from then on registration requires accepting it.
 */
export async function publishPage(key: ContentPageKey, input: PublishInput, adminId: string) {
  const current = await findPage(key);
  if (current.draftRevision !== input.expectedRevision) throw conflict();
  const bump = isLegalPage(key) && input.newLegalVersion === true && Boolean(current.published);
  const saved = (await ContentPageModel.findOneAndUpdate(
    { key, draftRevision: input.expectedRevision },
    {
      $set: {
        published: canonical(current.draft),
        publishedAt: new Date(),
        publishedBy: new Types.ObjectId(adminId),
        hasUnpublishedChanges: false,
        ...(bump && { legalVersion: nextLegalVersion(current.legalVersion ?? INITIAL_LEGAL_VERSION) }),
      },
      $inc: { publishedRevision: 1 },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean()) as ContentPage | null;
  if (!saved) throw conflict();
  return { page: await adminView(saved) };
}

/** Drops the unpublished changes: the draft becomes the published content again. */
export async function discardDraft(key: ContentPageKey, expectedRevision: number, adminId: string) {
  const current = await findPage(key);
  if (!current.published) throw ApiError.conflict('لم تُنشر هذه الصفحة بعد، فلا توجد نسخة منشورة للرجوع إليها', { code: 'CONTENT_PAGE_NOT_PUBLISHED' });
  if (current.draftRevision !== expectedRevision) throw conflict();
  const saved = (await ContentPageModel.findOneAndUpdate(
    { key, draftRevision: expectedRevision },
    {
      $set: { draft: canonical(current.published), draftUpdatedAt: new Date(), draftUpdatedBy: new Types.ObjectId(adminId), hasUnpublishedChanges: false },
      $inc: { draftRevision: 1 },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean()) as ContentPage | null;
  if (!saved) throw conflict();
  return { page: await adminView(saved) };
}

// ---------------------------------------------------------------- pages: create / settings / delete / order

export interface PageSlugAvailability {
  available: boolean;
  reason: string | null;
  /** The address was an old address of something else: the new page takes it over. */
  replacesRedirect: boolean;
}

/** Whether a page can use `slug` (`excludeKey`: the page being edited). */
export async function checkPageSlug(slug: string, excludeKey?: string): Promise<PageSlugAvailability> {
  const value = slug.trim().toLowerCase();
  if (!value || value.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(value)) return { available: false, reason: invalidSlugMessage, replacesRedirect: false };
  if (RESERVED_PAGE_SLUGS.has(value)) return { available: false, reason: reservedSlugMessage, replacesRedirect: false };
  const owner = (await ContentPageModel.findOne({ $or: [{ slug: value }, { key: value, slug: { $exists: false } }] }, { key: 1 }).lean()) as Pick<
    ContentPage,
    'key'
  > | null;
  if (owner && owner.key !== excludeKey) return { available: false, reason: 'هذا المعرّف مستخدم لصفحة أخرى', replacesRedirect: false };
  return { available: true, reason: null, replacesRedirect: !owner && (await isRedirectPath(`/${value}`)) };
}

async function assertSlugAvailable(slug: string, excludeKey?: string) {
  const check = await checkPageSlug(slug, excludeKey);
  if (!check.available) {
    throw ApiError.conflict(check.reason ?? 'المعرّف غير متاح', { code: 'SLUG_TAKEN', errors: { slug: check.reason ?? 'المعرّف غير متاح' } });
  }
}

/** Creates a custom page as an unpublished draft (the editor publishes it). */
export async function createPage(input: CreatePageInput, adminId: string) {
  const customCount = await ContentPageModel.countDocuments({ key: { $nin: Object.keys(SYSTEM_PAGE_SETTINGS) } });
  if (customCount >= MAX_CUSTOM_PAGES) {
    throw ApiError.conflict(`لا يمكن إضافة أكثر من ${MAX_CUSTOM_PAGES} صفحة`, { code: 'CONTENT_PAGE_LIMIT' });
  }
  const key = `page-${randomBytes(4).toString('hex')}`;
  const slug = input.slug || key;
  await assertSlugAvailable(slug);
  const last = (await ContentPageModel.findOne({}, { order: 1 }).sort({ order: -1 }).lean()) as Pick<ContentPage, 'order'> | null;
  const draft = { title: input.title, heading: '', intro: '', summary: '', statusNote: '', tocHeading: '', sections: [] };
  try {
    const created = await ContentPageModel.create({
      key,
      slug,
      layout: input.layout,
      order: (last?.order ?? 0) + 1,
      showInMenu: input.showInMenu ?? true,
      draft,
      draftRevision: 1,
      draftUpdatedAt: new Date(),
      draftUpdatedBy: new Types.ObjectId(adminId),
      published: null,
      publishedRevision: 0,
      hasUnpublishedChanges: true,
    });
    await releasePaths([`/${slug}`]);
    return { page: await adminView(created.toObject() as unknown as ContentPage) };
  } catch (error) {
    if (duplicateKey(error)) throw slugTaken();
    throw error;
  }
}

/**
 * Address and menu settings of a page. A new slug needs `confirmSlugChange: true` (the old address
 * keeps redirecting to the page); the page's SEO record follows its new address.
 */
export async function updatePageSettings(key: ContentPageKey, input: PageSettingsInput) {
  const current = await findPage(key);
  const oldSlug = slugOf(current);
  const set: Record<string, unknown> = {};
  const newSlug = input.slug && input.slug !== oldSlug ? input.slug : null;

  if (newSlug) {
    if (input.confirmSlugChange !== true) {
      throw ApiError.conflict('تغيير المعرّف يغيّر رابط الصفحة. أكّد التغيير للمتابعة (سيُحوَّل الرابط القديم تلقائياً).', {
        code: 'SLUG_CHANGE_CONFIRMATION_REQUIRED',
        details: { oldSlug, newSlug, oldPath: `/${oldSlug}`, newPath: `/${newSlug}` },
      });
    }
    await assertSlugAvailable(newSlug, key);
    set.slug = newSlug;
  }
  if (input.showInMenu !== undefined) set.showInMenu = input.showInMenu;
  if (Object.keys(set).length === 0) return { page: await adminView(current) };

  try {
    await ContentPageModel.updateOne({ key }, { $set: set }, { runValidators: true });
  } catch (error) {
    if (duplicateKey(error)) throw slugTaken();
    throw error;
  }

  if (newSlug) {
    await recordRedirect('page', `/${oldSlug}`, current._id);
    await releasePaths([`/${newSlug}`]);
    // The page's SEO settings follow it to the new address.
    await SeoPageModel.updateOne({ key }, { $set: { path: `/${newSlug}` } });
  }
  return { page: await adminView(await findPage(key)) };
}

/** Deletes a custom page (system pages cannot be deleted), its SEO settings and its old addresses. */
export async function deletePage(key: ContentPageKey) {
  if (isSystemPage(key)) {
    throw ApiError.conflict('هذه صفحة أساسية في الموقع والتطبيق ولا يمكن حذفها، يمكنك تعديل محتواها فقط', { code: 'CONTENT_PAGE_SYSTEM' });
  }
  const current = await findPage(key);
  await ContentPageModel.deleteOne({ _id: current._id });
  await removeRedirectsTo([current._id]);
  await SeoPageModel.deleteOne({ key });
  return { deleted: true, key };
}

/** Sets the order of every page at once (Dashboard arrows). */
export async function reorderPages(input: ReorderPagesInput) {
  const docs = await ContentPageModel.find({}, { key: 1 }).lean();
  const keys = new Set(docs.map((doc) => doc.key));
  const unique = new Set(input.orderedKeys);
  if (unique.size !== input.orderedKeys.length || unique.size !== keys.size || input.orderedKeys.some((key) => !keys.has(key))) {
    throw ApiError.validation({ orderedKeys: 'قائمة الترتيب لا تطابق الصفحات الحالية، حدّث الصفحة وحاول مرة أخرى' });
  }
  await ContentPageModel.bulkWrite(input.orderedKeys.map((key, index) => ({ updateOne: { filter: { key }, update: { $set: { order: index } } } })));
  return listAdminPages();
}
