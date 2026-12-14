import { Router, type Request, type Response } from 'express';
import { env } from '../../config/env.js';
import { getAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import type { ArticleStatus } from './article.constants.js';
import { buildPrerenderFiles, getPrerenderState, prerenderAfterArticleWrites } from './article-prerender.js';
import * as articles from './article.service.js';
import {
  adminListQuerySchema,
  articleIdParamsSchema,
  articleInputSchema,
  articleSlugParamsSchema,
  publicListQuerySchema,
  type ArticleInput,
} from './article.validation.js';

// ================================================================ public

/**
 * Published articles of the website ("المقالات"):
 *
 *   GET /api/articles?page=          published articles, newest first (12 per page)
 *   GET /api/articles/:slug          one published article (404 for drafts and unknown addresses)
 *   GET /api/articles/prerender      prerendered pages for the website build (no X-DQA-Client header)
 *
 * Open to everyone; revalidated on every use (no-cache), so publishing appears on the next load.
 */
export const articlesRouter = Router();

/**
 * @openapi
 * /api/articles/prerender:
 *   get:
 *     tags: [Articles]
 *     summary: Prerendered article pages (head metadata + content) for the website build
 *     description: Read by the website build (vite.config.js), which writes dist/prerender/... No X-DQA-Client header.
 *     security: []
 *     responses:
 *       200:
 *         description: '{ files: [{ path, head, body }] }'
 */
articlesRouter.get(
  '/prerender',
  rl.catalog.ip,
  asyncHandler(async (req: Request, res: Response) => {
    if (!env.siteUrl) throw ApiError.serviceUnavailable('Website origin is not configured (SITE_URL / WEB_URL)', 'PRERENDER_UNAVAILABLE');
    const api = env.apiPublicUrl ?? `${req.protocol}://${req.get('host') ?? ''}`;
    const files = await buildPrerenderFiles(env.siteUrl, api);
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, { files });
  }),
);

/**
 * @openapi
 * /api/articles:
 *   get:
 *     tags: [Articles]
 *     summary: Published articles (newest first, paginated)
 *     security: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { in: query, name: page, schema: { type: integer, minimum: 1 } }
 *     responses:
 *       200:
 *         description: '{ articles: [{ slug, path, title, excerpt, cover, publishedAt }], pagination }'
 * /api/articles/{slug}:
 *   get:
 *     tags: [Articles]
 *     summary: One published article
 *     security: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { in: path, name: slug, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: '{ article: { slug, path, title, h1, excerpt, cover, content, publishedAt, updatedAt, seo } }'
 *       404:
 *         description: ARTICLE_NOT_FOUND
 */
articlesRouter.get(
  '/',
  requireClient,
  rl.catalog.ip,
  validateQuery(publicListQuerySchema),
  asyncHandler(async (_req: Request, res: Response) => {
    const { page } = res.locals.query as { page: number };
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, await articles.listPublishedArticles(page));
  }),
);

articlesRouter.get(
  '/:slug',
  requireClient,
  rl.catalog.ip,
  validateParams(articleSlugParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    const { slug } = res.locals.params as { slug: string };
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, { article: await articles.getPublishedArticle(slug) });
  }),
);

// ================================================================ Dashboard

/**
 * "المقالات" in the Dashboard (mounted inside the admin router: admin authentication and the
 * central permission policy apply; image uploads are registered there, before the JSON guard):
 *
 *   GET    /articles                 ?page=&status=&q=   list + counts + prerender status
 *   POST   /articles                 create (always a draft)
 *   GET    /articles/link-targets    website pages an article may link to
 *   GET    /articles/:id             one article (Dashboard form + preview)
 *   PUT    /articles/:id             save the whole article
 *   POST   /articles/:id/publish     publish (complete articles only)
 *   POST   /articles/:id/unpublish   back to draft
 *   DELETE /articles/:id             delete (unused images are removed)
 *   POST   /articles/images          optimized image upload (multipart, field "image")
 */
export const adminArticlesRouter = Router();

const adminId = (res: Response) => getAuth(res).userId;
const idOf = (res: Response) => (res.locals.params as { id: string }).id;
const byId = validateParams(articleIdParamsSchema);

adminArticlesRouter.use(prerenderAfterArticleWrites);

adminArticlesRouter.get(
  '/articles',
  validateQuery(adminListQuerySchema),
  asyncHandler(async (_req: Request, res: Response) => {
    const query = res.locals.query as { page: number; status?: ArticleStatus; q?: string };
    ApiResponse.success(res, { ...(await articles.adminListArticles(query)), prerender: getPrerenderState() });
  }),
);

adminArticlesRouter.post(
  '/articles',
  validateBody(articleInputSchema),
  asyncHandler(async (req: Request, res: Response) => {
    ApiResponse.created(res, { article: await articles.createArticle(req.body as ArticleInput, adminId(res)) }, 'تم حفظ المقال كمسودة');
  }),
);

adminArticlesRouter.get(
  '/articles/link-targets',
  asyncHandler(async (_req: Request, res: Response) => {
    ApiResponse.success(res, { targets: await articles.linkTargets() });
  }),
);

adminArticlesRouter.get(
  '/articles/:id',
  byId,
  asyncHandler(async (_req: Request, res: Response) => {
    ApiResponse.success(res, { article: await articles.adminGetArticle(idOf(res)) });
  }),
);

adminArticlesRouter.put(
  '/articles/:id',
  byId,
  validateBody(articleInputSchema),
  asyncHandler(async (req: Request, res: Response) => {
    ApiResponse.success(res, { article: await articles.updateArticle(idOf(res), req.body as ArticleInput, adminId(res)) }, 'تم حفظ المقال');
  }),
);

adminArticlesRouter.post(
  '/articles/:id/publish',
  byId,
  asyncHandler(async (_req: Request, res: Response) => {
    ApiResponse.success(res, { article: await articles.publishArticle(idOf(res), adminId(res)) }, 'تم نشر المقال');
  }),
);

adminArticlesRouter.post(
  '/articles/:id/unpublish',
  byId,
  asyncHandler(async (_req: Request, res: Response) => {
    ApiResponse.success(res, { article: await articles.unpublishArticle(idOf(res), adminId(res)) }, 'تم إلغاء نشر المقال');
  }),
);

adminArticlesRouter.delete(
  '/articles/:id',
  byId,
  asyncHandler(async (_req: Request, res: Response) => {
    ApiResponse.success(res, await articles.deleteArticle(idOf(res)), 'تم حذف المقال');
  }),
);
