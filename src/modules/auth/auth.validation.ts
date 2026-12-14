import { z } from 'zod';
import type { LegalConsentVersions } from '../legal/legal-documents.js';
import {
  ANNUAL_TRANSACTION_VOLUMES,
  emailError,
  nameError,
  normalizeEgyptianPhone,
  normalizeEmail,
  normalizeName,
  OTP_PATTERN,
  passwordError,
  toAsciiDigits,
} from './auth.rules.js';

/**
 * Request schemas for the auth endpoints. Every schema is a strict object: unknown fields are
 * rejected (no mass assignment) and every value must be a plain string (no objects, so no
 * MongoDB operator injection). Values are normalized here, so services only see clean data.
 */
const text = (requiredMessage: string, max = 256) =>
  z
    .string({ error: (issue) => (issue.input === undefined ? requiredMessage : 'قيمة غير صالحة') })
    .max(max, 'القيمة أطول من المسموح');

export const nameField = text('هذا الحقل مطلوب', 100)
  .transform(normalizeName)
  .superRefine((value, ctx) => {
    const message = nameError(value);
    if (message) ctx.addIssue({ code: 'custom', message });
  });

const emailField = text('البريد الإلكتروني مطلوب', 320)
  .transform(normalizeEmail)
  .superRefine((value, ctx) => {
    const message = emailError(value);
    if (message) ctx.addIssue({ code: 'custom', message });
  });

export const phoneField = text('رقم الهاتف مطلوب', 32).transform((value, ctx) => {
  if (!value.trim()) {
    ctx.addIssue({ code: 'custom', message: 'رقم الهاتف مطلوب' });
    return z.NEVER;
  }
  const phone = normalizeEgyptianPhone(value);
  if (!phone) {
    ctx.addIssue({ code: 'custom', message: 'يرجى إدخال رقم موبايل مصري صحيح (مثل 01012345678)' });
    return z.NEVER;
  }
  return phone;
});

/** New password chosen by the user (registration, reset, change). */
const newPasswordField = text('كلمة المرور مطلوبة', 512).superRefine((value, ctx) => {
  const message = passwordError(value);
  if (message) ctx.addIssue({ code: 'custom', message });
});

/** Existing password typed at login / change password: only presence is checked. */
const currentPasswordField = text('كلمة المرور مطلوبة', 512).refine((value) => value.length > 0, 'كلمة المرور مطلوبة');

const otpField = text('رمز التحقق مطلوب', 16)
  .transform((value) => toAsciiDigits(value).trim())
  .refine((value) => OTP_PATTERN.test(value), 'رمز التحقق يجب أن يتكون من 6 أرقام');

const confirmField = text('تأكيد كلمة المرور مطلوب', 512);

const passwordsMatch =
  <K extends string>(passwordKey: K, confirmKey: string) =>
  (value: Record<K | string, unknown>, ctx: z.RefinementCtx) => {
    if (typeof value[confirmKey] === 'string' && value[passwordKey] !== value[confirmKey]) {
      ctx.addIssue({ code: 'custom', path: [confirmKey], message: 'كلمتا المرور غير متطابقتين' });
    }
  };

export const LEGAL_CONSENT_MESSAGES = {
  required: 'يجب الموافقة على شروط الاستخدام وسياسة الخصوصية لإنشاء الحساب',
  outdated: 'تم تحديث شروط الاستخدام أو سياسة الخصوصية. يرجى تحديث الصفحة أو التطبيق ومراجعتها ثم الموافقة عليها من جديد',
} as const;

const consentShape = z.strictObject({
  accepted: z.literal(true),
  termsVersion: z.string().max(16),
  privacyVersion: z.string().max(16),
});

/**
 * Explicit acceptance of the Terms of Use and Privacy Policy, e.g.
 * `{ accepted: true, termsVersion: '1.0', privacyVersion: '1.0' }`.
 * Missing, malformed or `accepted !== true` -> "required". Whether the versions are the ones in
 * force (published from the Dashboard) is checked by the register service, which reads them from
 * the database: anything else -> "outdated". Errors are reported on the single field
 * `legalConsent`. Only the versions are kept: the acceptance time is set by the server.
 */
const legalConsentField = z.unknown().transform((value, ctx): LegalConsentVersions => {
  const parsed = consentShape.safeParse(value);
  if (!parsed.success) {
    ctx.addIssue({ code: 'custom', message: LEGAL_CONSENT_MESSAGES.required });
    return z.NEVER;
  }
  return { termsVersion: parsed.data.termsVersion, privacyVersion: parsed.data.privacyVersion };
});

export const registerSchema = z
  .strictObject({
    firstName: nameField,
    secondName: nameField,
    thirdName: nameField,
    email: emailField,
    phone: phoneField,
    password: newPasswordField,
    confirmPassword: confirmField,
    annualTransactionVolume: z
      .enum(ANNUAL_TRANSACTION_VOLUMES, { error: 'يرجى اختيار قيمة من القائمة' })
      .nullish()
      .transform((value) => value ?? undefined),
    legalConsent: legalConsentField,
  })
  .superRefine(passwordsMatch('password', 'confirmPassword'));

export const emailOtpSchema = z.strictObject({ email: emailField, otp: otpField });
export const emailOnlySchema = z.strictObject({ email: emailField });

/** Login identifier: an email address or an Egyptian mobile number, detected automatically. */
const identifierField = text('البريد الإلكتروني أو رقم الهاتف مطلوب', 320).transform((value, ctx) => {
  const trimmed = value.trim();
  if (!trimmed) {
    ctx.addIssue({ code: 'custom', message: 'البريد الإلكتروني أو رقم الهاتف مطلوب' });
    return z.NEVER;
  }
  if (trimmed.includes('@')) {
    const email = normalizeEmail(trimmed);
    if (emailError(email)) {
      ctx.addIssue({ code: 'custom', message: 'يرجى إدخال بريد إلكتروني صحيح' });
      return z.NEVER;
    }
    return { type: 'email' as const, value: email };
  }
  const phone = normalizeEgyptianPhone(trimmed);
  if (!phone) {
    ctx.addIssue({ code: 'custom', message: 'أدخل بريداً إلكترونياً أو رقم موبايل مصري صحيح' });
    return z.NEVER;
  }
  return { type: 'phone' as const, value: phone };
});

export const loginSchema = z.strictObject({ identifier: identifierField, password: currentPasswordField });

/** Mobile clients send their refresh token in the body; web clients use the HttpOnly cookie. */
export const refreshSchema = z.strictObject({
  refreshToken: z.string().max(256, 'قيمة غير صالحة').optional(),
});

export const resetPasswordSchema = z
  .strictObject({
    resetToken: text('رمز الاستعادة مطلوب', 256).refine((v) => /^[A-Za-z0-9_-]{20,}$/.test(v), 'رمز الاستعادة غير صالح'),
    newPassword: newPasswordField,
    confirmNewPassword: confirmField,
  })
  .superRefine(passwordsMatch('newPassword', 'confirmNewPassword'));

export const changePasswordSchema = z
  .strictObject({
    currentPassword: currentPasswordField,
    newPassword: newPasswordField,
    confirmNewPassword: confirmField,
  })
  .superRefine(passwordsMatch('newPassword', 'confirmNewPassword'))
  .superRefine((value, ctx) => {
    if (value.currentPassword && value.currentPassword === value.newPassword) {
      ctx.addIssue({ code: 'custom', path: ['newPassword'], message: 'كلمة المرور الجديدة يجب أن تختلف عن الحالية' });
    }
  });

/** Account deletion: the explicit confirmation of the "تأكيد حذف الحساب" dialog. */
export const deleteAccountSchema = z.strictObject({
  confirm: z.literal(true, { error: 'يجب تأكيد حذف الحساب' }),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type EmailOtpInput = z.infer<typeof emailOtpSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
