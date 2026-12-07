import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import type { RegisterSubscriptionInput, RemoveSubscriptionInput } from './notifications.validation.js';
import { PushSubscriptionModel, SUBSCRIPTION_RETENTION_DAYS } from './push-subscription.model.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export type SubscriptionScope = 'user' | 'guest';

/** Public VAPID key the browser needs to subscribe. */
export function getWebPushPublicKey(): string {
  if (!env.webPush) {
    throw ApiError.serviceUnavailable('إشعارات المتصفح غير مفعّلة على الخادم حالياً', 'WEB_PUSH_NOT_CONFIGURED');
  }
  return env.webPush.publicKey;
}

/**
 * Creates or refreshes a push destination. Signed-in requests attach it to the user; guest requests
 * store it without an account (and detach it from a previous user after sign-out). Any older
 * destination of the same installation and channel (expired subscription, rotated token) is removed.
 */
export async function registerSubscription(input: RegisterSubscriptionInput, userId: string | null): Promise<{ scope: SubscriptionScope }> {
  if (input.channel === 'web') getWebPushPublicKey(); // web push must be configured to accept browser subscriptions

  const now = Date.now();
  const key = input.channel === 'web' ? input.subscription.endpoint : input.token;
  const fields =
    input.channel === 'web'
      ? {
          platform: 'web' as const,
          webKeys: { p256dh: input.subscription.keys.p256dh, auth: input.subscription.keys.auth },
          expiresAt: input.subscription.expirationTime ? new Date(input.subscription.expirationTime) : null,
        }
      : { platform: input.platform, webKeys: null, expiresAt: null };

  await PushSubscriptionModel.updateOne(
    { key },
    {
      $set: {
        channel: input.channel,
        ...fields,
        user: userId ? new Types.ObjectId(userId) : null,
        installationId: input.installationId,
        lastSeenAt: new Date(now),
        purgeAt: new Date(now + SUBSCRIPTION_RETENTION_DAYS * DAY_MS),
      },
    },
    { upsert: true },
  );
  await PushSubscriptionModel.deleteMany({ installationId: input.installationId, channel: input.channel, key: { $ne: key } });

  return { scope: userId ? 'user' : 'guest' };
}

/** Removes a destination (user turned notifications off, or the browser unsubscribed). */
export async function removeSubscription(input: RemoveSubscriptionInput): Promise<{ removed: boolean }> {
  const result = await PushSubscriptionModel.deleteOne({ key: input.key, installationId: input.installationId });
  return { removed: result.deletedCount === 1 };
}
