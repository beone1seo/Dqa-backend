import { model, Schema, type InferSchemaType, type Types } from 'mongoose';
import {
  CONTENT_BLOCK_TYPES,
  CONTENT_ICONS,
  CONTENT_LIMITS as L,
  CONTENT_PAGE_KEY_PATTERN,
  CONTENT_SECTION_TYPES,
  PAGE_LAYOUTS,
  CONTENT_TONES,
  CTA_TARGETS,
  INITIAL_LEGAL_VERSION,
  LIST_STYLES,
} from './content.constants.js';

/** One block of a content section (paragraph, sub-heading, list, image or highlighted note). */
const blockSchema = new Schema(
  {
    id: { type: String, required: true, maxlength: 24 },
    type: { type: String, enum: CONTENT_BLOCK_TYPES, required: true },
    text: { type: String, default: undefined, maxlength: L.paragraph },
    items: { type: [{ type: String, maxlength: L.listItem }], default: undefined },
    style: { type: String, enum: LIST_STYLES, default: undefined },
    url: { type: String, default: undefined, maxlength: 500 },
    alt: { type: String, default: undefined, maxlength: L.imageAlt },
    caption: { type: String, default: undefined, maxlength: L.caption },
  },
  { _id: false, strict: 'throw' },
);

/** One card of a "features" section. */
const featureSchema = new Schema(
  {
    id: { type: String, required: true, maxlength: 24 },
    icon: { type: String, enum: CONTENT_ICONS, required: true },
    tone: { type: String, enum: CONTENT_TONES, default: 'orange' },
    title: { type: String, required: true, maxlength: L.featureTitle },
    text: { type: String, default: '', maxlength: L.featureText },
  },
  { _id: false, strict: 'throw' },
);

/** A page section; which fields are used depends on `type` (see content.constants.ts). */
const sectionSchema = new Schema(
  {
    id: { type: String, required: true, maxlength: 24 },
    type: { type: String, enum: CONTENT_SECTION_TYPES, required: true },
    title: { type: String, default: '', maxlength: L.sectionTitle },
    badge: { type: String, default: undefined, maxlength: L.badge },
    subtitle: { type: String, default: undefined, maxlength: L.sectionSubtitle },
    icon: { type: String, enum: CONTENT_ICONS, default: undefined },
    highlight: { type: Boolean, default: undefined },
    image: { type: new Schema({ url: { type: String, maxlength: 500 }, alt: { type: String, maxlength: L.imageAlt } }, { _id: false, strict: 'throw' }), default: undefined },
    blocks: { type: [blockSchema], default: undefined },
    items: { type: [featureSchema], default: undefined },
    footnote: { type: String, default: undefined, maxlength: L.sectionSubtitle },
    cta: { type: new Schema({ label: { type: String, maxlength: L.ctaLabel }, target: { type: String, enum: CTA_TARGETS } }, { _id: false, strict: 'throw' }), default: undefined },
  },
  { _id: false, strict: 'throw' },
);

/** The editable content of a page (the draft, or the published copy of it). */
const pageContentSchema = new Schema(
  {
    /** Short name: breadcrumb, browser title, mobile header, footer links. */
    title: { type: String, required: true, maxlength: L.title },
    /** Main heading of the page band (legal pages). */
    heading: { type: String, default: '', maxlength: L.heading },
    intro: { type: String, default: '', maxlength: L.intro },
    /** One line about the page, shown where another page links to it ("وثيقة ذات صلة"). */
    summary: { type: String, default: '', maxlength: L.summary },
    /** Line under the update date in the legal status card ('' = the number of sections). */
    statusNote: { type: String, default: '', maxlength: L.statusNote },
    tocHeading: { type: String, default: '', maxlength: L.tocHeading },
    sections: { type: [sectionSchema], default: [], validate: [(v: unknown[]) => v.length <= L.sections, 'Too many sections'] },
  },
  { _id: false, strict: 'throw' },
);

/**
 * One managed page. Admins edit `draft` (saved as often as they like, invisible to visitors);
 * "نشر" copies it to `published`, which is the only content the public API returns.
 * `draftRevision` guards against two admins overwriting each other's draft.
 * Legal pages carry `legalVersion`, the version registration must accept (bumped on demand when
 * a changed document is published).
 */
const contentPageSchema = new Schema(
  {
    /** Stable identifier: a system key (about, privacy, terms) or "page-<random>". Never changes. */
    key: { type: String, required: true, immutable: true, maxlength: 60, match: CONTENT_PAGE_KEY_PATTERN },
    /**
     * Public address: the website shows the page at /<slug>. Editable from the Dashboard (with a
     * confirmation); old addresses keep redirecting (modules/slugs). Set on every page by the
     * start-up migration (system pages keep their original address: slug = key).
     */
    slug: { type: String, trim: true, lowercase: true, maxlength: 80, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ },
    /** Which design draws the page (see PAGE_LAYOUTS). */
    layout: { type: String, enum: PAGE_LAYOUTS, default: 'sections' },
    /** Order in the Dashboard list and in the site / app menus (ascending). */
    order: { type: Number, default: 0, min: 0 },
    /** Listed in the website footer and the app menu (custom pages). */
    showInMenu: { type: Boolean, default: false },
    draft: { type: pageContentSchema, required: true },
    draftRevision: { type: Number, required: true, default: 1, min: 1 },
    draftUpdatedAt: { type: Date, default: null },
    draftUpdatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    published: { type: pageContentSchema, default: null },
    /** Number of publications (0 = never published). */
    publishedRevision: { type: Number, required: true, default: 0, min: 0 },
    publishedAt: { type: Date, default: null },
    publishedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /** The draft differs from the published copy. */
    hasUnpublishedChanges: { type: Boolean, required: true, default: false },
    legalVersion: { type: String, default: INITIAL_LEGAL_VERSION, maxlength: 16 },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'content_pages' },
);

contentPageSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });
// Partial: pages created before slugs existed have none until the start-up migration sets it.
contentPageSchema.index({ slug: 1 }, { unique: true, name: 'uniq_slug', partialFilterExpression: { slug: { $type: 'string' } } });

export type ContentPage = InferSchemaType<typeof contentPageSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export type PageContent = InferSchemaType<typeof pageContentSchema>;
export const ContentPageModel = model('ContentPage', contentPageSchema);
