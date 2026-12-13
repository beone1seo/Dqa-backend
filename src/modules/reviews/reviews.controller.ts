import type { Request, Response } from 'express';
import { getAuth } from '../../middlewares/auth.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { sendDocument } from '../documents/documents.controller.js';
import type { UploadedFile } from '../documents/documents.service.js';
import * as admin from './admin-reviews.service.js';
import * as reviews from './reviews.service.js';
import type {
  AdminFileFields,
  AdminFileUpdate,
  AdminListQuery,
  AdminMessageInput,
  AdminOfferInput,
  AdminStatusInput,
  CreateQuestionnaireRequestInput,
  CreateReviewRequestInput,
  CustomerMessageInput,
  ListReviewFilesQuery,
  ListReviewRequestsQuery,
} from './reviews.validation.js';

type Params = { id: string; offerId?: string; fileId?: string };
const params = (res: Response) => res.locals.params as Params;
const userId = (res: Response) => getAuth(res).userId;
const adminId = (res: Response) => res.locals.adminId as string;
const disposition = (res: Response) => ((res.locals.query as { disposition?: 'inline' | 'attachment' } | undefined)?.disposition ?? 'attachment');

// ---------------------------------------------------------------- customer

export async function create(req: Request, res: Response) {
  const result = await reviews.createRequest(userId(res), req.body as CreateReviewRequestInput);
  if (result.created) ApiResponse.created(res, { request: result.request }, 'تم إرسال طلب المراجعة');
  else ApiResponse.success(res, { request: result.request }, 'تم إرسال طلب المراجعة');
}

export async function createFromQuestionnaire(req: Request, res: Response) {
  const result = await reviews.createQuestionnaireRequest(userId(res), req.body as CreateQuestionnaireRequestInput);
  ApiResponse.success(res, { request: result.request }, 'تم تسجيل طلبك بنجاح، فريق دقة هيتواصل معاك.', result.created ? 201 : 200);
}

export async function list(_req: Request, res: Response) {
  ApiResponse.success(res, await reviews.listRequests(userId(res), res.locals.query as ListReviewRequestsQuery));
}

export async function summary(_req: Request, res: Response) {
  ApiResponse.success(res, await reviews.getSummary(userId(res)));
}

export async function profileDefaults(_req: Request, res: Response) {
  ApiResponse.success(res, await reviews.getProfileDefaults(userId(res)));
}

export async function files(_req: Request, res: Response) {
  ApiResponse.success(res, await reviews.listVisibleFiles(userId(res), res.locals.query as ListReviewFilesQuery));
}

export async function getOne(_req: Request, res: Response) {
  ApiResponse.success(res, await reviews.getRequest(userId(res), params(res).id));
}

export async function addDocuments(req: Request, res: Response) {
  const { documents } = req.body as { documents: CreateReviewRequestInput['documents'] };
  ApiResponse.success(res, await reviews.addDocuments(userId(res), params(res).id, documents), 'تمت إضافة المستندات إلى الطلب');
}

export async function message(req: Request, res: Response) {
  ApiResponse.success(res, await reviews.sendMessage(userId(res), params(res).id, req.body as CustomerMessageInput), 'تم إرسال ردك إلى فريق دقة');
}

export async function acceptOffer(_req: Request, res: Response) {
  const { id, offerId } = params(res);
  ApiResponse.success(res, await reviews.decideOffer(userId(res), id, offerId!, 'accepted'), 'تم قبول عرض السعر، وسيتواصل معك فريق دقة');
}

export async function rejectOffer(req: Request, res: Response) {
  const { id, offerId } = params(res);
  const { reason } = req.body as { reason?: string };
  ApiResponse.success(res, await reviews.decideOffer(userId(res), id, offerId!, 'rejected', reason), 'تم تسجيل رفضك لعرض السعر');
}

export async function file(_req: Request, res: Response) {
  const { id, fileId } = params(res);
  await sendDocument(res, await reviews.openCustomerFile(userId(res), id, fileId!), disposition(res));
}

// ---------------------------------------------------------------- admin

export async function adminList(_req: Request, res: Response) {
  ApiResponse.success(res, await admin.listRequests(adminId(res), res.locals.query as AdminListQuery));
}

export async function adminReviewers(_req: Request, res: Response) {
  ApiResponse.success(res, await admin.listReviewers());
}

export async function adminGet(_req: Request, res: Response) {
  ApiResponse.success(res, await admin.getRequest(params(res).id));
}

export async function adminEvents(_req: Request, res: Response) {
  const { page, limit } = res.locals.query as { page: number; limit: number };
  ApiResponse.success(res, await admin.listEvents(params(res).id, page, limit));
}

export async function adminStatus(req: Request, res: Response) {
  ApiResponse.success(res, await admin.changeStatus(adminId(res), params(res).id, req.body as AdminStatusInput), 'تم تحديث حالة الطلب');
}

export async function adminAssign(req: Request, res: Response) {
  const { adminId: target } = req.body as { adminId: string | null };
  ApiResponse.success(res, await admin.assign(adminId(res), params(res).id, target), 'تم تحديث المراجع المسؤول');
}

export async function adminMessage(req: Request, res: Response) {
  ApiResponse.success(res, await admin.sendMessage(adminId(res), params(res).id, req.body as AdminMessageInput), 'تم إرسال الرسالة للعميل');
}

export async function adminNote(req: Request, res: Response) {
  ApiResponse.success(res, await admin.addNote(adminId(res), params(res).id, (req.body as { body: string }).body), 'تم حفظ الملاحظة الداخلية');
}

export async function adminOffer(req: Request, res: Response) {
  ApiResponse.success(res, await admin.sendOffer(adminId(res), params(res).id, req.body as AdminOfferInput), 'تم إرسال عرض السعر للعميل');
}

export async function adminUploadFile(req: Request, res: Response) {
  const result = await admin.uploadFile(adminId(res), params(res).id, req.body as AdminFileFields, req.file as UploadedFile | undefined);
  ApiResponse.created(res, result, 'تم رفع الملف');
}

export async function adminUpdateFile(req: Request, res: Response) {
  const { id, fileId } = params(res);
  ApiResponse.success(res, await admin.updateFile(adminId(res), id, fileId!, req.body as AdminFileUpdate), 'تم تحديث الملف');
}

export async function adminFile(_req: Request, res: Response) {
  const { id, fileId } = params(res);
  await sendDocument(res, await admin.openAdminFile(id, fileId!), disposition(res));
}
