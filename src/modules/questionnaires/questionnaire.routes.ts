import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { FLOW_ICONS } from './questionnaire.constants.js';
import * as flows from './questionnaire.service.js';
import {
  deleteFlowQuestionSchema,
  flowParamsSchema,
  flowQuestionParamsSchema,
  priceRequestSchema,
  pricingSchema,
  questionSchema,
  questionUpdateSchema,
  reorderSchema,
  settingsSchema,
  type AnswerInput,
  type PricingInput,
  type QuestionInput,
  type QuestionUpdateInput,
  type SettingsInput,
} from './questionnaire.validation.js';

const params = (res: Response) => res.locals.params as { serviceId: string; questionId: string };
const byService = validateParams(flowParamsSchema);
const byQuestion = validateParams(flowQuestionParamsSchema);

/**
 * @openapi
 * /api/services/{serviceId}/questionnaire:
 *   get:
 *     tags: [Services]
 *     summary: Questions, answers, instant messages and paths of a service
 *     description: >
 *       The whole guided flow of one service or sub-service, as managed in the Dashboard. `available`
 *       is false when the service has no active questionnaire. Each answer carries its instant message
 *       (`blocks`) and its `action`, either the next question, the final step, or another service.
 *       Signed-in users only: guests receive 401 (AUTH_REQUIRED).
 *     parameters:
 *       - { in: path, name: serviceId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: The questionnaire. }
 *       401: { description: Not signed in (AUTH_REQUIRED) or session revoked (SESSION_REVOKED). }
 *       404: { description: Unknown or hidden service (SERVICE_NOT_FOUND). }
 */
export const questionnairesRouter = Router();
questionnairesRouter.get(
  '/services/:serviceId/questionnaire',
  requireClient,
  rl.catalog.ip,
  requireAuth,
  byService,
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-cache');
    ApiResponse.success(res, await flows.getPublicFlow(params(res).serviceId));
  }),
);

/**
 * "السعر الاسترشادي" of the final step for the customer's answers (website and app alike). The
 * answers are validated as a complete path of the current flow; `price` null = none is shown.
 */
questionnairesRouter.post(
  '/services/:serviceId/questionnaire/price',
  requireClient,
  rl.catalog.ip,
  requireAuth,
  requireJson,
  byService,
  validateBody(priceRequestSchema),
  asyncHandler(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { answers } = req.body as { answers: AnswerInput[] };
    ApiResponse.success(res, await flows.indicativePriceFor(params(res).serviceId, answers));
  }),
);

/**
 * @openapi
 * /api/admin/questionnaires:
 *   get:
 *     tags: [Admin]
 *     summary: Every service with the state of its questionnaire
 *     responses:
 *       200: { description: OK }
 * /api/admin/questionnaires/{serviceId}:
 *   get:
 *     tags: [Admin]
 *     summary: Questionnaire of a service (settings, questions, warnings)
 *     parameters:
 *       - { in: path, name: serviceId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: OK }
 * /api/admin/questionnaires/{serviceId}/settings:
 *   put:
 *     tags: [Admin]
 *     summary: Activation, information boxes, first question, result page, final button and popup
 *     parameters:
 *       - { in: path, name: serviceId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: OK }
 * /api/admin/questionnaires/{serviceId}/questions:
 *   post:
 *     tags: [Admin]
 *     summary: Add a question with its answers
 *     parameters:
 *       - { in: path, name: serviceId, required: true, schema: { type: string } }
 *     responses:
 *       201: { description: Created }
 * /api/admin/questionnaires/{serviceId}/questions/reorder:
 *   put:
 *     tags: [Admin]
 *     summary: Reorder the questions
 *     parameters:
 *       - { in: path, name: serviceId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: OK }
 * /api/admin/questionnaires/{serviceId}/questions/{questionId}:
 *   patch:
 *     tags: [Admin]
 *     summary: Edit a question or its answers (order, activation, messages, paths)
 *     parameters:
 *       - { in: path, name: serviceId, required: true, schema: { type: string } }
 *       - { in: path, name: questionId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: OK }
 *   delete:
 *     tags: [Admin]
 *     summary: Delete a question (refused while answers lead to it, unless force=true)
 *     parameters:
 *       - { in: path, name: serviceId, required: true, schema: { type: string } }
 *       - { in: path, name: questionId, required: true, schema: { type: string } }
 *       - { in: query, name: force, schema: { type: string, enum: ['true', 'false'] } }
 *     responses:
 *       200: { description: OK }
 *       409: { description: QUESTION_IN_USE }
 */
// Mounted inside /api/admin (requireClient, requireAuth, requireAdmin and requireJson already applied).
export const adminQuestionnairesRouter = Router();

adminQuestionnairesRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    ApiResponse.success(res, { ...(await flows.listFlows()), icons: FLOW_ICONS });
  }),
);
adminQuestionnairesRouter.get(
  '/:serviceId',
  byService,
  asyncHandler(async (_req, res) => {
    ApiResponse.success(res, await flows.getAdminFlow(params(res).serviceId));
  }),
);
adminQuestionnairesRouter.put(
  '/:serviceId/settings',
  byService,
  validateBody(settingsSchema),
  asyncHandler(async (req, res) => {
    ApiResponse.success(res, await flows.updateSettings(params(res).serviceId, req.body as SettingsInput), 'تم حفظ الإعدادات');
  }),
);
adminQuestionnairesRouter.put(
  '/:serviceId/pricing',
  byService,
  validateBody(pricingSchema),
  asyncHandler(async (req, res) => {
    ApiResponse.success(res, await flows.updatePricing(params(res).serviceId, req.body as PricingInput), 'تم حفظ قواعد السعر الاسترشادي');
  }),
);
adminQuestionnairesRouter.post(
  '/:serviceId/questions',
  byService,
  validateBody(questionSchema),
  asyncHandler(async (req, res) => {
    ApiResponse.created(res, await flows.createQuestion(params(res).serviceId, req.body as QuestionInput), 'تمت إضافة السؤال');
  }),
);
adminQuestionnairesRouter.put(
  '/:serviceId/questions/reorder',
  byService,
  validateBody(reorderSchema),
  asyncHandler(async (req, res) => {
    const { orderedIds } = req.body as { orderedIds: string[] };
    ApiResponse.success(res, await flows.reorderQuestions(params(res).serviceId, orderedIds), 'تم حفظ الترتيب');
  }),
);
adminQuestionnairesRouter.patch(
  '/:serviceId/questions/:questionId',
  byQuestion,
  validateBody(questionUpdateSchema),
  asyncHandler(async (req, res) => {
    const { serviceId, questionId } = params(res);
    ApiResponse.success(res, await flows.updateQuestion(serviceId, questionId, req.body as QuestionUpdateInput), 'تم حفظ السؤال');
  }),
);
adminQuestionnairesRouter.delete(
  '/:serviceId/questions/:questionId',
  byQuestion,
  validateQuery(deleteFlowQuestionSchema),
  asyncHandler(async (_req, res) => {
    const { serviceId, questionId } = params(res);
    ApiResponse.success(res, await flows.deleteQuestion(serviceId, questionId, (res.locals.query as { force: boolean }).force), 'تم حذف السؤال');
  }),
);
