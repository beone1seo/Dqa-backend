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

/**
 * @openapi
 * /api/notifications/web-push/public-key:
 *   get:
 *     tags: [Push subscriptions]
 *     summary: Public VAPID key browsers need to subscribe to Web Push
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: The VAPID public key.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [publicKey]
 *                       properties:
 *                         publicKey:
 *                           type: string
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       503:
 *         description: Web Push is not configured on the server (WEB_PUSH_NOT_CONFIGURED).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
notificationsRouter.get('/web-push/public-key', rl.session.ip, controller.webPushPublicKey);
/**
 * @openapi
 * /api/notifications/subscriptions:
 *   put:
 *     tags: [Push subscriptions]
 *     summary: Register or refresh a push destination (browser subscription or Expo token)
 *     description: >-
 *       Open to guests. With a valid session the destination is attached to the user (`scope: user`), otherwise it is
 *       stored as a guest destination (`scope: guest`). Older destinations of the same installation and channel are removed.
 *       An access token that is present but invalid or revoked is rejected with 401.
 *     security:
 *       - {}
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RegisterSubscriptionRequest'
 *     responses:
 *       200:
 *         description: Destination registered.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [scope]
 *                       properties:
 *                         scope:
 *                           type: string
 *                           enum: [user, guest]
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       503:
 *         description: A `web` subscription was sent but Web Push is not configured on the server (WEB_PUSH_NOT_CONFIGURED).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
notificationsRouter.put('/subscriptions', rl.pushSubscriptions.ip, optionalAuth, validateBody(registerSubscriptionSchema), asyncHandler(controller.registerSubscription));
/**
 * @openapi
 * /api/notifications/subscriptions/remove:
 *   post:
 *     tags: [Push subscriptions]
 *     summary: Remove one push destination of this installation
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RemoveSubscriptionRequest'
 *     responses:
 *       200:
 *         description: Whether a destination was removed.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [removed]
 *                       properties:
 *                         removed:
 *                           type: boolean
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.post('/subscriptions/remove', rl.pushSubscriptions.ip, validateBody(removeSubscriptionSchema), asyncHandler(controller.removeSubscription));

const inbox = [rl.inbox.ip, requireAuth] as const;
const byId = validateParams(notificationIdParamsSchema);

/**
 * @openapi
 * /api/notifications/stream:
 *   get:
 *     tags: [Notifications]
 *     summary: Real-time inbox changes (Server-Sent Events)
 *     description: >-
 *       Keeps the connection open and sends `retry: 5000`, then an `event: ready` with
 *       `{ unreadCount, pushEnabled }`, then `event: inbox` messages whose data is one of
 *       `{ kind: created, unreadCount, notification }`, `{ kind: read, unreadCount, ids }`,
 *       `{ kind: read_all, unreadCount }`, `{ kind: deleted, unreadCount, ids }`,
 *       `{ kind: deleted_all, unreadCount }` or `{ kind: preferences, pushEnabled }`.
 *       A `: ping` comment is sent periodically. The stream ends when the access token expires or the session is revoked.
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: Event stream.
 *         content:
 *           text/event-stream:
 *             schema:
 *               type: string
 *               example: "retry: 5000\n\nevent: ready\ndata: {\"unreadCount\":2,\"pushEnabled\":true}\n\n"
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.get('/stream', rl.inboxStream.ip, requireAuth, asyncHandler(controller.stream));
/**
 * @openapi
 * /api/notifications/unread-count:
 *   get:
 *     tags: [Notifications]
 *     summary: Number of unread notifications
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: Unread count.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [unreadCount]
 *                       properties:
 *                         unreadCount:
 *                           type: integer
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.get('/unread-count', ...inbox, asyncHandler(controller.unreadCount));
/**
 * @openapi
 * /api/notifications/preferences:
 *   get:
 *     tags: [Notifications]
 *     summary: Account-wide push preference
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: Current preference.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/NotificationPreferences'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.get('/preferences', ...inbox, asyncHandler(controller.getPreferences));
/**
 * @openapi
 * /api/notifications/preferences:
 *   put:
 *     tags: [Notifications]
 *     summary: Turn push notifications on or off for the account (all devices)
 *     description: The in-app inbox keeps working either way.
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             required: [pushEnabled]
 *             properties:
 *               pushEnabled:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Preference saved.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/NotificationPreferences'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.put('/preferences', ...inbox, validateBody(updatePreferencesSchema), asyncHandler(controller.updatePreferences));
/**
 * @openapi
 * /api/notifications/read-all:
 *   post:
 *     tags: [Notifications]
 *     summary: Mark every notification as read
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/EmptyObject'
 *     responses:
 *       200:
 *         description: Notifications marked as read.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [updated, unreadCount]
 *                       properties:
 *                         updated:
 *                           type: integer
 *                         unreadCount:
 *                           type: integer
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.post('/read-all', ...inbox, validateBody(emptyBodySchema), asyncHandler(controller.markAllRead));
/**
 * @openapi
 * /api/notifications:
 *   get:
 *     tags: [Notifications]
 *     summary: List the inbox, newest first (cursor pagination)
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - name: cursor
 *         in: query
 *         required: false
 *         description: The `nextCursor` of the previous page (loads older notifications).
 *         schema:
 *           type: string
 *           pattern: '^[a-fA-F0-9]{24}$'
 *       - name: limit
 *         in: query
 *         required: false
 *         description: Page size (default 20).
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *       - name: unread
 *         in: query
 *         required: false
 *         description: '`true` returns unread notifications only.'
 *         schema:
 *           type: string
 *           enum: ['true', 'false']
 *     responses:
 *       200:
 *         description: One page of notifications.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [items, nextCursor, unreadCount]
 *                       properties:
 *                         items:
 *                           type: array
 *                           items:
 *                             $ref: '#/components/schemas/PublicNotification'
 *                         nextCursor:
 *                           type: string
 *                           nullable: true
 *                           description: null on the last page.
 *                         unreadCount:
 *                           type: integer
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.get('/', ...inbox, validateQuery(listNotificationsQuerySchema), asyncHandler(controller.list));
/**
 * @openapi
 * /api/notifications:
 *   delete:
 *     tags: [Notifications]
 *     summary: Delete every notification of the account
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: Notifications deleted.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [deleted, unreadCount]
 *                       properties:
 *                         deleted:
 *                           type: integer
 *                         unreadCount:
 *                           type: integer
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.delete('/', ...inbox, asyncHandler(controller.removeAll));
/**
 * @openapi
 * /api/notifications/{id}:
 *   get:
 *     tags: [Notifications]
 *     summary: One notification
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/NotificationId'
 *     responses:
 *       200:
 *         description: The notification.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [notification]
 *                       properties:
 *                         notification:
 *                           $ref: '#/components/schemas/PublicNotification'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         description: Not found or already deleted (NOTIFICATION_NOT_FOUND).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       422:
 *         description: Malformed notification id (VALIDATION_FAILED, `errors.id`).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.get('/:id', ...inbox, byId, asyncHandler(controller.getOne));
/**
 * @openapi
 * /api/notifications/{id}/read:
 *   post:
 *     tags: [Notifications]
 *     summary: Mark one notification as read
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/NotificationId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/EmptyObject'
 *     responses:
 *       200:
 *         description: Notification marked as read.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [notification, unreadCount]
 *                       properties:
 *                         notification:
 *                           $ref: '#/components/schemas/PublicNotification'
 *                         unreadCount:
 *                           type: integer
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         description: Not found or already deleted (NOTIFICATION_NOT_FOUND).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         description: Malformed notification id (VALIDATION_FAILED, `errors.id`).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.post('/:id/read', ...inbox, byId, validateBody(emptyBodySchema), asyncHandler(controller.markRead));
/**
 * @openapi
 * /api/notifications/{id}:
 *   delete:
 *     tags: [Notifications]
 *     summary: Delete one notification
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/NotificationId'
 *     responses:
 *       200:
 *         description: Notification deleted.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [deleted, unreadCount]
 *                       properties:
 *                         deleted:
 *                           type: boolean
 *                           enum: [true]
 *                         unreadCount:
 *                           type: integer
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         description: Not found or already deleted (NOTIFICATION_NOT_FOUND).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       422:
 *         description: Malformed notification id (VALIDATION_FAILED, `errors.id`).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
notificationsRouter.delete('/:id', ...inbox, byId, asyncHandler(controller.remove));
