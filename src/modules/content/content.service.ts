import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { UserModel } from '../users/user.model.js';
import { ContentPageModel, type ContentPage } from './content-page.model.js';
import {
  CONTENT_BLOCK_TYPES,
  CONTENT_ICONS,
  CONTENT_LIMITS,
  CONTENT_PAGE_KEYS,
  CONTENT_PAGE_LABELS,
  CONTENT_PAGE_PATHS,
  CONTENT_TONES,
  CTA_TARGETS,
  INITIAL_LEGAL_VERSION,
  isLegalPage,
  LIST_STYLES,
  SECTION_TYPES_BY_PAGE,
  type ContentPageKey,
  type LegalPageKey,
} from './content.constants.js';
import type { PageContentInput, PublishInput, SaveDraftInput } from './content.validation.js';

/** Published page as both clients render it (GET /api/pages/:key). */
export interface PublicContentPage {
  key: ContentPageKey;
  path: string;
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

const pageNotFound = () => ApiError.notFound('الصفحة غير متاحة حالياً', { code: 'CONTENT_PAGE_NOT_FOUND' });
const conflict = () =>
  ApiError.conflict('تم تعديل هذه الصفحة من جلسة أخرى. أعد تحميل الصفحة لرؤية آخر نسخة قبل الحفظ.', { code: 'CONTENT_PAGE_CONFLICT' });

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

function toPublic(doc: ContentPage): PublicContentPage {
  const key = doc.key as ContentPageKey;
  return {
    key,
    path: CONTENT_PAGE_PATHS[key],
    ...contentView(doc.published as StoredContent),
    revision: doc.publishedRevision,
    publishedAt: iso(doc.publishedAt),
    version: isLegalPage(key) ? doc.legalVersion ?? INITIAL_LEGAL_VERSION : null,
  };
}

/** The published content of a page; 404 while it has never been published. */
export async function getPublishedPage(key: ContentPageKey): Promise<PublicContentPage> {
  const doc = (await ContentPageModel.findOne({ key, published: { $ne: null } }).lean()) as ContentPage | null;
  if (!doc?.published) throw pageNotFound();
  return toPublic(doc);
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
  sectionTypesByPage: SECTION_TYPES_BY_PAGE,
});

/** Every managed page with its publication state (Dashboard list). */
export async function listAdminPages() {
  const docs = (await ContentPageModel.find().lean()) as ContentPage[];
  const names = await editorNames(docs.flatMap((doc) => [doc.publishedBy, doc.draftUpdatedBy]));
  const byKey = new Map(docs.map((doc) => [doc.key, doc]));
  return {
    pages: CONTENT_PAGE_KEYS.map((key) => {
      const doc = byKey.get(key);
      return {
        key,
        label: CONTENT_PAGE_LABELS[key],
        path: CONTENT_PAGE_PATHS[key],
        legal: isLegalPage(key),
        exists: Boolean(doc),
        title: doc?.draft.title ?? CONTENT_PAGE_LABELS[key],
        sectionCount: doc?.draft.sections?.length ?? 0,
        published: Boolean(doc?.published),
        publishedRevision: doc?.publishedRevision ?? 0,
        publishedAt: iso(doc?.publishedAt),
        publishedBy: doc?.publishedBy ? names.get(doc.publishedBy.toString()) ?? null : null,
        draftUpdatedAt: iso(doc?.draftUpdatedAt),
        draftUpdatedBy: doc?.draftUpdatedBy ? names.get(doc.draftUpdatedBy.toString()) ?? null : null,
        hasUnpublishedChanges: doc?.hasUnpublishedChanges ?? false,
        legalVersion: doc && isLegalPage(key) ? doc.legalVersion ?? INITIAL_LEGAL_VERSION : null,
      };
    }),
    config: contentEditorConfig(),
  };
}

async function adminView(doc: ContentPage) {
  const key = doc.key as ContentPageKey;
  const names = await editorNames([doc.publishedBy, doc.draftUpdatedBy]);
  return {
    key,
    label: CONTENT_PAGE_LABELS[key],
    path: CONTENT_PAGE_PATHS[key],
    legal: isLegalPage(key),
    sectionTypes: SECTION_TYPES_BY_PAGE[key],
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
function assertSectionTypes(key: ContentPageKey, content: PageContentInput) {
  const allowed = SECTION_TYPES_BY_PAGE[key];
  const errors: Record<string, string> = {};
  content.sections.forEach((section, index) => {
    if (!allowed.includes(section.type)) errors[`content.sections.${index}.type`] = 'هذا النوع من الأقسام غير متاح في هذه الصفحة';
  });
  if (Object.keys(errors).length) throw ApiError.validation(errors);
}

/** Saves the draft (invisible to visitors until published). */
export async function saveDraft(key: ContentPageKey, input: SaveDraftInput, adminId: string) {
  assertSectionTypes(key, input.content);
  const current = await findPage(key);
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
