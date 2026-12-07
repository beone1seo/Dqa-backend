import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * Separate purposes keep the flows isolated: a registration code can never be used to reset a
 * password and vice versa (the purpose is part of every lookup and of the hashed value).
 */
export const OTP_PURPOSES = ['email_verification', 'password_reset'] as const;
export type OtpPurpose = (typeof OTP_PURPOSES)[number];

/**
 * One active one-time code per (user, purpose). Issuing a new code overwrites the previous one,
 * which invalidates it. Only an HMAC of the code is stored.
 */
const otpSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    purpose: { type: String, enum: OTP_PURPOSES, required: true },
    codeHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, required: true, default: 0 },
    consumedAt: { type: Date, default: null },
    // Resend throttling
    lastSentAt: { type: Date, required: true },
    windowStartedAt: { type: Date, required: true },
    sendsInWindow: { type: Number, required: true, default: 0 },
    /** Housekeeping: the record is deleted a day after its last use (TTL). */
    purgeAt: { type: Date, required: true },
  },
  { timestamps: true, strict: 'throw', versionKey: false },
);

otpSchema.index({ user: 1, purpose: 1 }, { unique: true, name: 'uniq_user_purpose' });
otpSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_purge' });

export type Otp = InferSchemaType<typeof otpSchema>;
export const OtpModel = model('Otp', otpSchema);
