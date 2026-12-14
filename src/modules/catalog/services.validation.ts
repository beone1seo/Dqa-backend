import { z } from 'zod';
import { SERVICE_ICONS } from './service-icons.js';
import { SERVICE_VISUAL_TYPES } from './service.model.js';
import {
  invalidSlugMessage,
  RESERVED_SERVICE_SLUGS,
  reservedSlugMessage,
  SLUG_MAX_LENGTH,
  SLUG_PATTERN,
} from '../slugs/reserved-routes.js';

/** 24-hex MongoDB id, validated before any query. */
export const objectId = z.string({ error: 'معرّف غير صالح' }).regex(/^[a-f0-9]{24}$/i, 'معرّف غير صالح');

export const idParamsSchema = z.strictObject({ id: objectId });

/** Trimmed text with a maximum length ('' allowed). */
const text = (max: number) =>
  z
    .string({ error: 'قيمة غير صالحة' })
    .transform((value) => value.normalize('NFC').trim())
    .refine((value) => value.length <= max, `يجب ألا يزيد النص عن ${max} حرفاً`);

const requiredText = (max: number, message: string) => text(max).refine((value) => value.length > 0, message);

export { SLUG_PATTERN } from '../slugs/reserved-routes.js';

/**
 * URL slug ('' allowed: keeps / generates one). `reserved`: words of fixed routes at the same level
 * (under /services for a service, the site root for a content page).
 */
export const slugSchema = (reserved: ReadonlySet<string>) =>
  z
    .string({ error: 'قيمة غير صالحة' })
    .transform((value) => value.trim().toLowerCase())
    .refine((value) => value === '' || (value.length <= SLUG_MAX_LENGTH && SLUG_PATTERN.test(value)), invalidSlugMessage)
    .refine((value) => !reserved.has(value), reservedSlugMessage);

const slug = slugSchema(RESERVED_SERVICE_SLUGS);

/** Canonical URL: an absolute https URL, a site path ("/services"), or '' (the page's own URL). */
export const canonicalUrl = z
  .string({ error: 'قيمة غير صالحة' })
  .transform((value) => value.trim())
  .refine((value) => {
    if (value === '') return true;
    if (value.length > 500 || /[\s"'<>\\]/.test(value)) return false;
    if (value.startsWith('/')) return !value.startsWith('//');
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'الرابط الأساسي يجب أن يبدأ بـ https:// أو يكون مساراً داخل الموقع مثل /services');

/** An uploaded image (/uploads/...) or an https URL; '' removes the image. */
export const imageUrl = z
  .string({ error: 'قيمة غير صالحة' })
  .transform((value) => value.trim())
  .refine(
    (value) =>
      value === '' ||
      (value.length <= 500 && (/^\/uploads\/[A-Za-z0-9/_.-]+$/.test(value) && !value.includes('..') || /^https:\/\/[^\s"'<>]+$/.test(value))),
    'رابط الصورة يجب أن يبدأ بـ https:// أو يكون صورة مرفوعة',
  );

export const iconName = z.enum(SERVICE_ICONS, { error: 'اختر أيقونة من القائمة' });

const serviceFields = {
  slug: slug.optional(),
  title: requiredText(160, 'اسم الخدمة مطلوب'),
  listTitle: text(200).optional(),
  category: text(60).optional(),
  description: text(600).optional(),
  subtitle: text(200).optional(),
  icon: iconName.optional(),
  imageUrl: imageUrl.optional(),
  visualType: z.enum(SERVICE_VISUAL_TYPES, { error: 'اختر أيقونة أو صورة' }).optional(),
  heroImageUrl: imageUrl.optional(),
  pageTitle: text(160).optional(),
  pageDescription: text(600).optional(),
  seoTitle: text(120).optional(),
  seoDescription: text(320).optional(),
  ogImageUrl: imageUrl.optional(),
  canonicalUrl: canonicalUrl.optional(),
  robotsIndex: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
  subServicesHeading: text(160).optional(),
  intro: text(400).optional(),
  bookingAction: text(160).optional(),
  keywords: text(400).optional(),
  order: z.number({ error: 'قيمة غير صالحة' }).int().min(0).max(100_000).optional(),
  isActive: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
  showOnHome: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
  /** null / absent = main service. */
  parentId: objectId.nullable().optional(),
  /** Sub-services: "السعر الاسترشادي" taken from an item of the price list ("أسعارنا"). */
  indicativePrice: z
    .strictObject({
      enabled: z.boolean({ error: 'قيمة غير صالحة' }),
      itemId: objectId.nullable(),
    })
    .refine((value) => !value.enabled || Boolean(value.itemId), { path: ['itemId'], message: 'اختر سعراً من قائمة الأسعار' })
    .optional(),
};

export const createServiceSchema = z.strictObject(serviceFields);
export const updateServiceSchema = z
  .strictObject({
    ...serviceFields,
    title: requiredText(160, 'اسم الخدمة مطلوب').optional(),
    /**
     * Required (true) when `slug` changes an existing slug: the admin confirmed that the address
     * changes (the old one keeps redirecting). Without it: 409 SLUG_CHANGE_CONFIRMATION_REQUIRED.
     */
    confirmSlugChange: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'لا توجد بيانات لتحديثها');

/** GET /api/admin/slugs/check */
export const slugCheckQuerySchema = z.strictObject({
  kind: z.enum(['service', 'page'], { error: 'نوع غير صالح' }),
  slug: z.string({ error: 'المعرّف مطلوب' }).max(200, invalidSlugMessage),
  /** The item being edited (its own slug is available to it). Service: id; page: key. */
  exclude: z.string().max(60).regex(/^[A-Za-z0-9-]+$/).optional(),
});
export type SlugCheckQuery = z.infer<typeof slugCheckQuerySchema>;

export const reorderServicesSchema = z.strictObject({
  parentId: objectId.nullable(),
  orderedIds: z.array(objectId).min(1, 'قائمة الترتيب فارغة').max(500),
});

export const deleteServiceQuerySchema = z.strictObject({
  force: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
});

export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;
export type ReorderServicesInput = z.infer<typeof reorderServicesSchema>;
