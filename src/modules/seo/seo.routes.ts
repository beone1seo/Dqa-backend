import { Router, type Request, type Response } from 'express';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient } from '../../middlewares/request-guard.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { listPublicSeoPages } from './seo.service.js';

/**
 * Public SEO settings of the website pages (managed in the Dashboard, "إدارة SEO"):
 *
 *   GET /api/seo/pages   every saved page: { pages: [{ key, path, metaTitle, ... }] }
 *
 * Read by the website to apply each page's metadata; pages without a record use the website's
 * defaults. Revalidated on every use so Dashboard changes apply on the next page load.
 */
export const seoRouter = Router();

/**
 * @openapi
 * /api/seo/pages:
 *   get:
 *     tags: [SEO]
 *     summary: SEO settings of the website pages saved in the Dashboard
 *     description: Pages without a record use the website's defaults. Open to everyone (guests included).
 *     security: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: Every saved page.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         pages:
 *                           type: array
 *                           items:
 *                             $ref: '#/components/schemas/PublicSeoPage'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
seoRouter.get(
  '/pages',
  requireClient,
  rl.catalog.ip,
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, { pages: await listPublicSeoPages() });
  }),
);
