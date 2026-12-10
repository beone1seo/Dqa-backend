import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient } from '../../middlewares/request-guard.middleware.js';
import { validateQuery } from '../../middlewares/validate.middleware.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { checkServiceSlug } from '../catalog/services.service.js';
import { slugCheckQuerySchema, type SlugCheckQuery } from '../catalog/services.validation.js';
import { checkPageSlug } from '../content/content.service.js';
import { resolveRedirect } from './redirect-resolver.js';
import { currentRedirectBlock, getRedirectSyncState, runRedirectSync } from './redirect-sync.js';
import { SlugRedirectModel } from './slug-redirect.model.js';

/**
 * Old addresses (public):
 *
 *   GET /api/redirects/resolve?path=/services/old-slug/child
 *       200 { path: "/services/new-slug/child", kind: "service" }   the address to open instead
 *       404 REDIRECT_NOT_FOUND                                         nothing lives there any more
 *
 * The website and the app call it only when an address does not match any current service or page
 * (a bookmark, a shared link, an old notification), then replace the address with the answer.
 */
export const redirectsRouter = Router();

const resolveQuerySchema = z.strictObject({
  path: z
    .string({ error: 'المسار مطلوب' })
    .max(800, 'المسار طويل جداً')
    .regex(/^\/[A-Za-z0-9/_-]*$/, 'المسار غير صالح'),
});

/**
 * @openapi
 * /api/redirects/resolve:
 *   get:
 *     tags: [Pages]
 *     summary: Current address of an old service / page address (after a slug change)
 *     security: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { in: query, name: path, required: true, schema: { type: string, example: /services/old-slug } }
 *     responses:
 *       200: { description: '{ path, kind }' }
 *       404: { description: REDIRECT_NOT_FOUND }
 */
/**
 * @openapi
 * /api/redirects/htaccess:
 *   get:
 *     tags: [Slugs]
 *     summary: Server-side 301 rules of old addresses (managed .htaccess block, text/plain)
 *     description: Read by the website build (vite.config.js) to bake the rules into dist/.htaccess. No X-DQA-Client header.
 *     responses:
 *       200:
 *         description: The block between "# BEGIN DQA-REDIRECTS" and "# END DQA-REDIRECTS".
 */
redirectsRouter.get(
  '/htaccess',
  rl.catalog.ip,
  asyncHandler(async (_req: Request, res: Response) => {
    const { block, rules, hash } = await currentRedirectBlock();
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-DQA-Redirect-Rules', String(rules));
    res.setHeader('ETag', `"${hash}"`);
    res.send(`${block}\n`);
  }),
);

redirectsRouter.get(
  '/resolve',
  requireClient,
  rl.catalog.ip,
  validateQuery(resolveQuerySchema),
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    const { path } = res.locals.query as z.infer<typeof resolveQuerySchema>;
    const resolved = await resolveRedirect(path);
    if (!resolved) throw ApiError.notFound('هذا الرابط لم يعد متاحاً', { code: 'REDIRECT_NOT_FOUND' });
    ApiResponse.success(res, resolved);
  }),
);

/**
 * Dashboard (mounted under /api/admin, admins only):
 *
 *   GET /api/admin/slugs/check?kind=service|page&slug=...&exclude=<service id | page key>
 *       { available, reason, replacesRedirect }   live validation of the slug fields
 *   GET /api/admin/redirects                      the old addresses kept for compatibility
 */
export const adminSlugsRouter = Router();

adminSlugsRouter.get(
  '/slugs/check',
  validateQuery(slugCheckQuerySchema),
  asyncHandler(async (_req: Request, res: Response) => {
    const query = res.locals.query as SlugCheckQuery;
    const result = query.kind === 'service' ? await checkServiceSlug(query.slug, query.exclude) : await checkPageSlug(query.slug, query.exclude);
    ApiResponse.success(res, result);
  }),
);

/** Server-side redirect synchronization: its real state, and "sync now". */
adminSlugsRouter.get('/redirects/sync', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  ApiResponse.success(res, getRedirectSyncState());
});
adminSlugsRouter.post(
  '/redirects/sync',
  asyncHandler(async (_req: Request, res: Response) => {
    await runRedirectSync();
    ApiResponse.success(res, getRedirectSyncState());
  }),
);

adminSlugsRouter.get(
  '/redirects',
  asyncHandler(async (_req: Request, res: Response) => {
    const entries = await SlugRedirectModel.find().sort({ updatedAt: -1 }).limit(500).lean();
    const redirects = await Promise.all(
      entries.map(async (entry) => {
        const resolved = await resolveRedirect(entry.fromPath);
        return { id: entry._id.toString(), kind: entry.kind, fromPath: entry.fromPath, toPath: resolved?.path ?? null, updatedAt: entry.updatedAt.toISOString() };
      }),
    );
    ApiResponse.success(res, { redirects });
  }),
);
