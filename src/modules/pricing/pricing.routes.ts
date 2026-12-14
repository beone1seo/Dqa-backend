import { Router, type Request, type Response } from 'express';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams } from '../../middlewares/validate.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { listPriceOptions } from './indicative-price.js';
import * as pricing from './pricing.service.js';
import {
  createItemSchema,
  createSectionSchema,
  itemParamsSchema,
  reorderItemsSchema,
  reorderSectionsSchema,
  sectionParamsSchema,
  updateItemSchema,
  updatePricingSettingsSchema,
  updateSectionSchema,
} from './pricing.validation.js';

/**
 * "أسعارنا".
 *
 * Public (website and mobile app, guests included):
 *   GET /api/pricing   { settings, sections: [{ id, title, shortTitle, icon, tone, layout, expanded,
 *                      items: [{ id, title, amount, period, badge, note }] }] }
 *                      active sections / items only, Dashboard order; revalidated on every use.
 *
 * Dashboard ("إدارة الأسعار", admins only, mounted at /api/admin/pricing):
 *   GET    /                                   everything, inactive included
 *   PUT    /settings                           page texts
 *   POST   /sections                           new section (last)
 *   PUT    /sections/reorder                   { orderedIds }
 *   PATCH  /sections/:id                       any field, isActive activates / deactivates
 *   DELETE /sections/:id                       the section and its items
 *   POST   /sections/:id/items                 new item (last)
 *   PUT    /sections/:id/items/reorder         { orderedIds }
 *   PATCH  /sections/:id/items/:itemId
 *   DELETE /sections/:id/items/:itemId
 */
export const pricingRouter = Router();

pricingRouter.get(
  '/',
  requireClient,
  rl.catalog.ip,
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    ApiResponse.success(res, await pricing.getPublicPricing());
  }),
);

export const adminPricingRouter = Router();

type SectionParams = { id: string };
type ItemParams = { id: string; itemId: string };
const sectionParams = (res: Response) => res.locals.params as SectionParams;
const itemParams = (res: Response) => res.locals.params as ItemParams;
const bySection = validateParams(sectionParamsSchema);
const byItem = validateParams(itemParamsSchema);

/** Items of the price list a "السعر الاسترشادي" can be linked to (services and questionnaire editors). */
adminPricingRouter.get(
  '/options',
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, { options: await listPriceOptions() })),
);
adminPricingRouter.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await pricing.getAdminPricing())),
);
adminPricingRouter.put(
  '/settings',
  validateBody(updatePricingSettingsSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await pricing.updateSettings(req.body), 'تم حفظ نصوص الصفحة')),
);
adminPricingRouter.post(
  '/sections',
  validateBody(createSectionSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await pricing.createSection(req.body), 'تمت إضافة القسم', 201)),
);
adminPricingRouter.put(
  '/sections/reorder',
  validateBody(reorderSectionsSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await pricing.reorderSections(req.body.orderedIds), 'تم حفظ الترتيب')),
);
adminPricingRouter.patch(
  '/sections/:id',
  bySection,
  validateBody(updateSectionSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await pricing.updateSection(sectionParams(res).id, req.body), 'تم حفظ القسم')),
);
adminPricingRouter.delete(
  '/sections/:id',
  bySection,
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, await pricing.deleteSection(sectionParams(res).id), 'تم حذف القسم')),
);
adminPricingRouter.post(
  '/sections/:id/items',
  bySection,
  validateBody(createItemSchema),
  asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, await pricing.createItem(sectionParams(res).id, req.body), 'تمت إضافة البند', 201)),
);
adminPricingRouter.put(
  '/sections/:id/items/reorder',
  bySection,
  validateBody(reorderItemsSchema),
  asyncHandler(async (req: Request, res: Response) =>
    ApiResponse.success(res, await pricing.reorderItems(sectionParams(res).id, req.body.orderedIds), 'تم حفظ الترتيب'),
  ),
);
adminPricingRouter.patch(
  '/sections/:id/items/:itemId',
  byItem,
  validateBody(updateItemSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { id, itemId } = itemParams(res);
    ApiResponse.success(res, await pricing.updateItem(id, itemId, req.body), 'تم حفظ البند');
  }),
);
adminPricingRouter.delete(
  '/sections/:id/items/:itemId',
  byItem,
  asyncHandler(async (_req: Request, res: Response) => {
    const { id, itemId } = itemParams(res);
    ApiResponse.success(res, await pricing.deleteItem(id, itemId), 'تم حذف البند');
  }),
);
