import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { UserModel } from '../users/user.model.js';
import { NotificationModel, toPublicNotification, visibleOn, type InboxPlatform, type PublicNotification } from './notification.model.js';
import { unreadCount, unreadCounts } from './notification.publisher.js';
import { publish } from './notification.realtime.js';

/**
 * The signed-in user's notification inbox on one platform (website or app). Every query is
 * scoped by the authenticated user id, so a user can never read, mark or delete another user's
 * notifications (an id that belongs to someone else behaves exactly like an id that does not
 * exist: 404). A notification meant for the other platform only (admin campaigns) is invisible
 * here in the same way. Inbox operations never touch push subscriptions.
 */
export const INBOX_PAGE_SIZE = 20;
export const INBOX_MAX_PAGE_SIZE = 50;

const notFound = () => ApiError.notFound('الإشعار غير موجود أو تم حذفه', { code: 'NOTIFICATION_NOT_FOUND' });
const oid = (value: string) => new Types.ObjectId(value);

/** The user's notifications shown on this platform. */
const scope = (userId: string, platform: InboxPlatform) => ({ user: oid(userId), ...visibleOn(platform) });

export interface InboxPage {
  items: PublicNotification[];
  /** Pass as `cursor` to load the next (older) page; null on the last page. */
  nextCursor: string | null;
  unreadCount: number;
}

export async function listNotifications(
  userId: string,
  platform: InboxPlatform,
  options: { cursor?: string; limit?: number; unreadOnly?: boolean },
): Promise<InboxPage> {
  const limit = Math.min(options.limit ?? INBOX_PAGE_SIZE, INBOX_MAX_PAGE_SIZE);
  const filter: Record<string, unknown> = scope(userId, platform);
  if (options.cursor) filter._id = { $lt: oid(options.cursor) };
  if (options.unreadOnly) filter.readAt = null;

  const [docs, unread] = await Promise.all([
    NotificationModel.find(filter).sort({ _id: -1 }).limit(limit + 1).lean(),
    unreadCount(userId, platform),
  ]);
  const page = docs.slice(0, limit);
  return {
    items: page.map((doc) => toPublicNotification(doc, platform)),
    nextCursor: docs.length > limit ? page[page.length - 1]!._id.toString() : null,
    unreadCount: unread,
  };
}

export async function getNotification(userId: string, platform: InboxPlatform, id: string): Promise<PublicNotification> {
  const doc = await NotificationModel.findOne({ _id: oid(id), ...scope(userId, platform) }).lean();
  if (!doc) throw notFound();
  return toPublicNotification(doc, platform);
}

export const getUnreadCount = (userId: string, platform: InboxPlatform) => unreadCount(userId, platform).then((count) => ({ unreadCount: count }));

export async function markRead(userId: string, platform: InboxPlatform, id: string): Promise<{ notification: PublicNotification; unreadCount: number }> {
  const doc = await NotificationModel.findOne({ _id: oid(id), ...scope(userId, platform) });
  if (!doc) throw notFound();
  if (!doc.readAt) {
    // Conditional update: concurrent marks from two devices count once.
    await NotificationModel.updateOne({ _id: doc._id, readAt: null }, { $set: { readAt: new Date() } });
  }
  const updated = await NotificationModel.findById(doc._id).lean();
  const counts = await unreadCounts(userId);
  publish(userId, { kind: 'read', unreadCounts: counts, ids: [id] });
  return { notification: toPublicNotification(updated!, platform), unreadCount: counts[platform] };
}

export async function markAllRead(userId: string, platform: InboxPlatform): Promise<{ updated: number; unreadCount: number }> {
  const result = await NotificationModel.updateMany({ ...scope(userId, platform), readAt: null }, { $set: { readAt: new Date() } });
  const counts = await unreadCounts(userId);
  publish(userId, { kind: 'read_all', unreadCounts: counts });
  return { updated: result.modifiedCount, unreadCount: counts[platform] };
}

export async function deleteNotification(userId: string, platform: InboxPlatform, id: string): Promise<{ deleted: true; unreadCount: number }> {
  const result = await NotificationModel.deleteOne({ _id: oid(id), ...scope(userId, platform) });
  if (result.deletedCount !== 1) throw notFound();
  const counts = await unreadCounts(userId);
  publish(userId, { kind: 'deleted', unreadCounts: counts, ids: [id] });
  return { deleted: true, unreadCount: counts[platform] };
}

export async function deleteAllNotifications(userId: string, platform: InboxPlatform): Promise<{ deleted: number; unreadCount: number }> {
  const result = await NotificationModel.deleteMany(scope(userId, platform));
  const counts = await unreadCounts(userId);
  publish(userId, { kind: 'deleted_all', unreadCounts: counts });
  return { deleted: result.deletedCount, unreadCount: counts[platform] };
}

// ---------------------------------------------------------------------------
// Preference (account-wide; synchronized between the website and the app)
// ---------------------------------------------------------------------------
export interface NotificationPreferences {
  pushEnabled: boolean;
  updatedAt: string | null;
}

export async function getPreferences(userId: string): Promise<NotificationPreferences> {
  const user = await UserModel.findById(userId).select('notificationSettings').lean();
  if (!user) throw ApiError.unauthorized('الحساب غير موجود، يرجى تسجيل الدخول مرة أخرى', { code: 'ACCOUNT_NOT_FOUND' });
  return {
    pushEnabled: user.notificationSettings?.pushEnabled !== false,
    updatedAt: user.notificationSettings?.updatedAt?.toISOString() ?? null,
  };
}

export async function updatePreferences(userId: string, input: { pushEnabled: boolean }): Promise<NotificationPreferences> {
  const updatedAt = new Date();
  const result = await UserModel.updateOne({ _id: oid(userId) }, { $set: { notificationSettings: { pushEnabled: input.pushEnabled, updatedAt } } });
  if (result.matchedCount !== 1) throw ApiError.unauthorized('الحساب غير موجود، يرجى تسجيل الدخول مرة أخرى', { code: 'ACCOUNT_NOT_FOUND' });
  publish(userId, { kind: 'preferences', pushEnabled: input.pushEnabled });
  return { pushEnabled: input.pushEnabled, updatedAt: updatedAt.toISOString() };
}
