import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { createLogger, serializeError } from '../../utils/logger.js';
import { ServiceModel } from '../catalog/service.model.js';
import { CustomerDocumentModel, PUBLIC_DOCUMENT_FIELDS } from '../documents/document.model.js';
import { openDocumentFile } from '../documents/document-storage.js';
import { isDuplicateKey } from '../notifications/notification.publisher.js';
import { resolveAnswers } from '../questionnaires/questionnaire.service.js';
import { UserModel } from '../users/user.model.js';
import { notifyAdmins, notifyCustomer } from './review-notifications.js';
import { ReviewEventModel, ReviewFileModel, ReviewMessageModel, ReviewOfferModel } from './review-records.model.js';
import { nextRequestNumber, ReviewRequestModel, type ReviewRequest } from './review-request.model.js';
import {
  CUSTOMER_DOCUMENTS_ALLOWED,
  CUSTOMER_EVENT_TYPES,
  isClosed,
  MAX_OPEN_REQUESTS_PER_USER,
  REVIEW_MAX_DOCUMENTS,
  REVIEW_STATUSES,
  type ReviewEventType,
  type ReviewStatus,
} from './review.constants.js';
import type { AttachmentInput, CreateQuestionnaireRequestInput, CreateReviewRequestInput, CustomerMessageInput, ListReviewFilesQuery, ListReviewRequestsQuery } from './reviews.validation.js';
import {
  answersView,
  attachedDocumentView,
  customerActions,
  customerEventView,
  customerMessageView,
  fileView,
  offerView,
  profileView,
  requestSummaryView,
} from './reviews.views.js';

/**
 * Customer side of review requests. Isolation: every query is scoped by `owner` = the verified
 * session's user id, so another customer's request, offer or file behaves exactly like one that
 * does not exist (404). Customers can only: create a request, add their own documents, reply,
 * and accept / reject the open quotation. They never set a status, a price or an owner.
 */

const log = createLogger('reviews');

export const oid = (value: string | Types.ObjectId) => new Types.ObjectId(value.toString());

export const requestNotFound = () => ApiError.notFound('طلب المراجعة غير موجود', { code: 'REVIEW_REQUEST_NOT_FOUND' });
const statusChanged = () =>
  ApiError.conflict('تم تحديث حالة الطلب للتو، يرجى تحديث الصفحة والمحاولة مرة أخرى', { code: 'REVIEW_REQUEST_STATUS_CHANGED' });

/** Small, non-sensitive audit details. */
export interface ReviewEventData {
  offerVersion?: number;
  documentCount?: number;
  fileId?: Types.ObjectId;
  fileKind?: string;
  fileName?: string;
  visible?: boolean;
  assignedTo?: Types.ObjectId;
}

/** Copy of `value` without undefined properties (optional fields are omitted, not stored as null). */
export function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** Appends an audit event. Never throws: a failed audit write is logged, the action already happened. */
export async function recordEvent(event: {
  request: Types.ObjectId;
  owner: Types.ObjectId;
  type: ReviewEventType;
  actorRole: 'customer' | 'admin';
  actor: Types.ObjectId;
  fromStatus?: ReviewStatus;
  toStatus?: ReviewStatus;
  data?: ReviewEventData;
}): Promise<string> {
  const id = new Types.ObjectId();
  try {
    await ReviewEventModel.create(compact({ _id: id, ...event }) as never);
  } catch (error) {
    log.error('Review audit event could not be stored', { type: event.type, requestId: event.request.toString(), error: serializeError(error).message });
  }
  return id.toString();
}

/**
 * The customer's own documents among `items`, in the given order. Any id that is not one of the
 * customer's documents gives the same 404 as a missing document (no information about others).
 */
async function ownedDocuments(owner: Types.ObjectId, items: AttachmentInput[]): Promise<Types.ObjectId[]> {
  const ids = items.map((item) => oid(item.id));
  const found = await CustomerDocumentModel.countDocuments({ _id: { $in: ids }, owner });
  if (found !== ids.length) {
    throw ApiError.notFound('أحد المستندات المختارة غير موجود أو تم حذفه', { code: 'DOCUMENT_NOT_FOUND', errors: { documents: 'أحد المستندات المختارة غير موجود أو تم حذفه' } });
  }
  return ids;
}

const attachmentsOf = (items: AttachmentInput[], stage: 'initial' | 'additional', at: Date) =>
  items.map((item) => ({ document: oid(item.id), stage, addedAt: at, ...(item.note ? { note: item.note } : {}) }));

export async function serviceSnapshot(serviceId: string): Promise<NonNullable<ReviewRequest['service']>> {
  const service = await ServiceModel.findOne({ _id: oid(serviceId), isActive: true }, { title: 1, slug: 1, ancestors: 1 }).lean();
  if (!service) throw ApiError.validation({ serviceId: 'الخدمة غير موجودة أو غير متاحة' }, 'الخدمة غير موجودة');
  const ancestors = service.ancestors?.length ? await ServiceModel.find({ _id: { $in: service.ancestors } }, { slug: 1 }).lean() : [];
  const slugs = new Map(ancestors.map((node) => [node._id.toString(), node.slug]));
  const path = [...(service.ancestors ?? []).map((id) => slugs.get(id.toString()) ?? ''), service.slug].filter(Boolean).join('/');
  return { id: service._id, title: service.title, path };
}

// ---------------------------------------------------------------- create

/** A document review request: at least one document, optionally about a service. */
export const createRequest = (userId: string, input: CreateReviewRequestInput) =>
  submitRequest(userId, input, async (owner, now) => {
    await ownedDocuments(owner, input.documents);
    const service = input.serviceId ? await serviceSnapshot(input.serviceId) : undefined;
    return {
      ...(service && { service }),
      ...(input.noticeReceivedAt && { noticeReceivedAt: input.noticeReceivedAt }),
      documents: attachmentsOf(input.documents, 'initial', now),
    };
  });

/** A service request from a completed questionnaire: the path is checked and stored by the server. */
export const createQuestionnaireRequest = (userId: string, input: CreateQuestionnaireRequestInput) =>
  submitRequest(userId, input, async () => {
    const answers = await resolveAnswers(input.serviceId, input.answers, input.contactPreference);
    return { source: 'questionnaire', service: await serviceSnapshot(input.serviceId), answers };
  });

type SubmissionFields = Pick<CreateReviewRequestInput, 'clientKey' | 'contactPreference' | 'profile' | 'description'>;

/** Shared creation: idempotency, limits, the atomic write, the audit event and the notifications. */
async function submitRequest(userId: string, input: SubmissionFields, details: (owner: Types.ObjectId, now: Date) => Promise<Record<string, unknown>>) {
  const owner = oid(userId);

  // Idempotency: the same submission (retry, double tap) returns the request already created.
  const existing = await ReviewRequestModel.findOne({ owner, clientKey: input.clientKey }).lean();
  if (existing) return { request: requestSummaryView(existing), created: false };

  if (!(await UserModel.exists({ _id: owner }))) throw ApiError.unauthorized('الحساب غير موجود، يرجى تسجيل الدخول مرة أخرى', { code: 'ACCOUNT_NOT_FOUND' });
  const open = await ReviewRequestModel.countDocuments({ owner, status: { $ne: 'completed' } });
  if (open >= MAX_OPEN_REQUESTS_PER_USER) {
    throw ApiError.conflict(`لديك ${MAX_OPEN_REQUESTS_PER_USER} طلبات مفتوحة. انتظر انتهاء أحدها لإرسال طلب جديد`, { code: 'REVIEW_REQUEST_LIMIT_REACHED' });
  }

  const now = new Date();
  const specific = await details(owner, now);
  const number = await nextRequestNumber(now);

  let request: ReviewRequest;
  try {
    // One atomic write: the request and all its document references.
    const created = await ReviewRequestModel.create({
      ...specific,
      number,
      owner,
      clientKey: input.clientKey,
      description: input.description ?? '',
      contactPreference: input.contactPreference,
      profile: compact(input.profile) as ReviewRequest['profile'],
      status: 'submitted',
      statusChangedAt: now,
      submittedAt: now,
      lastCustomerActivityAt: now,
    });
    request = created.toObject() as ReviewRequest;
  } catch (error) {
    if (isDuplicateKey(error)) {
      const again = await ReviewRequestModel.findOne({ owner, clientKey: input.clientKey }).lean();
      if (again) return { request: requestSummaryView(again), created: false };
    }
    throw error;
  }

  const eventId = await recordEvent({
    request: request._id,
    owner,
    type: 'created',
    actorRole: 'customer',
    actor: owner,
    toStatus: 'submitted',
    ...(request.documents.length && { data: { documentCount: request.documents.length } }),
  });
  notifyCustomer(request, 'review_request_submitted', `review:${eventId}`);
  notifyAdmins(request, 'review_request_submitted', `review:${eventId}`);
  return { request: requestSummaryView(request), created: true };
}

// ---------------------------------------------------------------- read

export async function listRequests(userId: string, query: ListReviewRequestsQuery) {
  const filter: Record<string, unknown> = { owner: oid(userId) };
  if (query.status) filter.status = query.status;
  const [total, rows] = await Promise.all([
    ReviewRequestModel.countDocuments(filter),
    ReviewRequestModel.find(filter, { clientKey: 0, profile: 0, assignedAdmin: 0, answers: 0 })
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);
  return { items: rows.map(requestSummaryView), page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) };
}

export async function getSummary(userId: string) {
  const rows = await ReviewRequestModel.aggregate<{ _id: ReviewStatus; count: number }>([
    { $match: { owner: oid(userId) } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const byStatus = Object.fromEntries(REVIEW_STATUSES.map((s) => [s, 0])) as Record<ReviewStatus, number>;
  for (const row of rows) byStatus[row._id] = row.count;
  const visibleFiles = await ReviewFileModel.countDocuments({ owner: oid(userId), customerVisible: true });
  return {
    total: rows.reduce((sum, row) => sum + row.count, 0),
    byStatus,
    open: REVIEW_STATUSES.filter((s) => s !== 'completed' && s !== 'rejected').reduce((sum, s) => sum + byStatus[s], 0),
    actionRequired: byStatus.info_required + byStatus.offer_sent,
    files: visibleFiles,
  };
}

/** Values to prefill the request form: the last request's details, then the customer's saved profile. */
export async function getProfileDefaults(userId: string) {
  const owner = oid(userId);
  const [user, last] = await Promise.all([
    UserModel.findById(owner, { firstName: 1, secondName: 1, thirdName: 1, phone: 1, annualTransactionVolume: 1, profile: 1 }).lean(),
    ReviewRequestModel.findOne({ owner }, { profile: 1, contactPreference: 1 }).sort({ createdAt: -1 }).lean(),
  ]);
  if (!user) throw ApiError.unauthorized('الحساب غير موجود، يرجى تسجيل الدخول مرة أخرى', { code: 'ACCOUNT_NOT_FOUND' });
  const previous = last?.profile;
  const saved = user.profile;
  return {
    profile: {
      fullName: previous?.fullName ?? [user.firstName, user.secondName, user.thirdName].filter(Boolean).join(' '),
      companyRole: previous?.companyRole ?? saved?.companyRole ?? null,
      phone: previous?.phone ?? user.phone,
      governorate: previous?.governorate ?? (saved?.headquarters ?? '').slice(0, 60),
      area: previous?.area ?? '',
      companyName: previous?.companyName ?? saved?.companyName ?? '',
      businessActivity: previous?.businessActivity ?? '',
      taxOffice: previous?.taxOffice ?? saved?.taxOffice ?? '',
      legalEntity: previous?.legalEntity ?? saved?.legalEntity ?? null,
      transactionVolume: previous?.transactionVolume ?? user.annualTransactionVolume ?? null,
      accountingStatus: previous?.accountingStatus ?? saved?.accountingStatus ?? null,
    },
    contactPreference: last?.contactPreference ?? null,
  };
}

async function ownedRequest(userId: string, id: string) {
  const request = await ReviewRequestModel.findOne({ _id: oid(id), owner: oid(userId) }, { clientKey: 0, assignedAdmin: 0 }).lean();
  if (!request) throw requestNotFound();
  return request;
}

/** Full request for its owner: no internal note, internal event, hidden file or admin identity. */
export async function getRequest(userId: string, id: string) {
  const request = await ownedRequest(userId, id);
  const owner = request.owner;
  const [documents, messages, offers, files, events] = await Promise.all([
    CustomerDocumentModel.find({ _id: { $in: request.documents.map((a) => a.document) }, owner }, PUBLIC_DOCUMENT_FIELDS).lean(),
    ReviewMessageModel.find({ request: request._id, owner, visibility: 'customer' }).sort({ createdAt: 1, _id: 1 }).limit(500).lean(),
    ReviewOfferModel.find({ request: request._id, owner }).sort({ version: -1 }).lean(),
    ReviewFileModel.find({ request: request._id, owner, customerVisible: true }, { storageKey: 0, sha256: 0, uploadedBy: 0 }).sort({ createdAt: 1 }).lean(),
    ReviewEventModel.find({ request: request._id, owner, type: { $in: CUSTOMER_EVENT_TYPES } }).sort({ createdAt: 1, _id: 1 }).limit(500).lean(),
  ]);
  const byId = new Map(documents.map((doc) => [doc._id.toString(), doc]));
  const fileViews = new Map(files.map((file) => [file._id.toString(), fileView(file)]));
  // File events reveal a hidden file's name only once it is visible.
  const visibleFileIds = new Set(fileViews.keys());
  return {
    request: { ...requestSummaryView(request), profile: profileView(request.profile), actions: customerActions(request) },
    answers: answersView(request.answers),
    documents: request.documents.flatMap((attachment) => {
      const doc = byId.get(attachment.document.toString());
      return doc ? [attachedDocumentView(doc, attachment)] : [];
    }),
    messages: messages.map(customerMessageView),
    offers: offers.map((offer) => offerView(offer, fileViews)),
    files: [...fileViews.values()],
    timeline: events
      .filter((event) => event.type !== 'file_visibility_changed' || (event.data?.visible && event.data.fileId && visibleFileIds.has(event.data.fileId.toString())))
      .map(customerEventView),
  };
}

/** DQA files made available to the customer, across all their requests (newest first). */
export async function listVisibleFiles(userId: string, query: ListReviewFilesQuery) {
  const filter = { owner: oid(userId), customerVisible: true };
  const [total, files] = await Promise.all([
    ReviewFileModel.countDocuments(filter),
    ReviewFileModel.find(filter, { storageKey: 0, sha256: 0, uploadedBy: 0 })
      .sort({ visibleSince: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);
  const requests = await ReviewRequestModel.find({ _id: { $in: [...new Set(files.map((f) => f.request.toString()))].map(oid) }, owner: filter.owner }, { number: 1 }).lean();
  const numbers = new Map(requests.map((r) => [r._id.toString(), r.number]));
  return {
    items: files.map((file) => ({ ...fileView(file), request: { id: file.request.toString(), number: numbers.get(file.request.toString()) ?? '' } })),
    page: query.page,
    limit: query.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
  };
}

// ---------------------------------------------------------------- customer actions

/** Adds the customer's documents to a request that is still being reviewed. */
export async function addDocuments(userId: string, id: string, items: AttachmentInput[]) {
  const request = await ownedRequest(userId, id);
  const status = request.status as ReviewStatus;
  if (!CUSTOMER_DOCUMENTS_ALLOWED.includes(status)) {
    throw ApiError.conflict('لا يمكن إضافة مستندات إلى هذا الطلب في حالته الحالية', { code: 'REVIEW_REQUEST_LOCKED' });
  }
  const attached = await pushDocuments(request, items, { lastCustomerActivityAt: new Date() }, { status: { $in: CUSTOMER_DOCUMENTS_ALLOWED } });
  const eventId = await recordEvent({ request: request._id, owner: request.owner, type: 'documents_added', actorRole: 'customer', actor: request.owner, data: { documentCount: attached } });
  notifyAdmins(request, 'review_request_customer_replied', `review:${eventId}`);
  return getRequest(userId, id);
}

/**
 * Atomically appends documents (skipping ones already attached) under `guard` conditions. Returns
 * how many were added. 409 when nothing new, too many documents, or the request changed meanwhile.
 */
async function pushDocuments(
  request: { _id: Types.ObjectId; owner: Types.ObjectId; documents: { document: Types.ObjectId }[] },
  items: AttachmentInput[],
  set: Record<string, unknown>,
  guard: Record<string, unknown>,
  extra: { status?: ReviewStatus } = {},
): Promise<number> {
  const already = new Set(request.documents.map((a) => a.document.toString()));
  const fresh = items.filter((item) => !already.has(item.id));
  if (items.length && !fresh.length) throw ApiError.conflict('المستندات المختارة مرفقة بالطلب بالفعل', { code: 'DOCUMENTS_ALREADY_ATTACHED' });
  if (fresh.length) await ownedDocuments(request.owner, fresh);
  if (request.documents.length + fresh.length > REVIEW_MAX_DOCUMENTS) {
    throw ApiError.conflict(`يمكن إرفاق ${REVIEW_MAX_DOCUMENTS} مستنداً كحد أقصى بالطلب الواحد`, { code: 'REVIEW_REQUEST_DOCUMENT_LIMIT' });
  }
  const ids = fresh.map((item) => oid(item.id));
  const update: Record<string, unknown> = { $set: { ...set, ...(extra.status && { status: extra.status, statusChangedAt: new Date() }) } };
  if (fresh.length) update.$push = { documents: { $each: attachmentsOf(fresh, 'additional', new Date()) } };
  const updated = await ReviewRequestModel.findOneAndUpdate(
    {
      _id: request._id,
      owner: request.owner,
      ...guard,
      ...(ids.length && { 'documents.document': { $nin: ids } }),
      $expr: { $lte: [{ $size: '$documents' }, REVIEW_MAX_DOCUMENTS - fresh.length] },
    },
    update,
    { projection: { _id: 1 } },
  ).lean();
  if (!updated) throw statusChanged();
  return fresh.length;
}

/**
 * A customer message (optionally with more documents). Answering an information request moves the
 * request back to `submitted`, so DQA sees it again in its queue.
 */
export async function sendMessage(userId: string, id: string, input: CustomerMessageInput) {
  const request = await ownedRequest(userId, id);
  const status = request.status as ReviewStatus;
  if (isClosed(status)) throw ApiError.conflict('تم إغلاق هذا الطلب', { code: 'REVIEW_REQUEST_CLOSED' });
  const documents = input.documents ?? [];
  if (documents.length && !CUSTOMER_DOCUMENTS_ALLOWED.includes(status)) {
    throw ApiError.conflict('لا يمكن إضافة مستندات إلى هذا الطلب في حالته الحالية', { code: 'REVIEW_REQUEST_LOCKED' });
  }
  const answering = status === 'info_required';
  const now = new Date();
  const added = await pushDocuments(request, documents, { lastCustomerActivityAt: now }, { status }, answering ? { status: 'submitted' } : {});

  const message = await ReviewMessageModel.create({
    request: request._id,
    owner: request.owner,
    authorRole: 'customer',
    author: request.owner,
    kind: answering ? 'customer_reply' : 'message',
    visibility: 'customer',
    body: input.body || 'أرسل العميل مستندات إضافية.',
    ...(documents.length && { documents: documents.map((d) => oid(d.id)) }),
  });
  const base = { request: request._id, owner: request.owner, actorRole: 'customer' as const, actor: request.owner };
  const eventId = await recordEvent({ ...base, type: 'customer_message' });
  if (added) await recordEvent({ ...base, type: 'documents_added', data: { documentCount: added } });
  if (answering) await recordEvent({ ...base, type: 'status_changed', fromStatus: status, toStatus: 'submitted' });
  notifyAdmins(request, 'review_request_customer_replied', `review:${eventId}`);
  log.info('Customer replied to a review request', { requestId: request._id.toString(), messageId: message._id.toString() });
  return getRequest(userId, id);
}

/** Accepts or rejects the open quotation: only its customer, only the latest version, only once. */
export async function decideOffer(userId: string, id: string, offerId: string, value: 'accepted' | 'rejected', reason?: string) {
  const request = await ownedRequest(userId, id);
  const owner = request.owner;
  const offer = await ReviewOfferModel.findOne({ _id: oid(offerId), request: request._id, owner }).lean();
  if (!offer) throw ApiError.notFound('عرض السعر غير موجود', { code: 'OFFER_NOT_FOUND' });
  if (offer.status !== 'sent' || request.status !== 'offer_sent' || request.currentOffer?.id.toString() !== offer._id.toString()) {
    throw ApiError.conflict('هذا العرض لم يعد متاحاً للرد (تم الرد عليه أو استبداله بعرض أحدث)', { code: 'OFFER_NOT_OPEN' });
  }
  if (offer.expiresAt && new Date(offer.expiresAt).getTime() < Date.now()) {
    throw ApiError.conflict('انتهت صلاحية هذا العرض، تواصل مع فريق دقة لإرسال عرض جديد', { code: 'OFFER_EXPIRED' });
  }

  const now = new Date();
  const updated = await ReviewRequestModel.findOneAndUpdate(
    { _id: request._id, owner, status: 'offer_sent', 'currentOffer.id': offer._id, 'currentOffer.status': 'sent' },
    { $set: { status: value, statusChangedAt: now, lastCustomerActivityAt: now, 'currentOffer.status': value } },
    { projection: { _id: 1 } },
  ).lean();
  if (!updated) throw ApiError.conflict('هذا العرض لم يعد متاحاً للرد', { code: 'OFFER_NOT_OPEN' });

  const decided = await ReviewOfferModel.findOneAndUpdate(
    { _id: offer._id, status: 'sent' },
    { $set: { status: value, decision: { value, at: now, by: owner, ...(reason ? { reason } : {}) } } },
    { projection: { _id: 1 } },
  ).lean();
  if (!decided) {
    // Lost a race on the offer itself: undo the request change so both stay consistent.
    await ReviewRequestModel.updateOne({ _id: request._id, status: value }, { $set: { status: 'offer_sent', 'currentOffer.status': 'sent' } });
    throw ApiError.conflict('هذا العرض لم يعد متاحاً للرد', { code: 'OFFER_NOT_OPEN' });
  }

  const eventId = await recordEvent({
    request: request._id,
    owner,
    type: value === 'accepted' ? 'offer_accepted' : 'offer_rejected',
    actorRole: 'customer',
    actor: owner,
    fromStatus: 'offer_sent',
    toStatus: value,
    data: { offerVersion: offer.version },
  });
  notifyAdmins(request, value === 'accepted' ? 'review_request_offer_accepted' : 'review_request_offer_rejected', `review:${eventId}`, { offerVersion: offer.version });
  return getRequest(userId, id);
}

/** A DQA file the customer may download (visible, of their own request). */
export async function openCustomerFile(userId: string, id: string, fileId: string) {
  const file = await ReviewFileModel.findOne({ _id: oid(fileId), request: oid(id), owner: oid(userId), customerVisible: true }).select('+storageKey').lean();
  if (!file) throw ApiError.notFound('الملف غير موجود', { code: 'REVIEW_FILE_NOT_FOUND' });
  return openStoredFile(file);
}

export async function openStoredFile(file: { _id: Types.ObjectId; storageKey: string; name: string; extension: string; mimeType: string }) {
  const opened = await openDocumentFile(file.storageKey);
  if (!opened) {
    log.error('Review file missing from storage (check DOCUMENTS_DIR persistence)', { fileId: file._id.toString() });
    throw ApiError.notFound('الملف غير متاح حالياً، تواصل مع فريق دقة', { code: 'DOCUMENT_FILE_MISSING' });
  }
  return { document: { id: file._id.toString(), name: file.name, extension: file.extension, mimeType: file.mimeType }, stream: opened.stream, size: opened.size };
}
