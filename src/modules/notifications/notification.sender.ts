import type { Types } from 'mongoose';
import webpush, { WebPushError } from 'web-push';
import { env } from '../../config/env.js';
import { createLogger } from '../../utils/logger.js';
import { PushSubscriptionModel, type PushChannel } from './push-subscription.model.js';

const log = createLogger('push');

/**
 * Push delivery for future features (no route sends notifications yet).
 *
 *  - Web: Web Push protocol with VAPID (web-push), payload encrypted per subscription.
 *  - Mobile: Expo push service (https://exp.host), which relays to FCM / APNs.
 * Dead destinations reported by the push services are deleted. Payloads and tokens are never logged.
 */
export interface PushMessage {
  title: string;
  body: string;
  /** In-app route opened when the notification is tapped, e.g. "/notifications". */
  url?: string;
}

export type PushAudience = { user: Types.ObjectId } | { guests: true } | { everyone: true };

if (env.webPush) webpush.setVapidDetails(env.webPush.subject, env.webPush.publicKey, env.webPush.privateKey);

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_BATCH = 100;

function audienceFilter(audience: PushAudience, channel: PushChannel) {
  if ('user' in audience) return { channel, user: audience.user };
  if ('guests' in audience) return { channel, user: null };
  return { channel };
}

async function sendWeb(audience: PushAudience, message: PushMessage): Promise<number> {
  if (!env.webPush) return 0;
  const subscriptions = await PushSubscriptionModel.find(audienceFilter(audience, 'web')).lean();
  const payload = JSON.stringify(message);
  let delivered = 0;
  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification({ endpoint: sub.key, keys: sub.webKeys! }, payload, { TTL: 24 * 60 * 60, urgency: 'normal' });
        delivered += 1;
      } catch (error) {
        // 404 / 410: the browser subscription no longer exists.
        if (error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
          await PushSubscriptionModel.deleteOne({ _id: sub._id });
        } else {
          log.error('Web push delivery failed', error instanceof WebPushError ? { status: error.statusCode } : { message: (error as Error).message });
        }
      }
    }),
  );
  return delivered;
}

type ExpoTicket = { status: 'ok' | 'error'; details?: { error?: string } };

async function sendExpo(audience: PushAudience, message: PushMessage): Promise<number> {
  const subscriptions = await PushSubscriptionModel.find(audienceFilter(audience, 'expo')).lean();
  let delivered = 0;
  for (let i = 0; i < subscriptions.length; i += EXPO_BATCH) {
    const batch = subscriptions.slice(i, i + EXPO_BATCH);
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(
          batch.map((sub) => ({ to: sub.key, title: message.title, body: message.body, sound: 'default', data: message.url ? { url: message.url } : {} })),
        ),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        log.error('Expo push delivery failed', { status: response.status });
        continue;
      }
      const { data } = (await response.json()) as { data: ExpoTicket[] };
      const dead = batch.filter((_, index) => data[index]?.details?.error === 'DeviceNotRegistered').map((sub) => sub._id);
      if (dead.length) await PushSubscriptionModel.deleteMany({ _id: { $in: dead } });
      delivered += data.filter((ticket) => ticket.status === 'ok').length;
    } catch (error) {
      log.error('Expo push delivery failed', { message: (error as Error).message });
    }
  }
  return delivered;
}

/** Sends a notification to every destination of the audience. Returns the number accepted by the push services. */
export async function sendPush(audience: PushAudience, message: PushMessage): Promise<{ web: number; expo: number }> {
  const [web, expo] = await Promise.all([sendWeb(audience, message), sendExpo(audience, message)]);
  return { web, expo };
}
