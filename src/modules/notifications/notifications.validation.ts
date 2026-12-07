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
