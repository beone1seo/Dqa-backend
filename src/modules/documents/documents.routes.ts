import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { rejectOperatorInjection, requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import * as controller from './documents.controller.js';
import { parseDocumentUpload } from './documents.upload.js';
import {
  documentFileQuerySchema,
  documentIdParamsSchema,
  listDocumentsQuerySchema,
  updateDocumentSchema,
  uploadDocumentFieldsSchema,
} from './documents.validation.js';

/**
 * /api/documents: the signed-in customer's own documents ("مستنداتي"). Guests get 401. Every
 * operation is scoped by the session's user id; another customer's document id answers 404.
 *
 *   GET    /                    ?category=&page=&limit=      newest first
 *   GET    /summary             total, per category, last upload, limits
 *   POST   /                    multipart: file + name, category, notes?   (PDF / JPG / PNG)
 *   GET    /:id
 *   GET    /:id/file            ?disposition=inline|attachment            (file stream)
 *   PATCH  /:id                 { name?, category?, notes? }
 *   DELETE /:id
 *
 * @openapi
 * components:
 *   schemas:
 *     CustomerDocument:
 *       type: object
 *       properties:
 *         id: { type: string, pattern: '^[a-f0-9]{24}$' }
 *         name: { type: string, maxLength: 80 }
 *         category: { type: string, enum: [tax, legal, identity] }
 *         categoryLabel: { type: string, example: مستندات ضريبية }
 *         notes: { type: string, nullable: true, maxLength: 500 }
 *         originalName: { type: string }
 *         fileType: { type: string, enum: [PDF, JPG, PNG] }
 *         extension: { type: string, enum: [pdf, jpg, png] }
 *         mimeType: { type: string, enum: [application/pdf, image/jpeg, image/png] }
 *         size: { type: integer, description: Bytes }
 *         uploadedAt: { type: string, format: date-time }
 *         updatedAt: { type: string, format: date-time }
 *   parameters:
 *     DocumentId:
 *       name: id
 *       in: path
 *       required: true
 *       schema: { type: string, pattern: '^[a-f0-9]{24}$' }
 * /api/documents:
 *   get:
 *     tags: [Documents]
 *     summary: The signed-in customer's documents (newest first)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: category, in: query, schema: { type: string, enum: [tax, legal, identity] } }
 *       - { name: page, in: query, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, minimum: 1, maximum: 50, default: 20 } }
 *     responses:
 *       200:
 *         description: '{ items: CustomerDocument[], page, limit, total, totalPages }'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *   post:
 *     tags: [Documents]
 *     summary: Upload a document (PDF, JPG or PNG; size limit DOCUMENT_MAX_MB, default 10 MB)
 *     description: The type is checked from the file content. The owner is always the signed-in account.
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file, name, category]
 *             properties:
 *               file: { type: string, format: binary }
 *               name: { type: string, minLength: 2, maxLength: 80 }
 *               category: { type: string, enum: [tax, legal, identity] }
 *               notes: { type: string, maxLength: 500 }
 *     responses:
 *       201:
 *         description: '{ document: CustomerDocument }'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       409:
 *         description: Document limit reached (DOCUMENT_LIMIT_REACHED).
 *       413:
 *         description: File too large (DOCUMENT_TOO_LARGE).
 *       415:
 *         description: Not multipart/form-data.
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 * /api/documents/summary:
 *   get:
 *     tags: [Documents]
 *     summary: Document count (total and per category), last upload date and upload limits
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: '{ total, byCategory: { tax, legal, identity }, lastUploadedAt, totalBytes, limits: { maxFileBytes, maxDocuments, fileTypes }, uploadsAvailable }'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 * /api/documents/{id}:
 *   get:
 *     tags: [Documents]
 *     summary: One of the customer's documents
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/DocumentId'
 *     responses:
 *       200:
 *         description: '{ document: CustomerDocument }'
 *       404:
 *         description: Not found, or another customer's document (DOCUMENT_NOT_FOUND).
 *   patch:
 *     tags: [Documents]
 *     summary: Rename, change the category or the notes (the owner and the file never change)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/DocumentId'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             properties:
 *               name: { type: string, minLength: 2, maxLength: 80 }
 *               category: { type: string, enum: [tax, legal, identity] }
 *               notes: { type: string, nullable: true, maxLength: 500 }
 *     responses:
 *       200:
 *         description: '{ document: CustomerDocument }'
 *       400:
 *         description: Unknown field (e.g. an owner) in the body.
 *       404:
 *         description: DOCUMENT_NOT_FOUND
 *   delete:
 *     tags: [Documents]
 *     summary: Delete a document and its file
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/DocumentId'
 *     responses:
 *       200:
 *         description: '{ deleted: true }'
 *       404:
 *         description: DOCUMENT_NOT_FOUND
 *       409:
 *         description: 'DOCUMENT_LOCKED - a review request using the document is under_review (details.requests lists their numbers)'
 * /api/documents/{id}/file:
 *   get:
 *     tags: [Documents]
 *     summary: The document file (authenticated stream, never cached)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - $ref: '#/components/parameters/DocumentId'
 *       - { name: disposition, in: query, schema: { type: string, enum: [inline, attachment], default: attachment } }
 *     responses:
 *       200:
 *         description: The file (application/pdf, image/jpeg or image/png).
 *       404:
 *         description: DOCUMENT_NOT_FOUND, or DOCUMENT_FILE_MISSING when the stored file is gone.
 */
export const documentsRouter = Router();
documentsRouter.use(requireClient, rl.documents.ip, requireAuth);

const byId = validateParams(documentIdParamsSchema);

// Multipart upload, registered before the JSON-only guard. The document cap is checked before the
// body is read; the parsed text fields are guarded again (operator keys) and strictly validated.
documentsRouter.post(
  '/',
  rl.documentUploads.ip,
  asyncHandler(controller.checkUploadAllowed),
  parseDocumentUpload,
  rejectOperatorInjection,
  validateBody(uploadDocumentFieldsSchema),
  asyncHandler(controller.upload),
);

documentsRouter.use(requireJson);

documentsRouter.get('/', validateQuery(listDocumentsQuerySchema), asyncHandler(controller.list));
documentsRouter.get('/summary', asyncHandler(controller.summary));
documentsRouter.get('/:id', byId, asyncHandler(controller.getOne));
documentsRouter.get('/:id/file', rl.documentFiles.ip, byId, validateQuery(documentFileQuerySchema), asyncHandler(controller.file));
documentsRouter.patch('/:id', byId, validateBody(updateDocumentSchema), asyncHandler(controller.update));
documentsRouter.delete('/:id', byId, asyncHandler(controller.remove));
