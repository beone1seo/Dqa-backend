import { Router, type Request, type Response } from 'express';
import { getAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams } from '../../middlewares/validate.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import type { SitePageKey } from './site-pages.constants.js';
import * as sitePages from './site-pages.service.js';
import { saveSiteDraftSchema, sitePageParamsSchema, siteRevisionSchema, type SaveSiteDraftInput, type SiteRevisionInput } from './site-pages.validation.js';

const keyOf = (res: Response) => (res.locals.params as { key: SitePageKey }).key;
const byKey = validateParams(sitePageParamsSchema);

// ================================================================ public

export const sitePagesRouter = Router();

/**
 * @openapi
 * /api/site-pages/{key}:
 *   get:
 *     tags: [Pages]
 *     summary: Published header and extra sections of a fixed website page
 *     description: >
 *       Content managed in "إدارة الصفحات" for the website's fixed pages (home, services, health-check,
 *       pricing, articles, contact, calculator-tax, financial-advisor, financial-references).
 *       `hero` is null where the header is managed in another Dashboard section. SEO is not part of it.
 *     security: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { in: path, name: key, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: '{ page: { key, path, hero, sections, revision, publishedAt } }' }
 *       404: { description: SITE_PAGE_NOT_FOUND }
 */
sitePagesRouter.get(
  '/:key',
  requireClient,
  rl.catalog.ip,
  byKey,
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, { page: await sitePages.getPublishedSitePage(keyOf(res)) });
  }),
);

// ================================================================ Dashboard ("إدارة الصفحات", permission "pages")

export const adminSitePagesRouter = Router();
const adminId = (res: Response) => getAuth(res).userId;

/**
 * @openapi
 * /api/admin/site-pages:
 *   get:
 *     tags: [Admin]
 *     summary: Fixed website pages managed in "إدارة الصفحات" and the editor configuration
 *     responses:
 *       200: { description: '{ pages, config }' }
 * /api/admin/site-pages/{key}:
 *   get:
 *     tags: [Admin]
 *     summary: Draft and published content of a fixed website page
 *     responses:
 *       200: { description: '{ page, config }' }
 * /api/admin/site-pages/{key}/draft:
 *   put:
 *     tags: [Admin]
 *     summary: Save the draft of a fixed website page — body { expectedRevision, content: { hero, sections } }
 *     responses:
 *       200: { description: '{ page }' }
 *       409: { description: SITE_PAGE_CONFLICT }
 *       422: { description: Field errors keyed by path, e.g. content.hero.title }
 * /api/admin/site-pages/{key}/publish:
 *   post:
 *     tags: [Admin]
 *     summary: Publish the draft — body { expectedRevision }
 * /api/admin/site-pages/{key}/discard:
 *   post:
 *     tags: [Admin]
 *     summary: Discard unpublished changes — body { expectedRevision }
 */
adminSitePagesRouter.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await sitePages.listAdminSitePages())),
);
adminSitePagesRouter.get(
  '/:key',
  byKey,
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await sitePages.getAdminSitePage(keyOf(res)))),
);
adminSitePagesRouter.put(
  '/:key/draft',
  byKey,
  validateBody(saveSiteDraftSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await sitePages.saveSiteDraft(keyOf(res), req.body as SaveSiteDraftInput, adminId(res)), 'تم حفظ المسودة'),
  ),
);
adminSitePagesRouter.post(
  '/:key/publish',
  byKey,
  validateBody(siteRevisionSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await sitePages.publishSitePage(keyOf(res), (req.body as SiteRevisionInput).expectedRevision, adminId(res)), 'تم نشر الصفحة'),
  ),
);
adminSitePagesRouter.post(
  '/:key/discard',
  byKey,
  validateBody(siteRevisionSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(
      res,
      await sitePages.discardSiteDraft(keyOf(res), (req.body as SiteRevisionInput).expectedRevision, adminId(res)),
      'تم التراجع عن التعديلات غير المنشورة',
    ),
  ),
);
