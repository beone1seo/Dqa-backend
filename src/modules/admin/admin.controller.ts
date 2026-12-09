import type { Request, Response } from 'express';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { SERVICE_ICONS } from '../catalog/service-icons.js';
import * as services from '../catalog/services.service.js';
import type { CreateServiceInput, ReorderServicesInput, UpdateServiceInput } from '../catalog/services.validation.js';
import * as healthCheck from '../health-check/health-check.service.js';
import type { CreateQuestionInput, ReorderQuestionsInput, UpdateQuestionInput, UpdateSettingsInput } from '../health-check/health-check.validation.js';
import { getOverview } from './admin-overview.service.js';
import * as users from './admin-users.service.js';
import type { ListUsersQuery } from './admin.validation.js';

const idParam = (res: Response) => (res.locals.params as { id: string }).id;
const forceQuery = (res: Response) => Boolean((res.locals.query as { force?: boolean } | undefined)?.force);

// ---------------------------------------------------------------- overview & meta
export async function overview(_req: Request, res: Response) {
  ApiResponse.success(res, await getOverview());
}

export function icons(_req: Request, res: Response) {
  ApiResponse.success(res, { icons: SERVICE_ICONS });
}

// ---------------------------------------------------------------- services
export async function listServices(_req: Request, res: Response) {
  ApiResponse.success(res, { services: await services.listAdminServices() });
}

export async function getService(_req: Request, res: Response) {
  ApiResponse.success(res, { service: await services.getAdminService(idParam(res)) });
}

export async function createService(req: Request, res: Response) {
  ApiResponse.created(res, { service: await services.createService(req.body as CreateServiceInput) }, 'تمت إضافة الخدمة');
}

export async function updateService(req: Request, res: Response) {
  ApiResponse.success(res, { service: await services.updateService(idParam(res), req.body as UpdateServiceInput) }, 'تم حفظ الخدمة');
}

export async function reorderServices(req: Request, res: Response) {
  await services.reorderServices(req.body as ReorderServicesInput);
  ApiResponse.success(res, null, 'تم حفظ الترتيب');
}

export async function serviceDeletionImpact(_req: Request, res: Response) {
  ApiResponse.success(res, await services.getDeletionImpact(idParam(res)));
}

export async function deleteService(_req: Request, res: Response) {
  ApiResponse.success(res, await services.deleteService(idParam(res), forceQuery(res)), 'تم حذف الخدمة');
}

// ---------------------------------------------------------------- health check
export async function getHealthCheck(_req: Request, res: Response) {
  ApiResponse.success(res, await healthCheck.getAdminHealthCheck());
}

export async function updateHealthCheckSettings(req: Request, res: Response) {
  ApiResponse.success(res, { settings: await healthCheck.updateSettings(req.body as UpdateSettingsInput) }, 'تم حفظ الإعدادات');
}

export async function createQuestion(req: Request, res: Response) {
  ApiResponse.created(res, { question: await healthCheck.createQuestion(req.body as CreateQuestionInput) }, 'تمت إضافة السؤال');
}

export async function updateQuestion(req: Request, res: Response) {
  ApiResponse.success(res, { question: await healthCheck.updateQuestion(idParam(res), req.body as UpdateQuestionInput) }, 'تم حفظ السؤال');
}

export async function reorderQuestions(req: Request, res: Response) {
  await healthCheck.reorderQuestions(req.body as ReorderQuestionsInput);
  ApiResponse.success(res, null, 'تم حفظ الترتيب');
}

export async function questionDeletionImpact(_req: Request, res: Response) {
  ApiResponse.success(res, await healthCheck.getQuestionDeletionImpact(idParam(res)));
}

export async function deleteQuestion(_req: Request, res: Response) {
  ApiResponse.success(res, await healthCheck.deleteQuestion(idParam(res), forceQuery(res)), 'تم حذف السؤال');
}

// ---------------------------------------------------------------- users
export async function listUsers(_req: Request, res: Response) {
  ApiResponse.success(res, await users.listUsers(res.locals.query as ListUsersQuery));
}

export async function userDetails(_req: Request, res: Response) {
  const { email } = res.locals.query as { email: string };
  ApiResponse.success(res, { user: await users.getUserDetails(email) });
}
