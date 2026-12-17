import { z } from 'zod';
import { CONTENT_LIMITS } from '../content/content.constants.js';
import { contentSectionSchema, icon, image, itemId, line, multiline } from '../content/content.validation.js';
import { SITE_BUTTON_STYLES, SITE_LINK_TARGETS, SITE_PAGE_KEYS, SITE_PAGE_LIMITS as L } from './site-pages.constants.js';

/** An internal website address: "/", "/services", "/contact?topic=consultation", "/#services". */
const INTERNAL_PATH = /^\/(?!\/)[A-Za-z0-9\-._~/?#=&%+]*$/;

const buttonSchema = z
  .strictObject({
    id: itemId,
    label: line(L.buttonLabel, 'اكتب نص الزر'),
    target: z.enum(SITE_LINK_TARGETS, { error: 'اختر وجهة الزر' }),
    /** Only with target "custom": an internal address of the website. */
    href: z
      .string({ error: 'قيمة غير صالحة' })
      .transform((value) => value.trim())
      .refine((value) => value.length <= L.href, `يجب ألا يزيد الرابط عن ${L.href} حرفاً`)
      .optional(),
    style: z.enum(SITE_BUTTON_STYLES, { error: 'اختر شكل الزر' }),
    icon: icon.optional(),
  })
  .superRefine((button, ctx) => {
    if (button.target !== 'custom') return;
    if (!button.href || !INTERNAL_PATH.test(button.href)) {
      ctx.addIssue({ code: 'custom', path: ['href'], message: 'اكتب رابطاً داخلياً في الموقع يبدأ بـ / (مثل /services)' });
    }
  })
  .transform((button) => (button.target === 'custom' ? button : { ...button, href: undefined }));

export const siteHeroSchema = z.strictObject({
  badge: line(L.badge),
  title: line(L.heroTitle, 'اكتب العنوان الرئيسي'),
  subtitle: multiline(L.heroSubtitle),
  description: multiline(L.heroDescription),
  image: z.strictObject({ url: image, alt: line(L.imageAlt, 'اكتب وصفاً للصورة') }).optional(),
  buttons: z.array(buttonSchema, { error: 'أزرار غير صالحة' }).max(L.buttons, `الواجهة لا تتسع لأكثر من ${L.buttons} أزرار`),
});

/** Ids must be unique inside a page (they key the sections, blocks, cards and buttons). */
function uniqueIds(content: { hero: z.infer<typeof siteHeroSchema> | null; sections: z.infer<typeof contentSectionSchema>[] }, ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  const check = (id: string, path: (string | number)[]) => {
    if (seen.has(id)) ctx.addIssue({ code: 'custom', path, message: 'معرّف مكرر' });
    seen.add(id);
  };
  content.hero?.buttons.forEach((button, b) => check(button.id, ['hero', 'buttons', b, 'id']));
  content.sections.forEach((section, s) => {
    check(section.id, ['sections', s, 'id']);
    if (section.type === 'content') section.blocks.forEach((block, b) => check(block.id, ['sections', s, 'blocks', b, 'id']));
    if (section.type === 'features') section.items.forEach((item, i) => check(item.id, ['sections', s, 'items', i, 'id']));
  });
}

export const sitePageContentSchema = z
  .strictObject({
    /** null: the page header is managed in another Dashboard section (pricing, health check). */
    hero: siteHeroSchema.nullable(),
    sections: z
      .array(contentSectionSchema, { error: 'محتوى غير صالح' })
      .max(CONTENT_LIMITS.sections, `الصفحة لا تتسع لأكثر من ${CONTENT_LIMITS.sections} قسماً`),
  })
  .superRefine((content, ctx) => uniqueIds(content, ctx));
export type SitePageContentInput = z.infer<typeof sitePageContentSchema>;

export const sitePageParamsSchema = z.strictObject({
  key: z.enum(SITE_PAGE_KEYS, { error: 'الصفحة غير موجودة' }),
});

/** PUT /api/admin/site-pages/:key/draft */
export const saveSiteDraftSchema = z.strictObject({
  expectedRevision: z.number({ error: 'قيمة غير صالحة' }).int().min(1),
  content: sitePageContentSchema,
});
export type SaveSiteDraftInput = z.infer<typeof saveSiteDraftSchema>;

/** POST /api/admin/site-pages/:key/publish and /discard */
export const siteRevisionSchema = z.strictObject({
  expectedRevision: z.number({ error: 'قيمة غير صالحة' }).int().min(1),
});
export type SiteRevisionInput = z.infer<typeof siteRevisionSchema>;
