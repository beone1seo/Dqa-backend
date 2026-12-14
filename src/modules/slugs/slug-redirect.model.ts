import { model, Schema, type InferSchemaType, type Types } from 'mongoose';

export const REDIRECT_KINDS = ['service', 'page', 'article'] as const;
export type RedirectKind = (typeof REDIRECT_KINDS)[number];

/**
 * An old public address and the item it belonged to ("old-slug redirect").
 *
 *  - `fromPath` is the old path ("/services/old-slug", "/about-old", "/articles/old-slug"), unique.
 *  - `target` is the item's stable id (a service, a content page or an article), never another path: the
 *    destination is always the item's *current* path, computed when the old address is opened.
 *    Renaming the same item several times therefore never builds a chain, and an old address can
 *    never point at another old address (no redirect loops).
 *  - A service path also covers everything below it: /services/old/child resolves through the
 *    redirect of /services/old (renaming a main service keeps every sub-service address working).
 *
 * Entries are removed when their target is deleted, and when live content takes the old address
 * again (a new page or service created with that slug always wins over a redirect).
 */
const slugRedirectSchema = new Schema(
  {
    kind: { type: String, enum: REDIRECT_KINDS, required: true },
    fromPath: { type: String, required: true, maxlength: 800 },
    target: { type: Schema.Types.ObjectId, required: true },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'slug_redirects' },
);

slugRedirectSchema.index({ fromPath: 1 }, { unique: true, name: 'uniq_from_path' });
slugRedirectSchema.index({ target: 1 }, { name: 'by_target' });

export type SlugRedirect = InferSchemaType<typeof slugRedirectSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const SlugRedirectModel = model('SlugRedirect', slugRedirectSchema);
