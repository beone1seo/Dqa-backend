import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { rejectOperatorInjection, requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import type { CalculatorPageKey } from './calculator.model.js';
import * as calculators from './calculator.service.js';
import {
  advisorQuestionsSchema,
  approveOutcomeSchema,
  bulkApproveSchema,
  calculateSchema,
  configBodySchema,
  confirmSchema,
  outcomeParamsSchema,
  outcomesQuerySchema,
  feeOverrideSchema,
  feeChangesQuerySchema,
  pageParamsSchema,
  reorderPagesSchema,
  reorderToolsSchema,
  toolParamsSchema,
  updatePageSchema,
  updateSettingsSchema,
  updateToolSchema,
} from './calculator.validation.js';

/**
 * "الآلة الحاسبة" (DQA_Dynamic_Client_System_v13.xlsx).
 *
 * Signed-in users only (website and mobile app; guests and signed-out visitors get 401 AUTH_REQUIRED):
 *   GET  /api/calculators                         main page: texts and visible pages (with tool titles)
 *   GET  /api/calculators/pages/:key              tax | advisor | references: the page's visible tools
 *   POST /api/calculators/tools/:key/calculate    { amount, option } (tax) | { answers } (advisor)
 *                                                 409 CALCULATOR_DISABLED, 404 hidden / unknown
 *
 * Dashboard ("إدارة الآلة الحاسبة", admins only, mounted at /api/admin/calculators):
 *   GET    /                                      everything: drafts, review notes, approval counts
 *   PUT    /settings                              main page texts, pending message
 *   PUT    /pages/reorder                         { orderedKeys }
 *   PATCH  /pages/:key                            title, description, icon, isVisible
 *   PUT    /pages/:key/tools/reorder              { orderedKeys }
 *   PATCH  /tools/:key                            title, description, icon, isVisible, isEnabled, texts
 *   PUT    /tools/:key/draft                      tax rules draft { config } (not used until published)
 *   DELETE /tools/:key/draft
 *   POST   /tools/:key/publish                    { confirm: true }
 *   PUT    /tools/:key/content                    reference tables / situation question { config }
 *   PUT    /tools/:key/questions                  advisor questions + options { questions, dryRun? }
 *   GET    /tools/:key/outcomes                   ?status=all|pending|approved|edited&page=&limit=
 *   PATCH  /tools/:key/outcomes/:id               { field: recommendation|documents, source: formula|custom, text? }
 *                                                 (custom only for a combination without a formula output)
 *   PUT    /tools/:key/outcomes/:id/fee           { fee } admin fee, shown instead of the formula fee
 *   DELETE /tools/:key/outcomes/:id/fee           back to the formula fee
 *   GET    /tools/:key/fee-changes                ?outcome=&page=&limit= fee audit trail
 *   POST   /tools/:key/outcomes/approve-all       { field|'all', source: formula, confirm: true }
 *
 * The visible formulas are the only authoritative source of the advisors' outputs; the hidden
 * table is kept in each combination as a historical reference and never shown or approved.
 *   POST   /tools/:key/restore                    { confirm: true } back to the workbook's values
 */
export const calculatorsRouter = Router();

type PageParams = { key: CalculatorPageKey };
type ToolParams = { key: string };
type OutcomeParams = { key: string; id: string };
const pageKey = (res: Response) => (res.locals.params as PageParams).key;
const toolKey = (res: Response) => (res.locals.params as ToolParams).key;
const adminId = (res: Response) => String(res.locals.adminId);

calculatorsRouter.get(
  '/',
  requireClient,
  rl.catalog.ip,
  requireAuth,
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-cache');
    ApiResponse.success(res, await calculators.getPublicIndex());
  }),
);

calculatorsRouter.get(
  '/pages/:key',
  requireClient,
  rl.catalog.ip,
  requireAuth,
  validateParams(pageParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-cache');
    ApiResponse.success(res, await calculators.getPublicPage(pageKey(res)));
  }),
);

calculatorsRouter.post(
  '/tools/:key/calculate',
  requireClient,
  rl.calculate.ip,
  requireAuth,
  requireJson,
  rejectOperatorInjection,
  validateParams(toolParamsSchema),
  validateBody(calculateSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await calculators.calculate(toolKey(res), req.body))),
);

export const adminCalculatorsRouter = Router();

const byPage = validateParams(pageParamsSchema);
const byTool = validateParams(toolParamsSchema);

adminCalculatorsRouter.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await calculators.getAdminCalculators())),
);
adminCalculatorsRouter.put(
  '/settings',
  validateBody(updateSettingsSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await calculators.updateSettings(req.body), 'تم حفظ النصوص')),
);
adminCalculatorsRouter.put(
  '/pages/reorder',
  validateBody(reorderPagesSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await calculators.reorderPages(req.body.orderedKeys), 'تم حفظ الترتيب')),
);
adminCalculatorsRouter.patch(
  '/pages/:key',
  byPage,
  validateBody(updatePageSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await calculators.updatePage(pageKey(res), req.body), 'تم حفظ الصفحة')),
);
adminCalculatorsRouter.put(
  '/pages/:key/tools/reorder',
  byPage,
  validateBody(reorderToolsSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await calculators.reorderTools(pageKey(res), req.body.orderedKeys), 'تم حفظ الترتيب'),
  ),
);
adminCalculatorsRouter.patch(
  '/tools/:key',
  byTool,
  validateBody(updateToolSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await calculators.updateTool(toolKey(res), req.body), 'تم الحفظ')),
);
adminCalculatorsRouter.put(
  '/tools/:key/draft',
  byTool,
  validateBody(configBodySchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await calculators.saveDraft(toolKey(res), req.body.config, adminId(res)), 'تم حفظ المسودة، ولن تُطبق حتى تُنشر'),
  ),
);
adminCalculatorsRouter.delete(
  '/tools/:key/draft',
  byTool,
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await calculators.discardDraft(toolKey(res)), 'تم تجاهل المسودة')),
);
adminCalculatorsRouter.post(
  '/tools/:key/publish',
  byTool,
  validateBody(confirmSchema),
  asyncHandler(async (_req: Request, res: Response) =>
    ApiResponse.success(res, await calculators.publishDraft(toolKey(res), adminId(res)), 'تم نشر القواعد، وتُطبق الآن في الموقع والتطبيق'),
  ),
);
adminCalculatorsRouter.put(
  '/tools/:key/content',
  byTool,
  validateBody(configBodySchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await calculators.saveContent(toolKey(res), req.body.config), 'تم حفظ المحتوى')),
);
adminCalculatorsRouter.put(
  '/tools/:key/questions',
  byTool,
  validateBody(advisorQuestionsSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await calculators.saveQuestions(toolKey(res), req.body, adminId(res)), req.body.dryRun ? 'معاينة التغييرات' : 'تم حفظ الأسئلة'),
  ),
);
adminCalculatorsRouter.get(
  '/tools/:key/outcomes',
  byTool,
  validateQuery(outcomesQuerySchema),
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await calculators.listOutcomes(toolKey(res), res.locals.query))),
);
adminCalculatorsRouter.post(
  '/tools/:key/outcomes/approve-all',
  byTool,
  validateBody(bulkApproveSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await calculators.bulkApprove(toolKey(res), req.body, adminId(res)), 'تم اعتماد النتائج'),
  ),
);
adminCalculatorsRouter.patch(
  '/tools/:key/outcomes/:id',
  validateParams(outcomeParamsSchema),
  validateBody(approveOutcomeSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { key, id } = res.locals.params as OutcomeParams;
    ApiResponse.success(res, await calculators.approveOutcome(key, id, req.body, adminId(res)), 'تم اعتماد النتيجة');
  }),
);
/** Fee of one combination: PUT saves the admin fee (shown instead of the formula fee), DELETE restores the formula fee. */
adminCalculatorsRouter.put(
  '/tools/:key/outcomes/:id/fee',
  validateParams(outcomeParamsSchema),
  validateBody(feeOverrideSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { key, id } = res.locals.params as OutcomeParams;
    ApiResponse.success(res, await calculators.setFeeOverride(key, id, req.body, adminId(res)), 'تم حفظ الأتعاب');
  }),
);
adminCalculatorsRouter.delete(
  '/tools/:key/outcomes/:id/fee',
  validateParams(outcomeParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    const { key, id } = res.locals.params as OutcomeParams;
    ApiResponse.success(res, await calculators.restoreFee(key, id, adminId(res)), 'تمت استعادة الأتعاب الأصلية');
  }),
);
/** Audit trail of the fee changes of an advisor. */
adminCalculatorsRouter.get(
  '/tools/:key/fee-changes',
  byTool,
  validateQuery(feeChangesQuerySchema),
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await calculators.listFeeChanges(toolKey(res), res.locals.query))),
);
adminCalculatorsRouter.post(
  '/tools/:key/restore',
  byTool,
  validateBody(confirmSchema),
  asyncHandler(async (_req: Request, res: Response) =>
    ApiResponse.success(res, await calculators.restoreTool(toolKey(res), adminId(res)), 'تمت استعادة قيم الملف الأصلي'),
  ),
);
