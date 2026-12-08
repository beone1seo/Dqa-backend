import { Router } from 'express';
import { optionalAuth, requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import * as controller from './notifications.controller.js';
import {
  emptyBodySchema,
  listNotificationsQuerySchema,
  notificationIdParamsSchema,
  registerSubscriptionSchema,
  removeSubscriptionSchema,
  updatePreferencesSchema,
} from './notifications.validation.js';

/**
 * /api/notifications
 *
 * Push destinations (open to guests; a valid session attaches the destination to the user):
 *   GET  /web-push/public-key
 *   PUT  /subscriptions            register / refresh a browser subscription or Expo token
 *   POST /subscriptions/remove     remove one destination
 *
 * Inbox and preferences (signed-in users only; every operation is scoped to the caller):
 *   GET    /                       list, newest first (?cursor=&limit=&unread=true)
 *   GET    /unread-count
 *   GET    /stream                 Server-Sent Events: real-time inbox changes
 *   GET    /preferences            { pushEnabled }
 *   PUT    /preferences            { pushEnabled: boolean }
 *   POST   /read-all               {}
 *   DELETE /                       delete all
 *   GET    /:id
 *   POST   /:id/read               {}
 *   DELETE /:id
 */
export const notificationsRouter = Router();
notificationsRouter.use(requireClient, requireJson);

notificationsRouter.get('/web-push/public-key', rl.session.ip, controller.webPushPublicKey);
notificationsRouter.put('/subscriptions', rl.pushSubscriptions.ip, optionalAuth, validateBody(registerSubscriptionSchema), asyncHandler(controller.registerSubscription));
notificationsRouter.post('/subscriptions/remove', rl.pushSubscriptions.ip, validateBody(removeSubscriptionSchema), asyncHandler(controller.removeSubscription));

const inbox = [rl.inbox.ip, requireAuth] as const;
const byId = validateParams(notificationIdParamsSchema);

notificationsRouter.get('/stream', rl.inboxStream.ip, requireAuth, asyncHandler(controller.stream));
notificationsRouter.get('/unread-count', ...inbox, asyncHandler(controller.unreadCount));
notificationsRouter.get('/preferences', ...inbox, asyncHandler(controller.getPreferences));
notificationsRouter.put('/preferences', ...inbox, validateBody(updatePreferencesSchema), asyncHandler(controller.updatePreferences));
notificationsRouter.post('/read-all', ...inbox, validateBody(emptyBodySchema), asyncHandler(controller.markAllRead));
notificationsRouter.get('/', ...inbox, validateQuery(listNotificationsQuerySchema), asyncHandler(controller.list));
notificationsRouter.delete('/', ...inbox, asyncHandler(controller.removeAll));
notificationsRouter.get('/:id', ...inbox, byId, asyncHandler(controller.getOne));
notificationsRouter.post('/:id/read', ...inbox, byId, validateBody(emptyBodySchema), asyncHandler(controller.markRead));
notificationsRouter.delete('/:id', ...inbox, byId, asyncHandler(controller.remove));
