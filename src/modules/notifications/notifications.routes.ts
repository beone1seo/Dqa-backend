import { Router } from 'express';
import { optionalAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody } from '../../middlewares/validate.middleware.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import * as controller from './notifications.controller.js';
import { registerSubscriptionSchema, removeSubscriptionSchema } from './notifications.validation.js';

/**
 * /api/notifications: push destinations for guests and signed-in users.
 * Registration is open to guests; a valid session attaches the destination to the user.
 */
export const notificationsRouter = Router();
notificationsRouter.use(requireClient, requireJson);

notificationsRouter.get('/web-push/public-key', rl.session.ip, controller.webPushPublicKey);
notificationsRouter.put('/subscriptions', rl.pushSubscriptions.ip, optionalAuth, validateBody(registerSubscriptionSchema), asyncHandler(controller.registerSubscription));
notificationsRouter.post('/subscriptions/remove', rl.pushSubscriptions.ip, validateBody(removeSubscriptionSchema), asyncHandler(controller.removeSubscription));
