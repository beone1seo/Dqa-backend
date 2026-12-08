import { z } from 'zod';

const installationId = z
  .string({ error: 'معرّف الجهاز مطلوب' })
  .regex(/^[A-Za-z0-9_-]{16,64}$/, 'قيمة غير صالحة');

const base64Url = (max: number) => z.string().max(max, 'قيمة غير صالحة').regex(/^[A-Za-z0-9_-]+={0,2}$/, 'قيمة غير صالحة');

/** Browser PushSubscription.toJSON(). The endpoint must be an https URL of a push service. */
const webSubscription = z.strictObject({
  endpoint: z
    .string()
    .max(2048, 'قيمة غير صالحة')
    .url('قيمة غير صالحة')
    .refine((value) => value.startsWith('https://'), 'قيمة غير صالحة'),
  expirationTime: z.number().int().positive().nullable().optional(),
  keys: z.strictObject({ p256dh: base64Url(256), auth: base64Url(64) }),
});

export const EXPO_TOKEN_PATTERN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$/;

export const registerSubscriptionSchema = z.discriminatedUnion('channel', [
  z.strictObject({ channel: z.literal('web'), installationId, subscription: webSubscription }),
  z.strictObject({
    channel: z.literal('expo'),
    installationId,
    platform: z.enum(['ios', 'android']),
    token: z.string().max(256, 'قيمة غير صالحة').regex(EXPO_TOKEN_PATTERN, 'قيمة غير صالحة'),
  }),
]);

export const removeSubscriptionSchema = z.strictObject({
  installationId,
  /** The Web Push endpoint or the Expo token to remove. */
  key: z.string().min(1).max(2048, 'قيمة غير صالحة'),
});

export type RegisterSubscriptionInput = z.infer<typeof registerSubscriptionSchema>;
export type RemoveSubscriptionInput = z.infer<typeof removeSubscriptionSchema>;

// ---------------------------------------------------------------------------
// Inbox and preferences (signed-in users)
// ---------------------------------------------------------------------------
export const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

export const notificationIdParamsSchema = z.strictObject({
  id: z.string().regex(OBJECT_ID_PATTERN, 'معرّف الإشعار غير صالح'),
});

export const listNotificationsQuerySchema = z.strictObject({
  cursor: z.string().regex(OBJECT_ID_PATTERN, 'قيمة غير صالحة').optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  unread: z.enum(['true', 'false']).optional(),
});

export const updatePreferencesSchema = z.strictObject({ pushEnabled: z.boolean({ error: 'قيمة غير صالحة' }) });

/** Bodyless actions (mark all read): clients send `{}` so every mutating request stays JSON. */
export const emptyBodySchema = z.strictObject({});

export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;
