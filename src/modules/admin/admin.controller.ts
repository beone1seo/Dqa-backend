import type { Request, Response } from 'express';
import { getAuth } from '../../middlewares/auth.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import * as campaigns from '../notifications/campaign.service.js';
import type { CreateCampaignInput, ListCampaignsQuery, SendCampaignInput, UpdateCampaignInput } from '../notifications/campaign.validation.js';
import * as seo from '../seo/seo.service.js';
import type { SaveSeoPageInput } from '../seo/seo.validation.js';
import { SERVICE_ICONS } from '../catalog/service-icons.js';
import * as services from '../catalog/services.service.js';
import type { CreateServiceInput, ReorderServicesInput, UpdateServiceInput } from '../catalog/services.validation.js';
import * as healthCheck from '../health-check/health-check.service.js';
import type { CreateQuestionInput, ReorderQuestionsInput, UpdateQuestionInput, UpdateSettingsInput } from '../health-check/health-check.validation.js';
import { sendDocument } from '../documents/documents.controller.js';
import type { AdminCustomerDocumentsQuery, AdminCustomersQuery, DocumentFileQuery } from '../documents/documents.validation.js';
import * as adminDocuments from './admin-documents.service.js';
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

export async function restoreServiceSeoDefaults(_req: Request, res: Response) {
  ApiResponse.success(res, { service: await services.restoreServiceSeoDefaults(idParam(res)) }, 'تمت استعادة إعدادات SEO الافتراضية');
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

// ---------------------------------------------------------------- customer documents (read-only)
export async function documentsSummary(_req: Request, res: Response) {
  ApiResponse.success(res, await adminDocuments.getDocumentsSummary());
}

export async function documentCustomers(_req: Request, res: Response) {
  ApiResponse.success(res, await adminDocuments.listDocumentCustomers(res.locals.query as AdminCustomersQuery));
}

export async function customerDocuments(_req: Request, res: Response) {
  ApiResponse.success(res, await adminDocuments.getCustomerDocuments(res.locals.query as AdminCustomerDocumentsQuery));
}

export async function documentCustomer(_req: Request, res: Response) {
  ApiResponse.success(res, { customer: await adminDocuments.getDocumentCustomer(idParam(res)) });
}

export async function documentFile(_req: Request, res: Response) {
  const { disposition } = res.locals.query as DocumentFileQuery;
  const adminId = String(res.locals.adminId);
  await sendDocument(res, await adminDocuments.openDocumentForAdmin(adminId, idParam(res)), disposition);
}

// ---------------------------------------------------------------- notification campaigns
const adminIdOf = (res: Response) => getAuth(res).userId;

export function campaignConfig(_req: Request, res: Response) {
  ApiResponse.success(res, campaigns.getCampaignConfig());
}

export async function listCampaigns(_req: Request, res: Response) {
  ApiResponse.success(res, await campaigns.listCampaigns(res.locals.query as ListCampaignsQuery));
}

export async function getCampaign(_req: Request, res: Response) {
  ApiResponse.success(res, { campaign: await campaigns.getCampaign(idParam(res)) });
}

export async function createCampaign(req: Request, res: Response) {
  const campaign = await campaigns.createCampaign(req.body as CreateCampaignInput, adminIdOf(res));
  ApiResponse.created(res, { campaign }, 'تم حفظ المسودة');
}

export async function updateCampaign(req: Request, res: Response) {
  ApiResponse.success(res, { campaign: await campaigns.updateCampaign(idParam(res), req.body as UpdateCampaignInput) }, 'تم حفظ المسودة');
}

export async function deleteCampaign(_req: Request, res: Response) {
  ApiResponse.success(res, await campaigns.deleteCampaign(idParam(res)), 'تم حذف المسودة');
}

export async function sendCampaign(req: Request, res: Response) {
  const result = await campaigns.sendCampaign(idParam(res), req.body as SendCampaignInput, adminIdOf(res));
  ApiResponse.success(res, result, result.alreadySent ? 'تم إرسال هذا الإشعار بالفعل' : 'جارٍ إرسال الإشعار');
}

// ---------------------------------------------------------------- SEO
const seoKeyParam = (res: Response) => (res.locals.params as { key: string }).key;

export async function listSeoPages(_req: Request, res: Response) {
  ApiResponse.success(res, await seo.listAdminSeoPages());
}

export async function saveSeoPage(req: Request, res: Response) {
  ApiResponse.success(res, { page: await seo.saveSeoPage(seoKeyParam(res), req.body as SaveSeoPageInput, adminIdOf(res)) }, 'تم حفظ إعدادات SEO');
}

export async function restoreSeoDefaults(_req: Request, res: Response) {
  ApiResponse.success(res, { page: await seo.restoreSeoDefaults(seoKeyParam(res)) }, 'تمت العودة للوضع الافتراضي');
}

export async function resetSeoPage(_req: Request, res: Response) {
  ApiResponse.success(res, await seo.resetSeoPage(seoKeyParam(res)), 'تمت استعادة الإعدادات الافتراضية');
}
