import { Types } from 'mongoose';
import { createLogger, serializeError } from '../../utils/logger.js';
import { getAdminAccess } from '../admin-access/admin-access.js';
import { hasPermission, type AdminPage } from '../admin-access/permissions.js';
import { UserModel } from '../users/user.model.js';
import { NotificationModel, toPublicNotification, visibleOn, type InboxPlatform } from './notification.model.js';
import { publish, type UnreadCounts } from './notification.realtime.js';
import { sendPush, type PushMessage } from './notification.sender.js';
import {
  notificationContent,
  type AdminInvitationTemplateContext,
  type AccountNotificationType,
  type ContactTemplateContext,
  type DocumentTemplateContext,
  type ReviewTemplateContext,
} from './notification.templates.js';

const log = createLogger('notifications');

export interface NotificationEvent {
  userId: Types.ObjectId | string;
  type: AccountNotificationType;
  /**
   * Identifies the event, unique per user (e.g. "login:<sessionId>"). Processing the same event
   * twice (retry, replay) never creates a second notification or a second push.
   */
  eventKey: string;
  platform?: 'web' | 'mobile';
  at?: Date;
  /** Review request notifications: the request and the audience (customer or admin). */
  review?: ReviewTemplateContext;
  /** Contact form notifications: the conversation and the audience. */
  contact?: ContactTemplateContext;
  /** Document upload notifications (admins). */
  document?: DocumentTemplateContext;
  /** Dashboard administrator invitation. */
  adminInvitation?: AdminInvitationTemplateContext;
}

export type PublishResult = { status: 'created'; id: string; push: 'sent' | 'skipped' | 'failed' } | { status: 'duplicate' } | { status: 'no-recipient' };

export const isDuplicateKey = (error: unknown) => (error as { code?: number })?.code === 11000;

/** Unread notifications in one platform's inbox. */
export async function unreadCount(userId: Types.ObjectId | string, platform: InboxPlatform): Promise<number> {
  return NotificationModel.countDocuments({ user: userId, readAt: null, ...visibleOn(platform) });
}

/** Unread counts of the website and the app inbox (sent to every open stream of the user). */
export async function unreadCounts(userId: Types.ObjectId | string): Promise<UnreadCounts> {
  const [web, mobile] = await Promise.all([unreadCount(userId, 'web'), unreadCount(userId, 'mobile')]);
  return { web, mobile };
}

/** True unless the user turned push off (accounts without a stored preference count as enabled). */
async function pushAllowed(userId: Types.ObjectId): Promise<boolean> {
  const user = await UserModel.findById(userId).select('notificationSettings').lean();
  return user?.notificationSettings?.pushEnabled !== false;
}

/**
 * Stores the notification in the user's inbox (always, whatever the push permission or
 * preference), announces it to the user's open website / app sessions, then pushes it to the
 * user's registered browsers and phones when push is enabled.
 *
 * Order matters: the inbox entry is committed first, so a push failure can never lose it, and the
 * idempotency key is checked by the database (unique index) before anything is sent.
 */
export async function createAndDeliver(event: NotificationEvent): Promise<PublishResult> {
  const user = new Types.ObjectId(event.userId.toString());
  // A deleted account (e.g. an update on a request kept after its customer left) gets no inbox entry.
  if (!(await UserModel.exists({ _id: user }))) return { status: 'no-recipient' };
  const at = event.at ?? new Date();
  const content = notificationContent(event.type, {
    at,
    ...(event.platform && { platform: event.platform }),
    ...(event.review && { review: event.review }),
    ...(event.contact && { contact: event.contact }),
    ...(event.document && { document: event.document }),
    ...(event.adminInvitation && { adminInvitation: event.adminInvitation }),
  });
  const id = new Types.ObjectId();

  try {
    await NotificationModel.create({
      _id: id,
      user,
      type: event.type,
      category: content.category,
      title: content.title,
      body: content.body,
      destination: {
        screen: content.destination,
        ...(content.destination === 'notifications' ? { params: { id: id.toString() } } : content.params ? { params: content.params } : {}),
      },
      ...(content.appDestination && { appDestination: content.appDestination }),
      ...(content.link && { link: content.link }),
      ...(content.platforms && { platforms: content.platforms }),
      ...(event.platform && { context: { platform: event.platform } }),
      eventKey: event.eventKey,
    });
  } catch (error) {
    if (isDuplicateKey(error)) {
      log.info('Duplicate notification event ignored', { type: event.type });
      return { status: 'duplicate' };
    }
    throw error;
  }

  const created = await NotificationModel.findById(id).lean();
  if (created) {
    publish(user.toString(), {
      kind: 'created',
      unreadCounts: await unreadCounts(user),
      notification: (platform) => toPublicNotification(created, platform),
    });
  }

  if (!(await pushAllowed(user))) {
    await NotificationModel.updateOne({ _id: id }, { $set: { delivery: { status: 'skipped', reason: 'preference', at: new Date() } } });
    return { status: 'created', id: id.toString(), push: 'skipped' };
  }

  const message: PushMessage = {
    title: content.title,
    body: content.body,
    data: { notificationId: id.toString(), destination: content.destination },
  };
  try {
    // A notification shown only in one inbox is pushed only to that platform's devices.
    const channels = content.platforms ? { web: content.platforms.includes('web'), expo: content.platforms.includes('mobile') } : undefined;
    const { web, expo } = await sendPush({ user }, message, channels);
    const status = web + expo > 0 ? 'sent' : 'skipped';
    await NotificationModel.updateOne(
      { _id: id },
      { $set: { delivery: { status, ...(status === 'skipped' && { reason: 'no-destination' }), web, expo, at: new Date() } } },
    );
    return { status: 'created', id: id.toString(), push: status };
  } catch (error) {
    log.error('Push delivery failed', { type: event.type, error: serializeError(error).message });
    await NotificationModel.updateOne({ _id: id }, { $set: { delivery: { status: 'failed', at: new Date() } } }).catch(() => {});
    return { status: 'created', id: id.toString(), push: 'failed' };
  }
}

/**
 * Fire-and-forget entry point used by the auth flows: runs after the response path, never throws,
 * and never delays or fails the operation that produced the event (registration, login, password
 * reset / change are already committed when it is called).
 */
export function dispatchNotification(event: NotificationEvent): void {
  setImmediate(() => {
    createAndDeliver(event).catch((error: unknown) => {
      log.error('Notification could not be created', { type: event.type, error: serializeError(error).message });
    });
  });
}

/** Dashboard page an admin notification opens: only administrators allowed to view it get it. */
function adminPageOf(type: AccountNotificationType): AdminPage | null {
  if (type.startsWith('review_request_')) return 'review-requests';
  if (type.startsWith('contact_')) return 'messages';
  if (type === 'documents_uploaded') return 'documents';
  return null;
}

/**
 * The same event for every administrator who can open the Dashboard (verified account, active
 * membership: the rule of requireAdmin) and may view the page the notification opens (owners: all).
 * Fire-and-forget like dispatchNotification. `skip`: admins not to notify.
 */
export function dispatchToAdmins(event: Omit<NotificationEvent, 'userId'>, skip?: (adminId: Types.ObjectId) => Promise<boolean>): void {
  setImmediate(() => {
    (async () => {
      const admins = await UserModel.find({ role: 'admin', isEmailVerified: true }, { _id: 1 }).lean();
      const page = adminPageOf(event.type);
      for (const admin of admins) {
        const access = await getAdminAccess(admin._id);
        if (!access || (page && !hasPermission(access.permissions, page, 'view'))) continue;
        if (skip && (await skip(admin._id))) continue;
        dispatchNotification({ ...event, userId: admin._id });
      }
    })().catch((error: unknown) => log.error('Could not notify admins', { type: event.type, error: serializeError(error).message }));
  });
}
