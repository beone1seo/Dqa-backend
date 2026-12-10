import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams } from '../../middlewares/validate.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import type { ContentPageKey } from './content.constants.js';
import * as content from './content.service.js';
import {
  contentPageParamsSchema,
  contentPageSlugParamsSchema,
  createPageSchema,
  pageSettingsSchema,
  publishSchema,
  reorderPagesSchema,
  saveDraftSchema,
  type CreatePageInput,
  type PageSettingsInput,
  type PublishInput,
  type ReorderPagesInput,
  type SaveDraftInput,
} from './content.validation.js';

const keyOf = (res: Response) => (res.locals.params as { key: ContentPageKey }).key;

// ================================================================ public

/**
 * Published content pages, the single source of the website and the mobile app:
 *
 *   GET /api/pages                  every published page (key, slug, path, title, layout, menu flag)
 *   GET /api/pages/legal/versions   versions of the legal documents in force (registration), and
 *                                   each document's title and address (consent links)
 *   GET /api/pages/by-slug/:slug    the published page at an address (website routes)
 *   GET /api/pages/:key             the published page by its stable key (about, privacy, terms, page-...)
 *
 * Open to everyone (guests included). Revalidated on every use (no-cache + ETag), so what the
 * Dashboard publishes appears on the next load of the page / screen.
 */
export const pagesRouter = Router();

/**
 * @openapi
 * /api/pages/legal/versions:
 *   get:
 *     tags: [Pages]
 *     summary: Versions of the Terms and Privacy Policy in force
 *     description: A registration must accept exactly these versions (legalConsent.termsVersion / privacyVersion).
 *     security: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: '{ terms: "1.0", privacy: "1.0" }'
 * /api/pages/{key}:
 *   get:
 *     tags: [Pages]
 *     summary: Published content of من نحن / سياسة الخصوصية / الشروط والأحكام
 *     description: >
 *       Typed sections (hero, content, features, spotlight) whose content blocks are paragraph,
 *       heading, list, image or note. All texts are plain text. `version` is set on the legal pages.
 *     security: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - in: path
 *         name: key
 *         required: true
 *         schema: { type: string, enum: [about, privacy, terms] }
 *     responses:
 *       200:
 *         description: '{ page: { key, path, title, heading, intro, summary, statusNote, tocHeading, sections, revision, publishedAt, version } }'
 *       404:
 *         description: CONTENT_PAGE_NOT_FOUND (unknown or never published)
 */
pagesRouter.get(
  '/',
  requireClient,
  rl.catalog.ip,
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, { pages: await content.listPublicPages() });
  }),
);

pagesRouter.get(
  '/legal/versions',
  requireClient,
  rl.catalog.ip,
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    const [versions, documents] = await Promise.all([content.getLegalVersions(), content.getLegalDocuments()]);
    ApiResponse.success(res, { versions, documents });
  }),
);

pagesRouter.get(
  '/by-slug/:slug',
  requireClient,
  rl.catalog.ip,
  validateParams(contentPageSlugParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, { page: await content.getPublishedPageBySlug((res.locals.params as { slug: string }).slug) });
  }),
);

pagesRouter.get(
  '/:key',
  requireClient,
  rl.catalog.ip,
  validateParams(contentPageParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, { page: await content.getPublishedPage(keyOf(res)) });
  }),
);

// ================================================================ Dashboard

/**
 * Dashboard "إدارة الصفحات" (mounted under /api/admin, behind requireAuth + requireAdmin):
 *
 *   GET  /api/admin/pages                 the pages, their publication state and the editor config
 *   GET  /api/admin/pages/:key            draft + published content
 *   PUT  /api/admin/pages/:key/draft      save the draft: add / edit / delete / reorder sections and blocks
 *   POST /api/admin/pages/:key/publish    publish the draft (legal pages: optionally as a new version)
 *   POST /api/admin/pages/:key/discard    drop unpublished changes
 *
 * Images use the Dashboard upload (POST /api/admin/uploads/image). SEO of each page uses the SEO
 * settings (PUT /api/admin/seo/pages/:key with the same key).
 */
export const adminPagesRouter = Router();
const byKey = validateParams(contentPageParamsSchema);
const adminId = (res: Response) => getAuth(res).userId;

/**
 * @openapi
 * /api/admin/pages:
 *   get:
 *     tags: [Admin]
 *     summary: Managed content pages and the editor configuration
 *     responses:
 *       200: { description: '{ pages, config }' }
 * /api/admin/pages/{key}:
 *   get:
 *     tags: [Admin]
 *     summary: Draft and published content of a page
 *     parameters:
 *       - { in: path, name: key, required: true, schema: { type: string, enum: [about, privacy, terms] } }
 *     responses:
 *       200: { description: '{ page, config }' }
 * /api/admin/pages/{key}/draft:
 *   put:
 *     tags: [Admin]
 *     summary: Save the draft of a page (not visible until published)
 *     parameters:
 *       - { in: path, name: key, required: true, schema: { type: string, enum: [about, privacy, terms] } }
 *     responses:
 *       200: { description: '{ page }' }
 *       409: { description: CONTENT_PAGE_CONFLICT (changed from another session) }
 *       422: { description: Field errors keyed by path, e.g. content.sections.2.blocks.0.text }
 * /api/admin/pages/{key}/publish:
 *   post:
 *     tags: [Admin]
 *     summary: Publish the draft (legal pages can issue a new version)
 *     parameters:
 *       - { in: path, name: key, required: true, schema: { type: string, enum: [about, privacy, terms] } }
 *     responses:
 *       200: { description: '{ page }' }
 *       409: { description: CONTENT_PAGE_CONFLICT }
 * /api/admin/pages/{key}/discard:
 *   post:
 *     tags: [Admin]
 *     summary: Discard unpublished changes
 *     parameters:
 *       - { in: path, name: key, required: true, schema: { type: string, enum: [about, privacy, terms] } }
 *     responses:
 *       200: { description: '{ page }' }
 */
adminPagesRouter.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await content.listAdminPages())),
);
/**
 * @openapi
 * /api/admin/pages:
 *   post:
 *     tags: [Admin]
 *     summary: Create a custom page (unpublished draft) — body { title, slug?, layout, showInMenu? }
 *     responses:
 *       201: { description: '{ page }' }
 *       409: { description: SLUG_TAKEN / CONTENT_PAGE_LIMIT }
 * /api/admin/pages/reorder:
 *   put:
 *     tags: [Admin]
 *     summary: Order of every page (menus) — body { orderedKeys }
 * /api/admin/pages/{key}/settings:
 *   patch:
 *     tags: [Admin]
 *     summary: Address (slug) and menu flag of a page — body { slug?, showInMenu?, confirmSlugChange? }
 *     description: A slug change without confirmSlugChange=true answers 409 SLUG_CHANGE_CONFIRMATION_REQUIRED; once changed, the old address redirects to the page.
 * /api/admin/pages/{key}:
 *   delete:
 *     tags: [Admin]
 *     summary: Delete a custom page (409 CONTENT_PAGE_SYSTEM for من نحن / الخصوصية / الشروط)
 */
adminPagesRouter.post(
  '/',
  validateBody(createPageSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.created(res, await content.createPage(req.body as CreatePageInput, adminId(res)), 'تمت إضافة الصفحة كمسودة'),
  ),
);
adminPagesRouter.put(
  '/reorder',
  validateBody(reorderPagesSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await content.reorderPages(req.body as ReorderPagesInput), 'تم حفظ ترتيب الصفحات'),
  ),
);
adminPagesRouter.patch(
  '/:key/settings',
  validateParams(contentPageParamsSchema),
  validateBody(pageSettingsSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await content.updatePageSettings(keyOf(res), req.body as PageSettingsInput), 'تم حفظ إعدادات الصفحة'),
  ),
);
adminPagesRouter.delete(
  '/:key',
  validateParams(contentPageParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await content.deletePage(keyOf(res)), 'تم حذف الصفحة')),
);
adminPagesRouter.get(
  '/:key',
  byKey,
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await content.getAdminPage(keyOf(res)))),
);
adminPagesRouter.put(
  '/:key/draft',
  byKey,
  validateBody(saveDraftSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await content.saveDraft(keyOf(res), req.body as SaveDraftInput, adminId(res)), 'تم حفظ المسودة'),
  ),
);
adminPagesRouter.post(
  '/:key/publish',
  byKey,
  validateBody(publishSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await content.publishPage(keyOf(res), req.body as PublishInput, adminId(res)), 'تم نشر الصفحة'),
  ),
);
adminPagesRouter.post(
  '/:key/discard',
  byKey,
  validateBody(z.strictObject({ expectedRevision: z.number().int().min(1) })),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(
      res,
      await content.discardDraft(keyOf(res), (req.body as { expectedRevision: number }).expectedRevision, adminId(res)),
      'تم التراجع عن التعديلات غير المنشورة',
    ),
  ),
);
