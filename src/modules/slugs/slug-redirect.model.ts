import { model, Schema, type InferSchemaType, type Types } from 'mongoose';

export const REDIRECT_KINDS = ['service', 'page', 'article'] as const;
export type RedirectKind = (typeof REDIRECT_KINDS)[number];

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
