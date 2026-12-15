import type { Types } from 'mongoose';
import webpush, { WebPushError } from 'web-push';
import { env } from '../../config/env.js';
import { createLogger } from '../../utils/logger.js';
import { PushSubscriptionModel, type PushChannel } from './push-subscription.model.js';

const log = createLogger('push');

/**
 * Push delivery of inbox notifications (account events: notification.publisher.ts; admin
 * campaigns: campaign.worker.ts).
 *
 *  - Web: Web Push protocol with VAPID (web-push), payload encrypted per subscription.
 *  - Mobile: Expo push service (https://exp.host), which relays to FCM / APNs.
 * Dead destinations reported by the push services are deleted. Payloads and tokens are never logged.
 *
 * Results are "accepted" (the push service took the message) or "failed": neither service tells
 * the server whether the notification was actually displayed on the device.
 */
export interface PushMessage {
  title: string;
  body: string;
  /**
   * Tap target: the inbox notification and its destination identifier. Each client maps the
   * identifier to its own route (the website service worker opens /notifications?open=<id>, the
   * app its Expo Router screen); the inbox entry then opens the notification's destination.
   */
  data?: { notificationId: string; destination: string | null };
}

export type PushAudience = { user: Types.ObjectId } | { guests: true } | { everyone: true };

/** A registered destination as loaded from the database (lean). */
export interface PushTarget {
  _id: Types.ObjectId;
  channel: string;
  key: string;
  webKeys?: { p256dh: string; auth: string } | null;
  user?: Types.ObjectId | null;
}

/** accepted: taken by the push service; failed: rejected / error; unavailable: channel not configured. */
export type PushOutcome = 'accepted' | 'failed' | 'unavailable';
export type ChannelTally = { accepted: number; failed: number; unavailable: number };

if (env.webPush) webpush.setVapidDetails(env.webPush.subject, env.webPush.publicKey, env.webPush.privateKey);

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_BATCH = 100;
const WEB_CONCURRENCY = 25;

/** Destinations still valid now (browser subscriptions past their own expiration are skipped). */
export const liveSubscription = () => ({ $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] });

function audienceFilter(audience: PushAudience, channel: PushChannel) {
  if ('user' in audience) return { channel, user: audience.user, ...liveSubscription() };
  if ('guests' in audience) return { channel, user: null, ...liveSubscription() };
  return { channel, ...liveSubscription() };
}

async function deliverWeb(items: { target: PushTarget; message: PushMessage }[]): Promise<PushOutcome[]> {
  if (!env.webPush) return items.map(() => 'unavailable');
  const outcomes: PushOutcome[] = new Array(items.length);
  for (let start = 0; start < items.length; start += WEB_CONCURRENCY) {
    await Promise.all(
      items.slice(start, start + WEB_CONCURRENCY).map(async ({ target, message }, offset) => {
        const index = start + offset;
        if (!target.webKeys) {
          outcomes[index] = 'failed';
          return;
        }
        const payload = JSON.stringify({ title: message.title, body: message.body, ...message.data });
        try {
          await webpush.sendNotification({ endpoint: target.key, keys: target.webKeys }, payload, { TTL: 24 * 60 * 60, urgency: 'normal' });
          outcomes[index] = 'accepted';
        } catch (error) {
          outcomes[index] = 'failed';
          // 404 / 410: the browser subscription no longer exists.
          if (error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
            await PushSubscriptionModel.deleteOne({ _id: target._id });
          } else {
            log.error('Web push delivery failed', error instanceof WebPushError ? { status: error.statusCode } : { message: (error as Error).message });
          }
        }
      }),
    );
  }
  return outcomes;
}

type ExpoTicket = { status: 'ok' | 'error'; details?: { error?: string } };

/**
 * Arabic text of a system notification, laid out right-to-left on every phone: Android takes a
 * line's direction from its first strong letter, so a title starting with Latin text ("DQA ...") or a
 * link would otherwise be laid out left-to-right. An invisible RIGHT-TO-LEFT MARK fixes the direction;
 * a text without Arabic, or already marked, is left as it is.
 */
export function rtlText(text: string): string {
  return /[\u0600-\u06FF]/.test(text) && !text.startsWith('\u200F') ? `\u200F${text}` : text;
}

async function deliverExpo(items: { target: PushTarget; message: PushMessage }[]): Promise<PushOutcome[]> {
  const outcomes: PushOutcome[] = new Array(items.length).fill('failed');
  for (let start = 0; start < items.length; start += EXPO_BATCH) {
    const batch = items.slice(start, start + EXPO_BATCH);
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(
          batch.map(({ target, message }) => ({
            to: target.key,
            title: rtlText(message.title),
            body: rtlText(message.body),
            sound: 'default',
            // The app's high-importance channel (banner, sound, vibration); delivered at once, also
            // while the phone is idle (FCM high priority).
            channelId: 'default',
            priority: 'high',
            data: message.data ?? {},
          })),
        ),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        log.error('Expo push delivery failed', { status: response.status });
        continue;
      }
      const { data } = (await response.json()) as { data: ExpoTicket[] };
      const dead: Types.ObjectId[] = [];
      batch.forEach(({ target }, offset) => {
        const ticket = data[offset];
        if (ticket?.status === 'ok') outcomes[start + offset] = 'accepted';
        if (ticket?.details?.error === 'DeviceNotRegistered') dead.push(target._id);
      });
      if (dead.length) await PushSubscriptionModel.deleteMany({ _id: { $in: dead } });
    } catch (error) {
      log.error('Expo push delivery failed', { message: (error as Error).message });
    }
  }
  return outcomes;
}

/**
 * Sends each message to its destination (browser subscription or Expo token) and returns one
 * outcome per item, in order.
 */
export async function deliverMessages(items: { target: PushTarget; message: PushMessage }[]): Promise<PushOutcome[]> {
  const web: number[] = [];
  const expo: number[] = [];
  items.forEach((item, index) => (item.target.channel === 'web' ? web : expo).push(index));
  const [webOutcomes, expoOutcomes] = await Promise.all([
    deliverWeb(web.map((index) => items[index]!)),
    deliverExpo(expo.map((index) => items[index]!)),
  ]);
  const outcomes: PushOutcome[] = new Array(items.length);
  web.forEach((index, i) => (outcomes[index] = webOutcomes[i]!));
  expo.forEach((index, i) => (outcomes[index] = expoOutcomes[i]!));
  return outcomes;
}

/** Sends a notification to every destination of the audience. Returns the number accepted by the push services. */
export async function sendPush(audience: PushAudience, message: PushMessage, channels: { web: boolean; expo: boolean } = { web: true, expo: true }): Promise<{ web: number; expo: number }> {
  const [webTargets, expoTargets] = await Promise.all([
    channels.web ? PushSubscriptionModel.find(audienceFilter(audience, 'web')).lean() : [],
    channels.expo ? PushSubscriptionModel.find(audienceFilter(audience, 'expo')).lean() : [],
  ]);
  const targets = [...webTargets, ...expoTargets] as unknown as PushTarget[];
  const outcomes = await deliverMessages(targets.map((target) => ({ target, message })));
  let web = 0;
  let expo = 0;
  outcomes.forEach((outcome, index) => {
    if (outcome !== 'accepted') return;
    if (targets[index]!.channel === 'web') web += 1;
    else expo += 1;
  });
  return { web, expo };
}
