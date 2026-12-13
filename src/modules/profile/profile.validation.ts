import { z } from 'zod';
import { ANNUAL_TRANSACTION_VOLUMES, normalizeEgyptianPhone, toAsciiDigits } from '../auth/auth.rules.js';
import { nameField, phoneField } from '../auth/auth.validation.js';
import { ACCOUNTING_STATUSES, COMPANY_ROLES, LEGAL_ENTITIES } from '../reviews/review.constants.js';
import { ACCOUNT_TYPES, COMMERCIAL_REGISTER_MAX_DIGITS, COMMERCIAL_REGISTER_PATTERN, PROFILE_LIMITS, TAX_REGISTRATION_PATTERN } from './profile.constants.js';

/**
 * PATCH /api/profile. Strict (allow-listed) and partial: a field that is not sent is not changed.
 * No user id, role or email exists here: the account always comes from the verified session.
 * Optional details accept null or '' to clear them.
 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/;
const MIN_TEXT = 2;

/** null and blank strings mean "clear this field". */
const clearable = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? null : value), schema.nullable()).optional();

const line = (max: number, label: string) =>
  z
    .string({ error: `${label} غير صالح` })
    .trim()
    .min(MIN_TEXT, `${label} يجب ألا يقل عن حرفين`)
    .max(max, `${label} يجب ألا يزيد عن ${max} حرفاً`)
    .refine((value) => !CONTROL_CHARS.test(value), `${label} يحتوي على رموز غير مسموح بها`);

/** Digits as typed: Arabic digits, spaces and dashes are accepted ("123-456-789"). */
const digits = (error: string) =>
  z
    .string({ error })
    .max(64, error)
    .transform((value) => toAsciiDigits(value).replace(/[\s-]/g, ''));

const choice = <const T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: 'يرجى اختيار قيمة من القائمة' });

const TAX_ERROR = 'رقم التسجيل الضريبي يجب أن يتكون من 9 أرقام';
const REGISTER_ERROR = `رقم السجل التجاري يجب أن يتكون من أرقام فقط (بحد أقصى ${COMMERCIAL_REGISTER_MAX_DIGITS} رقماً)`;
const PHONE_ERROR = 'يرجى إدخال رقم موبايل مصري صحيح (مثل 01012345678)';

export const updateProfileSchema = z
  .strictObject({
    // Personal details
    firstName: nameField.optional(),
    secondName: nameField.optional(),
    thirdName: nameField.optional(),
    phone: phoneField.optional(),
    annualTransactionVolume: clearable(choice(ANNUAL_TRANSACTION_VOLUMES)),
    // Establishment details
    accountType: choice(ACCOUNT_TYPES).optional(),
    companyRole: choice(COMPANY_ROLES).optional(),
    headquarters: line(PROFILE_LIMITS.headquarters, 'العنوان').optional(),
    companyName: clearable(line(PROFILE_LIMITS.companyName, 'اسم الشركة أو النشاط')),
    taxRegistrationNumber: clearable(digits(TAX_ERROR).refine((value) => TAX_REGISTRATION_PATTERN.test(value), TAX_ERROR)),
    commercialRegisterNumber: clearable(digits(REGISTER_ERROR).refine((value) => COMMERCIAL_REGISTER_PATTERN.test(value), REGISTER_ERROR)),
    additionalPhone: clearable(
      z.string({ error: PHONE_ERROR }).max(32, PHONE_ERROR).transform((value, ctx) => {
        const phone = normalizeEgyptianPhone(value);
        if (phone) return phone;
        ctx.addIssue({ code: 'custom', message: PHONE_ERROR });
        return z.NEVER;
      }),
    ),
    taxOffice: clearable(line(PROFILE_LIMITS.taxOffice, 'المأمورية الضريبية')),
    legalEntity: clearable(choice(LEGAL_ENTITIES)),
    accountingStatus: clearable(choice(ACCOUNTING_STATUSES)),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), 'لا توجد بيانات لتحديثها');

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
