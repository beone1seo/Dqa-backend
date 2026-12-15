import { Router, type Request, type Response } from 'express';
import { getAuth, getOptionalAuth, optionalAuth, requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { getClient, rejectOperatorInjection, requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import * as settings from './contact-settings.service.js';
import * as contact from './contact.service.js';
import {
  adminReplySchema,
  contactIdParamsSchema,
  contactStatusSchema,
  createContactMessageSchema,
  customerReplySchema,
  listContactMessagesQuerySchema,
  listOwnMessagesQuerySchema,
  updateContactSettingsSchema,
  type ListContactMessagesQuery,
  type ListOwnMessagesQuery,
} from './contact.validation.js';

/**
 * "تواصل معانا".
 *
 * Public (website and mobile app, guests included):
 *   GET  /api/contact                       visible contact channels, address, social links, form subjects
 *   POST /api/contact/messages              the contact form (a signed-in sender becomes its owner)
 * Signed-in customer, own messages only (another customer's id answers 404):
 *   GET  /api/contact/messages              ?page=&limit=
 *   GET  /api/contact/messages/:id          the conversation
 *   POST /api/contact/messages/:id/replies  { body }
 *
 * Dashboard (admins only, mounted at /api/admin/contact):
 *   GET    /settings                 everything, hidden entries included
 *   PUT    /settings                 saved as a whole; expectedRevision guards against overwriting
 *   GET    /messages                 ?search=&status=&topic=&serviceId=&page=&limit=  with counters
 *   GET    /messages/:id
 *   PATCH  /messages/:id/status      { status: new | in_progress | replied }
 *   POST   /messages/:id/replies     { body, destination?, appointment? }  notifies the customer
 *   DELETE /messages/:id
 *
 * @openapi
 * /api/contact:
 *   get:
 *     tags: [Contact]
 *     summary: Visible contact channels, office address, social links and the contact form's subjects
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: '{ phones, whatsapp, emails, address, socialLinks, topics }; each channel is { id, label, value, href }'
 * /api/contact/callback-requests:
 *   post:
 *     tags: [Contact]
 *     summary: The app Home screen's call-back form ("محتاج مساعدة من فريق دقة؟"), signed-in customers only
 *     description: Same body and answer as POST /api/contact/messages; saved as one of the customer's conversations. Guests get 401 AUTH_REQUIRED.
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200: { description: Already received with this clientKey }
 *       201: { description: The reference number and id }
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 * /api/contact/messages:
 *   post:
 *     tags: [Contact]
 *     summary: Send the contact form (guests and signed-in customers; idempotent per clientKey)
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             required: [clientKey, name, phone, message]
 *             properties:
 *               clientKey: { type: string, pattern: '^[A-Za-z0-9_-]{8,64}$' }
 *               name: { type: string, maxLength: 100 }
 *               phone: { type: string, example: '01012345678' }
 *               email: { type: string, nullable: true }
 *               topic: { type: string, enum: [general, consultation, appointment, quote, service], default: general }
 *               serviceId: { type: string, description: The requested service (required when topic is service) }
 *               message: { type: string, minLength: 5, maxLength: 3000 }
 *     responses:
 *       200: { description: Already received with this clientKey }
 *       201: { description: 'The reference number, plus the id for a signed-in sender' }
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *   get:
 *     tags: [Contact]
 *     summary: The signed-in customer's own messages (last activity first)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200: { description: '{ items, page, limit, total, totalPages }' }
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 * /api/contact/messages/{id}:
 *   get:
 *     tags: [Contact]
 *     summary: One of the customer's conversations, with the team's replies
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: id, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: The conversation }
 *       404: { description: 'Not found, or another customer''s message (CONTACT_MESSAGE_NOT_FOUND)' }
 * /api/contact/messages/{id}/replies:
 *   post:
 *     tags: [Contact]
 *     summary: Send a follow-up in the customer's own conversation
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: id, in: path, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object, required: [body], properties: { body: { type: string, minLength: 2, maxLength: 3000 } } }
 *     responses:
 *       201: { description: The updated conversation }
 *       404: { description: CONTACT_MESSAGE_NOT_FOUND }
 */
export const contactRouter = Router();
contactRouter.use(requireClient);

const byId = validateParams(contactIdParamsSchema);
const idOf = (res: Response) => (res.locals.params as { id: string }).id;
const adminOf = (res: Response) => res.locals.adminId as string;

contactRouter.get(
  '/',
  rl.catalog.ip,
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, await settings.getPublicContact());
  }),
);

contactRouter.post(
  '/messages',
  rl.contactSubmit.ip,
  requireJson,
  rejectOperatorInjection,
  optionalAuth,
  validateBody(createContactMessageSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = getOptionalAuth(res)?.userId;
    // App builds already installed send the Home call-back form here: still account-only for them.
    if (!userId && contact.isHomeCallbackMessage(req.body.message)) throw contact.callbackNeedsAccount();
    const { created, message } = await contact.submitMessage(userId, getClient(res), req.body);
    ApiResponse.success(res, { message }, 'تم إرسال رسالتك بنجاح', created ? 201 : 200);
  }),
);
/** The Home screen's call-back form: an account is required (the full contact form stays open to guests). */
contactRouter.post(
  '/callback-requests',
  rl.contactSubmit.ip,
  requireJson,
  rejectOperatorInjection,
  requireAuth,
  validateBody(createContactMessageSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { created, message } = await contact.submitMessage(getAuth(res).userId, getClient(res), req.body);
    ApiResponse.success(res, { message }, 'تم إرسال طلبك بنجاح', created ? 201 : 200);
  }),
);
contactRouter.get(
  '/messages',
  rl.contact.ip,
  requireAuth,
  validateQuery(listOwnMessagesQuerySchema),
  asyncHandler(async (_req: Request, res: Response) =>
    ApiResponse.success(res, await contact.listOwnMessages(getAuth(res).userId, res.locals.query as ListOwnMessagesQuery)),
  ),
);
contactRouter.get(
  '/messages/:id',
  rl.contact.ip,
  requireAuth,
  byId,
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await contact.getOwnMessage(getAuth(res).userId, idOf(res)))),
);
contactRouter.post(
  '/messages/:id/replies',
  rl.contactReplies.ip,
  requireJson,
  rejectOperatorInjection,
  requireAuth,
  byId,
  validateBody(customerReplySchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await contact.customerReply(getAuth(res).userId, idOf(res), req.body.body), 'تم إرسال رسالتك', 201),
  ),
);

/**
 * @openapi
 * /api/admin/contact/settings:
 *   get:
 *     tags: [Admin - Contact]
 *     summary: Contact channels, address and social links (hidden ones included)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200: { description: '{ settings, socialIcons, limits }' }
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *   put:
 *     tags: [Admin - Contact]
 *     summary: Save all contact details (409 CONTACT_SETTINGS_CHANGED when another admin saved meanwhile)
 *     description: 'emails, phones, whatsapp: { label, value, isVisible }[]; address: { text, mapUrl, isVisible }; socialLinks: { label, icon, url, isVisible }[]'
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [expectedRevision, emails, phones, whatsapp, address, socialLinks]
 *     responses:
 *       200: { description: The saved settings }
 *       409: { description: CONTACT_SETTINGS_CHANGED }
 * /api/admin/contact/messages:
 *   get:
 *     tags: [Admin - Contact]
 *     summary: Contact messages (last activity first) with counters per status
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: search, in: query, schema: { type: string } }
 *       - { name: status, in: query, schema: { type: string, enum: [new, in_progress, replied] } }
 *       - { name: topic, in: query, schema: { type: string, enum: [general, consultation, appointment, quote, service] } }
 *       - { name: serviceId, in: query, schema: { type: string } }
 *     responses:
 *       200: { description: '{ items, counters, page, limit, total, totalPages }' }
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 * /api/admin/contact/messages/{id}:
 *   get:
 *     tags: [Admin - Contact]
 *     summary: One conversation with the customer's details and review requests
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: id, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: The conversation }
 *       404: { description: CONTACT_MESSAGE_NOT_FOUND }
 *   delete:
 *     tags: [Admin - Contact]
 *     summary: Delete a conversation
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: id, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Deleted }
 * /api/admin/contact/messages/{id}/status:
 *   patch:
 *     tags: [Admin - Contact]
 *     summary: Change the status
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: id, in: path, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object, required: [status], properties: { status: { type: string, enum: [new, in_progress, replied] } } }
 *     responses:
 *       200: { description: The updated conversation }
 * /api/admin/contact/messages/{id}/replies:
 *   post:
 *     tags: [Admin - Contact]
 *     summary: Reply to the customer (in-app notification; guests by email when possible)
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *       - { name: id, in: path, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               body: { type: string, minLength: 2, maxLength: 3000, description: May be empty when the reply carries an appointment }
 *               appointment: { $ref: '#/components/schemas/Appointment' }
 *               destination:
 *                 type: object
 *                 nullable: true
 *                 description: 'Page opened by the notification. serviceId for service / contact / review-form, requestId for review-request.'
 *                 properties:
 *                   screen: { type: string, enum: [documents-upload, service, contact, complete-profile, health-check, review-form, review-request] }
 *                   serviceId: { type: string }
 *                   requestId: { type: string }
 *     responses:
 *       201: { description: The updated conversation }
 */
export const adminContactRouter = Router();

adminContactRouter.get(
  '/settings',
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await settings.getAdminContactSettings())),
);
adminContactRouter.put(
  '/settings',
  validateBody(updateContactSettingsSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await settings.updateContactSettings(req.body), 'تم حفظ بيانات التواصل')),
);
adminContactRouter.get(
  '/messages',
  validateQuery(listContactMessagesQuerySchema),
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await contact.listMessages(res.locals.query as ListContactMessagesQuery))),
);
adminContactRouter.get(
  '/messages/:id',
  byId,
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await contact.getMessage(idOf(res)))),
);
adminContactRouter.patch(
  '/messages/:id/status',
  byId,
  validateBody(contactStatusSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await contact.changeStatus(idOf(res), req.body.status), 'تم تحديث الحالة')),
);
adminContactRouter.post(
  '/messages/:id/replies',
  byId,
  validateBody(adminReplySchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await contact.adminReply(adminOf(res), idOf(res), req.body), 'تم إرسال الرد', 201),
  ),
);
adminContactRouter.delete(
  '/messages/:id',
  byId,
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await contact.deleteMessage(adminOf(res), idOf(res)), 'تم حذف الرسالة')),
);
