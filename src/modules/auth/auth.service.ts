import bcrypt from 'bcryptjs';
import mongoose, { type Types } from 'mongoose';
import type { ClientPlatform } from '../../middlewares/request-guard.middleware.js';
import {
  EmailDeliveryError,
  EmailNotConfiguredError,
  isEmailConfigured,
  sendEmail,
} from '../../services/email/email.service.js';
import { otpEmail } from '../../services/email/email.templates.js';
import { ApiError, type FieldErrors } from '../../utils/ApiError.js';
import { generateToken, hashToken, maskEmail } from '../../utils/crypto.js';
import { currentLegalVersions, isCurrentLegalVersions } from '../legal/legal-documents.js';
import { dispatchNotification } from '../notifications/notification.publisher.js';
import { toPublicUser, UserModel, type PublicUser, type UserDocument } from '../users/user.model.js';
import { LEGAL_CONSENT_MESSAGES } from './auth.validation.js';
import type {
  ChangePasswordInput,
  EmailOtpInput,
  LoginInput,
  RegisterInput,
  ResetPasswordInput,
} from './auth.validation.js';
import { PasswordResetGrantModel } from './models/password-reset-grant.model.js';
import type { OtpPurpose } from './models/otp.model.js';
import {
  getOtpTimers,
  invalidateOtp,
  issueOtp,
  OTP_POLICY,
  OtpThrottledError,
  revokeUndeliveredOtp,
  verifyOtp,
  type OtpCheck,
} from './otp.service.js';
import { createSession, revokeAllSessions, verifyAccessToken, type SessionTokens } from './token.service.js';

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------
const BCRYPT_ROUNDS = 12;
const MAX_FAILED_LOGINS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
/** Abandoned registrations are deleted after this long (TTL), freeing the email and phone. */
const UNVERIFIED_ACCOUNT_TTL_MS = 24 * 60 * 60 * 1000;
/** A pending (unverified) registration holds its phone number for this long before another sign-up may take it over. */
const PENDING_PHONE_HOLD_MS = 30 * 60 * 1000;
const RESET_GRANT_TTL_SECONDS = 10 * 60;

/** Pre-computed hash used to keep login timing identical for unknown accounts. */
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(generateToken(16), BCRYPT_ROUNDS);

export interface RequestContext {
  platform: ClientPlatform;
  userAgent?: string;
}

export interface AuthSession {
  user: PublicUser;
  tokens: SessionTokens;
}

export interface VerificationTicket {
  email: string;
  maskedEmail: string;
  /**
   * Opaque token binding the pending registration to the client that created it. The OTP alone is
   * not enough to activate an account: whoever verifies must also hold this ticket, which stops
   * someone from pre-registering another person's email with a password they know.
   */
  verificationToken: string;
  expiresInSeconds: number;
  resendAvailableInSeconds: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MESSAGES = {
  emailTaken: 'هذا البريد الإلكتروني مسجل بالفعل',
  phoneTaken: 'هذا الرقم مسجل بالفعل',
  invalidCredentials: 'البريد الإلكتروني / رقم الهاتف أو كلمة المرور غير صحيحة',
  verificationSessionInvalid: 'انتهت جلسة التحقق، يرجى تسجيل الدخول أو إنشاء الحساب مرة أخرى',
  resetGeneric: 'إذا كان البريد الإلكتروني مسجلاً لدينا، فستصلك رسالة تحتوي على رمز التحقق',
  resetOtpInvalid: 'رمز التحقق غير صحيح أو انتهت صلاحيته',
  resetTokenInvalid: 'انتهت صلاحية جلسة استعادة كلمة المرور، يرجى طلب رمز جديد',
} as const;

function emailUnavailable(error: unknown): ApiError {
  if (error instanceof EmailNotConfiguredError) {
    return ApiError.serviceUnavailable('خدمة البريد الإلكتروني غير مهيأة حالياً، يرجى المحاولة لاحقاً', 'EMAIL_NOT_CONFIGURED');
  }
  return ApiError.serviceUnavailable('تعذر إرسال رمز التحقق إلى بريدك الإلكتروني، يرجى المحاولة مرة أخرى لاحقاً', 'EMAIL_DELIVERY_FAILED');
}

function assertEmailConfigured(): void {
  if (!isEmailConfigured()) throw emailUnavailable(new EmailNotConfiguredError());
}

/** Issues a code and emails it. If the email cannot be sent, the code is voided and 503 is thrown. */
async function sendOtpEmail(user: UserDocument, purpose: OtpPurpose) {
  const issued = await issueOtp(user._id, purpose);
  try {
    await sendEmail({
      to: user.email,
      tag: purpose,
      ...otpEmail({ purpose, code: issued.code, firstName: user.firstName, ttlMinutes: OTP_POLICY.ttlSeconds / 60 }),
    });
  } catch (error) {
    await revokeUndeliveredOtp(user._id, purpose);
    if (error instanceof EmailNotConfiguredError || error instanceof EmailDeliveryError) throw emailUnavailable(error);
    throw error;
  }
  return { expiresInSeconds: issued.expiresInSeconds, resendAvailableInSeconds: issued.resendAvailableInSeconds };
}

/** Maps a registration OTP failure to a specific Arabic message (the user already proved the account is theirs). */
function registrationOtpError(check: Exclude<OtpCheck, { ok: true }>): ApiError {
  switch (check.reason) {
    case 'invalid':
      return ApiError.badRequest(`رمز التحقق غير صحيح، متبقي ${check.remainingAttempts} محاولات`, {
        code: 'OTP_INVALID',
        errors: { otp: 'رمز التحقق غير صحيح' },
        details: { remainingAttempts: check.remainingAttempts },
      });
    case 'expired':
      return ApiError.badRequest('انتهت صلاحية رمز التحقق، يرجى طلب رمز جديد', { code: 'OTP_EXPIRED', errors: { otp: 'انتهت صلاحية الرمز' } });
    case 'used':
      return ApiError.badRequest('تم استخدام رمز التحقق هذا بالفعل، يرجى طلب رمز جديد', { code: 'OTP_USED', errors: { otp: 'الرمز مستخدم بالفعل' } });
    case 'locked':
      return new ApiError(429, 'تم تجاوز عدد المحاولات المسموح بها، يرجى طلب رمز جديد', { code: 'OTP_ATTEMPTS_EXCEEDED' });
    case 'missing':
      return ApiError.badRequest('لا يوجد رمز تحقق صالح، يرجى طلب رمز جديد', { code: 'OTP_MISSING' });
  }
}

const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_ROUNDS);

async function startSession(user: UserDocument, ctx: RequestContext): Promise<AuthSession> {
  const tokens = await createSession(user._id, ctx.platform, ctx.userAgent);
  return { user: toPublicUser(user), tokens };
}

export function duplicateKeyErrors(error: unknown): FieldErrors | null {
  const e = error as { code?: number; keyPattern?: Record<string, unknown> };
  if (e?.code !== 11000) return null;
  if (e.keyPattern?.email) return { email: MESSAGES.emailTaken };
  if (e.keyPattern?.phone) return { phone: MESSAGES.phoneTaken };
  return {};
}

async function findUserByVerificationToken(token: string): Promise<UserDocument> {
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) throw ApiError.badRequest(MESSAGES.verificationSessionInvalid, { code: 'VERIFICATION_SESSION_INVALID' });
  const user = await UserModel.findOne({ verificationTokenHash: hashToken(token) });
  if (!user) throw ApiError.badRequest(MESSAGES.verificationSessionInvalid, { code: 'VERIFICATION_SESSION_INVALID' });
  return user;
}

/** Gives the pending account a fresh verification ticket (the previous one stops working). */
async function newVerificationTicket(user: UserDocument): Promise<string> {
  const token = generateToken(32);
  user.verificationTokenHash = hashToken(token);
  await user.save();
  return token;
}

/**
 * Makes `phone` available to the account `userId` (profile update), with the registration rules: a
 * number held by another account is refused, unless that account is an abandoned, never verified
 * registration, which is released.
 */
export async function claimPhone(phone: string, userId: Types.ObjectId): Promise<void> {
  const holder = await UserModel.findOne({ phone, _id: { $ne: userId } });
  if (!holder) return;
  const releasable = !holder.isEmailVerified && Date.now() - holder.createdAt.getTime() > PENDING_PHONE_HOLD_MS;
  if (!releasable) throw ApiError.conflict(MESSAGES.phoneTaken, { errors: { phone: MESSAGES.phoneTaken }, code: 'DUPLICATE_ACCOUNT' });
  await UserModel.deleteOne({ _id: holder._id, isEmailVerified: false });
}

// ---------------------------------------------------------------------------
// Registration + email verification
// ---------------------------------------------------------------------------
export async function register(input: RegisterInput): Promise<VerificationTicket> {
  assertEmailConfigured();
  const now = Date.now();

  // The documents the user accepted must be the versions in force (published from the Dashboard).
  const legal = await currentLegalVersions();
  if (!isCurrentLegalVersions(input.legalConsent, legal)) throw ApiError.validation({ legalConsent: LEGAL_CONSENT_MESSAGES.outdated });

  const [byEmail, byPhone] = await Promise.all([
    UserModel.findOne({ email: input.email }),
    UserModel.findOne({ phone: input.phone }),
  ]);

  const errors: FieldErrors = {};
  if (byEmail?.isEmailVerified) errors.email = MESSAGES.emailTaken;
  if (byPhone && !byPhone._id.equals(byEmail?._id)) {
    const phoneReleasable = !byPhone.isEmailVerified && now - byPhone.createdAt.getTime() > PENDING_PHONE_HOLD_MS;
    if (!phoneReleasable) errors.phone = MESSAGES.phoneTaken;
  }
  if (Object.keys(errors).length) throw ApiError.conflict(errors.email ?? errors.phone, { errors, code: 'DUPLICATE_ACCOUNT' });

  // An abandoned pending registration holding this phone is released.
  if (byPhone && !byPhone.isEmailVerified && !byPhone._id.equals(byEmail?._id)) {
    await UserModel.deleteOne({ _id: byPhone._id, isEmailVerified: false });
  }

  const verificationToken = generateToken(32);
  const fields = {
    firstName: input.firstName,
    secondName: input.secondName,
    thirdName: input.thirdName,
    email: input.email,
    phone: input.phone,
    passwordHash: await hashPassword(input.password),
    ...(input.annualTransactionVolume && { annualTransactionVolume: input.annualTransactionVolume }),
    // The request proved acceptance of the versions in force (auth.validation rejects anything
    // else); what is stored comes from the server: its versions and its clock.
    legalConsent: {
      termsVersion: legal.terms,
      privacyVersion: legal.privacy,
      acceptedAt: new Date(now),
    },
    isEmailVerified: false,
    verificationTokenHash: hashToken(verificationToken),
    verificationExpiresAt: new Date(now + UNVERIFIED_ACCOUNT_TTL_MS),
  };

  let user: UserDocument;
  let created = false;
  try {
    if (byEmail) {
      // Same email, still unverified: the newest sign-up replaces the pending one (its ticket and code stop working).
      byEmail.set(fields);
      if (!input.annualTransactionVolume) byEmail.set('annualTransactionVolume', undefined);
      user = await byEmail.save();
    } else {
      user = await UserModel.create(fields);
      created = true;
    }
  } catch (error) {
    const fieldErrors = duplicateKeyErrors(error);
    if (fieldErrors) throw ApiError.conflict(Object.values(fieldErrors)[0], { errors: fieldErrors, code: 'DUPLICATE_ACCOUNT' });
    throw error;
  }

  try {
    const timers = await sendOtpEmail(user, 'email_verification');
    return { email: user.email, maskedEmail: maskEmail(user.email), verificationToken, ...timers };
  } catch (error) {
    if (error instanceof OtpThrottledError) {
      // Re-registration within the resend cooldown: the previous code is still valid and on its way.
      const timers = await getOtpTimers(user._id, 'email_verification');
      return { email: user.email, maskedEmail: maskEmail(user.email), verificationToken, ...timers };
    }
    // Nothing could be sent: do not leave a half-created account behind.
    if (created) await UserModel.deleteOne({ _id: user._id, isEmailVerified: false });
    throw error;
  }
}

export async function verifyEmail(input: { verificationToken: string; otp: string }, ctx: RequestContext): Promise<AuthSession> {
  const user = await findUserByVerificationToken(input.verificationToken);
  if (user.isEmailVerified) throw ApiError.conflict('تم تفعيل هذا الحساب بالفعل، يمكنك تسجيل الدخول', { code: 'ALREADY_VERIFIED' });

  const check = await verifyOtp(user._id, 'email_verification', input.otp);
  if (!check.ok) throw registrationOtpError(check);

  const activated = await UserModel.findOneAndUpdate(
    { _id: user._id, isEmailVerified: false },
    {
      $set: { isEmailVerified: true, emailVerifiedAt: new Date(), lastLoginAt: new Date() },
      $unset: { verificationExpiresAt: 1, verificationTokenHash: 1 },
    },
    { returnDocument: 'after' },
  );
  if (!activated) throw ApiError.conflict('تم تفعيل هذا الحساب بالفعل، يمكنك تسجيل الدخول', { code: 'ALREADY_VERIFIED' });
  const session = await startSession(activated, ctx);
  // The account exists for good only once verified (unverified sign-ups expire): welcome it now.
  // One per account (event key), never a "new login" for this first session.
  dispatchNotification({ userId: activated._id, type: 'account_created', eventKey: 'account_created', platform: ctx.platform });
  return session;
}

export async function resendVerification(verificationToken: string): Promise<Omit<VerificationTicket, 'verificationToken'>> {
  assertEmailConfigured();
  const user = await findUserByVerificationToken(verificationToken);
  if (user.isEmailVerified) throw ApiError.conflict('تم تفعيل هذا الحساب بالفعل، يمكنك تسجيل الدخول', { code: 'ALREADY_VERIFIED' });
  const timers = await sendOtpEmail(user, 'email_verification');
  return { email: user.email, maskedEmail: maskEmail(user.email), ...timers };
}

export async function verificationStatus(verificationToken: string) {
  const user = await findUserByVerificationToken(verificationToken);
  const timers = await getOtpTimers(user._id, 'email_verification');
  return { email: user.email, maskedEmail: maskEmail(user.email), isEmailVerified: user.isEmailVerified, ...timers };
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
export type LoginResult = { kind: 'session'; session: AuthSession } | { kind: 'unverified'; ticket: VerificationTicket & { emailSent: boolean } };

export async function login(input: LoginInput, ctx: RequestContext): Promise<LoginResult> {
  const filter = input.identifier.type === 'email' ? { email: input.identifier.value } : { phone: input.identifier.value };
  const user = await UserModel.findOne(filter).select('+passwordHash');

  if (!user) {
    await bcrypt.compare(input.password, DUMMY_PASSWORD_HASH); // same timing as a real check
    throw ApiError.unauthorized(MESSAGES.invalidCredentials, { code: 'INVALID_CREDENTIALS' });
  }

  const now = Date.now();
  if (user.lockedUntil && user.lockedUntil.getTime() > now) {
    const retryAfterSeconds = Math.ceil((user.lockedUntil.getTime() - now) / 1000);
    throw new ApiError(429, `تم إيقاف تسجيل الدخول مؤقتاً بسبب محاولات خاطئة متكررة، حاول بعد ${Math.ceil(retryAfterSeconds / 60)} دقيقة`, {
      code: 'ACCOUNT_LOCKED',
      details: { retryAfterSeconds },
    });
  }

  const valid = await bcrypt.compare(input.password, user.passwordHash);
  if (!valid) {
    const failed = user.failedLoginAttempts + 1;
    const lock = failed >= MAX_FAILED_LOGINS;
    await UserModel.updateOne(
      { _id: user._id },
      lock ? { $set: { failedLoginAttempts: 0, lockedUntil: new Date(now + LOGIN_LOCK_MS) } } : { $inc: { failedLoginAttempts: 1 } },
    );
    throw ApiError.unauthorized(MESSAGES.invalidCredentials, { code: 'INVALID_CREDENTIALS' });
  }

  await UserModel.updateOne({ _id: user._id }, { $set: { failedLoginAttempts: 0, lastLoginAt: new Date(now) }, $unset: { lockedUntil: 1 } });

  if (!user.isEmailVerified) {
    // Correct password, email not yet verified: hand back a verification ticket and (re)send a code.
    const verificationToken = await newVerificationTicket(user);
    let timers: { expiresInSeconds: number; resendAvailableInSeconds: number };
    let emailSent = true;
    try {
      timers = await sendOtpEmail(user, 'email_verification');
    } catch (error) {
      if (!(error instanceof OtpThrottledError) && !(error instanceof ApiError && error.statusCode === 503)) throw error;
      emailSent = !(error instanceof ApiError && error.statusCode === 503);
      timers = await getOtpTimers(user._id, 'email_verification');
    }
    return {
      kind: 'unverified',
      ticket: { email: user.email, maskedEmail: maskEmail(user.email), verificationToken, emailSent, ...timers },
    };
  }

  const session = await startSession(user, ctx);
  // One notification per new session: a retried request that fails creates no session (and no
  // notification); replaying the event for the same session is ignored (event key).
  const { sessionId } = verifyAccessToken(session.tokens.accessToken);
  dispatchNotification({ userId: user._id, type: 'new_login', eventKey: `login:${sessionId}`, platform: ctx.platform, at: new Date(now) });
  return { kind: 'session', session };
}

export async function getCurrentUser(userId: string): Promise<PublicUser> {
  const user = await UserModel.findById(userId);
  if (!user) throw ApiError.unauthorized('الحساب غير موجود، يرجى تسجيل الدخول مرة أخرى', { code: 'ACCOUNT_NOT_FOUND' });
  return toPublicUser(user);
}

// ---------------------------------------------------------------------------
// Password recovery (separate purpose and flow from registration verification)
// ---------------------------------------------------------------------------
export interface RecoveryAck {
  maskedEmail: string;
  expiresInSeconds: number;
  resendAvailableInSeconds: number;
}

/**
 * Starts (or restarts) password recovery. The response is identical whether or not the email is
 * registered, so the endpoint cannot be used to discover accounts.
 */
export async function requestPasswordReset(email: string): Promise<RecoveryAck> {
  assertEmailConfigured();
  const ack: RecoveryAck = {
    maskedEmail: maskEmail(email),
    expiresInSeconds: OTP_POLICY.ttlSeconds,
    resendAvailableInSeconds: OTP_POLICY.resendCooldownSeconds,
  };

  const user = await UserModel.findOne({ email, isEmailVerified: true });
  if (!user) return ack;

  try {
    await sendOtpEmail(user, 'password_reset');
  } catch (error) {
    // Cooldown: the previous code is still valid; answer exactly like a fresh send.
    if (error instanceof OtpThrottledError) return ack;
    throw error;
  }
  return ack;
}

export async function verifyPasswordResetOtp(input: EmailOtpInput): Promise<{ resetToken: string; expiresInSeconds: number }> {
  const invalid = () =>
    ApiError.badRequest(MESSAGES.resetOtpInvalid, { code: 'OTP_INVALID', errors: { otp: MESSAGES.resetOtpInvalid } });

  const user = await UserModel.findOne({ email: input.email, isEmailVerified: true });
  if (!user) throw invalid();

  const check = await verifyOtp(user._id, 'password_reset', input.otp);
  if (!check.ok) throw invalid();

  // Only the newest grant is valid.
  await PasswordResetGrantModel.updateMany({ user: user._id, usedAt: null }, { $set: { usedAt: new Date() } });
  const resetToken = generateToken(32);
  await PasswordResetGrantModel.create({
    user: user._id,
    tokenHash: hashToken(resetToken),
    expiresAt: new Date(Date.now() + RESET_GRANT_TTL_SECONDS * 1000),
  });
  return { resetToken, expiresInSeconds: RESET_GRANT_TTL_SECONDS };
}

/**
 * Sets the new password. Atomic (transaction): the grant is consumed, the password replaced,
 * pending reset codes invalidated and every session revoked, or nothing happens.
 */
export async function resetPassword(input: ResetPasswordInput): Promise<void> {
  const passwordHash = await hashPassword(input.newPassword);
  let reset: { user: Types.ObjectId; grantId: Types.ObjectId; at: Date } | null = null;

  await mongoose.connection.transaction(async (session) => {
    const now = new Date();
    const grant = await PasswordResetGrantModel.findOneAndUpdate(
      { tokenHash: hashToken(input.resetToken), usedAt: null, expiresAt: { $gt: now } },
      { $set: { usedAt: now } },
      { session, returnDocument: 'after' },
    );
    if (!grant) throw ApiError.unauthorized(MESSAGES.resetTokenInvalid, { code: 'RESET_TOKEN_INVALID' });

    const updated = await UserModel.updateOne(
      { _id: grant.user, isEmailVerified: true },
      { $set: { passwordHash, passwordChangedAt: now, failedLoginAttempts: 0 }, $unset: { lockedUntil: 1 } },
      { session },
    );
    if (updated.matchedCount !== 1) throw ApiError.unauthorized(MESSAGES.resetTokenInvalid, { code: 'RESET_TOKEN_INVALID' });

    await invalidateOtp(grant.user, 'password_reset', { session });
    await revokeAllSessions(grant.user, 'password_reset', { session });
    reset = { user: grant.user as Types.ObjectId, grantId: grant._id as Types.ObjectId, at: now };
  });

  // Only after the transaction committed (never for a mere reset request or a wrong code).
  // One per reset grant: the grant is single-use, so the event cannot repeat.
  const done = reset as { user: Types.ObjectId; grantId: Types.ObjectId; at: Date } | null;
  if (done) dispatchNotification({ userId: done.user, type: 'password_reset', eventKey: `password_reset:${done.grantId.toString()}`, at: done.at });
}

// ---------------------------------------------------------------------------
// Change password (authenticated). Used by the future Change Password screen.
// ---------------------------------------------------------------------------
export async function changePassword(
  userId: string,
  currentSessionId: string,
  input: ChangePasswordInput,
  platform?: ClientPlatform,
): Promise<{ revokedSessions: number }> {
  const user = await UserModel.findById(userId).select('+passwordHash');
  if (!user) throw ApiError.unauthorized();
  if (!(await bcrypt.compare(input.currentPassword, user.passwordHash))) {
    throw ApiError.validation({ currentPassword: 'كلمة المرور الحالية غير صحيحة' }, 'كلمة المرور الحالية غير صحيحة');
  }
  const passwordHash = await hashPassword(input.newPassword);
  let revokedSessions = 0;
  const changedAt = new Date();
  await mongoose.connection.transaction(async (session) => {
    await UserModel.updateOne({ _id: user._id }, { $set: { passwordHash, passwordChangedAt: changedAt } }, { session });
    // Other devices are signed out; the device that changed the password stays signed in.
    revokedSessions = await revokeAllSessions(user._id as Types.ObjectId, 'password_change', { exceptSessionId: currentSessionId, session });
  });
  // After commit; one per change (keyed by its timestamp).
  dispatchNotification({
    userId: user._id,
    type: 'password_changed',
    eventKey: `password_changed:${changedAt.getTime()}`,
    at: changedAt,
    ...(platform && { platform }),
  });
  return { revokedSessions };
}
