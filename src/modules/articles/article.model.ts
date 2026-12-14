import { model, Schema, type Types } from 'mongoose';
import { ARTICLE_BLOCK_TYPES, ARTICLE_LIMITS, ARTICLE_STATUSES, type ArticleBlockType, type ArticleStatus } from './article.constants.js';

/**
 * One article ("المقالات"). Content and metadata live here; image files live in the article image
 * store (<UPLOADS_DIR>/articles) and are referenced by key only, with their real dimensions
 * (read from the file by the server, used to reserve the image's space on the page).
 *
 * Compact on purpose: no rendered HTML, no duplicated URLs, empty optional fields omitted
 * (`minimize`), and paragraph runs use one-letter keys.
 */

export interface ArticleImageRef {
  /** Image store key (32 hex). */
  key: string;
  w: number;
  h: number;
}

export interface ArticleRun {
  /** Text. */
  t: string;
  /** Bold. */
  b?: boolean;
  /** Link: a site path ("/services") or an http(s) URL. */
  l?: string;
}

export type ArticleBlock =
  | { type: Extract<ArticleBlockType, 'heading'>; text: string }
  | { type: Extract<ArticleBlockType, 'paragraph'>; runs: ArticleRun[] }
  | { type: Extract<ArticleBlockType, 'image'>; image: ArticleImageRef; alt?: string; caption?: string };

export interface ArticleSeo {
  metaTitle?: string;
  metaDescription?: string;
  keywords?: string;
  canonicalUrl?: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImage?: ArticleImageRef | null;
  /** false = noindex (absent = index). */
  index?: boolean;
}

export interface Article {
  _id: Types.ObjectId;
  title: string;
  h1?: string;
  /** Unique address (/articles/<slug>); absent on a draft that has none yet. */
  slug?: string;
  excerpt?: string;
  cover?: (ArticleImageRef & { alt?: string }) | null;
  content: ArticleBlock[];
  status: ArticleStatus;
  /** First publication (kept when unpublished and published again). */
  publishedAt?: Date | null;
  seo?: ArticleSeo;
  createdBy?: Types.ObjectId | null;
  updatedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const imageRefSchema = new Schema(
  {
    key: { type: String, required: true, match: /^[a-f0-9]{32}$/ },
    w: { type: Number, required: true, min: 1 },
    h: { type: Number, required: true, min: 1 },
  },
  { _id: false, strict: 'throw' },
);

const runSchema = new Schema(
  {
    t: { type: String, required: true, maxlength: ARTICLE_LIMITS.paragraph },
    b: { type: Boolean },
    l: { type: String, maxlength: ARTICLE_LIMITS.href },
  },
  { _id: false, strict: 'throw' },
);

const blockSchema = new Schema(
  {
    type: { type: String, enum: ARTICLE_BLOCK_TYPES, required: true },
    text: { type: String, maxlength: ARTICLE_LIMITS.heading },
    runs: { type: [runSchema], default: undefined },
    image: { type: imageRefSchema, default: undefined },
    alt: { type: String, maxlength: ARTICLE_LIMITS.alt },
    caption: { type: String, maxlength: ARTICLE_LIMITS.caption },
  },
  { _id: false, strict: 'throw' },
);

const seoSchema = new Schema(
  {
    metaTitle: { type: String, maxlength: ARTICLE_LIMITS.metaTitle },
    metaDescription: { type: String, maxlength: ARTICLE_LIMITS.metaDescription },
    keywords: { type: String, maxlength: ARTICLE_LIMITS.keywords },
    canonicalUrl: { type: String, maxlength: ARTICLE_LIMITS.canonicalUrl },
    ogTitle: { type: String, maxlength: ARTICLE_LIMITS.ogTitle },
    ogDescription: { type: String, maxlength: ARTICLE_LIMITS.ogDescription },
    ogImage: { type: imageRefSchema, default: undefined },
    index: { type: Boolean },
  },
  { _id: false, strict: 'throw' },
);

const articleSchema = new Schema(
  {
    title: { type: String, required: true, maxlength: ARTICLE_LIMITS.title },
    h1: { type: String, maxlength: ARTICLE_LIMITS.h1 },
    slug: { type: String, maxlength: 80 },
    excerpt: { type: String, maxlength: ARTICLE_LIMITS.excerpt },
    cover: {
      type: new Schema(
        {
          key: { type: String, required: true, match: /^[a-f0-9]{32}$/ },
          w: { type: Number, required: true, min: 1 },
          h: { type: Number, required: true, min: 1 },
          alt: { type: String, maxlength: ARTICLE_LIMITS.alt },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
    },
    content: { type: [blockSchema], default: [] },
    status: { type: String, enum: ARTICLE_STATUSES, required: true, default: 'draft' },
    publishedAt: { type: Date, default: undefined },
    seo: { type: seoSchema, default: undefined },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: undefined },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: undefined },
  },
  { timestamps: true, strict: 'throw', versionKey: false, minimize: true, collection: 'articles' },
);

// One article per address (drafts without a slug are not indexed).
articleSchema.index({ slug: 1 }, { unique: true, name: 'uniq_slug', partialFilterExpression: { slug: { $type: 'string' } } });
// Public list: published articles, newest first.
articleSchema.index({ status: 1, publishedAt: -1 }, { name: 'by_status_published' });
// Dashboard list: last changed first.
articleSchema.index({ updatedAt: -1 }, { name: 'by_updated' });

export const ArticleModel = model('Article', articleSchema);
