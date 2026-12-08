import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { UserModel } from '../users/user.model.js';
import { NotificationModel, toPublicNotification, type PublicNotification } from './notification.model.js';
import { unreadCount } from './notification.publisher.js';
import { publish } from './notification.realtime.js';

/**
 * The signed-in user's notification inbox. Every query is scoped by the authenticated user id, so
 * a user can never read, mark or delete another user's notifications (an id that belongs to
 * someone else behaves exactly like an id that does not exist: 404).
 * Inbox operations never touch push subscriptions.
 */
export const INBOX_PAGE_SIZE = 20;
export const INBOX_MAX_PAGE_SIZE = 50;

const notFound = () => ApiError.notFound('الإشعار غير موجود أو تم حذفه', { code: 'NOTIFICATION_NOT_FOUND' });
const oid = (value: string) => new Types.ObjectId(value);

export interface InboxPage {
  items: PublicNotification[];
  /** Pass as `cursor` to load the next (older) page; null on the last page. */
  nextCursor: string | null;
  unreadCount: number;
}

export async function listNotifications(userId: string, options: { cursor?: string; limit?: number; unreadOnly?: boolean }): Promise<InboxPage> {
  const limit = Math.min(options.limit ?? INBOX_PAGE_SIZE, INBOX_MAX_PAGE_SIZE);
  const filter: Record<string, unknown> = { user: oid(userId) };
  if (options.cursor) filter._id = { $lt: oid(options.cursor) };
  if (options.unreadOnly) filter.readAt = null;

  const [docs, unread] = await Promise.all([
    NotificationModel.find(filter).sort({ _id: -1 }).limit(limit + 1).lean(),
    unreadCount(userId),
  ]);
  const page = docs.slice(0, limit);
  return {
    items: page.map(toPublicNotification),
    nextCursor: docs.length > limit ? page[page.length - 1]!._id.toString() : null,
    unreadCount: unread,
  };
}

export async function getNotification(userId: string, id: string): Promise<PublicNotification> {
  const doc = await NotificationModel.findOne({ _id: oid(id), user: oid(userId) }).lean();
  if (!doc) throw notFound();
  return toPublicNotification(doc);
}

export const getUnreadCount = (userId: string) => unreadCount(userId).then((count) => ({ unreadCount: count }));

export async function markRead(userId: string, id: string): Promise<{ notification: PublicNotification; unreadCount: number }> {
  const doc = await NotificationModel.findOne({ _id: oid(id), user: oid(userId) });
  if (!doc) throw notFound();
  if (!doc.readAt) {
    // Conditional update: concurrent marks from two devices count once.
    await NotificationModel.updateOne({ _id: doc._id, readAt: null }, { $set: { readAt: new Date() } });
  }
  const updated = await NotificationModel.findById(doc._id).lean();
  const count = await unreadCount(userId);
  publish(userId, { kind: 'read', unreadCount: count, ids: [id] });
  return { notification: toPublicNotification(updated!), unreadCount: count };
}

export async function markAllRead(userId: string): Promise<{ updated: number; unreadCount: number }> {
  const result = await NotificationModel.updateMany({ user: oid(userId), readAt: null }, { $set: { readAt: new Date() } });
  publish(userId, { kind: 'read_all', unreadCount: 0 });
  return { updated: result.modifiedCount, unreadCount: 0 };
}

export async function deleteNotification(userId: string, id: string): Promise<{ deleted: true; unreadCount: number }> {
  const result = await NotificationModel.deleteOne({ _id: oid(id), user: oid(userId) });
  if (result.deletedCount !== 1) throw notFound();
  const count = await unreadCount(userId);
  publish(userId, { kind: 'deleted', unreadCount: count, ids: [id] });
  return { deleted: true, unreadCount: count };
}

export async function deleteAllNotifications(userId: string): Promise<{ deleted: number; unreadCount: number }> {
  const result = await NotificationModel.deleteMany({ user: oid(userId) });
  publish(userId, { kind: 'deleted_all', unreadCount: 0 });
  return { deleted: result.deletedCount, unreadCount: 0 };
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
