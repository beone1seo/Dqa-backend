import { z } from 'zod';
import { SERVICE_ICONS } from './service-icons.js';
import { SERVICE_VISUAL_TYPES } from './service.model.js';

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

/** Slugs that collide with fixed app/website routes under /services (e.g. /services/health-check). */
const RESERVED_SLUGS: ReadonlySet<string> = new Set(['health-check']);

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const slug = z
  .string({ error: 'قيمة غير صالحة' })
  .transform((value) => value.trim().toLowerCase())
  .refine((value) => value === '' || (value.length <= 80 && SLUG_PATTERN.test(value)), 'المعرّف يجب أن يحتوي على حروف إنجليزية صغيرة وأرقام وشرطات فقط')
  .refine((value) => !RESERVED_SLUGS.has(value), 'هذا المعرّف محجوز لصفحة أخرى، اختر معرّفاً مختلفاً');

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
  subServicesHeading: text(160).optional(),
  intro: text(400).optional(),
  bookingAction: text(160).optional(),
  keywords: text(400).optional(),
  order: z.number({ error: 'قيمة غير صالحة' }).int().min(0).max(100_000).optional(),
  isActive: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
  showOnHome: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
  /** null / absent = main service. */
  parentId: objectId.nullable().optional(),
};

export const createServiceSchema = z.strictObject(serviceFields);
export const updateServiceSchema = z
  .strictObject({ ...serviceFields, title: requiredText(160, 'اسم الخدمة مطلوب').optional() })
  .refine((value) => Object.keys(value).length > 0, 'لا توجد بيانات لتحديثها');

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
