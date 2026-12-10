import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { listContentPagesForSeo } from '../content/content.service.js';
import { UserModel } from '../users/user.model.js';
import {
  BUILT_IN_SEO_PAGES,
  EMPTY_SEO_VALUES,
  SeoDefaultModel,
  SITE_NAME,
  type SeoDefault,
  type SeoGroup,
  type SeoValues,
} from './seo-defaults.js';
import { SEO_LIMITS, SeoPageModel, TWITTER_CARDS, type SeoPage, type TwitterCard } from './seo.model.js';
import type { SaveSeoPageInput } from './seo.validation.js';

/**
 * SEO of the website pages. Two layers, never mixed:
 *  - defaults: the original values of each page (seo_defaults for the built-in pages, generated
 *    from the name and content for content pages and pages added later), never edited;
 *  - custom:   what an admin saved (seo_pages). Saving replaces the whole record (a cleared field
 *    is stored empty and falls back to the default; values are never appended), and
 *    "عودة للوضع الافتراضي" removes the custom layer, so the defaults apply again.
 */

/** Custom values an admin saved for a page ('' = not set: the default applies). */
export interface CustomSeoValues extends SeoValues {
  contentHeading: string;
  contentBody: string;
}

/** One page as the website applies it (GET /api/seo/pages). */
export interface PublicSeoPage {
  key: string;
  /** Route pattern ("/", "/services", "/services/*") or a content page's current address. */
  path: string;
  group: SeoGroup;
  label: string;
  /** Original defaults (restored by "عودة للوضع الافتراضي"). */
  defaults: SeoValues;
  /** Saved custom values, or null when the page uses its defaults. */
  custom: CustomSeoValues | null;
}

export interface AdminSeoPage extends PublicSeoPage {
  note: string;
  /** The address follows the content page's slug (edited in "إدارة الصفحات"). */
  contentPage: boolean;
  /** A page added in "إدارة SEO" only: it can be deleted. */
  removable: boolean;
  updatedAt: string | null;
  updatedBy: { fullName: string; email: string } | null;
}

interface RegistryEntry {
  key: string;
  path: string;
  group: SeoGroup;
  label: string;
  note: string;
  contentPage: boolean;
  /** Content pages only: false while the page has never been published. */
  published: boolean;
  defaults: SeoValues;
}

const isTwitterCard = (value: unknown): value is TwitterCard => (TWITTER_CARDS as readonly unknown[]).includes(value);

function valuesOf(source: Partial<SeoValues> | null | undefined): SeoValues {
  const s = source ?? {};
  return {
    metaTitle: s.metaTitle ?? '',
    metaDescription: s.metaDescription ?? '',
    keywords: s.keywords ?? '',
    canonicalUrl: s.canonicalUrl ?? '',
    robotsIndex: s.robotsIndex !== false,
    robotsFollow: s.robotsFollow !== false,
    ogTitle: s.ogTitle ?? '',
    ogDescription: s.ogDescription ?? '',
    ogImageUrl: s.ogImageUrl ?? '',
    twitterCard: isTwitterCard(s.twitterCard) ? s.twitterCard : 'summary_large_image',
    twitterTitle: s.twitterTitle ?? '',
    twitterDescription: s.twitterDescription ?? '',
    twitterImageUrl: s.twitterImageUrl ?? '',
  };
}

function customOf(doc: SeoPage): CustomSeoValues {
  return { ...valuesOf(doc as unknown as Partial<SeoValues>), contentHeading: doc.contentHeading ?? '', contentBody: doc.contentBody ?? '' };
}

/**
 * Every page that has defaults: the built-in pages (stored defaults; the code list when the store is
 * not seeded yet) and every content page (its slug is its address; generated defaults when it has
 * no predefined ones).
 */
async function buildRegistry(): Promise<Map<string, RegistryEntry>> {
  const [stored, contentPages] = await Promise.all([SeoDefaultModel.find().lean() as unknown as Promise<SeoDefault[]>, listContentPagesForSeo()]);
  const storedByKey = new Map(stored.map((doc) => [doc.key, doc]));
  const pagesByKey = new Map(contentPages.map((page) => [page.key, page]));
  const registry = new Map<string, RegistryEntry>();

  for (const builtIn of BUILT_IN_SEO_PAGES) {
    const doc = storedByKey.get(builtIn.key);
    const page = pagesByKey.get(builtIn.key);
    registry.set(builtIn.key, {
      key: builtIn.key,
      path: page?.path ?? doc?.path ?? builtIn.path,
      group: (doc?.group as SeoGroup | undefined) ?? builtIn.group,
      label: page?.label ?? doc?.label ?? builtIn.label,
      note: doc?.note ?? builtIn.note ?? '',
      contentPage: Boolean(page) || builtIn.contentPage === true,
      published: page ? page.published : true,
      defaults: valuesOf(doc?.defaults ?? { ...EMPTY_SEO_VALUES, ...builtIn.defaults }),
    });
  }
  for (const page of contentPages) {
    if (registry.has(page.key)) continue;
    registry.set(page.key, {
      key: page.key,
      path: page.path,
      group: page.legal ? 'legal' : 'pages',
      label: page.label,
      note: '',
      contentPage: true,
      published: page.published,
      defaults: { ...EMPTY_SEO_VALUES, metaTitle: page.generated.metaTitle, metaDescription: page.generated.metaDescription },
    });
  }
  return registry;
}

/** Pages added in "إدارة SEO" only: defaults generated from their name. */
function customPageDefaults(doc: SeoPage): SeoValues {
  return { ...EMPTY_SEO_VALUES, metaTitle: doc.label || SITE_NAME };
}

function publicEntry(entry: RegistryEntry, saved: SeoPage | undefined): PublicSeoPage {
  return { key: entry.key, path: entry.path, group: entry.group, label: entry.label, defaults: entry.defaults, custom: saved ? customOf(saved) : null };
}

/** Every page with its defaults and saved values (public website, GET /api/seo/pages). */
export async function listPublicSeoPages(): Promise<PublicSeoPage[]> {
  const [registry, docs] = await Promise.all([buildRegistry(), SeoPageModel.find().sort({ key: 1 }).lean() as unknown as Promise<SeoPage[]>]);
  const savedByKey = new Map(docs.map((doc) => [doc.key, doc]));
  const pages = [...registry.values()].filter((entry) => entry.published).map((entry) => publicEntry(entry, savedByKey.get(entry.key)));
  for (const doc of docs) {
    if (registry.has(doc.key)) continue;
    pages.push({ key: doc.key, path: doc.path, group: 'custom', label: doc.label ?? '', defaults: customPageDefaults(doc), custom: customOf(doc) });
  }
  return pages;
}

async function editorsOf(docs: SeoPage[]) {
  const editorIds = [...new Set(docs.map((doc) => doc.updatedBy?.toString()).filter(Boolean))] as string[];
  const editors = editorIds.length
    ? await UserModel.find({ _id: { $in: editorIds.map((id) => new Types.ObjectId(id)) } }, { firstName: 1, secondName: 1, thirdName: 1, email: 1 }).lean()
    : [];
  return new Map(
    editors.map((user) => [user._id.toString(), { fullName: [user.firstName, user.secondName, user.thirdName].filter(Boolean).join(' '), email: user.email }]),
  );
}

function adminEntry(entry: RegistryEntry | null, doc: SeoPage | undefined, editors: Map<string, { fullName: string; email: string }>): AdminSeoPage {
  const base: PublicSeoPage = entry
    ? publicEntry(entry, doc)
    : { key: doc!.key, path: doc!.path, group: 'custom', label: doc!.label ?? '', defaults: customPageDefaults(doc!), custom: customOf(doc!) };
  return {
    ...base,
    note: entry?.note ?? '',
    contentPage: entry?.contentPage ?? false,
    removable: !entry,
    updatedAt: doc ? doc.updatedAt.toISOString() : null,
    updatedBy: doc?.updatedBy ? editors.get(doc.updatedBy.toString()) ?? null : null,
  };
}

/** Every page (defaults + custom values + who changed it last) for the Dashboard. */
export async function listAdminSeoPages(): Promise<{ pages: AdminSeoPage[]; limits: typeof SEO_LIMITS; siteName: string }> {
  const [registry, docs] = await Promise.all([buildRegistry(), SeoPageModel.find().sort({ key: 1 }).lean() as unknown as Promise<SeoPage[]>]);
  const savedByKey = new Map(docs.map((doc) => [doc.key, doc]));
  const editors = await editorsOf(docs);
  const pages = [...registry.values()].map((entry) => adminEntry(entry, savedByKey.get(entry.key), editors));
  for (const doc of docs) if (!registry.has(doc.key)) pages.push(adminEntry(null, doc, editors));
  return { pages, limits: SEO_LIMITS, siteName: SITE_NAME };
}

async function adminPage(key: string): Promise<AdminSeoPage | null> {
  const { pages } = await listAdminSeoPages();
  return pages.find((page) => page.key === key) ?? null;
}

/**
 * Creates or replaces the custom values of one page. The whole record is replaced: a field sent
 * empty removes the previous custom value. Built-in and content pages keep their own address.
 */
export async function saveSeoPage(key: string, input: SaveSeoPageInput, adminId: string): Promise<AdminSeoPage> {
  const registry = await buildRegistry();
  const entry = registry.get(key);
  const path = entry ? entry.path : input.path;

  // A route pattern belongs to one page only, so two records never fight over the same URL.
  const clash = await SeoPageModel.exists({ path, key: { $ne: key } });
  const registryClash = [...registry.values()].some((other) => other.key !== key && other.path === path);
  if (clash || registryClash) throw ApiError.conflict('هذا المسار مستخدم لصفحة أخرى', { code: 'SEO_PATH_IN_USE', errors: { path: 'هذا المسار مستخدم لصفحة أخرى' } });

  await SeoPageModel.findOneAndReplace(
    { key },
    { ...input, key, path, label: input.label || entry?.label || '', updatedBy: new Types.ObjectId(adminId) },
    { upsert: true, runValidators: true },
  );
  return (await adminPage(key))!;
}

/**
 * "عودة للوضع الافتراضي": the original defaults apply again and are what the website shows. The
 * custom layer is removed (built-in and content pages), or emptied for a page added in "إدارة SEO"
 * (which keeps its address and name; its defaults are generated from its name). Page content and
 * every other setting are untouched.
 */
export async function restoreSeoDefaults(key: string): Promise<AdminSeoPage> {
  const registry = await buildRegistry();
  if (registry.has(key)) {
    await SeoPageModel.deleteOne({ key });
  } else {
    const doc = (await SeoPageModel.findOne({ key }).lean()) as SeoPage | null;
    if (!doc) throw ApiError.notFound('الصفحة غير موجودة', { code: 'SEO_PAGE_NOT_FOUND' });
    await SeoPageModel.findOneAndReplace({ key }, { key, path: doc.path, label: doc.label ?? '', ...EMPTY_SEO_VALUES, contentHeading: '', contentBody: '' });
  }
  const page = await adminPage(key);
  if (!page) throw ApiError.notFound('الصفحة غير موجودة', { code: 'SEO_PAGE_NOT_FOUND' });
  return page;
}

/** Removes the saved settings: the page goes back to its defaults, and a page added here is removed. */
export async function resetSeoPage(key: string): Promise<{ reset: boolean }> {
  const result = await SeoPageModel.deleteOne({ key });
  return { reset: result.deletedCount === 1 };
}

/** Effective robots / canonical of a page key, for the sitemap. */
export async function seoIndexingByKey(): Promise<Map<string, { path: string; index: boolean; canonicalUrl: string; dynamic: boolean }>> {
  const pages = await listPublicSeoPages();
  return new Map(
    pages.map((page) => [
      page.key,
      {
        path: page.path,
        index: page.custom ? page.custom.robotsIndex : page.defaults.robotsIndex,
        canonicalUrl: page.custom?.canonicalUrl || page.defaults.canonicalUrl,
        dynamic: page.path.includes('*') || page.path.includes(':'),
      },
    ]),
  );
}
