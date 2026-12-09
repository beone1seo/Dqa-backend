import { model, Schema, type InferSchemaType, type Types } from 'mongoose';

export const TWITTER_CARDS = ['summary', 'summary_large_image'] as const;
export type TwitterCard = (typeof TWITTER_CARDS)[number];

/** Hard limits (the Dashboard also shows the recommended lengths: title 50–60, description 150–160). */
export const SEO_LIMITS = {
  label: 80,
  path: 200,
  metaTitle: 120,
  metaDescription: 320,
  keywords: 300,
  url: 500,
  ogTitle: 120,
  ogDescription: 320,
  twitterTitle: 120,
  twitterDescription: 320,
  contentHeading: 160,
  contentBody: 5000,
} as const;

/**
 * SEO settings of one website page, managed from the Dashboard ("إدارة SEO").
 *
 *  - `key` is a stable page identifier ("home", "services", "service-detail", or a custom page);
 *    `path` is the website route pattern it applies to ("/", "/services", "/services/*").
 *    The website keeps the list of its built-in pages with default metadata; a page without a
 *    record here uses those defaults. New pages need no backend change: they are added by key.
 *  - Empty strings mean "use the default".
 */
const seoPageSchema = new Schema(
  {
    key: { type: String, required: true, maxlength: 60 },
    path: { type: String, required: true, maxlength: SEO_LIMITS.path },
    label: { type: String, default: '', maxlength: SEO_LIMITS.label },
    metaTitle: { type: String, default: '', maxlength: SEO_LIMITS.metaTitle },
    metaDescription: { type: String, default: '', maxlength: SEO_LIMITS.metaDescription },
    keywords: { type: String, default: '', maxlength: SEO_LIMITS.keywords },
    canonicalUrl: { type: String, default: '', maxlength: SEO_LIMITS.url },
    robotsIndex: { type: Boolean, default: true },
    robotsFollow: { type: Boolean, default: true },
    ogTitle: { type: String, default: '', maxlength: SEO_LIMITS.ogTitle },
    ogDescription: { type: String, default: '', maxlength: SEO_LIMITS.ogDescription },
    ogImageUrl: { type: String, default: '', maxlength: SEO_LIMITS.url },
    twitterCard: { type: String, enum: TWITTER_CARDS, default: 'summary_large_image' },
    twitterTitle: { type: String, default: '', maxlength: SEO_LIMITS.twitterTitle },
    twitterDescription: { type: String, default: '', maxlength: SEO_LIMITS.twitterDescription },
    twitterImageUrl: { type: String, default: '', maxlength: SEO_LIMITS.url },
    /** Optional SEO text shown on the page (introduction / descriptive content). */
    contentHeading: { type: String, default: '', maxlength: SEO_LIMITS.contentHeading },
    contentBody: { type: String, default: '', maxlength: SEO_LIMITS.contentBody },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'seo_pages' },
);

seoPageSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });

export type SeoPage = InferSchemaType<typeof seoPageSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const SeoPageModel = model('SeoPage', seoPageSchema);
