import { Router } from 'express';
import { requireAdmin } from '../../middlewares/admin.middleware.js';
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
 */
export const adminRouter = Router();
adminRouter.use(requireClient, rl.admin.ip, requireAuth, requireAdmin);

const byId = validateParams(idParamsSchema);

// Multipart upload: registered before the JSON-only guard.
adminRouter.post('/uploads/image', rl.adminUploads.ip, parseImageUpload, asyncHandler(uploadServiceImage));

adminRouter.use(requireJson);

adminRouter.get('/overview', asyncHandler(controller.overview));
adminRouter.get('/icons', controller.icons);

adminRouter.get('/services', asyncHandler(controller.listServices));
adminRouter.post('/services', validateBody(createServiceSchema), asyncHandler(controller.createService));
adminRouter.put('/services/reorder', validateBody(reorderServicesSchema), asyncHandler(controller.reorderServices));
adminRouter.get('/services/:id', byId, asyncHandler(controller.getService));
adminRouter.patch('/services/:id', byId, validateBody(updateServiceSchema), asyncHandler(controller.updateService));
adminRouter.get('/services/:id/impact', byId, asyncHandler(controller.serviceDeletionImpact));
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
