import { model, Schema, type InferSchemaType, type Types } from 'mongoose';
import { SITE_PAGE_KEYS } from './site-pages.constants.js';

/**
 * Content of a fixed website page ("إدارة الصفحات"): { hero, sections }. The shape is validated
 * by site-pages.validation.ts before every write (the same section types as the content pages).
 */
const sitePageSchema = new Schema(
  {
    /** Stable identifier of the page (see SITE_PAGE_KEYS). Never changes. */
    key: { type: String, required: true, immutable: true, enum: SITE_PAGE_KEYS },
    draft: { type: Schema.Types.Mixed, required: true },
    draftRevision: { type: Number, required: true, default: 1, min: 1 },
    draftUpdatedAt: { type: Date, default: null },
    draftUpdatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    published: { type: Schema.Types.Mixed, default: null },
    /** Number of publications (0 = never published). */
    publishedRevision: { type: Number, required: true, default: 0, min: 0 },
    publishedAt: { type: Date, default: null },
    publishedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /** The draft differs from the published copy. */
    hasUnpublishedChanges: { type: Boolean, required: true, default: false },
  },
  { timestamps: true, strict: 'throw', versionKey: false, minimize: false, collection: 'site_pages' },
);

sitePageSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });

export type SitePage = InferSchemaType<typeof sitePageSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const SitePageModel = model('SitePage', sitePageSchema);
