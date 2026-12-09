import { z } from 'zod';
import { imageUrl } from '../catalog/services.validation.js';
import { SEO_LIMITS, TWITTER_CARDS } from './seo.model.js';

/** Trimmed single-line text ('' = use the page default). */
const line = (max: number) =>
  z
    .string({ error: 'قيمة غير صالحة' })
    .transform((value) => value.normalize('NFC').replace(/\s+/g, ' ').trim())
    .refine((value) => value.length <= max, `يجب ألا يزيد النص عن ${max} حرفاً`);

/** Multi-line text (SEO content). */
const paragraph = (max: number) =>
  z
    .string({ error: 'قيمة غير صالحة' })
    .transform((value) => value.normalize('NFC').replace(/\r\n/g, '\n').trim())
    .refine((value) => value.length <= max, `يجب ألا يزيد النص عن ${max} حرفاً`);

export const SEO_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** "/", "/services", "/services/*", "/offers/:slug": lowercase segments, params, trailing wildcard. */
export const SEO_PATH_PATTERN = /^\/(?:(?:[a-z0-9-]+|:[a-z][a-zA-Z0-9]*)(?:\/(?:[a-z0-9-]+|:[a-z][a-zA-Z0-9]*))*)?(?:\/\*)?$/;

/** Canonical URL: an absolute https URL, a site path ("/services"), or '' (the page's own URL). */
const canonicalUrl = z
  .string({ error: 'قيمة غير صالحة' })
  .transform((value) => value.trim())
  .refine((value) => {
    if (value === '') return true;
    if (value.length > SEO_LIMITS.url || /[\s"'<>\\]/.test(value)) return false;
    if (value.startsWith('/')) return !value.startsWith('//');
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'الرابط الأساسي يجب أن يبدأ بـ https:// أو يكون مساراً داخل الموقع مثل /services');

export const seoKeyParamsSchema = z.strictObject({
  key: z.string().max(60, 'معرّف الصفحة غير صالح').regex(SEO_KEY_PATTERN, 'معرّف الصفحة غير صالح'),
});

/** PUT /api/admin/seo/pages/:key: saves the page's settings (creates them the first time). */
export const saveSeoPageSchema = z.strictObject({
  path: z
    .string({ error: 'مسار الصفحة مطلوب' })
    .transform((value) => value.trim())
    .refine((value) => value.length <= SEO_LIMITS.path && SEO_PATH_PATTERN.test(value), 'مسار الصفحة غير صالح (مثال: /services أو /services/*)'),
  label: line(SEO_LIMITS.label),
  metaTitle: line(SEO_LIMITS.metaTitle),
  metaDescription: line(SEO_LIMITS.metaDescription),
  keywords: line(SEO_LIMITS.keywords),
  canonicalUrl,
  robotsIndex: z.boolean({ error: 'قيمة غير صالحة' }),
  robotsFollow: z.boolean({ error: 'قيمة غير صالحة' }),
  ogTitle: line(SEO_LIMITS.ogTitle),
  ogDescription: line(SEO_LIMITS.ogDescription),
  ogImageUrl: imageUrl,
  twitterCard: z.enum(TWITTER_CARDS, { error: 'قيمة غير صالحة' }),
  twitterTitle: line(SEO_LIMITS.twitterTitle),
  twitterDescription: line(SEO_LIMITS.twitterDescription),
  twitterImageUrl: imageUrl,
  contentHeading: line(SEO_LIMITS.contentHeading),
  contentBody: paragraph(SEO_LIMITS.contentBody),
});

export type SaveSeoPageInput = z.infer<typeof saveSeoPageSchema>;
