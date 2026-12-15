import { Router, type Request, type Response } from 'express';
import { annotateAudit, getAdminAccessOf } from '../../middlewares/admin.middleware.js';
import { getAuth, requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { getRequestId } from '../../middlewares/request-context.middleware.js';
import { requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import * as service from './admin-access.service.js';
import {
  accountSearchSchema,
  idParamsSchema,
  invitationParamsSchema,
  invitationsQuerySchema,
  inviteSchema,
  logsQuerySchema,
  lookupSchema,
  respondSchema,
  roleSchema,
  roleUpdateSchema,
  updateAdminSchema,
  type InviteInput,
  type LogsQuery,
  type RoleInput,
  type RoleUpdateInput,
  type UpdateAdminInput,
} from './admin-access.validation.js';

/**
 * Dashboard "إدارة المسؤولين والصلاحيات" and "Logs" (mounted inside /api/admin: requireClient,
 * requireAuth, requireAdmin and requireJson already applied; each route's permission is in
 * admin-policy.ts). The Logs API is read-only: there is no route that edits or deletes an entry.
 */
export const adminAccessRouter = Router();

const id = (res: Response) => (res.locals.params as { id: string }).id;

adminAccessRouter.get(
  '/access/me',
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, service.myAccess(getAdminAccessOf(res)))),
);
adminAccessRouter.get(
  '/access/catalog',
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, service.catalog())),
);

adminAccessRouter.get(
  '/access/admins',
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, { admins: await service.listAdmins(getAdminAccessOf(res)) })),
);
adminAccessRouter.patch(
  '/access/admins/:id',
  validateParams(idParamsSchema),
  validateBody(updateAdminSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const access = getAdminAccessOf(res);
    const result = await service.updateAdmin(access, id(res), req.body as UpdateAdminInput, access);
    annotateAudit(res, result.audit);
    ApiResponse.success(res, { admin: result.admin }, 'تم تحديث صلاحيات المسؤول');
  }),
);
adminAccessRouter.post(
  '/access/admins/:id/deactivate',
  validateParams(idParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    annotateAudit(res, (await service.setAdminActive(getAdminAccessOf(res), id(res), false)).audit);
    ApiResponse.success(res, null, 'تم إيقاف المسؤول');
  }),
);
adminAccessRouter.post(
  '/access/admins/:id/activate',
  validateParams(idParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    annotateAudit(res, (await service.setAdminActive(getAdminAccessOf(res), id(res), true)).audit);
    ApiResponse.success(res, null, 'تم تفعيل المسؤول');
  }),
);
adminAccessRouter.delete(
  '/access/admins/:id',
  validateParams(idParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    annotateAudit(res, (await service.removeAdmin(getAdminAccessOf(res), id(res))).audit);
    ApiResponse.success(res, null, 'تمت إزالة صلاحية الوصول للوحة التحكم');
  }),
);

adminAccessRouter.post(
  '/access/lookup',
  validateBody(lookupSchema),
  asyncHandler(async (req: Request, res: Response) => {
    ApiResponse.success(res, await service.lookupAccount(getAdminAccessOf(res), (req.body as { email: string }).email));
  }),
);
adminAccessRouter.post(
  '/access/search',
  validateBody(accountSearchSchema),
  asyncHandler(async (req: Request, res: Response) => {
    ApiResponse.success(res, await service.searchAccounts(getAdminAccessOf(res), (req.body as { query: string }).query));
  }),
);
adminAccessRouter.get(
  '/access/invitations',
  validateQuery(invitationsQuerySchema),
  asyncHandler(async (_req: Request, res: Response) => {
    ApiResponse.success(res, { invitations: await service.listInvitations((res.locals.query as { status: string }).status) });
  }),
);
adminAccessRouter.post(
  '/access/invitations',
  validateBody(inviteSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await service.createInvitation(getAdminAccessOf(res), req.body as InviteInput);
    annotateAudit(res, result.audit);
    ApiResponse.created(res, { invitation: result.invitation }, 'تم إرسال الدعوة');
  }),
);
adminAccessRouter.post(
  '/access/invitations/:id/revoke',
  validateParams(idParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    annotateAudit(res, (await service.revokeInvitation(getAdminAccessOf(res), id(res))).audit);
    ApiResponse.success(res, null, 'تم إلغاء الدعوة');
  }),
);

adminAccessRouter.get(
  '/access/roles',
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, { roles: await service.listRoles() })),
);
adminAccessRouter.post(
  '/access/roles',
  validateBody(roleSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await service.createRole(getAdminAccessOf(res), req.body as RoleInput);
    annotateAudit(res, result.audit);
    ApiResponse.created(res, { role: result.role }, 'تم إنشاء الدور');
  }),
);
adminAccessRouter.patch(
  '/access/roles/:id',
  validateParams(idParamsSchema),
  validateBody(roleUpdateSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await service.updateRole(getAdminAccessOf(res), id(res), req.body as RoleUpdateInput);
    annotateAudit(res, result.audit);
    ApiResponse.success(res, { role: result.role }, 'تم تحديث الدور');
  }),
);
adminAccessRouter.delete(
  '/access/roles/:id',
  validateParams(idParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    annotateAudit(res, (await service.deleteRole(id(res))).audit);
    ApiResponse.success(res, null, 'تم حذف الدور');
  }),
);

adminAccessRouter.get(
  '/logs',
  validateQuery(logsQuerySchema),
  asyncHandler(async (_req: Request, res: Response) => {
    const query = res.locals.query as LogsQuery;
    const [list, filters] = await Promise.all([service.listLogs(query), query.page === 1 ? service.logFilters() : Promise.resolve(null)]);
    ApiResponse.success(res, { ...list, ...(filters && { filters }) });
  }),
);
adminAccessRouter.get(
  '/logs/:id',
  validateParams(idParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => ApiResponse.success(res, { log: await service.getLog(id(res)) })),
);

/**
 * The invited account's side (/api/admin-invitations): any signed-in account opens and answers
 * its own invitation; another account's reference answers 404 like an unknown one.
 */
export const adminInvitationsRouter = Router();
adminInvitationsRouter.use(requireClient, rl.profileWrites.ip, requireAuth, (_req: Request, res: Response, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});

adminInvitationsRouter.get(
  '/:reference',
  validateParams(invitationParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    const { reference } = res.locals.params as { reference: string };
    ApiResponse.success(res, { invitation: await service.getInvitationForUser(getAuth(res).userId, reference) });
  }),
);
adminInvitationsRouter.post(
  '/:reference/respond',
  requireJson,
  validateParams(invitationParamsSchema),
  validateBody(respondSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { reference } = res.locals.params as { reference: string };
    const { decision } = req.body as { decision: 'accept' | 'reject' };
    const result = await service.respondToInvitation(getAuth(res).userId, reference, decision, {
      requestId: getRequestId(res) ?? '',
      path: req.baseUrl,
    });
    ApiResponse.success(res, result, decision === 'accept' ? 'تم قبول الدعوة، يمكنك الآن فتح لوحة التحكم' : 'تم رفض الدعوة');
  }),
);
