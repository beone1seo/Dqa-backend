import { z } from 'zod';
import { normalizeEmail } from '../auth/auth.rules.js';
import { objectId, SLUG_PATTERN } from '../catalog/services.validation.js';
import { CAMPAIGN_AUDIENCES, CAMPAIGN_LIMITS, CAMPAIGN_PLATFORMS, CAMPAIGN_STATUSES } from './campaign.model.js';
import { CAMPAIGN_DESTINATIONS } from './notification-destinations.js';

const text = (limits: { min: number; max: number }, label: string) =>
  z
    .string({ error: `${label} مطلوب` })
    .transform((value) => value.normalize('NFC').replace(/\s+\n/g, '\n').trim())
    .refine((value) => value.length >= limits.min, `${label} مطلوب (${limits.min} أحرف على الأقل)`)
    .refine((value) => value.length <= limits.max, `يجب ألا يزيد ${label} عن ${limits.max} حرفاً`);

/** https only, no credentials, no whitespace / quotes. */
export function isSafeHttpsUrl(value: string): boolean {
  if (value.length > CAMPAIGN_LIMITS.link.max || /[\s"'<>\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/** Slug path of a service / sub-service ("company-formation/new-company"), max 8 levels. */
const servicePath = z
  .string({ error: 'اختر الخدمة' })
  .transform((value) => value.trim().replace(/^\/+|\/+$/g, '').toLowerCase())
  .refine((value) => {
    const parts = value.split('/');
    return value.length > 0 && value.length <= 400 && parts.length <= 8 && parts.every((part) => SLUG_PATTERN.test(part));
  }, 'مسار الخدمة غير صالح');

/**
 * Where tapping the notification leads. Allow-listed screens only; a service by its id; a page by its key; an
 * external page by an https link. null = the notification itself in the inbox.
 */
export const destinationSchema = z
  .discriminatedUnion('screen', [
    z.strictObject({ screen: z.enum(CAMPAIGN_DESTINATIONS.filter((s) => s !== 'service' && s !== 'page' && s !== 'link') as [string, ...string[]]) }),
    // A service by its stable id (Dashboard); a slug path alone is still accepted from older clients.
    z
      .strictObject({ screen: z.literal('service'), serviceId: objectId.optional(), path: servicePath.optional() })
      .refine((value) => Boolean(value.serviceId || value.path), { message: 'اختر الخدمة', path: ['serviceId'] }),
    z.strictObject({
      screen: z.literal('page'),
      pageKey: z.string({ error: 'اختر الصفحة' }).max(60, 'اختر الصفحة').regex(SLUG_PATTERN, 'اختر الصفحة'),
    }),
    z.strictObject({
      screen: z.literal('link'),
      url: z
        .string({ error: 'الرابط مطلوب' })
        .transform((value) => value.trim())
        .refine(isSafeHttpsUrl, 'الرابط يجب أن يكون رابطاً كاملاً يبدأ بـ https://'),
    }),
  ])
  .nullable();

export type DestinationInput = z.infer<typeof destinationSchema>;

const audienceSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('all') }),
  z.strictObject({
    type: z.literal('user'),
    email: z
      .string({ error: 'اختر المستخدم' })
      .max(254, 'قيمة غير صالحة')
      .transform((value) => normalizeEmail(value))
      .refine((value) => value.includes('@'), 'اختر المستخدم'),
  }),
]);

const campaignFields = {
  title: text(CAMPAIGN_LIMITS.title, 'عنوان الإشعار'),
  body: text(CAMPAIGN_LIMITS.body, 'نص الإشعار'),
  webDestination: destinationSchema.default(null),
  appDestination: destinationSchema.default(null),
  platform: z.enum(CAMPAIGN_PLATFORMS, { error: 'اختر المنصة' }),
  audience: audienceSchema,
};

/** POST /api/admin/notifications/campaigns: saves a draft (never sends). */
export const createCampaignSchema = z.strictObject({
  ...campaignFields,
  /** Random key generated once per form submission: a retried request returns the same draft. */
  requestKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'قيمة غير صالحة').optional(),
});

/** PATCH /api/admin/notifications/campaigns/:id (drafts only). */
export const updateCampaignSchema = z.strictObject(campaignFields).partial();

export const listCampaignsQuerySchema = z.strictObject({
  search: z.string().max(100, 'نص البحث طويل جداً').optional(),
  status: z.enum(CAMPAIGN_STATUSES).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(5).max(50).default(10),
});

/** POST /:id/send: the admin confirms what is sent (must match the saved draft). */
export const sendCampaignSchema = z.strictObject({
  confirm: z.literal(true, { error: 'يجب تأكيد الإرسال' }),
  platform: z.enum(CAMPAIGN_PLATFORMS),
  audience: z.enum(CAMPAIGN_AUDIENCES),
});

export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;
export type UpdateCampaignInput = z.infer<typeof updateCampaignSchema>;
export type ListCampaignsQuery = z.infer<typeof listCampaignsQuerySchema>;
export type SendCampaignInput = z.infer<typeof sendCampaignSchema>;
