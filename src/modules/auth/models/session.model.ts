import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * A login session (one per device/browser sign-in) = one refresh-token family.
 *
 * Rotation: every refresh replaces `tokenHash` with the hash of a new refresh token and keeps the
 * old hash in `previousTokenHashes`. Presenting an old (already rotated) token means it was stolen
 * or replayed, so the whole session is revoked (reuse detection).
 * Access tokens carry the session id and are rejected as soon as the session is revoked.
 */
const sessionSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tokenHash: { type: String, required: true },
    previousTokenHashes: { type: [String], default: [] },
    platform: { type: String, enum: ['web', 'mobile'], required: true },
    userAgent: { type: String, maxlength: 256 },
    expiresAt: { type: Date, required: true },
    lastUsedAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, default: null },
  },
  { timestamps: true, strict: 'throw', versionKey: false },
);

sessionSchema.index({ tokenHash: 1 }, { unique: true, name: 'uniq_token_hash' });
sessionSchema.index({ previousTokenHashes: 1 }, { name: 'previous_token_hashes' });
sessionSchema.index({ user: 1, revokedAt: 1 }, { name: 'user_active_sessions' });
// Expired sessions are purged a week after expiry (kept briefly for reuse detection/auditing).
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60, name: 'ttl_expired_sessions' });

export type Session = InferSchemaType<typeof sessionSchema>;
export const SessionModel = model('Session', sessionSchema);
