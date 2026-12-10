import { z } from 'zod';
import { imageUrl, slugSchema } from '../catalog/services.validation.js';
import { RESERVED_PAGE_SLUGS, SLUG_PATTERN } from '../slugs/reserved-routes.js';
import {
  CONTENT_ICONS,
  CONTENT_LIMITS as L,
  CONTENT_PAGE_KEY_PATTERN,
  CONTENT_TONES,
  CTA_TARGETS,
  LIST_STYLES,
  PAGE_LAYOUTS,
} from './content.constants.js';

/**
 * Admin input of the managed pages. Every text is plain text (rendered as text by both clients,
 * never as HTML), normalised (NFC, no control characters) and length-limited, so content can
 * never inject markup or overflow the design. Unknown fields are refused (strict objects).
 */

// Control characters except tab / line feed.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const tooLong = (max: number) => `يجب ألا يزيد النص عن ${max} حرفاً`;

/** One line of text ('' allowed unless `required`). */
const line = (max: number, required?: string) =>
  z
    .string({ error: 'قيمة غير صالحة' })
    .transform((value) => value.normalize('NFC').replace(CONTROL, '').replace(/\s+/g, ' ').trim())
    .refine((value) => value.length <= max, tooLong(max))
    .refine((value) => !required || value.length > 0, required ?? '');

/** Text with paragraphs (line breaks kept, at most one empty line in a row). */
const multiline = (max: number, required?: string) =>
  z
    .string({ error: 'قيمة غير صالحة' })
    .transform((value) =>
      value
        .normalize('NFC')
        .replace(/\r\n?/g, '\n')
        .replace(CONTROL, '')
        .split('\n')
        .map((part) => part.replace(/[ \t]+/g, ' ').trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim(),
    )
    .refine((value) => value.length <= max, tooLong(max))
    .refine((value) => !required || value.length > 0, required ?? '');

const itemId = z.string({ error: 'معرّف غير صالح' }).regex(/^[A-Za-z0-9_-]{4,24}$/, 'معرّف غير صالح');
const icon = z.enum(CONTENT_ICONS, { error: 'اختر أيقونة من القائمة' });
const image = imageUrl.refine((value) => value !== '', 'اختر صورة أو أدخل رابطها');

// ---------------------------------------------------------------- blocks

const paragraphBlock = z.strictObject({ id: itemId, type: z.literal('paragraph'), text: multiline(L.paragraph, 'اكتب نص الفقرة') });
const headingBlock = z.strictObject({ id: itemId, type: z.literal('heading'), text: line(L.blockHeading, 'اكتب العنوان الفرعي') });
const noteBlock = z.strictObject({ id: itemId, type: z.literal('note'), text: multiline(L.note, 'اكتب نص الملاحظة') });
const listBlock = z.strictObject({
  id: itemId,
  type: z.literal('list'),
  style: z.enum(LIST_STYLES, { error: 'اختر شكل القائمة' }),
  items: z
    .array(line(L.listItem, 'لا يمكن ترك عنصر فارغ في القائمة'), { error: 'أضف عناصر القائمة' })
    .min(1, 'أضف عنصراً واحداً على الأقل')
    .max(L.listItems, `القائمة لا تتسع لأكثر من ${L.listItems} عنصراً`),
});
const imageBlock = z.strictObject({
  id: itemId,
  type: z.literal('image'),
  url: image,
  alt: line(L.imageAlt, 'اكتب وصفاً للصورة (لقارئات الشاشة ومحركات البحث)'),
  caption: line(L.caption).optional(),
});

export const contentBlockSchema = z.discriminatedUnion('type', [paragraphBlock, headingBlock, listBlock, imageBlock, noteBlock], {
  error: 'نوع محتوى غير مدعوم',
});

// ---------------------------------------------------------------- sections

const heroSection = z.strictObject({
  id: itemId,
  type: z.literal('hero'),
  badge: line(L.badge).optional(),
  title: line(L.sectionTitle, 'اكتب العنوان الرئيسي'),
  subtitle: multiline(L.sectionSubtitle).optional(),
  image: z.strictObject({ url: image, alt: line(L.imageAlt, 'اكتب وصفاً للصورة') }).optional(),
});

const contentSection = z.strictObject({
  id: itemId,
  type: z.literal('content'),
  title: line(L.sectionTitle, 'اكتب عنوان القسم'),
  icon: icon.optional(),
  highlight: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
  blocks: z.array(contentBlockSchema, { error: 'محتوى غير صالح' }).max(L.blocks, `القسم لا يتسع لأكثر من ${L.blocks} عنصراً`),
});

const featuresSection = z.strictObject({
  id: itemId,
  type: z.literal('features'),
  title: line(L.sectionTitle, 'اكتب عنوان القسم'),
  items: z
    .array(
      z.strictObject({
        id: itemId,
        icon,
        tone: z.enum(CONTENT_TONES, { error: 'اختر لون الأيقونة' }),
        title: line(L.featureTitle, 'اكتب عنوان البطاقة'),
        text: multiline(L.featureText),
      }),
      { error: 'محتوى غير صالح' },
    )
    .min(1, 'أضف بطاقة واحدة على الأقل')
    .max(L.features, `القسم لا يتسع لأكثر من ${L.features} بطاقة`),
});

const spotlightSection = z.strictObject({
  id: itemId,
  type: z.literal('spotlight'),
  badge: line(L.badge).optional(),
  title: line(L.name, 'اكتب الاسم أو العنوان'),
  subtitle: multiline(L.sectionSubtitle).optional(),
  icon: icon.optional(),
  footnote: multiline(L.sectionSubtitle).optional(),
  cta: z
    .strictObject({
      label: line(L.ctaLabel, 'اكتب نص الزر'),
      target: z.enum(CTA_TARGETS, { error: 'اختر وجهة الزر' }),
    })
    .optional(),
});

export const contentSectionSchema = z.discriminatedUnion('type', [heroSection, contentSection, featuresSection, spotlightSection], {
  error: 'نوع قسم غير مدعوم',
});

/** Ids must be unique inside a page (they key the sections / blocks on both clients). */
function uniqueIds(sections: z.infer<typeof contentSectionSchema>[], ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  const check = (id: string, path: (string | number)[]) => {
    if (seen.has(id)) ctx.addIssue({ code: 'custom', path, message: 'معرّف مكرر' });
    seen.add(id);
  };
  sections.forEach((section, s) => {
    check(section.id, ['sections', s, 'id']);
    if (section.type === 'content') section.blocks.forEach((block, b) => check(block.id, ['sections', s, 'blocks', b, 'id']));
    if (section.type === 'features') section.items.forEach((item, i) => check(item.id, ['sections', s, 'items', i, 'id']));
  });
}

export const pageContentSchema = z
  .strictObject({
    title: line(L.title, 'اسم الصفحة مطلوب'),
    heading: line(L.heading),
    intro: multiline(L.intro),
    summary: line(L.summary),
    statusNote: line(L.statusNote),
    tocHeading: line(L.tocHeading),
    sections: z.array(contentSectionSchema, { error: 'محتوى غير صالح' }).max(L.sections, `الصفحة لا تتسع لأكثر من ${L.sections} قسماً`),
  })
  .superRefine((content, ctx) => uniqueIds(content.sections, ctx));

export type PageContentInput = z.infer<typeof pageContentSchema>;

export const contentPageParamsSchema = z.strictObject({
  key: z.string({ error: 'الصفحة غير موجودة' }).max(60, 'الصفحة غير موجودة').regex(CONTENT_PAGE_KEY_PATTERN, 'الصفحة غير موجودة'),
});

export const contentPageSlugParamsSchema = z.strictObject({
  slug: z.string({ error: 'الصفحة غير موجودة' }).max(80, 'الصفحة غير موجودة').regex(SLUG_PATTERN, 'الصفحة غير موجودة'),
});

/** Page address: a top-level slug that is not a fixed route of the website or the app. */
const pageSlug = slugSchema(RESERVED_PAGE_SLUGS);

/** POST /api/admin/pages: a new custom page (a draft: published from the editor). */
export const createPageSchema = z.strictObject({
  title: line(L.title, 'اسم الصفحة مطلوب'),
  /** '' = generated ("page-xxxx"), editable later. */
  slug: pageSlug.optional(),
  layout: z.enum(PAGE_LAYOUTS, { error: 'اختر تصميم الصفحة' }),
  showInMenu: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
});
export type CreatePageInput = z.infer<typeof createPageSchema>;

/** PATCH /api/admin/pages/:key/settings */
export const pageSettingsSchema = z
  .strictObject({
    slug: pageSlug.refine((value) => value !== '', 'المعرّف مطلوب').optional(),
    showInMenu: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
    /** Required (true) when `slug` changes the current address (409 SLUG_CHANGE_CONFIRMATION_REQUIRED otherwise). */
    confirmSlugChange: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
  })
  .refine((value) => value.slug !== undefined || value.showInMenu !== undefined, 'لا توجد بيانات لتحديثها');
export type PageSettingsInput = z.infer<typeof pageSettingsSchema>;

/** PUT /api/admin/pages/reorder */
export const reorderPagesSchema = z.strictObject({
  orderedKeys: z
    .array(z.string().max(60).regex(CONTENT_PAGE_KEY_PATTERN, 'قيمة غير صالحة'))
    .min(1, 'قائمة الترتيب فارغة')
    .max(200),
});
export type ReorderPagesInput = z.infer<typeof reorderPagesSchema>;

/** PUT /api/admin/pages/:key/draft */
export const saveDraftSchema = z.strictObject({
  /** The draft revision the editor started from (409 CONTENT_PAGE_CONFLICT if it changed meanwhile). */
  expectedRevision: z.number({ error: 'قيمة غير صالحة' }).int().min(1),
  content: pageContentSchema,
});
export type SaveDraftInput = z.infer<typeof saveDraftSchema>;

/** POST /api/admin/pages/:key/publish */
export const publishSchema = z.strictObject({
  expectedRevision: z.number({ error: 'قيمة غير صالحة' }).int().min(1),
  /** Legal pages: issue a new version (users registering must accept it). Ignored for other pages. */
  newLegalVersion: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
});
export type PublishInput = z.infer<typeof publishSchema>;
