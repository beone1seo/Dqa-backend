import { z } from 'zod';
import { canonicalUrl } from '../catalog/services.validation.js';
import { invalidSlugMessage, SLUG_MAX_LENGTH, SLUG_PATTERN } from '../slugs/reserved-routes.js';
import { ARTICLE_LIMITS, ARTICLE_STATUSES, IMAGE_KEY_PATTERN, linkKind } from './article.constants.js';

/** Control characters (except new lines and tabs) never belong in a text. */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** One-line text: trimmed, inner whitespace collapsed. */
const line = (max: number, label: string) =>
  z
    .string({ error: 'قيمة غير صالحة' })
    .transform((value) => value.replace(CONTROL, '').replace(/\s+/g, ' ').trim())
    .refine((value) => value.length <= max, `${label} يجب ألا يزيد عن ${max} حرف`);

const imageKey = z.string({ error: 'صورة غير صالحة' }).regex(IMAGE_KEY_PATTERN, 'صورة غير صالحة');

const slug = z
  .string({ error: 'قيمة غير صالحة' })
  .transform((value) => value.trim().toLowerCase())
  .refine((value) => value === '' || (value.length <= SLUG_MAX_LENGTH && SLUG_PATTERN.test(value)), invalidSlugMessage);

const run = z.strictObject({
  // Spaces are kept (they separate runs); only control characters are removed.
  t: z.string({ error: 'قيمة غير صالحة' }).transform((value) => value.replace(CONTROL, '')),
  b: z.boolean().optional(),
  l: z
    .string({ error: 'رابط غير صالح' })
    .transform((value) => value.trim())
    .refine((value) => value === '' || linkKind(value) !== null, 'الرابط يجب أن يكون مساراً داخل الموقع يبدأ بـ / أو رابطاً يبدأ بـ https://')
    .optional(),
});

const block = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('heading'), text: line(ARTICLE_LIMITS.heading, 'العنوان الفرعي').refine((value) => value.length > 0, 'اكتب العنوان الفرعي') }),
  z.strictObject({
    type: z.literal('paragraph'),
    runs: z
      .array(run)
      .max(ARTICLE_LIMITS.runsPerParagraph, 'الفقرة تحتوي على تنسيقات كثيرة جداً')
      .refine((runs) => runs.reduce((sum, item) => sum + item.t.length, 0) <= ARTICLE_LIMITS.paragraph, `الفقرة يجب ألا تزيد عن ${ARTICLE_LIMITS.paragraph} حرف`)
      .refine((runs) => runs.some((item) => item.t.trim().length > 0), 'الفقرة فارغة'),
  }),
  z.strictObject({
    type: z.literal('image'),
    key: imageKey,
    alt: line(ARTICLE_LIMITS.alt, 'النص البديل').default(''),
    caption: line(ARTICLE_LIMITS.caption, 'التعليق').default(''),
  }),
]);

/** Everything an admin edits (create and save replace the whole article). */
export const articleInputSchema = z.strictObject({
  title: line(ARTICLE_LIMITS.title, 'العنوان').refine((value) => value.length > 0, 'اكتب عنوان المقال'),
  h1: line(ARTICLE_LIMITS.h1, 'عنوان H1').default(''),
  slug: slug.default(''),
  excerpt: line(ARTICLE_LIMITS.excerpt, 'الوصف المختصر').default(''),
  cover: z.strictObject({ key: imageKey, alt: line(ARTICLE_LIMITS.alt, 'النص البديل').default('') }).nullable().default(null),
  content: z.array(block).max(ARTICLE_LIMITS.blocks, `المقال يجب ألا يزيد عن ${ARTICLE_LIMITS.blocks} عنصر`).default([]),
  seo: z
    .strictObject({
      metaTitle: line(ARTICLE_LIMITS.metaTitle, 'Meta Title').default(''),
      metaDescription: line(ARTICLE_LIMITS.metaDescription, 'Meta Description').default(''),
      keywords: line(ARTICLE_LIMITS.keywords, 'الكلمات المفتاحية').default(''),
      canonicalUrl: canonicalUrl.default(''),
      ogTitle: line(ARTICLE_LIMITS.ogTitle, 'عنوان Open Graph').default(''),
      ogDescription: line(ARTICLE_LIMITS.ogDescription, 'وصف Open Graph').default(''),
      ogImage: imageKey.nullable().default(null),
      index: z.boolean().default(true),
    })
    .default({ metaTitle: '', metaDescription: '', keywords: '', canonicalUrl: '', ogTitle: '', ogDescription: '', ogImage: null, index: true }),
});
export type ArticleInput = z.infer<typeof articleInputSchema>;
export type ArticleBlockInput = ArticleInput['content'][number];

export const articleIdParamsSchema = z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/, 'معرّف غير صالح') });
export const articleSlugParamsSchema = z.strictObject({ slug: z.string().max(SLUG_MAX_LENGTH).regex(SLUG_PATTERN, 'المقال غير موجود') });

export const publicListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export const adminListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  status: z.enum(ARTICLE_STATUSES).optional(),
  q: line(ARTICLE_LIMITS.search, 'البحث').optional(),
});
