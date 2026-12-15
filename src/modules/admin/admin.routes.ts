import { Router } from 'express';
import { requireAdmin } from '../../middlewares/admin.middleware.js';
import { adminAccessRouter } from '../admin-access/admin-access.routes.js';
import { adminReviewsRouter } from '../reviews/reviews.routes.js';
import { adminPagesRouter } from '../content/content.routes.js';
import { adminSlugsRouter } from '../slugs/slugs.routes.js';
import { syncRedirectsAfterAdminWrites } from '../slugs/redirect-sync.js';
import { adminAppIconRouter } from '../app-icon/app-icon.routes.js';
import { adminContactRouter } from '../contact/contact.routes.js';
import { adminQuestionnairesRouter } from '../questionnaires/questionnaire.routes.js';
import { adminPricingRouter } from '../pricing/pricing.routes.js';
import { adminCalculatorsRouter } from '../calculators/calculator.routes.js';
import { adminArticlesRouter } from '../articles/article.routes.js';
import { parseArticleImageUpload, uploadArticleImage } from '../articles/article-images.js';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import {
  createServiceSchema,
  deleteServiceQuerySchema,
  idParamsSchema,
  reorderServicesSchema,
  updateServiceSchema,
} from '../catalog/services.validation.js';
import {
  createQuestionSchema,
  deleteQuestionQuerySchema,
  reorderQuestionsSchema,
  updateQuestionSchema,
  updateSettingsSchema,
} from '../health-check/health-check.validation.js';
import {
  createCampaignSchema,
  listCampaignsQuerySchema,
  sendCampaignSchema,
  updateCampaignSchema,
} from '../notifications/campaign.validation.js';
import {
  adminCustomerDocumentsQuerySchema,
  adminCustomersQuerySchema,
  documentFileQuerySchema,
  documentIdParamsSchema,
} from '../documents/documents.validation.js';
import { saveSeoPageSchema, seoKeyParamsSchema } from '../seo/seo.validation.js';
import { parseImageUpload, uploadServiceImage } from './admin-uploads.js';
import * as controller from './admin.controller.js';
import { listUsersQuerySchema, userDetailsQuerySchema } from './admin.validation.js';

/**
 * /api/admin: Admin Dashboard API. Every route requires a signed-in account whose role is
 * `admin` (checked against the database on each request); normal users get 403 ADMIN_REQUIRED,
 * guests 401.
 *
 *   GET    /overview
 *   GET    /icons
 *   POST   /uploads/image                 multipart "image" (PNG / JPG / WebP, max 2 MB)
 *
 *   GET    /services                      flat list, parents before children
 *   POST   /services
 *   PUT    /services/reorder              { parentId, orderedIds }
 *   GET    /services/:id
 *   PATCH  /services/:id                  any field, parentId moves the node (with its subtree)
 *   GET    /services/:id/impact           what deleting would remove / detach
 *   POST   /services/:id/seo/restore-defaults   clear the custom SEO values (generated defaults apply)
 *   DELETE /services/:id?force=true       409 SERVICE_IN_USE without force when it has children or references
 *
 *   GET    /health-check                  settings + all questions + configuration warnings
 *   PUT    /health-check/settings
 *   POST   /health-check/questions
 *   PUT    /health-check/questions/reorder
 *   PATCH  /health-check/questions/:id
 *   GET    /health-check/questions/:id/impact
 *   DELETE /health-check/questions/:id?force=true
 *
 *   GET    /users                         ?search=&status=&role=&volume=&push=&from=&to=&sort=&page=&limit=
 *   GET    /users/details?email=
 *
 *   GET    /documents/summary               customers and documents totals
 *   GET    /documents/customers             ?search=&sort=newest|name|documents|lastUpload&page=&limit=
 *   GET    /documents/customers/documents   ?email=&category=&page=&limit=
 *   GET    /documents/:id/customer          whose document this is (notification links)
 *   GET    /documents/:id/file              ?disposition=inline|attachment  (read-only: no admin edit / delete)
 *
 *   GET    /notifications/config            text limits, push channels configured
 *   GET    /notifications/campaigns         ?search=&status=&page=&limit=
 *   POST   /notifications/campaigns         save a draft (never sends); requestKey makes retries safe
 *   GET    /notifications/campaigns/:id
 *   PATCH  /notifications/campaigns/:id     drafts only
 *   DELETE /notifications/campaigns/:id     drafts only (sent campaigns stay in the history)
 *   POST   /notifications/campaigns/:id/send  { confirm: true, platform, audience } -> queued
 *
 *   GET    /seo/pages                       saved SEO settings of the website pages
 *   PUT    /seo/pages/:key                  save one page
 *   POST   /seo/pages/:key/restore-defaults back to the page's original default metadata
 *   DELETE /seo/pages/:key                  same, and removes a custom (SEO-only) page
 *
 *   GET|PUT /contact/settings               contact details and social links
 *   GET    /contact/messages, /contact/messages/:id, PATCH …/status, POST …/replies, DELETE
 *
 *   /calculators/...                     "إدارة الآلة الحاسبة" (modules/calculators/calculator.routes.ts)
 *
 *   GET    /slugs/check                     ?kind=service|page&slug=&exclude=  slug availability
 *   GET    /redirects                       old addresses kept for compatibility
 */
export const adminRouter = Router();
adminRouter.use(requireClient, rl.admin.ip, requireAuth, requireAdmin);

const byId = validateParams(idParamsSchema);

// Multipart upload: registered before the JSON-only guard.
adminRouter.post('/uploads/image', rl.adminUploads.ip, parseImageUpload, asyncHandler(uploadServiceImage));
// Article images: optimized (resized, WebP) and de-duplicated before they are stored.
adminRouter.post('/articles/images', rl.adminUploads.ip, parseArticleImageUpload, asyncHandler(uploadArticleImage));

// Review requests (multipart file uploads inside; the sub-router applies its own JSON guard).
adminRouter.use('/review-requests', adminReviewsRouter);

adminRouter.use(requireJson);

// Slug availability (live validation in the Dashboard forms) and the old-address table.
adminRouter.use(adminSlugsRouter);
// Administrators, roles, invitations and the Logs (إدارة المسؤولين والصلاحيات).
adminRouter.use(adminAccessRouter);
// "المقالات": articles, their SEO and their prerendered pages (also refreshes them after SEO changes of the list page).
adminRouter.use(adminArticlesRouter);
// Any successful change of services or pages refreshes the website's server-side 301 rules.
adminRouter.use(syncRedirectsAfterAdminWrites);
adminRouter.get('/overview', asyncHandler(controller.overview));
adminRouter.get('/icons', controller.icons);

adminRouter.get('/services', asyncHandler(controller.listServices));
adminRouter.post('/services', validateBody(createServiceSchema), asyncHandler(controller.createService));
adminRouter.put('/services/reorder', validateBody(reorderServicesSchema), asyncHandler(controller.reorderServices));
adminRouter.get('/services/:id', byId, asyncHandler(controller.getService));
adminRouter.patch('/services/:id', byId, validateBody(updateServiceSchema), asyncHandler(controller.updateService));
adminRouter.get('/services/:id/impact', byId, asyncHandler(controller.serviceDeletionImpact));
adminRouter.post('/services/:id/seo/restore-defaults', byId, asyncHandler(controller.restoreServiceSeoDefaults));
adminRouter.delete('/services/:id', byId, validateQuery(deleteServiceQuerySchema), asyncHandler(controller.deleteService));

adminRouter.get('/health-check', asyncHandler(controller.getHealthCheck));
adminRouter.put('/health-check/settings', validateBody(updateSettingsSchema), asyncHandler(controller.updateHealthCheckSettings));
adminRouter.post('/health-check/questions', validateBody(createQuestionSchema), asyncHandler(controller.createQuestion));
adminRouter.put('/health-check/questions/reorder', validateBody(reorderQuestionsSchema), asyncHandler(controller.reorderQuestions));
adminRouter.patch('/health-check/questions/:id', byId, validateBody(updateQuestionSchema), asyncHandler(controller.updateQuestion));
adminRouter.get('/health-check/questions/:id/impact', byId, asyncHandler(controller.questionDeletionImpact));
adminRouter.delete('/health-check/questions/:id', byId, validateQuery(deleteQuestionQuerySchema), asyncHandler(controller.deleteQuestion));

adminRouter.get('/users', validateQuery(listUsersQuerySchema), asyncHandler(controller.listUsers));
adminRouter.get('/users/details', validateQuery(userDetailsQuerySchema), asyncHandler(controller.userDetails));

/**
 * @openapi
 * /api/admin/documents/summary:
 *   get:
 *     tags: [Admin - Documents]
 *     summary: Registered customers and uploaded documents (database counts)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: '{ totalCustomers, totalDocuments, customersWithDocuments, totalBytes }'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 * /api/admin/documents/customers:
 *   get:
 *     tags: [Admin - Documents]
 *     summary: Customers with their document count and last upload date
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: search, in: query, schema: { type: string, maxLength: 100 }, description: Name, email or phone }
 *       - { name: sort, in: query, schema: { type: string, enum: [newest, name, documents, lastUpload], default: newest } }
 *       - { name: page, in: query, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, minimum: 5, maximum: 100, default: 20 } }
 *     responses:
 *       200:
 *         description: '{ items: { email, fullName, phone, isEmailVerified, createdAt, documentsCount, lastUploadedAt, totalBytes }[], page, limit, total, totalPages }'
 * /api/admin/documents/customers/documents:
 *   get:
 *     tags: [Admin - Documents]
 *     summary: One customer (by email) and their documents, newest first
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: email, in: query, required: true, schema: { type: string } }
 *       - { name: category, in: query, schema: { type: string, enum: [tax, legal, identity] } }
 *       - { name: page, in: query, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, minimum: 5, maximum: 100, default: 20 } }
 *     responses:
 *       200:
 *         description: '{ customer, items: (CustomerDocument & { owner: { email, fullName } })[], page, limit, total, totalPages }'
 *       404:
 *         description: USER_NOT_FOUND
 * /api/admin/documents/{id}/file:
 *   get:
 *     tags: [Admin - Documents]
 *     summary: A customer's document file (authenticated stream; each access is logged)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/DocumentId'
 *       - { name: disposition, in: query, schema: { type: string, enum: [inline, attachment], default: attachment } }
 *     responses:
 *       200:
 *         description: The file.
 *       404:
 *         description: DOCUMENT_NOT_FOUND or DOCUMENT_FILE_MISSING
 */
// Customer documents: read-only for admins (view / download; never edit, move or delete).
adminRouter.get('/documents/summary', asyncHandler(controller.documentsSummary));
adminRouter.get('/documents/customers', validateQuery(adminCustomersQuerySchema), asyncHandler(controller.documentCustomers));
adminRouter.get('/documents/customers/documents', validateQuery(adminCustomerDocumentsQuerySchema), asyncHandler(controller.customerDocuments));
adminRouter.get('/documents/:id/customer', validateParams(documentIdParamsSchema), asyncHandler(controller.documentCustomer));
adminRouter.get(
  '/documents/:id/file',
  rl.documentFiles.ip,
  validateParams(documentIdParamsSchema),
  validateQuery(documentFileQuerySchema),
  asyncHandler(controller.documentFile),
);

/**
 * @openapi
 * components:
 *   responses:
 *     AdminCampaign:
 *       description: The campaign.
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/SuccessResponse'
 *               - type: object
 *                 properties:
 *                   data:
 *                     type: object
 *                     properties:
 *                       campaign:
 *                         $ref: '#/components/schemas/Campaign'
 *     AdminNotFound:
 *       description: Not found (CAMPAIGN_NOT_FOUND).
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorResponse'
 *     AdminConflict:
 *       description: The campaign is no longer a draft, or the confirmation does not match the saved campaign.
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorResponse'
 *   parameters:
 *     CampaignId:
 *       name: id
 *       in: path
 *       required: true
 *       schema:
 *         type: string
 *         pattern: '^[a-f0-9]{24}$'
 * /api/admin/notifications/config:
 *   get:
 *     tags: [Admin - Notification campaigns]
 *     summary: Text limits and which push channels are configured
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: Limits (title, body, link) and channels ({ web, mobile }).
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 * /api/admin/notifications/campaigns:
 *   get:
 *     tags: [Admin - Notification campaigns]
 *     summary: Campaign history (newest first), with search and pagination
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: search, in: query, schema: { type: string, maxLength: 100 } }
 *       - { name: status, in: query, schema: { type: string, enum: [draft, queued, sending, sent, failed] } }
 *       - { name: page, in: query, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, minimum: 5, maximum: 50, default: 10 } }
 *     responses:
 *       200:
 *         description: '{ items: Campaign[], page, limit, total, totalPages }'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *   post:
 *     tags: [Admin - Notification campaigns]
 *     summary: Save a new draft (never sends)
 *     description: A retried request with the same `requestKey` returns the first draft instead of creating another.
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/CampaignInput'
 *               - type: object
 *                 properties:
 *                   requestKey:
 *                     type: string
 *                     pattern: '^[A-Za-z0-9_-]{16,64}$'
 *     responses:
 *       201:
 *         $ref: '#/components/responses/AdminCampaign'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 * /api/admin/notifications/campaigns/{id}:
 *   get:
 *     tags: [Admin - Notification campaigns]
 *     summary: Campaign details and delivery summary
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/CampaignId'
 *     responses:
 *       200:
 *         $ref: '#/components/responses/AdminCampaign'
 *       404:
 *         $ref: '#/components/responses/AdminNotFound'
 *   patch:
 *     tags: [Admin - Notification campaigns]
 *     summary: Edit a draft (drafts only)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/CampaignId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CampaignInput'
 *     responses:
 *       200:
 *         $ref: '#/components/responses/AdminCampaign'
 *       404:
 *         $ref: '#/components/responses/AdminNotFound'
 *       409:
 *         $ref: '#/components/responses/AdminConflict'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *   delete:
 *     tags: [Admin - Notification campaigns]
 *     summary: Delete a draft (sent campaigns stay in the history)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/CampaignId'
 *     responses:
 *       200:
 *         description: '{ deleted: true }'
 *       404:
 *         $ref: '#/components/responses/AdminNotFound'
 *       409:
 *         $ref: '#/components/responses/AdminConflict'
 * /api/admin/notifications/campaigns/{id}/send:
 *   post:
 *     tags: [Admin - Notification campaigns]
 *     summary: Confirm and queue a draft (or resume a failed campaign) for background sending
 *     description: >-
 *       `platform` and `audience` must match the saved campaign. Sending twice never sends twice
 *       (`alreadySent: true`); recipients already processed are skipped.
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/CampaignId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [confirm, platform, audience]
 *             properties:
 *               confirm: { type: boolean, enum: [true] }
 *               platform: { type: string, enum: [mobile, web, both] }
 *               audience: { type: string, enum: [all, user] }
 *     responses:
 *       200:
 *         description: '{ campaign: Campaign, alreadySent: boolean }'
 *       404:
 *         $ref: '#/components/responses/AdminNotFound'
 *       409:
 *         $ref: '#/components/responses/AdminConflict'
 * /api/admin/seo/pages:
 *   get:
 *     tags: [Admin - SEO]
 *     summary: Saved SEO settings of every website page, with the last editor and limits
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: '{ pages: (PublicSeoPage & { label, updatedAt, updatedBy })[], limits }'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 * /api/admin/seo/pages/{key}:
 *   put:
 *     tags: [Admin - SEO]
 *     summary: Save the SEO settings of one page (creates them the first time)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: key, in: path, required: true, schema: { type: string, pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$', example: home } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/SeoPageInput'
 *     responses:
 *       200:
 *         description: '{ page: PublicSeoPage }'
 *       409:
 *         description: The path is already used by another page (SEO_PATH_IN_USE).
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *   delete:
 *     tags: [Admin - SEO]
 *     summary: Remove the saved settings (the page goes back to its defaults)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: key, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: '{ reset: boolean }'
 */
// Notification campaigns: saving never sends; POST /:id/send (confirmed) queues the background sender.
adminRouter.get('/notifications/config', controller.campaignConfig);
adminRouter.get('/notifications/campaigns', validateQuery(listCampaignsQuerySchema), asyncHandler(controller.listCampaigns));
adminRouter.post('/notifications/campaigns', validateBody(createCampaignSchema), asyncHandler(controller.createCampaign));
adminRouter.get('/notifications/campaigns/:id', byId, asyncHandler(controller.getCampaign));
adminRouter.patch('/notifications/campaigns/:id', byId, validateBody(updateCampaignSchema), asyncHandler(controller.updateCampaign));
adminRouter.delete('/notifications/campaigns/:id', byId, asyncHandler(controller.deleteCampaign));
adminRouter.post('/notifications/campaigns/:id/send', byId, validateBody(sendCampaignSchema), asyncHandler(controller.sendCampaign));

// Website SEO settings per page (the public website reads them from GET /api/seo/pages).
// Managed content pages (من نحن, سياسة الخصوصية, الشروط والأحكام): drafts and publication.
adminRouter.use('/pages', adminPagesRouter);
// "إدارة الأسعار": pricing sections and items (public: GET /api/pricing).
adminRouter.use('/pricing', adminPricingRouter);
// "إدارة الآلة الحاسبة" (public: GET /api/calculators).
adminRouter.use('/calculators', adminCalculatorsRouter);

// "تواصل معانا": contact details, social links and the customers' messages (modules/contact).
adminRouter.use('/contact', adminContactRouter);

// "أيقونة التطبيق": the mobile app's seasonal launcher icon (public: GET /api/app-icon).
adminRouter.use('/app-icon', adminAppIconRouter);

// Questions, answers, messages and paths of every service (modules/questionnaires).
adminRouter.use('/questionnaires', adminQuestionnairesRouter);

adminRouter.get('/seo/pages', asyncHandler(controller.listSeoPages));
adminRouter.put('/seo/pages/:key', validateParams(seoKeyParamsSchema), validateBody(saveSeoPageSchema), asyncHandler(controller.saveSeoPage));
adminRouter.post('/seo/pages/:key/restore-defaults', validateParams(seoKeyParamsSchema), asyncHandler(controller.restoreSeoDefaults));
adminRouter.delete('/seo/pages/:key', validateParams(seoKeyParamsSchema), asyncHandler(controller.resetSeoPage));
