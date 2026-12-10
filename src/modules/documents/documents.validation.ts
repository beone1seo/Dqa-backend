import { z } from 'zod';
import { OBJECT_ID_PATTERN } from '../notifications/notifications.validation.js';
import { DOCUMENT_CATEGORIES, DOCUMENT_NAME_MAX, DOCUMENT_NOTES_MAX, DOCUMENT_TYPES } from './document.model.js';

/**
 * Request schemas of the document endpoints. Every schema is strict (allow-listed fields only):
 * there is no owner / user id field anywhere, ownership always comes from the verified session.
 */

const CONTROL_CHARS = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/;

const name = z
  .string({ error: 'اسم المستند مطلوب' })
  .trim()
  .min(2, 'اسم المستند يجب ألا يقل عن حرفين')
  .max(DOCUMENT_NAME_MAX, `اسم المستند يجب ألا يزيد عن ${DOCUMENT_NAME_MAX} حرفاً`)
  .refine((value) => !CONTROL_CHARS.test(value), 'اسم المستند يحتوي على رموز غير مسموح بها');

const category = z.enum(DOCUMENT_CATEGORIES, { error: 'اختر نوع المستند' });

/** Optional document type (السجل التجاري، البطاقة الضريبية، نموذج 19، آخر ميزانية...). */
const docType = z.enum(DOCUMENT_TYPES, { error: 'نوع المستند غير صالح' });

const notes = z
  .string({ error: 'قيمة غير صالحة' })
  .trim()
  .max(DOCUMENT_NOTES_MAX, `الملاحظات يجب ألا تزيد عن ${DOCUMENT_NOTES_MAX} حرف`);

/** Text fields of the multipart upload (the file itself is the "file" part). */
export const uploadDocumentFieldsSchema = z.strictObject({
  name,
  category,
  notes: notes.optional(),
  docType: docType.optional(),
});

/** PATCH /api/documents/:id: rename, recategorize, edit notes (null or '' clears them). */
export const updateDocumentSchema = z
  .strictObject({
    name: name.optional(),
    category: category.optional(),
    notes: notes.nullable().optional(),
    docType: docType.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'لا توجد بيانات للتحديث');

export const documentIdParamsSchema = z.strictObject({
  id: z.string().regex(OBJECT_ID_PATTERN, 'معرّف المستند غير صالح'),
});

const page = z.coerce.number().int().min(1).max(100_000).default(1);

export const listDocumentsQuerySchema = z.strictObject({
  category: category.optional(),
  /** Part of the document name (plain text, case-insensitive). */
  search: z.string().trim().max(80, 'نص البحث طويل جداً').optional(),
  page,
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** `inline` to view in place, `attachment` (default) to save the file. */
export const documentFileQuerySchema = z.strictObject({
  disposition: z.enum(['inline', 'attachment']).default('attachment'),
});

export type UploadDocumentFields = z.infer<typeof uploadDocumentFieldsSchema>;
export type UpdateDocumentInput = z.infer<typeof updateDocumentSchema>;
export type ListDocumentsQuery = z.infer<typeof listDocumentsQuerySchema>;
export type DocumentFileQuery = z.infer<typeof documentFileQuerySchema>;

// ---------------------------------------------------------------- admin

/** GET /api/admin/documents/customers */
export const adminCustomersQuerySchema = z.strictObject({
  search: z.string().max(100, 'نص البحث طويل جداً').optional(),
  sort: z.enum(['newest', 'name', 'documents', 'lastUpload']).default('newest'),
  page,
  limit: z.coerce.number().int().min(5).max(100).default(20),
});

/** GET /api/admin/documents/customers/documents?email= (customers are addressed by email, as in /admin/users). */
export const adminCustomerDocumentsQuerySchema = z.strictObject({
  email: z
    .string({ error: 'البريد الإلكتروني مطلوب' })
    .trim()
    .min(3, 'البريد الإلكتروني مطلوب')
    .max(254)
    .transform((value) => value.toLowerCase()),
  category: category.optional(),
  page,
  limit: z.coerce.number().int().min(5).max(100).default(20),
});

export type AdminCustomersQuery = z.infer<typeof adminCustomersQuerySchema>;
export type AdminCustomerDocumentsQuery = z.infer<typeof adminCustomerDocumentsQuerySchema>;
