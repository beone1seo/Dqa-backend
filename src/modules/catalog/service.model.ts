import { model, Schema, Types, type InferSchemaType } from 'mongoose';
import { DEFAULT_SERVICE_ICON, SERVICE_ICONS } from './service-icons.js';

/**
 * One node of the DQA service catalogue. Main services and sub-services share this collection:
 * a main service has `parent: null`, a sub-service points at its parent (any depth).
 *
 *  - `ancestors` is the ordered list of parent ids from the root down to the direct parent
 *    (materialized path). It makes "the whole subtree of X" a single indexed query
 *    (`{ ancestors: X }`), which deletion, deactivation and moves rely on.
 *  - `slug` is the stable, URL-safe public identifier used by the website and app routes
 *    (/services/<slug>/<child-slug>/...). Unique across the catalogue.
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
    icon: { type: String, enum: SERVICE_ICONS, default: DEFAULT_SERVICE_ICON },
    /** Optional image: an uploaded file path (/uploads/...) or an https URL. */
    imageUrl: { type: String, trim: true, maxlength: 500, default: '' },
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
