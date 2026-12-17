import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { UserModel } from '../users/user.model.js';
import { contentEditorConfig } from '../content/content.service.js';
import { SitePageModel, type SitePage } from './site-page.model.js';
import {
  SITE_BUTTON_STYLES,
  SITE_LINK_TARGETS,
  SITE_PAGE_LIMITS,
  SITE_PAGES,
  SITE_SECTION_TYPES,
  sitePageDefinition,
  type SitePageKey,
} from './site-pages.constants.js';
import type { SaveSiteDraftInput, SitePageContentInput } from './site-pages.validation.js';

/** Published content of a fixed website page (GET /api/site-pages/:key). */
export interface PublicSitePage {
  key: SitePageKey;
  path: string;
  hero: Record<string, unknown> | null;
  sections: unknown[];
  /** Publication number: changes every time the page is published. */
  revision: number;
  publishedAt: string | null;
}

const pageNotFound = () => ApiError.notFound('الصفحة غير متاحة حالياً', { code: 'SITE_PAGE_NOT_FOUND' });
const conflict = () =>
  ApiError.conflict('تم تعديل هذه الصفحة من جلسة أخرى. أعد تحميل الصفحة لرؤية آخر نسخة قبل الحفظ.', { code: 'SITE_PAGE_CONFLICT' });

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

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

/** Stored content -> { hero, sections } (a missing hero is null). */
function contentView(content: unknown): { hero: Record<string, unknown> | null; sections: unknown[] } {
  const c = (canonical(content ?? {}) ?? {}) as Record<string, unknown>;
  const hero = c.hero && typeof c.hero === 'object' ? (c.hero as Record<string, unknown>) : null;
  return {
    hero: hero ? { badge: '', subtitle: '', description: '', buttons: [], ...hero } : null,
    sections: Array.isArray(c.sections) ? c.sections : [],
  };
}

/** Stored form of a content: a null hero is kept explicitly (canonical() drops nulls). */
const stored = (content: SitePageContentInput | ReturnType<typeof contentView>) => {
  const { hero, sections } = content;
  return { hero: hero ? canonical(hero) : null, sections: canonical(sections) };
};

function toPublic(doc: SitePage): PublicSitePage {
  const definition = sitePageDefinition(doc.key as SitePageKey);
  return {
    key: doc.key as SitePageKey,
    path: definition.path,
    ...contentView(doc.published),
    revision: doc.publishedRevision,
    publishedAt: iso(doc.publishedAt),
  };
}

/** The published content of a page; 404 while it has never been published. */
export async function getPublishedSitePage(key: SitePageKey): Promise<PublicSitePage> {
  const doc = (await SitePageModel.findOne({ key, published: { $ne: null } }).lean()) as SitePage | null;
  if (!doc?.published) throw pageNotFound();
  return toPublic(doc);
}

// ---------------------------------------------------------------- Dashboard

async function editorNames(ids: (Types.ObjectId | null | undefined)[]) {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map<string, string>();
  const users = await UserModel.find({ _id: { $in: unique.map((id) => new Types.ObjectId(id)) } }, { firstName: 1, secondName: 1, thirdName: 1 }).lean();
  return new Map(users.map((user) => [user._id.toString(), [user.firstName, user.secondName, user.thirdName].filter(Boolean).join(' ')]));
}

/** What the editor needs: the content pages' limits and icons, plus the header's options. */
export const sitePageEditorConfig = () => ({
  ...contentEditorConfig(),
  sectionTypes: SITE_SECTION_TYPES,
  heroLimits: SITE_PAGE_LIMITS,
  linkTargets: SITE_LINK_TARGETS,
  buttonStyles: SITE_BUTTON_STYLES,
});

function definitionView(key: SitePageKey) {
  const definition = sitePageDefinition(key);
  return {
    key,
    label: definition.label,
    path: definition.path,
    description: definition.description,
    heroManagedIn: definition.heroManagedIn ?? null,
    signedInOnly: definition.signedInOnly === true,
  };
}

/** Every fixed website page with its publication state (Dashboard list, in the website's order). */
export async function listAdminSitePages() {
  // Typed by Mongoose from the projection: every field except draft and published (not needed here).
  const docs = await SitePageModel.find({}, { draft: 0, published: 0 }).lean();
  const byKey = new Map(docs.map((doc) => [doc.key, doc]));
  const names = await editorNames(docs.flatMap((doc) => [doc.publishedBy, doc.draftUpdatedBy]));
  return {
    pages: SITE_PAGES.map((definition) => {
      const doc = byKey.get(definition.key);
      return {
        ...definitionView(definition.key),
        exists: Boolean(doc),
        published: Boolean(doc?.publishedRevision),
        publishedAt: iso(doc?.publishedAt),
        publishedBy: doc?.publishedBy ? names.get(doc.publishedBy.toString()) ?? null : null,
        draftUpdatedAt: iso(doc?.draftUpdatedAt),
        hasUnpublishedChanges: doc?.hasUnpublishedChanges ?? false,
      };
    }),
    config: sitePageEditorConfig(),
  };
}

async function adminView(doc: SitePage) {
  const key = doc.key as SitePageKey;
  const names = await editorNames([doc.publishedBy, doc.draftUpdatedBy]);
  return {
    ...definitionView(key),
    sectionTypes: SITE_SECTION_TYPES,
    draft: contentView(doc.draft),
    draftRevision: doc.draftRevision,
    draftUpdatedAt: iso(doc.draftUpdatedAt),
    draftUpdatedBy: doc.draftUpdatedBy ? names.get(doc.draftUpdatedBy.toString()) ?? null : null,
    published: doc.published ? contentView(doc.published) : null,
    publishedRevision: doc.publishedRevision,
    publishedAt: iso(doc.publishedAt),
    publishedBy: doc.publishedBy ? names.get(doc.publishedBy.toString()) ?? null : null,
    hasUnpublishedChanges: doc.hasUnpublishedChanges,
  };
}

async function findPage(key: SitePageKey): Promise<SitePage> {
  const doc = (await SitePageModel.findOne({ key }).lean()) as SitePage | null;
  if (!doc) throw pageNotFound();
  return doc;
}

export async function getAdminSitePage(key: SitePageKey) {
  return { page: await adminView(await findPage(key)), config: sitePageEditorConfig() };
}

/** The header must exist exactly where the page manages it; only the allowed section types. */
function assertShape(key: SitePageKey, content: SitePageContentInput) {
  const definition = sitePageDefinition(key);
  const errors: Record<string, string> = {};
  if (definition.heroManagedIn && content.hero) errors['content.hero'] = `واجهة هذه الصفحة تُدار من «${definition.heroManagedIn.label}»`;
  if (!definition.heroManagedIn && !content.hero) errors['content.hero.title'] = 'اكتب العنوان الرئيسي';
  content.sections.forEach((section, index) => {
    if (!(SITE_SECTION_TYPES as readonly string[]).includes(section.type)) {
      errors[`content.sections.${index}.type`] = 'هذا النوع من الأقسام غير متاح في هذه الصفحة';
    }
  });
  if (Object.keys(errors).length) throw ApiError.validation(errors);
}

/** Saves the draft (invisible to visitors until published). Only this page's document changes. */
export async function saveSiteDraft(key: SitePageKey, input: SaveSiteDraftInput, adminId: string) {
  assertShape(key, input.content);
  const current = await findPage(key);
  if (current.draftRevision !== input.expectedRevision) throw conflict();
  const draft = stored(input.content);
  const saved = (await SitePageModel.findOneAndUpdate(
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
  ).lean()) as SitePage | null;
  if (!saved) throw conflict();
  return { page: await adminView(saved) };
}

export async function publishSitePage(key: SitePageKey, expectedRevision: number, adminId: string) {
  const current = await findPage(key);
  if (current.draftRevision !== expectedRevision) throw conflict();
  const saved = (await SitePageModel.findOneAndUpdate(
    { key, draftRevision: expectedRevision },
    {
      $set: {
        published: stored(contentView(current.draft)),
        publishedAt: new Date(),
        publishedBy: new Types.ObjectId(adminId),
        hasUnpublishedChanges: false,
      },
      $inc: { publishedRevision: 1 },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean()) as SitePage | null;
  if (!saved) throw conflict();
  return { page: await adminView(saved) };
}

/** Drops the unpublished changes: the draft becomes the published content again. */
export async function discardSiteDraft(key: SitePageKey, expectedRevision: number, adminId: string) {
  const current = await findPage(key);
  if (!current.published) throw ApiError.conflict('لم تُنشر هذه الصفحة بعد، فلا توجد نسخة منشورة للرجوع إليها', { code: 'SITE_PAGE_NOT_PUBLISHED' });
  if (current.draftRevision !== expectedRevision) throw conflict();
  const saved = (await SitePageModel.findOneAndUpdate(
    { key, draftRevision: expectedRevision },
    {
      $set: {
        draft: stored(contentView(current.published)),
        draftUpdatedAt: new Date(),
        draftUpdatedBy: new Types.ObjectId(adminId),
        hasUnpublishedChanges: false,
      },
      $inc: { draftRevision: 1 },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean()) as SitePage | null;
  if (!saved) throw conflict();
  return { page: await adminView(saved) };
}
