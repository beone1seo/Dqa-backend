import { Router } from 'express';
import { z } from 'zod';
import { getAuth, requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient } from '../../middlewares/request-guard.middleware.js';
import { validateQuery } from '../../middlewares/validate.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { listMyRequests } from './my-requests.service.js';

const querySchema = z.strictObject({
  type: z.enum(['service', 'documents', 'contact']).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type MyRequestsQuery = z.infer<typeof querySchema>;

/**
 * @openapi
 * /api/my-requests:
 *   get:
 *     tags: [Review Requests]
 *     summary: Everything the signed-in customer sent to DQA, last activity first
 *     description: >
 *       Service requests from the questionnaires, document review requests and contact messages.
 *       `kind` tells which detail endpoint to open: `request` = /api/review-requests/{id},
 *       `contact` = /api/contact/messages/{id}.
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: type, in: query, schema: { type: string, enum: [service, documents, contact] } }
 *       - { name: page, in: query, schema: { type: integer, default: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, default: 20, maximum: 50 } }
 *     responses:
 *       200: { description: '{ items, counts, page, limit, total, totalPages }' }
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
export const myRequestsRouter = Router();
myRequestsRouter.get(
  '/',
  requireClient,
  rl.reviews.ip,
  requireAuth,
  validateQuery(querySchema),
  asyncHandler(async (_req, res) => ApiResponse.success(res, await listMyRequests(getAuth(res).userId, res.locals.query as MyRequestsQuery))),
);
