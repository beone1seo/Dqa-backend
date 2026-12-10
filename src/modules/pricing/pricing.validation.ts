import { z } from 'zod';
import { isServiceIcon } from '../catalog/service-icons.js';
import { objectId } from '../catalog/services.validation.js';
import { PRICING_LAYOUTS, PRICING_TONES } from './pricing.model.js';

/** Trimmed text with a maximum length ('' allowed). */
const text = (max: number, message = `الحد الأقصى ${max} حرف`) => z.string({ error: 'نص غير صالح' }).trim().max(max, message);
const requiredText = (max: number, label: string) => text(max).min(1, `${label} مطلوب`);

const icon = z
  .string({ error: 'اختر أيقونة' })
  .refine((value) => isServiceIcon(value), { message: 'أيقونة غير مدعومة' });

const amount = z.coerce
  .number({ error: 'أدخل السعر بالأرقام' })
  .finite('أدخل السعر بالأرقام')
  .min(0, 'السعر لا يمكن أن يكون سالباً')
  .max(100_000_000, 'السعر كبير جداً');

const sectionFields = {
  title: requiredText(160, 'اسم القسم'),
  shortTitle: text(60).optional(),
  icon: icon.optional(),
  tone: z.enum(PRICING_TONES, { error: 'لون غير صالح' }).optional(),
  layout: z.enum(PRICING_LAYOUTS, { error: 'طريقة عرض غير صالحة' }).optional(),
  expanded: z.boolean().optional(),
  isActive: z.boolean().optional(),
};

export const createSectionSchema = z.strictObject(sectionFields);
export const updateSectionSchema = z.strictObject({ ...sectionFields, title: sectionFields.title.optional() });

const itemFields = {
  title: requiredText(200, 'اسم الخدمة'),
  amount,
  period: text(40).optional(),
  badge: text(40).optional(),
  note: text(300).optional(),
  isActive: z.boolean().optional(),
};

export const createItemSchema = z.strictObject(itemFields);
export const updateItemSchema = z.strictObject({ ...itemFields, title: itemFields.title.optional(), amount: amount.optional() });

export const reorderSectionsSchema = z.strictObject({ orderedIds: z.array(objectId).min(1).max(200) });
export const reorderItemsSchema = z.strictObject({ orderedIds: z.array(objectId).min(1).max(500) });

export const sectionParamsSchema = z.strictObject({ id: objectId });
export const itemParamsSchema = z.strictObject({ id: objectId, itemId: objectId });

export const updatePricingSettingsSchema = z.strictObject({
  badge: text(80).optional(),
  tagline: text(160).optional(),
  heading: text(160).optional(),
  intro: text(600).optional(),
  note: text(300).optional(),
  currency: text(30).optional(),
  ctaTitle: text(120).optional(),
  ctaText: text(300).optional(),
  ctaLabel: text(60).optional(),
});

export type CreateSectionInput = z.infer<typeof createSectionSchema>;
export type UpdateSectionInput = z.infer<typeof updateSectionSchema>;
export type CreateItemInput = z.infer<typeof createItemSchema>;
export type UpdateItemInput = z.infer<typeof updateItemSchema>;
export type UpdatePricingSettingsInput = z.infer<typeof updatePricingSettingsSchema>;
