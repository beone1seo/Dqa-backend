import type { Request, Response } from 'express';
import { getAuth, getOptionalAuth } from '../../middlewares/auth.middleware.js';
import { getClient } from '../../middlewares/request-guard.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import * as inbox from './inbox.service.js';
import { openStream } from './notification.realtime.js';
import * as notifications from './notifications.service.js';
import type { ListNotificationsQuery, RegisterSubscriptionInput, RemoveSubscriptionInput } from './notifications.validation.js';

// ---------------------------------------------------------------- push destinations
export function webPushPublicKey(_req: Request, res: Response) {
  ApiResponse.success(res, { publicKey: notifications.getWebPushPublicKey() });
}

export async function registerSubscription(req: Request, res: Response) {
  const result = await notifications.registerSubscription(req.body as RegisterSubscriptionInput, getOptionalAuth(res)?.userId ?? null);
  ApiResponse.success(res, result, 'تم تفعيل الإشعارات');
}

export async function removeSubscription(req: Request, res: Response) {
  const result = await notifications.removeSubscription(req.body as RemoveSubscriptionInput);
  ApiResponse.success(res, result, 'تم إيقاف الإشعارات');
}

// ---------------------------------------------------------------- inbox (signed in)
const userIdOf = (res: Response) => getAuth(res).userId;
/** The inbox of the platform the request comes from (website or app). */
const platformOf = (res: Response) => getClient(res);
const idParam = (res: Response) => (res.locals.params as { id: string }).id;

export async function list(_req: Request, res: Response) {
  const query = res.locals.query as ListNotificationsQuery;
  const page = await inbox.listNotifications(userIdOf(res), platformOf(res), {
    ...(query.cursor && { cursor: query.cursor }),
    ...(query.limit && { limit: query.limit }),
    unreadOnly: query.unread === 'true',
  });
  ApiResponse.success(res, page);
}

export async function unreadCount(_req: Request, res: Response) {
  ApiResponse.success(res, await inbox.getUnreadCount(userIdOf(res), platformOf(res)));
}

export async function getOne(_req: Request, res: Response) {
  ApiResponse.success(res, { notification: await inbox.getNotification(userIdOf(res), platformOf(res), idParam(res)) });
}

export async function markRead(_req: Request, res: Response) {
  ApiResponse.success(res, await inbox.markRead(userIdOf(res), platformOf(res), idParam(res)), 'تم تحديد الإشعار كمقروء');
}

export async function markAllRead(_req: Request, res: Response) {
  ApiResponse.success(res, await inbox.markAllRead(userIdOf(res), platformOf(res)), 'تم تحديد كل الإشعارات كمقروءة');
}

export async function remove(_req: Request, res: Response) {
  ApiResponse.success(res, await inbox.deleteNotification(userIdOf(res), platformOf(res), idParam(res)), 'تم حذف الإشعار');
}

export async function removeAll(_req: Request, res: Response) {
  ApiResponse.success(res, await inbox.deleteAllNotifications(userIdOf(res), platformOf(res)), 'تم حذف كل الإشعارات');
}

export async function getPreferences(_req: Request, res: Response) {
  ApiResponse.success(res, await inbox.getPreferences(userIdOf(res)));
}

export async function updatePreferences(req: Request, res: Response) {
  const preferences = await inbox.updatePreferences(userIdOf(res), req.body as { pushEnabled: boolean });
  ApiResponse.success(res, preferences, preferences.pushEnabled ? 'تم تفعيل الإشعارات' : 'تم إيقاف الإشعارات');
}

export async function stream(req: Request, res: Response) {
  const userId = userIdOf(res);
  const [{ unreadCount: count }, preferences] = await Promise.all([inbox.getUnreadCount(userId, platformOf(res)), inbox.getPreferences(userId)]);
  await openStream(req, res, { unreadCount: count, pushEnabled: preferences.pushEnabled });
}
