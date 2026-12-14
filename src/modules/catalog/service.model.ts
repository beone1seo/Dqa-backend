import { model, Schema, Types, type InferSchemaType } from 'mongoose';
import { DEFAULT_SERVICE_ICON, SERVICE_ICONS } from './service-icons.js';

/** How a service is pictured on cards and lists: its icon, or its image (falls back to the icon when no image is set). */
export const SERVICE_VISUAL_TYPES = ['icon', 'image'] as const;
export type ServiceVisualType = (typeof SERVICE_VISUAL_TYPES)[number];

/**
 * One node of the DQA service catalogue. Main services and sub-services share this collection:
 * a main service has `parent: null`, a sub-service points at its parent (any depth).
 *
 *  - `ancestors` is the ordered list of parent ids from the root down to the direct parent
 *    (materialized path). It makes "the whole subtree of X" a single indexed query
 *    (`{ ancestors: X }`), which deletion, deactivation and moves rely on.
 *  - `slug` is the URL-safe public identifier used by the website and app routes
 *    (/services/<slug>/<child-slug>/...). Unique across the catalogue. Admins may change it (after a
 *    confirmation); the old address keeps working through the redirect table (modules/slugs).
 *    Internal links (notifications, health check, review requests) use the id, never the slug.
 *  - `order` sorts siblings (ascending).
 *  - An inactive node hides itself and its whole subtree from the public API.
 */
const serviceSchema = new Schema(
  {
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 80, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ },
    parent: { type: Schema.Types.ObjectId, ref: 'Service', default: null },
    ancestors: { type: [Schema.Types.ObjectId], default: [] },

    title: { type: String, required: true, trim: true, maxlength: 160 },
    /** Wording of the compact row under an expanded main service (reference 13), when it differs from `title`. */
    listTitle: { type: String, trim: true, maxlength: 200, default: '' },
    /** Small label above the title ("خدمات قانونية"). Main services; children inherit their root's. */
    category: { type: String, trim: true, maxlength: 60, default: '' },
    description: { type: String, trim: true, maxlength: 600, default: '' },
    /** Short line under the title (cards and the service page). */
    subtitle: { type: String, trim: true, maxlength: 200, default: '' },
    icon: { type: String, enum: SERVICE_ICONS, default: DEFAULT_SERVICE_ICON },
    /** Optional image: an uploaded file path (/uploads/...) or an https URL. */
    imageUrl: { type: String, trim: true, maxlength: 500, default: '' },
    /** Cards show the icon (default) or the image above (icon again when no image is set). Older documents: icon. */
    visualType: { type: String, enum: SERVICE_VISUAL_TYPES, default: 'icon' },

    // Service page appearance (website; the app also shows the header image).
    /** Header / hero image of the service page. */
    heroImageUrl: { type: String, trim: true, maxlength: 500, default: '' },
    /** Heading of the service page; empty = title. */
    pageTitle: { type: String, trim: true, maxlength: 160, default: '' },
    /** Text under the page heading; empty = intro, then description. */
    pageDescription: { type: String, trim: true, maxlength: 600, default: '' },

    // SEO: website only, never sent to the mobile app.
    seoTitle: { type: String, trim: true, maxlength: 120, default: '' },
    seoDescription: { type: String, trim: true, maxlength: 320, default: '' },
    /** Open Graph image for social previews; empty = header image, then card image. */
    ogImageUrl: { type: String, trim: true, maxlength: 500, default: '' },
    /** Canonical URL of the service page ('' = the page's own address). */
    canonicalUrl: { type: String, trim: true, maxlength: 500, default: '' },
    /** false = noindex (kept out of search results and of the sitemap). Older documents: indexed. */
    robotsIndex: { type: Boolean, default: true },
    /** Heading above the sub-services of the expanded card ("الخدمات الفرعية لتأسيس الشركات:"). */
    subServicesHeading: { type: String, trim: true, maxlength: 160, default: '' },
    /** Hero text of the sub-services screen (reference 17). */
    intro: { type: String, trim: true, maxlength: 400, default: '' },
    /** Call to action that closes the service ("احجز مع مكتب دقة"). Children inherit the nearest one set. */
    bookingAction: { type: String, trim: true, maxlength: 160, default: '' },
    /** Extra words matched by the search fields. */
    keywords: { type: String, trim: true, maxlength: 400, default: '' },

    order: { type: Number, required: true, default: 0, min: 0 },
    isActive: { type: Boolean, required: true, default: true },
    /** Main services only: shown as a card in the Home "خدماتنا" section. */
    showOnHome: { type: Boolean, required: true, default: true },
    /**
     * Sub-services only: optional "السعر الاسترشادي". `item` references an item of "أسعارنا"
     * (pricing_sections.items._id), the single source of the amount, currency and description; it
     * is shown only while enabled and while that item and its section are active and its amount is
     * above zero (pricing/indicative-price.ts). Absent on older documents = not shown.
     */
    indicativePrice: {
      type: new Schema(
        {
          enabled: { type: Boolean, required: true, default: false },
          item: { type: Schema.Types.ObjectId, default: null },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
    },
  },
  { timestamps: true, strict: 'throw', versionKey: false },
);

serviceSchema.index({ slug: 1 }, { unique: true, name: 'uniq_slug' });
serviceSchema.index({ parent: 1, order: 1 }, { name: 'by_parent_order' });
serviceSchema.index({ ancestors: 1 }, { name: 'by_ancestor' });

export type Service = InferSchemaType<typeof serviceSchema>;
export const ServiceModel = model('Service', serviceSchema);
export type ServiceDocument = ReturnType<typeof ServiceModel.hydrate>;
export type ServiceLean = Service & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
