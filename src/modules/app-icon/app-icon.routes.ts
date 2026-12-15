import { Router, type Request, type Response } from 'express';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient } from '../../middlewares/request-guard.middleware.js';
import { validateBody } from '../../middlewares/validate.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import * as appIcon from './app-icon.service.js';
import { updateAppIconSchema } from './app-icon.validation.js';

/**
 * "أيقونة التطبيق": the mobile app's launcher icon (default, Ramadan or Eid; all packaged in the app).
 *
 * Public (guests too, the icon is the same for everyone):
 *   GET /api/app-icon            { icon: 'default'|'ramadan'|'eid', updatedAt }
 * Dashboard (page "app-icon"):
 *   GET /api/admin/app-icon      { selected, active, effective, icons, updatedAt, updatedBy }
 *   PUT /api/admin/app-icon      { selected, active }
 *
 * @openapi
 * /api/app-icon:
 *   get:
 *     tags: [App]
 *     summary: The launcher icon the mobile app should show (applied by the app the next time it is not running)
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200: { description: "{ icon: 'default' | 'ramadan' | 'eid', updatedAt }" }
 */
export const appIconRouter = Router();

appIconRouter.get(
  '/',
  requireClient,
  rl.catalog.ip,
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, await appIcon.getPublicAppIcon());
  }),
);

export const adminAppIconRouter = Router();

adminAppIconRouter.get('/', asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await appIcon.getAdminAppIcon())));
adminAppIconRouter.put(
  '/',
  validateBody(updateAppIconSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await appIcon.updateAppIcon(req.body, res.locals.adminId as string), 'تم حفظ أيقونة التطبيق'),
  ),
);
