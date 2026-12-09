import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { UserModel } from '../users/user.model.js';
import { SEO_LIMITS, SeoPageModel, TWITTER_CARDS, type SeoPage, type TwitterCard } from './seo.model.js';
import type { SaveSeoPageInput } from './seo.validation.js';

/** SEO settings as the website applies them (public: no editor information). */
export interface PublicSeoPage {
  key: string;
  path: string;
  metaTitle: string;
  metaDescription: string;
  keywords: string;
  canonicalUrl: string;
  robotsIndex: boolean;
  robotsFollow: boolean;
  ogTitle: string;
  ogDescription: string;
  ogImageUrl: string;
  twitterCard: TwitterCard;
  twitterTitle: string;
  twitterDescription: string;
  twitterImageUrl: string;
  contentHeading: string;
  contentBody: string;
}

export interface AdminSeoPage extends PublicSeoPage {
  label: string;
  updatedAt: string;
  updatedBy: { fullName: string; email: string } | null;
}

function toPublic(doc: SeoPage): PublicSeoPage {
  return {
    key: doc.key,
    path: doc.path,
    metaTitle: doc.metaTitle ?? '',
    metaDescription: doc.metaDescription ?? '',
    keywords: doc.keywords ?? '',
    canonicalUrl: doc.canonicalUrl ?? '',
    robotsIndex: doc.robotsIndex !== false,
    robotsFollow: doc.robotsFollow !== false,
    ogTitle: doc.ogTitle ?? '',
    ogDescription: doc.ogDescription ?? '',
    ogImageUrl: doc.ogImageUrl ?? '',
    twitterCard: (TWITTER_CARDS as readonly string[]).includes(doc.twitterCard ?? '') ? (doc.twitterCard as TwitterCard) : 'summary_large_image',
    twitterTitle: doc.twitterTitle ?? '',
    twitterDescription: doc.twitterDescription ?? '',
    twitterImageUrl: doc.twitterImageUrl ?? '',
    contentHeading: doc.contentHeading ?? '',
    contentBody: doc.contentBody ?? '',
  };
}

/** Every saved page (public website, GET /api/seo/pages). */
export async function listPublicSeoPages(): Promise<PublicSeoPage[]> {
  const docs = await SeoPageModel.find().sort({ key: 1 }).lean();
  return (docs as unknown as SeoPage[]).map(toPublic);
}

/** Every saved page with who changed it last (Dashboard). */
export async function listAdminSeoPages(): Promise<{ pages: AdminSeoPage[]; limits: typeof SEO_LIMITS }> {
  const docs = (await SeoPageModel.find().sort({ key: 1 }).lean()) as unknown as SeoPage[];
  const editorIds = [...new Set(docs.map((doc) => doc.updatedBy?.toString()).filter(Boolean))] as string[];
  const editors = editorIds.length
    ? await UserModel.find({ _id: { $in: editorIds.map((id) => new Types.ObjectId(id)) } }, { firstName: 1, secondName: 1, thirdName: 1, email: 1 }).lean()
    : [];
  const byId = new Map(
    editors.map((user) => [user._id.toString(), { fullName: [user.firstName, user.secondName, user.thirdName].filter(Boolean).join(' '), email: user.email }]),
  );
  return {
    pages: docs.map((doc) => ({
      ...toPublic(doc),
      label: doc.label ?? '',
      updatedAt: doc.updatedAt.toISOString(),
      updatedBy: doc.updatedBy ? byId.get(doc.updatedBy.toString()) ?? null : null,
    })),
    limits: SEO_LIMITS,
  };
}

/** Creates or replaces the settings of one page. */
export async function saveSeoPage(key: string, input: SaveSeoPageInput, adminId: string): Promise<PublicSeoPage> {
  // A route pattern belongs to one page only, so two records never fight over the same URL.
  const clash = await SeoPageModel.exists({ path: input.path, key: { $ne: key } });
  if (clash) throw ApiError.conflict('هذا المسار مستخدم لصفحة أخرى', { code: 'SEO_PATH_IN_USE' });

  const saved = await SeoPageModel.findOneAndUpdate(
    { key },
    { $set: { ...input, key, updatedBy: new Types.ObjectId(adminId) } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  ).lean();
  return toPublic(saved as unknown as SeoPage);
}

/** Removes the saved settings: the page goes back to its default metadata. */
export async function resetSeoPage(key: string): Promise<{ reset: boolean }> {
  const result = await SeoPageModel.deleteOne({ key });
  return { reset: result.deletedCount === 1 };
}
