import { z } from 'zod';
import { emailError, normalizeEgyptianPhone, normalizeEmail, normalizeName, toAsciiDigits } from '../auth/auth.rules.js';
import { phoneField } from '../auth/auth.validation.js';
import { objectId } from '../catalog/services.validation.js';
import { isSafeHttpsUrl } from '../notifications/campaign.validation.js';
import { CONTACT_LIMITS, CONTACT_STATUSES, CONTACT_TOPICS, SOCIAL_ICONS } from './contact.constants.js';

/**
 * Request schemas of the contact module. All strict: an owner, a status or an author can never be
 * sent by a customer; they come from the session and the dedicated actions.
 */

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/;
const SINGLE_LINE_CONTROL = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/;

const line = (max: number, label: string) =>
  z
    .string({ error: `${label} غير صالح` })
    .trim()
    .max(max, `${label} يجب ألا يزيد عن ${max} حرف`)
    .refine((value) => !SINGLE_LINE_CONTROL.test(value), `${label} يحتوي على رموز غير مسموح بها`);

const body = (label: string, min: number) =>
  z
    .string({ error: `${label} مطلوبة` })
    .trim()
    .min(min, min > 2 ? `اكتب ${label} (${min} أحرف على الأقل)` : `اكتب ${label}`)
    .max(CONTACT_LIMITS.message, `${label} يجب ألا تزيد عن ${CONTACT_LIMITS.message} حرف`)
    .refine((value) => !CONTROL_CHARS.test(value), `${label} تحتوي على رموز غير مسموح بها`);

/** Full name in one field: letters, spaces, apostrophes, dots and dashes. */
const fullName = line(100, 'الاسم')
  .transform(normalizeName)
  .refine((value) => value.length > 0, 'الاسم مطلوب')
  .refine((value) => /^[\p{L}\p{M} '’.-]+$/u.test(value) && (value.match(/\p{L}/gu)?.length ?? 0) >= 2, 'يرجى إدخال اسم صحيح (حروف فقط)');

const emailValue = z.string({ error: 'بريد إلكتروني غير صالح' }).max(320, 'بريد إلكتروني غير صالح').transform(normalizeEmail);
const validEmail = emailValue.refine((value) => emailError(value) === null, 'يرجى إدخال بريد إلكتروني صحيح');

// ---------------------------------------------------------------- customer

export const createContactMessageSchema = z
  .strictObject({
    clientKey: z.string({ error: 'طلب غير صالح' }).regex(/^[A-Za-z0-9_-]{8,64}$/, 'طلب غير صالح'),
    name: fullName,
    phone: phoneField,
    /** Optional: '' / null = not given. */
    email: z.preprocess((value) => (value === null || (typeof value === 'string' && !value.trim()) ? undefined : value), validEmail.optional()),
    topic: z.enum(CONTACT_TOPICS, { error: 'اختر نوع الخدمة المطلوبة' }).default('general'),
    serviceId: objectId.optional(),
    message: body('تفاصيل الاستفسار', 5),
  })
  .refine((value) => value.topic !== 'service' || Boolean(value.serviceId), { message: 'اختر الخدمة المطلوبة', path: ['serviceId'] });

export const customerReplySchema = z.strictObject({ body: body('الرسالة', 2) });

const page = z.coerce.number().int().min(1).max(100_000).default(1);
export const listOwnMessagesQuerySchema = z.strictObject({ page, limit: z.coerce.number().int().min(1).max(50).default(20) });
export const contactIdParamsSchema = z.strictObject({ id: objectId });

// ---------------------------------------------------------------- admin

/** Digits of a phone as dialled: local, hotline or international ("16123", "0223456789", "+201012345678"). */
const compactPhone = (value: string) => toAsciiDigits(value).replace(/[\s().-]/g, '');

/** "https://wa.me/" needs a full international number: Egyptian mobiles are converted, others need "+". */
export function whatsappDigits(value: string): string | null {
  const egyptian = normalizeEgyptianPhone(value);
  if (egyptian) return egyptian.slice(1);
  const compact = compactPhone(value).replace(/^00/, '+');
  return /^\+[1-9]\d{7,14}$/.test(compact) ? compact.slice(1) : null;
}
export const telHref = (value: string) => `tel:${compactPhone(value)}`;

const channelBase = { label: line(60, 'الاسم').default(''), isVisible: z.boolean({ error: 'قيمة غير صالحة' }).default(true) };
const channels = <T extends z.ZodType>(value: T) =>
  z.array(z.strictObject({ ...channelBase, value })).max(CONTACT_LIMITS.channelsPerType, `الحد الأقصى ${CONTACT_LIMITS.channelsPerType}`);

const httpsUrl = (label: string) =>
  z
    .string({ error: `${label} غير صالح` })
    .trim()
    .max(500, `${label} أطول من المسموح`)
    .refine(isSafeHttpsUrl, `${label} يجب أن يكون رابطاً كاملاً يبدأ بـ https://`);

export const updateContactSettingsSchema = z.strictObject({
  expectedRevision: z.number({ error: 'طلب غير صالح' }).int().min(0),
  emails: channels(validEmail),
  phones: channels(
    line(30, 'رقم الهاتف')
      .transform(toAsciiDigits)
      .refine((value) => /^\+?\d{3,15}$/.test(compactPhone(value)), 'رقم هاتف غير صالح'),
  ),
  whatsapp: channels(
    line(30, 'رقم واتساب')
      .transform(toAsciiDigits)
      .refine((value) => whatsappDigits(value) !== null, 'أدخل رقم موبايل مصري أو رقماً دولياً يبدأ بـ +'),
  ),
  address: z.strictObject({
    text: z.string({ error: 'العنوان غير صالح' }).trim().max(300, 'العنوان يجب ألا يزيد عن 300 حرف').refine((value) => !CONTROL_CHARS.test(value), 'العنوان يحتوي على رموز غير مسموح بها'),
    mapUrl: z.union([z.literal(''), httpsUrl('رابط الخريطة')], { error: 'رابط الخريطة يجب أن يكون رابطاً كاملاً يبدأ بـ https://' }),
    isVisible: z.boolean({ error: 'قيمة غير صالحة' }),
  }),
  socialLinks: z
    .array(
      z.strictObject({
        label: line(60, 'اسم الحساب').min(1, 'اسم الحساب مطلوب'),
        icon: z.enum(SOCIAL_ICONS, { error: 'اختر أيقونة' }),
        url: httpsUrl('الرابط'),
        isVisible: z.boolean({ error: 'قيمة غير صالحة' }).default(true),
      }),
    )
    .max(CONTACT_LIMITS.socialLinks, `الحد الأقصى ${CONTACT_LIMITS.socialLinks} رابط`),
});

const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value);
export const listContactMessagesQuerySchema = z.strictObject({
  search: z.string().trim().max(100).optional(),
  status: z.preprocess(emptyToUndefined, z.enum(CONTACT_STATUSES).optional()),
  topic: z.preprocess(emptyToUndefined, z.enum(CONTACT_TOPICS).optional()),
  serviceId: z.preprocess(emptyToUndefined, objectId.optional()),
  page,
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const contactStatusSchema = z.strictObject({ status: z.enum(CONTACT_STATUSES, { error: 'حالة غير صالحة' }) });

export const replyDestinationSchema = z
  .discriminatedUnion(
    'screen',
    [
      z.strictObject({ screen: z.enum(['documents-upload', 'complete-profile', 'health-check']) }),
      z.strictObject({ screen: z.literal('service'), serviceId: objectId }),
      z.strictObject({ screen: z.enum(['contact', 'review-form']), serviceId: objectId.optional() }),
      z.strictObject({ screen: z.literal('review-request'), requestId: objectId }),
    ],
    { error: 'وجهة غير صالحة' },
  )
  .nullable();

export const adminReplySchema = z.strictObject({ body: body('الرد', 2), destination: replyDestinationSchema.default(null) });

export type CreateContactMessageInput = z.infer<typeof createContactMessageSchema>;
export type ListOwnMessagesQuery = z.infer<typeof listOwnMessagesQuerySchema>;
export type UpdateContactSettingsInput = z.infer<typeof updateContactSettingsSchema>;
export type ListContactMessagesQuery = z.infer<typeof listContactMessagesQuerySchema>;
export type AdminReplyInput = z.infer<typeof adminReplySchema>;
export type ReplyDestinationInput = NonNullable<AdminReplyInput['destination']>;
