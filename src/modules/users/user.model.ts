import { model, Schema, type InferSchemaType } from 'mongoose';
import { ANNUAL_TRANSACTION_VOLUMES } from '../auth/auth.rules.js';
import { ACCOUNTING_STATUSES, COMPANY_ROLES, LEGAL_ENTITIES } from '../reviews/review.constants.js';
import { ACCOUNT_TYPES, COMMERCIAL_REGISTER_PATTERN, PROFILE_LIMITS, TAX_REGISTRATION_PATTERN } from '../profile/profile.constants.js';

export const USER_ROLES = ['user', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/**
 * DQA user account. Shared by the mobile app and the website (one account, one collection).
 *
 * Sensitive fields (passwordHash, verificationTokenHash) are `select: false`: they are never
 * loaded unless a query asks for them explicitly, and never serialized (see toPublicUser).
 */
const userSchema = new Schema(
  {
    firstName: { type: String, required: true, trim: true, maxlength: 30 },
    secondName: { type: String, required: true, trim: true, maxlength: 30 },
    thirdName: { type: String, required: true, trim: true, maxlength: 30 },
    /** Normalized (trimmed, lower-case). Unique. */
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    /** Egyptian mobile number in E.164 format (+201XXXXXXXXX). Unique. */
    phone: { type: String, required: true, trim: true, match: /^\+201[0125]\d{8}$/ },
    /** bcrypt hash; the plain password is never stored. */
    passwordHash: { type: String, required: true, select: false },
    /** Optional financial classification chosen at registration. */
    annualTransactionVolume: { type: String, enum: ANNUAL_TRANSACTION_VOLUMES, default: undefined },

    /**
     * Acceptance of the legal documents at registration: the versions accepted (validated against
     * the versions in force, modules/legal) and the server time of acceptance. Absent on accounts
     * created before consent was recorded.
     */
    legalConsent: {
      type: new Schema(
        {
          termsVersion: { type: String, required: true, maxlength: 16 },
          privacyVersion: { type: String, required: true, maxlength: 16 },
          acceptedAt: { type: Date, required: true },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
    },

    /**
     * Customer and establishment details ("استكمال البيانات", requirements PDF p.24 "من أنتم").
     * Filled in by the customer after registration (PATCH /api/profile), every field optional at
     * database level; modules/profile computes which required ones are still missing. Absent on
     * accounts that never completed their data.
     */
    profile: {
      type: new Schema(
        {
          accountType: { type: String, enum: ACCOUNT_TYPES, default: undefined },
          companyRole: { type: String, enum: COMPANY_ROLES, default: undefined },
          companyName: { type: String, trim: true, maxlength: PROFILE_LIMITS.companyName, default: undefined },
          /** Nine digits, stored without separators. */
          taxRegistrationNumber: { type: String, match: TAX_REGISTRATION_PATTERN, default: undefined },
          commercialRegisterNumber: { type: String, match: COMMERCIAL_REGISTER_PATTERN, default: undefined },
          /** "المحافظة / عنوان المقر" */
          headquarters: { type: String, trim: true, maxlength: PROFILE_LIMITS.headquarters, default: undefined },
          /** Extra contact number (E.164). Not unique and never a login identifier. */
          additionalPhone: { type: String, match: /^\+201[0125]\d{8}$/, default: undefined },
          taxOffice: { type: String, trim: true, maxlength: PROFILE_LIMITS.taxOffice, default: undefined },
          legalEntity: { type: String, enum: LEGAL_ENTITIES, default: undefined },
          accountingStatus: { type: String, enum: ACCOUNTING_STATUSES, default: undefined },
          updatedAt: { type: Date, default: undefined },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
    },

    // Email verification
    isEmailVerified: { type: Boolean, required: true, default: false },
    emailVerifiedAt: { type: Date },
    /** Hash of the opaque token binding the pending registration to the client that created it. */
    verificationTokenHash: { type: String, select: false },
    /** Unverified accounts are deleted automatically after this date (TTL index below). Unset once verified. */
    verificationExpiresAt: { type: Date },

    /**
     * Notification preference, shared by every device of the account (website and app).
     * `pushEnabled: false` stops external push (browser / phone) to all the user's devices; the
     * in-app inbox keeps receiving notifications regardless. A device additionally needs its own
     * OS / browser permission and a registered subscription: this flag alone never means a device
     * can show notifications. Absent on older accounts, which behave as enabled.
     */
    notificationSettings: {
      type: new Schema(
        {
          pushEnabled: { type: Boolean, required: true, default: true },
          updatedAt: { type: Date, required: true },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
    },

    // Credentials / login protection
    passwordChangedAt: { type: Date },
    failedLoginAttempts: { type: Number, required: true, default: 0, min: 0 },
    lockedUntil: { type: Date },
    lastLoginAt: { type: Date },

    /**
     * Authorization role. Every account is a normal `user`; `admin` is only granted by the
     * server-side setup script (npm run admin:create), never through the public API (the register
     * schema is strict and has no role field). Absent on older accounts, which are normal users.
     */
    role: { type: String, enum: USER_ROLES, required: true, default: 'user' },
  },
  { timestamps: true, strict: 'throw', versionKey: false },
);

userSchema.index({ email: 1 }, { unique: true, name: 'uniq_email' });
userSchema.index({ phone: 1 }, { unique: true, name: 'uniq_phone' });
userSchema.index({ verificationTokenHash: 1 }, { unique: true, sparse: true, name: 'uniq_verification_token' });
// TTL: abandoned (never verified) registrations are purged, releasing their email and phone.
userSchema.index({ verificationExpiresAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_unverified_accounts' });
// Admin users list (newest first).
userSchema.index({ createdAt: -1 }, { name: 'by_created_at' });

export type User = InferSchemaType<typeof userSchema>;
export const UserModel = model('User', userSchema);
export type UserDocument = ReturnType<typeof UserModel.hydrate>;

/** The only user representation ever sent to clients. */
export interface PublicUser {
  id: string;
  firstName: string;
  secondName: string;
  thirdName: string;
  email: string;
  phone: string;
  annualTransactionVolume: string | null;
  isEmailVerified: boolean;
  /** `admin` opens the Admin Dashboard on the website; everyone else is `user`. */
  role: UserRole;
  createdAt: string;
}

export function toPublicUser(user: UserDocument): PublicUser {
  return {
    id: user._id.toString(),
    firstName: user.firstName,
    secondName: user.secondName,
    thirdName: user.thirdName,
    email: user.email,
    phone: user.phone,
    annualTransactionVolume: user.annualTransactionVolume ?? null,
    isEmailVerified: user.isEmailVerified,
    role: user.role === 'admin' ? 'admin' : 'user',
    createdAt: user.createdAt.toISOString(),
  };
}
