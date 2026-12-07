import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * Short-lived, single-use authorization to set a new password, issued only after a password-reset
 * OTP was verified. It is an opaque random token (only its hash is stored), not a JWT, so it can
 * never be used as an access token for anything else.
 */
const passwordResetGrantSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true, strict: 'throw', versionKey: false },
);

passwordResetGrantSchema.index({ tokenHash: 1 }, { unique: true, name: 'uniq_token_hash' });
passwordResetGrantSchema.index({ user: 1 }, { name: 'user' });
passwordResetGrantSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 24 * 60 * 60, name: 'ttl_purge' });

export type PasswordResetGrant = InferSchemaType<typeof passwordResetGrantSchema>;
export const PasswordResetGrantModel = model('PasswordResetGrant', passwordResetGrantSchema);
