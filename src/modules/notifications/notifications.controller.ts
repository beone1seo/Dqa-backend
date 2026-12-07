import type { Request, Response } from 'express';
import { getOptionalAuth } from '../../middlewares/auth.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import * as notifications from './notifications.service.js';
import type { RegisterSubscriptionInput, RemoveSubscriptionInput } from './notifications.validation.js';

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
