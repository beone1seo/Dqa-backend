import { z } from 'zod';
import { DOCUMENT_NOTES_MAX } from '../documents/document.model.js';
import { OBJECT_ID_PATTERN } from '../notifications/notifications.validation.js';
import { answersSchema } from '../questionnaires/questionnaire.validation.js';
import { appointmentSchema } from '../requests/appointment.js';
import { replyDestinationSchema } from '../requests/reply-destination.js';
import {
  ACCOUNTING_STATUSES,
  ADMIN_STATUS_TRANSITIONS,
  COMPANY_ROLES,
  CONTACT_PREFERENCES,
  LEGAL_ENTITIES,
  OFFER_CURRENCIES,
  REQUEST_SOURCES,
  REVIEW_DESCRIPTION_MAX,
  REVIEW_DOCUMENTS_PER_CALL,
  REVIEW_FILE_KINDS,
  REVIEW_MESSAGE_MAX,
  REVIEW_STATUSES,
  TRANSACTION_VOLUMES,
} from './review.constants.js';

/**
 * Request schemas of the review request endpoints. All strict (allow-listed fields): no owner,
 * user id, status or price field exists in any customer schema; ownership always comes from the
 * verified session and statuses only change through the dedicated actions.
 */

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/;
const SINGLE_LINE_CONTROL = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/;

const objectId = (message = 'معرّف غير صالح') => z.string().regex(OBJECT_ID_PATTERN, message);

/** Multi-line text (descriptions, messages): no control characters except new lines / tabs. */
const text = (max: number, label: string) =>
  z
    .string({ error: `${label} غير صالح` })
    .trim()
    .max(max, `${label} يجب ألا يزيد عن ${max} حرف`)
    .refine((value) => !CONTROL_CHARS.test(value), `${label} يحتوي على رموز غير مسموح بها`);

const line = (max: number, label: string) =>
  z
    .string({ error: `${label} غير صالح` })
    .trim()
    .max(max, `${label} يجب ألا يزيد عن ${max} حرف`)
    .refine((value) => !SINGLE_LINE_CONTROL.test(value), `${label} يحتوي على رموز غير مسموح بها`);

/** Optional single-line field: '' is treated as not given. */
const optionalLine = (max: number, label: string) =>
  z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? undefined : value), line(max, label).optional());

const required = (max: number, label: string, min = 2) => line(max, label).min(min, `${label} مطلوب`);

/** Egyptian mobile number, normalised to +201XXXXXXXXX (the account format). */
const phone = z
  .string({ error: 'رقم الموبايل مطلوب' })
  .trim()
  .transform((value) => value.replace(/[\s-]/g, ''))
  .refine((value) => /^(\+20|0020|0)?1[0125]\d{8}$/.test(value), 'رقم موبايل مصري غير صالح')
  .transform((value) => `+20${value.slice(-10)}`);

// ---------------------------------------------------------------- customer

/** "من أنتم" (PDF p.23-24): the first four are required by the PDF, the rest are optional. */
export const reviewProfileSchema = z.strictObject({
  fullName: required(120, 'الاسم'),
  companyRole: z.enum(COMPANY_ROLES, { error: 'اختر صفتك في الشركة' }),
  phone,
  governorate: required(60, 'المحافظة'),
  area: optionalLine(80, 'المنطقة'),
  companyName: optionalLine(120, 'اسم الشركة'),
  businessActivity: optionalLine(160, 'النشاط التجاري'),
  taxOffice: optionalLine(120, 'المأمورية الضريبية'),
  legalEntity: z.enum(LEGAL_ENTITIES, { error: 'الكيان القانوني غير صالح' }).optional(),
  transactionVolume: z.enum(TRANSACTION_VOLUMES, { error: 'حجم التعاملات غير صالح' }).optional(),
  accountingStatus: z.enum(ACCOUNTING_STATUSES, { error: 'الوضع المحاسبي غير صالح' }).optional(),
});

/** A customer document attached to a request, with an optional note for this request. */
const attachment = z.strictObject({
  id: objectId('معرّف المستند غير صالح'),
  note: optionalLine(DOCUMENT_NOTES_MAX, 'ملاحظة المستند'),
});

const attachments = (min: number) =>
  z
    .array(attachment, { error: 'المستندات غير صالحة' })
    .min(min, 'أرفق مستنداً واحداً على الأقل')
    .max(REVIEW_DOCUMENTS_PER_CALL, `يمكن إرفاق ${REVIEW_DOCUMENTS_PER_CALL} مستنداً كحد أقصى في المرة الواحدة`)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'تم اختيار نفس المستند أكثر من مرة');

/** ISO date (YYYY-MM-DD or full ISO), not in the future. */
const pastDate = z
  .string({ error: 'تاريخ غير صالح' })
  .refine((value) => !Number.isNaN(Date.parse(value)), 'تاريخ غير صالح')
  .transform((value) => new Date(value))
  .refine((date) => date.getTime() <= Date.now() + 24 * 60 * 60 * 1000, 'التاريخ لا يمكن أن يكون في المستقبل')
  .refine((date) => date.getFullYear() >= 2000, 'تاريخ غير صالح');

/** POST /api/review-requests */
export const createReviewRequestSchema = z.strictObject({
  /** Client-generated id of this submission (UUID or similar): repeated submits return the same request. */
  clientKey: z.string({ error: 'معرّف الطلب مطلوب' }).regex(/^[A-Za-z0-9_-]{8,64}$/, 'معرّف الطلب غير صالح'),
  serviceId: objectId('الخدمة غير صالحة').optional(),
  description: text(REVIEW_DESCRIPTION_MAX, 'الوصف').optional(),
  noticeReceivedAt: pastDate.optional(),
  contactPreference: z.enum(CONTACT_PREFERENCES, { error: 'اختر طريقة التواصل المفضلة' }),
  profile: reviewProfileSchema,
  documents: attachments(1),
});

/**
 * POST /api/review-requests/questionnaire: the answers of a service's questions and the final
 * popup. Only ids are sent; texts, paths and the service come from the database.
 */
export const createQuestionnaireRequestSchema = z.strictObject({
  clientKey: z.string({ error: 'معرّف الطلب مطلوب' }).regex(/^[A-Za-z0-9_-]{8,64}$/, 'معرّف الطلب غير صالح'),
  serviceId: objectId('الخدمة غير صالحة'),
  answers: answersSchema,
  contactPreference: z.enum(CONTACT_PREFERENCES, { error: 'اختر طريقة التواصل المفضلة' }),
  profile: reviewProfileSchema,
  description: text(REVIEW_DESCRIPTION_MAX, 'الملاحظات').optional(),
});

/** POST /api/review-requests/:id/documents */
export const addDocumentsSchema = z.strictObject({ documents: attachments(1) });

/** POST /api/review-requests/:id/messages: a reply (and optionally more documents). */
export const customerMessageSchema = z
  .strictObject({
    body: text(REVIEW_MESSAGE_MAX, 'الرسالة').optional(),
    documents: attachments(0).optional(),
  })
  .refine((value) => Boolean(value.body?.length) || Boolean(value.documents?.length), { message: 'اكتب رسالة أو أرفق مستنداً', path: ['body'] });

/** POST /api/review-requests/:id/offers/:offerId/reject */
export const rejectOfferSchema = z.strictObject({ reason: optionalLine(1000, 'سبب الرفض') });

export const requestIdParamsSchema = z.strictObject({ id: objectId('معرّف الطلب غير صالح') });
export const requestOfferParamsSchema = z.strictObject({ id: objectId('معرّف الطلب غير صالح'), offerId: objectId('معرّف العرض غير صالح') });
export const requestFileParamsSchema = z.strictObject({ id: objectId('معرّف الطلب غير صالح'), fileId: objectId('معرّف الملف غير صالح') });

const page = z.coerce.number().int().min(1).max(100_000).default(1);

export const listReviewRequestsQuerySchema = z.strictObject({
  status: z.enum(REVIEW_STATUSES).optional(),
  page,
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const listReviewFilesQuerySchema = z.strictObject({
  page,
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const fileDispositionQuerySchema = z.strictObject({
  disposition: z.enum(['inline', 'attachment']).default('attachment'),
});

// ---------------------------------------------------------------- admin

export const adminListQuerySchema = z.strictObject({
  search: z.string().trim().max(100, 'نص البحث طويل جداً').optional(),
  status: z.enum(REVIEW_STATUSES).optional(),
  serviceId: objectId('الخدمة غير صالحة').optional(),
  source: z.enum(REQUEST_SOURCES).optional(),
  /** newest: latest submissions first; oldest: waiting longest in their current status first. */
  sort: z.enum(['newest', 'oldest', 'updated']).default('newest'),
  assigned: z.enum(['me', 'unassigned']).optional(),
  page,
  limit: z.coerce.number().int().min(5).max(100).default(20),
});

/** Every status that appears in ADMIN_STATUS_TRANSITIONS (the service checks the current status). */
const ADMIN_TARGETS = ['under_review', 'info_required', 'reviewed', 'completed'] as const satisfies readonly (typeof ADMIN_STATUS_TRANSITIONS)[keyof typeof ADMIN_STATUS_TRANSITIONS][number][];

/**
 * POST /api/admin/review-requests/:id/status. `message` (customer-visible) is required for
 * info_required (what is missing) and optional otherwise (e.g. the review summary).
 */
export const adminStatusSchema = z
  .strictObject({
    status: z.enum(ADMIN_TARGETS, { error: 'حالة غير صالحة' }),
    message: text(REVIEW_MESSAGE_MAX, 'الرسالة').optional(),
    /** Page the message and the notification open, and an appointment (both optional). */
    destination: replyDestinationSchema.default(null),
    appointment: appointmentSchema.default(null),
  })
  .refine((value) => !value.destination || Boolean(value.message || value.appointment), { message: 'اكتب للعميل رسالة مع الوجهة المختارة', path: ['message'] })
  .refine((value) => value.status !== 'info_required' || Boolean(value.message && value.message.length >= 5), {
    message: 'اكتب للعميل ما هي المستندات أو البيانات المطلوبة',
    path: ['message'],
  });

/** The text may be left empty when the message carries an appointment. */
export const adminMessageSchema = z
  .strictObject({
    body: text(REVIEW_MESSAGE_MAX, 'الرسالة').default(''),
    destination: replyDestinationSchema.default(null),
    appointment: appointmentSchema.default(null),
  })
  .refine((value) => value.body.length >= 2 || (!value.body && Boolean(value.appointment)), { message: 'اكتب الرسالة', path: ['body'] });
export const adminNoteSchema = z.strictObject({ body: text(REVIEW_MESSAGE_MAX, 'الملاحظة').min(2, 'اكتب الملاحظة') });
export const adminAssignSchema = z.strictObject({ adminId: objectId('المراجع غير صالح').nullable() });

const money = (label: string) =>
  z.coerce
    .number({ error: `${label} غير صالح` })
    .finite(`${label} غير صالح`)
    .min(0, `${label} لا يمكن أن يكون سالباً`)
    .max(100_000_000, `${label} كبير جداً`)
    .transform((value) => Math.round(value * 100) / 100);

/** POST /api/admin/review-requests/:id/offers: a new quotation version (custom price per request). */
export const adminOfferSchema = z.strictObject({
  amount: money('قيمة العرض'),
  currency: z.enum(OFFER_CURRENCIES).default('EGP'),
  scope: text(3000, 'وصف الخدمة ونطاق العمل').min(5, 'اكتب وصف الخدمة ونطاق العمل'),
  includedServices: z.array(required(200, 'البند', 1)).max(30, 'عدد البنود كبير جداً').default([]),
  terms: text(3000, 'الشروط والأحكام').optional(),
  governmentFees: z.strictObject({
    included: z.boolean({ error: 'حدد هل الرسوم الحكومية مشمولة' }),
    amount: money('الرسوم الحكومية').optional(),
    note: optionalLine(500, 'ملاحظة الرسوم الحكومية'),
  }),
  expiresAt: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'تاريخ غير صالح')
    .transform((value) => new Date(value))
    .refine((date) => date.getTime() > Date.now(), 'تاريخ انتهاء العرض يجب أن يكون في المستقبل')
    .optional(),
  /** Quotation PDF previously uploaded to this request (kind "quotation"). */
  fileId: objectId('الملف غير صالح').optional(),
});

/** Text fields of the multipart DQA file upload (the file is the "file" part). */
export const adminFileFieldsSchema = z.strictObject({
  kind: z.enum(REVIEW_FILE_KINDS, { error: 'اختر نوع الملف' }),
  name: required(120, 'اسم الملف'),
  description: z.preprocess((value) => (value === '' ? undefined : value), text(1000, 'الوصف').optional()),
  customerVisible: z.enum(['true', 'false'], { error: 'قيمة غير صالحة' }).default('false').transform((value) => value === 'true'),
});

export const adminFileUpdateSchema = z
  .strictObject({
    name: required(120, 'اسم الملف').optional(),
    description: text(1000, 'الوصف').nullable().optional(),
    kind: z.enum(REVIEW_FILE_KINDS).optional(),
    customerVisible: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'لا توجد بيانات للتحديث');

export type CreateReviewRequestInput = z.infer<typeof createReviewRequestSchema>;
export type CreateQuestionnaireRequestInput = z.infer<typeof createQuestionnaireRequestSchema>;
export type AdminMessageInput = z.infer<typeof adminMessageSchema>;
export type AttachmentInput = z.infer<typeof attachment>;
export type CustomerMessageInput = z.infer<typeof customerMessageSchema>;
export type ListReviewRequestsQuery = z.infer<typeof listReviewRequestsQuerySchema>;
export type ListReviewFilesQuery = z.infer<typeof listReviewFilesQuerySchema>;
export type AdminListQuery = z.infer<typeof adminListQuerySchema>;
export type AdminStatusInput = z.infer<typeof adminStatusSchema>;
export type AdminOfferInput = z.infer<typeof adminOfferSchema>;
export type AdminFileFields = z.infer<typeof adminFileFieldsSchema>;
export type AdminFileUpdate = z.infer<typeof adminFileUpdateSchema>;
