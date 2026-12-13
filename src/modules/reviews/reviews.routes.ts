import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { rejectOperatorInjection, requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import * as controller from './reviews.controller.js';
import { parseReviewFileUpload } from './reviews.upload.js';
import {
  addDocumentsSchema,
  adminAssignSchema,
  adminFileFieldsSchema,
  adminFileUpdateSchema,
  adminListQuerySchema,
  adminMessageSchema,
  adminNoteSchema,
  adminOfferSchema,
  adminStatusSchema,
  createQuestionnaireRequestSchema,
  createReviewRequestSchema,
  customerMessageSchema,
  fileDispositionQuerySchema,
  listReviewFilesQuerySchema,
  listReviewRequestsQuerySchema,
  rejectOfferSchema,
  requestFileParamsSchema,
  requestIdParamsSchema,
  requestOfferParamsSchema,
} from './reviews.validation.js';

/**
 * @openapi
 * components:
 *   schemas:
 *     ReviewRequestSummary:
 *       type: object
 *       properties:
 *         id: { type: string }
 *         number: { type: string, example: DQA-2026-00042 }
 *         status: { type: string, enum: [submitted, under_review, info_required, reviewed, offer_sent, accepted, rejected, completed] }
 *         statusLabel: { type: string }
 *         service: { type: object, nullable: true, properties: { id: { type: string }, title: { type: string }, path: { type: string } } }
 *         contactPreference: { type: object, properties: { value: { type: string, enum: [whatsapp, call, office] }, label: { type: string } } }
 *         documentCount: { type: integer }
 *         currentOffer: { type: object, nullable: true, properties: { id: { type: string }, version: { type: integer }, status: { type: string } } }
 *         submittedAt: { type: string, format: date-time }
 *         updatedAt: { type: string, format: date-time }
 *         awaitingCustomer: { type: boolean }
 *     ReviewProfile:
 *       type: object
 *       required: [fullName, companyRole, phone, governorate]
 *       properties:
 *         fullName: { type: string }
 *         companyRole: { type: string, enum: [owner, finance, admin_hr, entrepreneur] }
 *         phone: { type: string, example: '01012345678' }
 *         governorate: { type: string }
 *         area: { type: string }
 *         companyName: { type: string }
 *         businessActivity: { type: string }
 *         taxOffice: { type: string }
 *         legalEntity: { type: string, enum: [not_established, sole_professional, llc, jsc, partnership] }
 *         transactionVolume: { type: string, enum: [just_starting, under_1m, from_1m_to_20m, over_20m] }
 *         accountingStatus: { type: string, enum: [no_accountant, internal_accountant, change_auditor] }
 *     Appointment:
 *       type: object
 *       nullable: true
 *       required: [date, time, location]
 *       properties:
 *         date: { type: string, example: '2027-01-15' }
 *         time: { type: string, example: '15:30', description: Egypt local time (24h) }
 *         location: { type: string, maxLength: 300 }
 *         mapUrl: { type: string, nullable: true, description: Google Maps link }
 *     ReviewAttachment:
 *       type: object
 *       required: [id]
 *       properties:
 *         id: { type: string, description: "One of the customer's own documents (GET /documents)" }
 *         note: { type: string, maxLength: 500 }
 *
 * /review-requests:
 *   get:
 *     tags: [Review Requests]
 *     summary: The signed-in customer's review requests (newest first)
 *     parameters:
 *       - { name: status, in: query, schema: { type: string } }
 *       - { name: page, in: query, schema: { type: integer } }
 *       - { name: limit, in: query, schema: { type: integer, maximum: 50 } }
 *     responses:
 *       200: { description: "{ items: ReviewRequestSummary[], page, limit, total, totalPages }" }
 *       401: { description: Not signed in }
 *   post:
 *     tags: [Review Requests]
 *     summary: Submit a review request with the customer's own documents (idempotent per clientKey)
 *     description: >
 *       Upload new files first with POST /documents, then send their ids here together with any
 *       existing documents. Every id must be one of the customer's documents (404 otherwise). The same
 *       clientKey returns the already created request (200) instead of creating a second one (201).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [clientKey, contactPreference, profile, documents]
 *             properties:
 *               clientKey: { type: string, pattern: '^[A-Za-z0-9_-]{8,64}$' }
 *               serviceId: { type: string }
 *               description: { type: string, maxLength: 2000 }
 *               noticeReceivedAt: { type: string, format: date }
 *               contactPreference: { type: string, enum: [whatsapp, call, office] }
 *               profile: { $ref: '#/components/schemas/ReviewProfile' }
 *               documents: { type: array, minItems: 1, maxItems: 20, items: { $ref: '#/components/schemas/ReviewAttachment' } }
 *     responses:
 *       201: { description: Created }
 *       200: { description: Already created with this clientKey }
 *       404: { description: DOCUMENT_NOT_FOUND (a document is not the customer's) }
 *       409: { description: REVIEW_REQUEST_LIMIT_REACHED }
 *       422: { description: Validation error }
 * /review-requests/questionnaire:
 *   post:
 *     tags: [Review Requests]
 *     summary: Create a service request from a finished questionnaire (idempotent per clientKey)
 *     description: The answers are checked against the service's current questions and stored with their texts.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [clientKey, serviceId, answers, contactPreference, profile]
 *             properties:
 *               clientKey: { type: string, pattern: '^[A-Za-z0-9_-]{8,64}$' }
 *               serviceId: { type: string }
 *               answers: { type: array, items: { type: object, properties: { questionId: { type: string }, optionId: { type: string } } } }
 *               contactPreference: { type: string, enum: [whatsapp, call, office] }
 *               profile: { $ref: '#/components/schemas/ReviewProfile' }
 *               description: { type: string, maxLength: 2000 }
 *     responses:
 *       201: { description: Created }
 *       200: { description: Already created with this clientKey }
 *       409: { description: QUESTIONNAIRE_UNAVAILABLE, QUESTIONNAIRE_CHANGED or QUESTIONNAIRE_INCOMPLETE }
 *       422: { description: Validation error }
 * /review-requests/summary:
 *   get:
 *     tags: [Review Requests]
 *     summary: Counts per status, open requests, requests awaiting the customer, visible DQA files
 * /review-requests/profile-defaults:
 *   get:
 *     tags: [Review Requests]
 *     summary: Prefill values for the request form (account, then the last request's details)
 * /review-requests/files:
 *   get:
 *     tags: [Review Requests]
 *     summary: DQA files (reports, deliverables) made available to the customer, across requests
 * /review-requests/{id}:
 *   get:
 *     tags: [Review Requests]
 *     summary: Request details for its owner (documents, messages, quotation versions, visible files, timeline)
 *     description: Internal notes, internal events and hidden DQA files are never included. Another customer's request answers 404.
 * /review-requests/{id}/documents:
 *   post:
 *     tags: [Review Requests]
 *     summary: Attach more of the customer's documents (submitted, under_review, info_required only)
 * /review-requests/{id}/messages:
 *   post:
 *     tags: [Review Requests]
 *     summary: Reply to DQA (optionally with documents). Answering info_required moves the request back to submitted.
 * /review-requests/{id}/offers/{offerId}/accept:
 *   post:
 *     tags: [Review Requests]
 *     summary: Accept the open quotation (latest version, status offer_sent, not expired)
 * /review-requests/{id}/offers/{offerId}/reject:
 *   post:
 *     tags: [Review Requests]
 *     summary: Reject the open quotation with an optional reason
 * /review-requests/{id}/files/{fileId}:
 *   get:
 *     tags: [Review Requests]
 *     summary: Stream a DQA file made available to the customer (private, no-store)
 */
export const reviewsRouter = Router();
reviewsRouter.use(requireClient, rl.reviews.ip, requireAuth, requireJson);

const byId = validateParams(requestIdParamsSchema);
const writes = rl.reviewWrites.ip;

reviewsRouter.get('/', validateQuery(listReviewRequestsQuerySchema), asyncHandler(controller.list));
reviewsRouter.post('/', writes, rejectOperatorInjection, validateBody(createReviewRequestSchema), asyncHandler(controller.create));
reviewsRouter.post('/questionnaire', writes, rejectOperatorInjection, validateBody(createQuestionnaireRequestSchema), asyncHandler(controller.createFromQuestionnaire));
reviewsRouter.get('/summary', asyncHandler(controller.summary));
reviewsRouter.get('/profile-defaults', asyncHandler(controller.profileDefaults));
reviewsRouter.get('/files', validateQuery(listReviewFilesQuerySchema), asyncHandler(controller.files));
reviewsRouter.get('/:id', byId, asyncHandler(controller.getOne));
reviewsRouter.post('/:id/documents', writes, byId, validateBody(addDocumentsSchema), asyncHandler(controller.addDocuments));
reviewsRouter.post('/:id/messages', writes, byId, validateBody(customerMessageSchema), asyncHandler(controller.message));
reviewsRouter.post('/:id/offers/:offerId/accept', writes, validateParams(requestOfferParamsSchema), asyncHandler(controller.acceptOffer));
reviewsRouter.post('/:id/offers/:offerId/reject', writes, validateParams(requestOfferParamsSchema), validateBody(rejectOfferSchema), asyncHandler(controller.rejectOffer));
reviewsRouter.get('/:id/files/:fileId', rl.documentFiles.ip, validateParams(requestFileParamsSchema), validateQuery(fileDispositionQuerySchema), asyncHandler(controller.file));

/**
 * @openapi
 * /admin/review-requests:
 *   get:
 *     tags: [Admin - Review Requests]
 *     summary: Review request queue with search (number, customer name / phone / email), filters, sort and counters
 *     parameters:
 *       - { name: search, in: query, schema: { type: string } }
 *       - { name: status, in: query, schema: { type: string } }
 *       - { name: serviceId, in: query, schema: { type: string } }
 *       - { name: sort, in: query, schema: { type: string, enum: [newest, oldest, updated] }, description: "oldest = waiting longest in the current status" }
 *       - { name: assigned, in: query, schema: { type: string, enum: [me, unassigned] } }
 *       - { name: page, in: query, schema: { type: integer } }
 *       - { name: limit, in: query, schema: { type: integer, minimum: 5, maximum: 100 } }
 * /admin/review-requests/reviewers:
 *   get:
 *     tags: [Admin - Review Requests]
 *     summary: Admin accounts a request can be assigned to
 * /admin/review-requests/{id}:
 *   get:
 *     tags: [Admin - Review Requests]
 *     summary: Full request (customer, documents, messages, internal notes, quotation versions, files, audit events, allowed transitions)
 * /admin/review-requests/{id}/events:
 *   get:
 *     tags: [Admin - Review Requests]
 *     summary: Audit trail (paginated)
 * /admin/review-requests/{id}/status:
 *   post:
 *     tags: [Admin - Review Requests]
 *     summary: Change status along the allowed transitions (message required for info_required)
 *     description: 'Body { status, message?, destination?, appointment? }: destination and appointment as in the contact replies.'
 *     responses:
 *       409: { description: INVALID_STATUS_TRANSITION or REVIEW_REQUEST_STATUS_CHANGED }
 * /admin/review-requests/{id}/assign:
 *   post:
 *     tags: [Admin - Review Requests]
 *     summary: Assign an admin reviewer (adminId) or clear it (null)
 * /admin/review-requests/{id}/messages:
 *   post:
 *     tags: [Admin - Review Requests]
 *     summary: Customer-visible message (the customer is notified)
 *     description: 'Body { body, destination?, appointment? }: destination and appointment as in the contact replies.'
 * /admin/review-requests/{id}/notes:
 *   post:
 *     tags: [Admin - Review Requests]
 *     summary: Internal note (admins only, never visible to the customer)
 * /admin/review-requests/{id}/offers:
 *   post:
 *     tags: [Admin - Review Requests]
 *     summary: Send a new quotation version (custom price); previous versions are kept
 * /admin/review-requests/{id}/files:
 *   post:
 *     tags: [Admin - Review Requests]
 *     summary: "Upload a DQA file (multipart fields: file, kind, name, description, customerVisible)"
 * /admin/review-requests/{id}/files/{fileId}:
 *   get:
 *     tags: [Admin - Review Requests]
 *     summary: Stream a request file (admins)
 *   patch:
 *     tags: [Admin - Review Requests]
 *     summary: Rename / describe / reclassify a file or change its customer availability
 */
export const adminReviewsRouter = Router();
// Mounted inside /api/admin (requireClient, requireAuth, requireAdmin already applied).
adminReviewsRouter.post(
  '/:id/files',
  rl.adminUploads.ip,
  byId,
  parseReviewFileUpload,
  rejectOperatorInjection,
  validateBody(adminFileFieldsSchema),
  asyncHandler(controller.adminUploadFile),
);
adminReviewsRouter.use(requireJson);
adminReviewsRouter.get('/', validateQuery(adminListQuerySchema), asyncHandler(controller.adminList));
adminReviewsRouter.get('/reviewers', asyncHandler(controller.adminReviewers));
adminReviewsRouter.get('/:id', byId, asyncHandler(controller.adminGet));
adminReviewsRouter.get(
  '/:id/events',
  byId,
  validateQuery(z.strictObject({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(5).max(200).default(50) })),
  asyncHandler(controller.adminEvents),
);
adminReviewsRouter.post('/:id/status', byId, validateBody(adminStatusSchema), asyncHandler(controller.adminStatus));
adminReviewsRouter.post('/:id/assign', byId, validateBody(adminAssignSchema), asyncHandler(controller.adminAssign));
adminReviewsRouter.post('/:id/messages', byId, validateBody(adminMessageSchema), asyncHandler(controller.adminMessage));
adminReviewsRouter.post('/:id/notes', byId, validateBody(adminNoteSchema), asyncHandler(controller.adminNote));
adminReviewsRouter.post('/:id/offers', byId, validateBody(adminOfferSchema), asyncHandler(controller.adminOffer));
adminReviewsRouter.get('/:id/files/:fileId', rl.documentFiles.ip, validateParams(requestFileParamsSchema), validateQuery(fileDispositionQuerySchema), asyncHandler(controller.adminFile));
adminReviewsRouter.patch('/:id/files/:fileId', validateParams(requestFileParamsSchema), validateBody(adminFileUpdateSchema), asyncHandler(controller.adminUpdateFile));
