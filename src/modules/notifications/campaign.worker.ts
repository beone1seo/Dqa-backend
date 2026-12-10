import { Types } from 'mongoose';
import { createLogger, serializeError } from '../../utils/logger.js';
import { UserModel } from '../users/user.model.js';
import { CampaignModel, type Campaign } from './campaign.model.js';
import { refreshLinkParams } from './destination-links.js';
import { NotificationModel, toPublicNotification, type InboxPlatform } from './notification.model.js';
import { isDuplicateKey, unreadCounts } from './notification.publisher.js';
import { hasOpenStreams, publish } from './notification.realtime.js';
import { deliverMessages, liveSubscription, type PushMessage, type PushTarget } from './notification.sender.js';
import { PushSubscriptionModel, type PushChannel } from './push-subscription.model.js';

const log = createLogger('campaigns');

/**
 * Background sender of admin notification campaigns.
 *
 *  - Runs in this process, one campaign at a time, never inside the admin's HTTP request.
 *  - Recipients are processed in batches of BATCH_SIZE users ordered by id; after each batch the
 *    campaign stores its cursor and statistics, so a restart (or a failure followed by "send
 *    again") resumes where it stopped. A lease keeps two API instances off the same campaign.
 *  - Every recipient gets an inbox entry (type "campaign", eventKey "campaign:<id>"): the unique
 *    (user, eventKey) index makes a re-processed user a no-op (no second entry, no second push).
 *  - Push goes only to users who kept push enabled, and only to their registered destinations of
 *    the selected platform(s) (browser subscriptions for the website, Expo tokens for the app).
 *    Device permissions are never bypassed: without push the inbox entry is all they get.
 */
const BATCH_SIZE = 200;
const LEASE_MS = 3 * 60_000;
const CREATE_CONCURRENCY = 50;

let running = false;
let rerun = false;

/** Starts the sender if idle (after a campaign is queued, and at server start to resume work). */
export function kickCampaignWorker(): void {
  if (running) {
    rerun = true;
    return;
  }
  running = true;
  void loop()
    .catch((error: unknown) => log.error('Campaign sender stopped', { error: serializeError(error).message }))
    .finally(() => {
      running = false;
      if (rerun) {
        rerun = false;
        kickCampaignWorker();
      }
    });
}

async function loop(): Promise<void> {
  for (;;) {
    const campaign = await claimNext();
    if (!campaign) return;
    await run(campaign);
  }
}

/** Next queued campaign, or one whose sender stopped (lease expired), claimed atomically. */
async function claimNext(): Promise<Campaign | null> {
  const now = new Date();
  const claimed = await CampaignModel.findOneAndUpdate(
    {
      $or: [
        { status: 'queued' },
        { status: 'sending', $or: [{ 'progress.leaseUntil': null }, { 'progress.leaseUntil': { $lt: now } }] },
      ],
    },
    { $set: { status: 'sending', 'progress.leaseUntil': new Date(now.getTime() + LEASE_MS) } },
    { sort: { queuedAt: 1 }, returnDocument: 'after' },
  ).lean();
  if (claimed && !claimed.startedAt) await CampaignModel.updateOne({ _id: claimed._id, startedAt: null }, { $set: { startedAt: now } });
  return claimed as unknown as Campaign | null;
}

const platformsOf = (platform: Campaign['platform']): InboxPlatform[] => (platform === 'both' ? ['web', 'mobile'] : [platform as InboxPlatform]);
const channelOf = (platform: InboxPlatform): PushChannel => (platform === 'web' ? 'web' : 'expo');

type UserRow = { _id: Types.ObjectId; notificationSettings?: { pushEnabled?: boolean | null } | null };

/** The next recipients after `cursor`: every verified account, or the one selected user. */
async function nextRecipients(campaign: Campaign, cursor: Types.ObjectId | null): Promise<UserRow[]> {
  if (campaign.audience.type === 'user') {
    if (cursor || !campaign.audience.user) return [];
    const user = await UserModel.findById(campaign.audience.user, { notificationSettings: 1 }).lean();
    return user ? [user as unknown as UserRow] : [];
  }
  return (await UserModel.find({ isEmailVerified: true, ...(cursor && { _id: { $gt: cursor } }) }, { notificationSettings: 1 })
    .sort({ _id: 1 })
    .limit(BATCH_SIZE)
    .lean()) as unknown as UserRow[];
}

const plainParams = (params: unknown): Record<string, string> | undefined => {
  if (!params) return undefined;
  const object = params instanceof Map ? Object.fromEntries(params) : (params as Record<string, string>);
  return Object.keys(object).length ? { ...object } : undefined;
};

/** Deep link of an inbox entry: `params` is omitted when empty (never an explicit undefined). */
type CampaignDeepLink = { screen: string; params?: Record<string, string> };

/** The stored link, with service / page paths refreshed from their stable id at send time. */
const copyDestination = async (stored: { screen: string; params?: unknown } | null | undefined): Promise<CampaignDeepLink | null> => {
  if (!stored) return null;
  const params = await refreshLinkParams(stored.screen, plainParams(stored.params));
  return params ? { screen: stored.screen, params } : { screen: stored.screen };
};

async function run(campaign: Campaign): Promise<void> {
  const id = campaign._id;
  const platforms = platformsOf(campaign.platform);
  const channels = platforms.map(channelOf);
  const webDestination = await copyDestination(campaign.webDestination);
  const appDestination = await copyDestination(campaign.appDestination);
  let cursor: Types.ObjectId | null = (campaign.progress?.cursor as Types.ObjectId | null | undefined) ?? null;
  log.info('Campaign sending', { campaign: id.toString() });

  try {
    for (;;) {
      const users = await nextRecipients(campaign, cursor);
      if (users.length === 0) break;
      const inc = await processBatch({ id, campaign, users, platforms, channels, webDestination, appDestination });
      cursor = users[users.length - 1]!._id;
      await CampaignModel.updateOne(
        { _id: id },
        { $set: { 'progress.cursor': cursor, 'progress.leaseUntil': new Date(Date.now() + LEASE_MS) }, $inc: inc },
      );
      if (campaign.audience.type === 'user') break;
    }
    await CampaignModel.updateOne(
      { _id: id },
      { $set: { status: 'sent', completedAt: new Date(), 'progress.leaseUntil': null, lastError: null } },
    );
    log.info('Campaign sent', { campaign: id.toString() });
  } catch (error) {
    log.error('Campaign failed', { campaign: id.toString(), error: serializeError(error).message });
    await CampaignModel.updateOne(
      { _id: id },
      { $set: { status: 'failed', 'progress.leaseUntil': null, lastError: 'تعذر إكمال الإرسال بسبب خطأ في الخادم. يمكنك استئناف الإرسال.' } },
    ).catch(() => undefined);
  }
}

interface BatchInput {
  id: Types.ObjectId;
  campaign: Campaign;
  users: UserRow[];
  platforms: InboxPlatform[];
  channels: PushChannel[];
  webDestination: CampaignDeepLink | null;
  appDestination: CampaignDeepLink | null;
}

async function processBatch(input: BatchInput): Promise<Record<string, number>> {
  const { id, campaign, users, platforms, channels, webDestination, appDestination } = input;
  const eventKey = `campaign:${id.toString()}`;
  const inc: Record<string, number> = {
    'stats.targeted': users.length,
    'stats.inboxCreated': 0,
    'stats.duplicates': 0,
    'stats.pushDisabled': 0,
    'stats.noDevices': 0,
    'stats.web.accepted': 0,
    'stats.web.failed': 0,
    'stats.web.unavailable': 0,
    'stats.mobile.accepted': 0,
    'stats.mobile.failed': 0,
    'stats.mobile.unavailable': 0,
  };
  const add = (key: string, by = 1) => (inc[key] = (inc[key] ?? 0) + by);

  // 1. Inbox entries (always, whatever the push preference). Duplicates = already processed.
  type Created = { user: Types.ObjectId; notificationId: Types.ObjectId; pushEnabled: boolean; doc: InstanceType<typeof NotificationModel> };
  const created: Created[] = [];
  for (let start = 0; start < users.length; start += CREATE_CONCURRENCY) {
    await Promise.all(
      users.slice(start, start + CREATE_CONCURRENCY).map(async (user) => {
        const notificationId = new Types.ObjectId();
        const doc = new NotificationModel({
          _id: notificationId,
          user: user._id,
          type: 'campaign',
          category: 'announcement',
          title: campaign.title,
          body: campaign.body,
          destination: webDestination ?? appDestination ?? { screen: 'notifications', params: { id: notificationId.toString() } },
          ...(appDestination && { appDestination }),
          ...(platforms.length === 1 && { platforms }),
          campaign: id,
          eventKey,
        });
        try {
          await doc.save();
          created.push({ user: user._id, notificationId, pushEnabled: user.notificationSettings?.pushEnabled !== false, doc });
          add('stats.inboxCreated');
        } catch (error) {
          if (isDuplicateKey(error)) add('stats.duplicates');
          else throw error;
        }
      }),
    );
  }

  // 2. Live update of the users' open website / app sessions.
  for (const entry of created) {
    const userId = entry.user.toString();
    if (!hasOpenStreams(userId)) continue;
    publish(userId, {
      kind: 'created',
      unreadCounts: await unreadCounts(entry.user),
      notification: (platform) => toPublicNotification(entry.doc as unknown as Parameters<typeof toPublicNotification>[0], platform),
      ...(platforms.length === 1 && { platforms }),
    });
  }

  // 3. Push to the registered destinations of the selected platform(s), when push is enabled.
  const pushable = created.filter((entry) => entry.pushEnabled);
  const disabled = created.filter((entry) => !entry.pushEnabled);
  add('stats.pushDisabled', disabled.length);
  const now = new Date();
  await Promise.all(
    disabled.map((entry) =>
      NotificationModel.updateOne({ _id: entry.notificationId }, { $set: { delivery: { status: 'skipped', reason: 'preference', at: now } } }),
    ),
  );
  if (pushable.length === 0) return inc;

  const targets = (await PushSubscriptionModel.find({
    user: { $in: pushable.map((entry) => entry.user) },
    channel: { $in: channels },
    ...liveSubscription(),
  }).lean()) as unknown as PushTarget[];

  const byUser = new Map<string, PushTarget[]>();
  for (const target of targets) {
    const key = target.user!.toString();
    byUser.set(key, [...(byUser.get(key) ?? []), target]);
  }

  const webScreen = (webDestination ?? appDestination)?.screen ?? 'notifications';
  const appScreen = (appDestination ?? webDestination)?.screen ?? 'notifications';
  const items: { target: PushTarget; message: PushMessage; entry: (typeof pushable)[number] }[] = [];
  for (const entry of pushable) {
    for (const target of byUser.get(entry.user.toString()) ?? []) {
      items.push({
        target,
        entry,
        message: {
          title: campaign.title,
          body: campaign.body,
          data: { notificationId: entry.notificationId.toString(), destination: target.channel === 'web' ? webScreen : appScreen },
        },
      });
    }
  }

  const outcomes = await deliverMessages(items.map(({ target, message }) => ({ target, message })));
  const perUser = new Map<string, { web: number; expo: number; failed: number }>();
  outcomes.forEach((outcome, index) => {
    const { target, entry } = items[index]!;
    const channel = target.channel === 'web' ? 'web' : 'mobile';
    add(`stats.${channel}.${outcome}`);
    const tally = perUser.get(entry.notificationId.toString()) ?? { web: 0, expo: 0, failed: 0 };
    if (outcome === 'accepted') {
      if (target.channel === 'web') tally.web += 1;
      else tally.expo += 1;
    } else tally.failed += 1;
    perUser.set(entry.notificationId.toString(), tally);
  });

  await Promise.all(
    pushable.map((entry) => {
      const tally = perUser.get(entry.notificationId.toString());
      if (!tally) {
        add('stats.noDevices');
        return NotificationModel.updateOne(
          { _id: entry.notificationId },
          { $set: { delivery: { status: 'skipped', reason: 'no-destination', at: now } } },
        );
      }
      const status = tally.web + tally.expo > 0 ? 'sent' : 'failed';
      return NotificationModel.updateOne(
        { _id: entry.notificationId },
        { $set: { delivery: { status, web: tally.web, expo: tally.expo, failed: tally.failed, at: new Date() } } },
      );
    }),
  );
  return inc;
}
