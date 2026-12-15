import { Router, type Request, type Response } from 'express';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { getClient, requireClient } from '../../middlewares/request-guard.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { getPublicHealthCheck } from '../health-check/health-check.service.js';
import { getPublicServiceTree } from './services.service.js';

export const catalogRouter = Router();
// Per-route guards (the router is mounted at /api without a prefix, so it must not touch other paths).
const guard = [requireClient, rl.catalog.ip] as const;

const shortCache = (res: Response) => res.setHeader('Cache-Control', 'no-cache');

catalogRouter.get(
  '/services',
  ...guard,
  asyncHandler(async (_req: Request, res: Response) => {
    shortCache(res);
    // SEO metadata is for website pages only; the mobile app never receives it.
    ApiResponse.success(res, { services: await getPublicServiceTree({ includeSeo: getClient(res) === 'web' }) });
  }),
);

catalogRouter.get(
  '/health-check',
  ...guard,
  asyncHandler(async (_req: Request, res: Response) => {
    shortCache(res);
    ApiResponse.success(res, await getPublicHealthCheck());
  }),
);
