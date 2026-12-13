import type { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { createLogger, serializeError } from '../../utils/logger.js';
import { userSearchFilter } from '../admin/admin-users.service.js';
import { toAsciiDigits } from '../auth/auth.rules.js';
import { CustomerDocumentModel, DOCUMENT_FILE_TYPES, PUBLIC_DOCUMENT_FIELDS } from '../documents/document.model.js';
import { assertStorageReady, removeDocumentFile, storeDocumentFile } from '../documents/document-storage.js';
import { inspectUploadedFile, type UploadedFile } from '../documents/documents.service.js';
import type { ReviewNotificationType } from '../notifications/notification.model.js';
import { isDuplicateKey } from '../notifications/notification.publisher.js';
import { APPOINTMENT_DEFAULT_BODY, storedAppointment, type Appointment } from '../requests/appointment.js';
import { notificationTarget, resolveDestination, type ReplyDestinationInput } from '../requests/reply-destination.js';
import { UserModel } from '../users/user.model.js';
import { notifyCustomer } from './review-notifications.js';
import { ReviewEventModel, ReviewFileModel, ReviewMessageModel, ReviewOfferModel } from './review-records.model.js';
import { ReviewRequestModel } from './review-request.model.js';
import {
  ADMIN_STATUS_TRANSITIONS,
  AWAITING_CUSTOMER,
  AWAITING_DQA,
  CUSTOMER_DOCUMENTS_ALLOWED,
  OFFER_ALLOWED_FROM,
  REVIEW_STATUS_LABELS,
  REVIEW_STATUSES,
  type ReviewStatus,
} from './review.constants.js';
import { oid, openStoredFile, recordEvent, requestNotFound } from './reviews.service.js';
import type { AdminFileFields, AdminFileUpdate, AdminListQuery, AdminMessageInput, AdminOfferInput, AdminStatusInput } from './reviews.validation.js';
import { answersView, attachedDocumentView, fileView, messageExtrasView, offerView, profileView, requestSummaryView } from './reviews.views.js';

/**
 * Admin side of review requests. Reached only through /api/admin (requireAuth + requireAdmin, role
 * read from the database on every request). Admins may move a request only along
 * ADMIN_STATUS_TRANSITIONS, send quotations, files and messages; they can never accept or reject a
 * quotation for the customer or change a request's owner, documents or submitted data.
 */

const log = createLogger('reviews');

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fullName = (user: { firstName?: string; secondName?: string; thirdName?: string } | null | undefined) =>
  user ? [user.firstName, user.secondName, user.thirdName].filter(Boolean).join(' ') : '';

const statusConflict = () => ApiError.conflict('تم تحديث حالة الطلب للتو، حدّث الصفحة ثم أعد المحاولة', { code: 'REVIEW_REQUEST_STATUS_CHANGED' });

async function findRequest(id: string) {
  const request = await ReviewRequestModel.findById(oid(id), { clientKey: 0 }).lean();
  if (!request) throw requestNotFound();
  return request;
}

/** Display names of admins / users by id (one query). */
async function namesOf(ids: (Types.ObjectId | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const users = await UserModel.find({ _id: { $in: unique.map(oid) } }, { firstName: 1, secondName: 1, thirdName: 1 }).lean();
  return new Map(users.map((user) => [user._id.toString(), fullName(user)]));
}

// ---------------------------------------------------------------- list

export async function listRequests(adminId: string, query: AdminListQuery) {
  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;
  if (query.serviceId) filter['service.id'] = oid(query.serviceId);
  // Requests created before questionnaires existed have no source.
  if (query.source) filter.source = query.source === 'documents' ? { $in: ['documents', null] } : query.source;
  if (query.assigned === 'me') filter.assignedAdmin = oid(adminId);
  if (query.assigned === 'unassigned') filter.assignedAdmin = { $exists: false };

  const search = toAsciiDigits(query.search ?? '').trim();
  if (search) {
    const or: Record<string, unknown>[] = [{ number: { $regex: escapeRegex(search.toUpperCase()) } }, { 'profile.fullName': { $regex: escapeRegex(search), $options: 'i' } }];
    const digits = search.replace(/[\s()+-]/g, '');
    if (/^\d{3,}$/.test(digits)) or.push({ 'profile.phone': { $regex: escapeRegex(digits.replace(/^(20|0)/, '')) } });
    // Account matches (email, name, phone) through the existing user search.
    const userFilter = userSearchFilter(search);
    if (userFilter) {
      const users = await UserModel.find(userFilter, { _id: 1 }).limit(200).lean();
      if (users.length) or.push({ owner: { $in: users.map((u) => u._id) } });
    }
    filter.$or = or;
  }

  // oldest = waiting the longest in its current status.
  const sort: Record<string, 1 | -1> =
    query.sort === 'oldest' ? { statusChangedAt: 1, _id: 1 } : query.sort === 'updated' ? { updatedAt: -1, _id: -1 } : { submittedAt: -1, _id: -1 };

  const [total, rows, counts] = await Promise.all([
    ReviewRequestModel.countDocuments(filter),
    ReviewRequestModel.find(filter, { clientKey: 0, answers: 0 })
      .sort(sort)
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    ReviewRequestModel.aggregate<{ _id: ReviewStatus; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);

  const [owners, admins] = await Promise.all([
    UserModel.find({ _id: { $in: [...new Set(rows.map((r) => r.owner.toString()))].map(oid) } }, { email: 1 }).lean(),
    namesOf(rows.map((r) => r.assignedAdmin)),
  ]);
  const emails = new Map(owners.map((u) => [u._id.toString(), u.email]));

  const byStatus = Object.fromEntries(REVIEW_STATUSES.map((s) => [s, 0])) as Record<ReviewStatus, number>;
  for (const row of counts) byStatus[row._id] = row.count;

  return {
    items: rows.map((request) => ({
      ...requestSummaryView(request),
      customer: { name: request.profile.fullName, phone: request.profile.phone, email: emails.get(request.owner.toString()) ?? null },
      assignedAdmin: request.assignedAdmin ? { id: request.assignedAdmin.toString(), name: admins.get(request.assignedAdmin.toString()) ?? '' } : null,
      waitingSince: request.statusChangedAt.toISOString(),
    })),
    page: query.page,
    limit: query.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
    counters: {
      total: Object.values(byStatus).reduce((a, b) => a + b, 0),
      new: byStatus.submitted,
      underReview: byStatus.under_review,
      needsAction: AWAITING_DQA.reduce((sum, s) => sum + byStatus[s], 0),
      awaitingCustomer: AWAITING_CUSTOMER.reduce((sum, s) => sum + byStatus[s], 0),
      byStatus,
    },
  };
}

export async function listReviewers() {
  const admins = await UserModel.find({ role: 'admin' }, { firstName: 1, secondName: 1, thirdName: 1, email: 1 }).sort({ firstName: 1 }).lean();
  return { items: admins.map((a) => ({ id: a._id.toString(), name: fullName(a), email: a.email })) };
}

// ---------------------------------------------------------------- details

export async function getRequest(id: string) {
  const request = await findRequest(id);
  const [account, documents, messages, offers, files, events, otherRequests] = await Promise.all([
    UserModel.findById(request.owner, { firstName: 1, secondName: 1, thirdName: 1, email: 1, phone: 1, createdAt: 1, isEmailVerified: 1, annualTransactionVolume: 1 }).lean(),
    CustomerDocumentModel.find({ _id: { $in: request.documents.map((a) => a.document) }, owner: request.owner }, PUBLIC_DOCUMENT_FIELDS).lean(),
    ReviewMessageModel.find({ request: request._id }).sort({ createdAt: 1, _id: 1 }).limit(1000).lean(),
    ReviewOfferModel.find({ request: request._id }).sort({ version: -1 }).lean(),
    ReviewFileModel.find({ request: request._id }, { storageKey: 0, sha256: 0 }).sort({ createdAt: 1 }).lean(),
    ReviewEventModel.find({ request: request._id }).sort({ createdAt: -1, _id: -1 }).limit(300).lean(),
    ReviewRequestModel.find({ owner: request.owner }, { number: 1, status: 1, 'service.title': 1 }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  const names = await namesOf([
    request.assignedAdmin,
    ...messages.map((m) => m.author),
    ...offers.flatMap((o) => [o.sentBy]),
    ...files.map((f) => f.uploadedBy),
    ...events.map((e) => e.actor),
  ]);
  const docs = new Map(documents.map((doc) => [doc._id.toString(), doc]));
  const fileViews = new Map(files.map((file) => [file._id.toString(), { ...fileView(file), customerVisible: file.customerVisible, uploadedBy: names.get(file.uploadedBy.toString()) ?? '' }]));
  const status = request.status as ReviewStatus;
  const message = (m: (typeof messages)[number]) => ({
    id: m._id.toString(),
    authorRole: m.authorRole,
    authorName: m.authorRole === 'admin' ? (names.get(m.author.toString()) ?? '') : request.profile.fullName,
    kind: m.kind,
    body: m.body,
    documentIds: (m.documents ?? []).map(String),
    ...messageExtrasView(m),
    createdAt: m.createdAt.toISOString(),
  });

  return {
    request: {
      ...requestSummaryView(request),
      profile: profileView(request.profile),
      assignedAdmin: request.assignedAdmin ? { id: request.assignedAdmin.toString(), name: names.get(request.assignedAdmin.toString()) ?? '' } : null,
      lastCustomerActivityAt: request.lastCustomerActivityAt.toISOString(),
      lastAdminActivityAt: request.lastAdminActivityAt ? request.lastAdminActivityAt.toISOString() : null,
    },
    answers: answersView(request.answers),
    customer: account
      ? {
          id: account._id.toString(),
          name: fullName(account),
          email: account.email,
          phone: account.phone,
          isEmailVerified: account.isEmailVerified,
          annualTransactionVolume: account.annualTransactionVolume ?? null,
          createdAt: account.createdAt.toISOString(),
        }
      : null,
    allowedTransitions: ADMIN_STATUS_TRANSITIONS[status].map((value) => ({ value, label: REVIEW_STATUS_LABELS[value] })),
    canSendOffer: OFFER_ALLOWED_FROM.includes(status),
    /** This customer's requests: possible destinations of a message. */
    customerRequests: otherRequests.map((other) => ({
      id: other._id.toString(),
      number: other.number,
      statusLabel: REVIEW_STATUS_LABELS[other.status as ReviewStatus],
      serviceTitle: other.service?.title ?? null,
    })),
    documents: request.documents.flatMap((attachment) => {
      const doc = docs.get(attachment.document.toString());
      return doc ? [{ ...attachedDocumentView(doc, attachment), origin: 'customer' as const }] : [];
    }),
    /** Customer-visible conversation. */
    messages: messages.filter((m) => m.visibility === 'customer').map(message),
    /** Admin-only notes: a separate list, never part of any customer response. */
    internalNotes: messages.filter((m) => m.visibility === 'internal').map(message),
    offers: offers.map((offer) => ({
      ...offerView(offer, fileViews),
      sentBy: names.get(offer.sentBy.toString()) ?? '',
    })),
    files: [...fileViews.values()],
    events: events.map((event) => ({
      id: event._id.toString(),
      type: event.type,
      actorRole: event.actorRole,
      actorName: event.actorRole === 'admin' ? (names.get(event.actor.toString()) ?? '') : request.profile.fullName,
      fromStatus: event.fromStatus ?? null,
      toStatus: event.toStatus ?? null,
      data: {
        offerVersion: event.data?.offerVersion ?? null,
        documentCount: event.data?.documentCount ?? null,
        fileId: event.data?.fileId ? event.data.fileId.toString() : null,
        fileKind: event.data?.fileKind ?? null,
        fileName: event.data?.fileName ?? null,
        visible: event.data?.visible ?? null,
        assignedTo: event.data?.assignedTo ? (names.get(event.data.assignedTo.toString()) ?? event.data.assignedTo.toString()) : null,
      },
      at: event.createdAt.toISOString(),
    })),
  };
}

export async function listEvents(id: string, page: number, limit: number) {
  const request = await findRequest(id);
  const [total, events] = await Promise.all([
    ReviewEventModel.countDocuments({ request: request._id }),
    ReviewEventModel.find({ request: request._id })
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
  ]);
  const names = await namesOf(events.map((e) => e.actor));
  return {
    items: events.map((e) => ({
      id: e._id.toString(),
      type: e.type,
      actorRole: e.actorRole,
      actorName: e.actorRole === 'admin' ? (names.get(e.actor.toString()) ?? '') : request.profile.fullName,
      fromStatus: e.fromStatus ?? null,
      toStatus: e.toStatus ?? null,
      at: e.createdAt.toISOString(),
    })),
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

// ---------------------------------------------------------------- actions

const STATUS_NOTIFICATIONS: Partial<Record<ReviewStatus, ReviewNotificationType>> = {
  under_review: 'review_request_under_review',
  info_required: 'review_request_info_required',
  reviewed: 'review_request_reviewed',
  completed: 'review_request_completed',
};

/**
 * Checks and stores what a message carries besides its text. While the request accepts documents
 * an "upload documents" destination opens the request itself, so the files are attached to it.
 */
async function messageExtras(request: { _id: Types.ObjectId; owner: Types.ObjectId }, status: ReviewStatus, input: { destination: ReplyDestinationInput | null; appointment: Appointment | null }) {
  const destination = input.destination
    ? await resolveDestination(request.owner, input.destination, CUSTOMER_DOCUMENTS_ALLOWED.includes(status) ? request._id : undefined)
    : undefined;
  const appointment = input.appointment ? storedAppointment(input.appointment) : undefined;
  return {
    stored: { ...(destination && { destination }), ...(appointment && { appointment }) },
    /** Latest appointment, shown on the request. */
    requestFields: appointment ? { appointment } : {},
    notification: { ...notificationTarget(destination), ...(appointment && { appointment }) },
  };
}

/** Moves the request along ADMIN_STATUS_TRANSITIONS (atomic: fails if the status changed meanwhile). */
export async function changeStatus(adminId: string, id: string, input: AdminStatusInput) {
  const request = await findRequest(id);
  const from = request.status as ReviewStatus;
  const to = input.status as ReviewStatus;
  if (!ADMIN_STATUS_TRANSITIONS[from].includes(to)) {
    throw ApiError.conflict(`لا يمكن تغيير حالة الطلب من "${REVIEW_STATUS_LABELS[from]}" إلى "${REVIEW_STATUS_LABELS[to]}"`, { code: 'INVALID_STATUS_TRANSITION' });
  }
  const now = new Date();
  const admin = oid(adminId);
  const extras = await messageExtras(request, to, input);
  const body = input.message || (input.appointment ? APPOINTMENT_DEFAULT_BODY : '');
  const updated = await ReviewRequestModel.findOneAndUpdate(
    { _id: request._id, status: from },
    { $set: { ...extras.requestFields, status: to, statusChangedAt: now, lastAdminActivityAt: now, ...(to === 'completed' && { completedAt: now }) } },
    { projection: { _id: 1 } },
  ).lean();
  if (!updated) throw statusConflict();

  const base = { request: request._id, owner: request.owner, actorRole: 'admin' as const, actor: admin };
  if (body) {
    await ReviewMessageModel.create({
      request: request._id,
      owner: request.owner,
      authorRole: 'admin',
      author: admin,
      kind: to === 'info_required' ? 'info_request' : to === 'reviewed' ? 'review_summary' : 'message',
      visibility: 'customer',
      body,
      ...extras.stored,
    });
    if (to === 'info_required') await recordEvent({ ...base, type: 'info_requested' });
  }
  const eventId = await recordEvent({ ...base, type: 'status_changed', fromStatus: from, toStatus: to });
  const type = STATUS_NOTIFICATIONS[to];
  if (type) notifyCustomer(request, type, `review:${eventId}`, extras.notification);
  return getRequest(id);
}

export async function assign(adminId: string, id: string, targetId: string | null) {
  const request = await findRequest(id);
  if (targetId && !(await UserModel.exists({ _id: oid(targetId), role: 'admin' }))) {
    throw ApiError.validation({ adminId: 'المراجع المختار ليس مسؤولاً' }, 'المراجع غير صالح');
  }
  await ReviewRequestModel.updateOne({ _id: request._id }, targetId ? { $set: { assignedAdmin: oid(targetId) } } : { $unset: { assignedAdmin: '' } });
  await recordEvent({
    request: request._id,
    owner: request.owner,
    type: 'assigned',
    actorRole: 'admin',
    actor: oid(adminId),
    ...(targetId && { data: { assignedTo: oid(targetId) } }),
  });
  return getRequest(id);
}

/** Customer-visible message from DQA. */
export async function sendMessage(adminId: string, id: string, input: AdminMessageInput) {
  const request = await findRequest(id);
  const admin = oid(adminId);
  const extras = await messageExtras(request, request.status as ReviewStatus, input);
  const body = input.body || APPOINTMENT_DEFAULT_BODY;
  await ReviewMessageModel.create({ request: request._id, owner: request.owner, authorRole: 'admin', author: admin, kind: 'message', visibility: 'customer', body, ...extras.stored });
  await ReviewRequestModel.updateOne({ _id: request._id }, { $set: { ...extras.requestFields, lastAdminActivityAt: new Date() } });
  const eventId = await recordEvent({ request: request._id, owner: request.owner, type: 'admin_message', actorRole: 'admin', actor: admin });
  notifyCustomer(request, 'review_request_message', `review:${eventId}`, extras.notification);
  return getRequest(id);
}

/** Admin-only note: stored with visibility "internal", never returned by any customer endpoint, no notification. */
export async function addNote(adminId: string, id: string, body: string) {
  const request = await findRequest(id);
  const admin = oid(adminId);
  await ReviewMessageModel.create({ request: request._id, owner: request.owner, authorRole: 'admin', author: admin, kind: 'note', visibility: 'internal', body });
  await recordEvent({ request: request._id, owner: request.owner, type: 'internal_note', actorRole: 'admin', actor: admin });
  return getRequest(id);
}

// ---------------------------------------------------------------- DQA files

function notifyFileVisible(request: { _id: Types.ObjectId; number: string; owner: Types.ObjectId }, file: { _id: Types.ObjectId; kind: string }) {
  // One notification per file ever (eventKey), even if it is hidden and shown again.
  notifyCustomer(request, 'review_request_deliverable_added', `review-file:${file._id.toString()}`, { fileKind: file.kind });
}

/**
 * Stores a DQA file for the request (same private storage as customer documents, under the
 * customer's folder with a random name). Hidden from the customer unless `customerVisible`.
 */
export async function uploadFile(adminId: string, id: string, fields: AdminFileFields, upload: UploadedFile | undefined) {
  assertStorageReady();
  const { extension, originalName, buffer } = inspectUploadedFile(upload);
  const request = await findRequest(id);
  const admin = oid(adminId);
  const stored = await storeDocumentFile(request.owner.toString(), extension, buffer);
  const now = new Date();
  let file;
  try {
    file = await ReviewFileModel.create({
      request: request._id,
      owner: request.owner,
      uploadedBy: admin,
      kind: fields.kind,
      name: fields.name,
      ...(fields.description && { description: fields.description }),
      originalName,
      storageKey: stored.key,
      extension,
      mimeType: DOCUMENT_FILE_TYPES[extension],
      size: buffer.length,
      sha256: stored.sha256,
      customerVisible: fields.customerVisible,
      ...(fields.customerVisible && { visibleSince: now }),
    });
  } catch (error) {
    await removeDocumentFile(stored.key);
    throw error;
  }
  await ReviewRequestModel.updateOne({ _id: request._id }, { $set: { lastAdminActivityAt: now } });
  const base = { request: request._id, owner: request.owner, actorRole: 'admin' as const, actor: admin };
  const data = { fileId: file._id, fileKind: fields.kind, fileName: fields.name };
  await recordEvent({ ...base, type: 'file_uploaded', data });
  if (fields.customerVisible) {
    await recordEvent({ ...base, type: 'file_visibility_changed', data: { ...data, visible: true } });
    notifyFileVisible(request, file);
  }
  return getRequest(id);
}

export async function updateFile(adminId: string, id: string, fileId: string, patch: AdminFileUpdate) {
  const request = await findRequest(id);
  const file = await ReviewFileModel.findOne({ _id: oid(fileId), request: request._id }, { storageKey: 0, sha256: 0 }).lean();
  if (!file) throw ApiError.notFound('الملف غير موجود', { code: 'REVIEW_FILE_NOT_FOUND' });
  const set: Record<string, unknown> = {};
  const unset: Record<string, ''> = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.kind !== undefined) set.kind = patch.kind;
  if (patch.description !== undefined) {
    if (patch.description) set.description = patch.description;
    else unset.description = '';
  }
  const visibilityChanged = patch.customerVisible !== undefined && patch.customerVisible !== file.customerVisible;
  if (visibilityChanged) {
    set.customerVisible = patch.customerVisible;
    if (patch.customerVisible && !file.visibleSince) set.visibleSince = new Date();
  }
  const update: Record<string, unknown> = {};
  if (Object.keys(set).length) update.$set = set;
  if (Object.keys(unset).length) update.$unset = unset;
  if (!Object.keys(update).length) return getRequest(id);
  const updated = await ReviewFileModel.findOneAndUpdate({ _id: file._id }, update, { returnDocument: 'after', runValidators: true, projection: { storageKey: 0, sha256: 0 } }).lean();
  if (!updated) throw ApiError.notFound('الملف غير موجود', { code: 'REVIEW_FILE_NOT_FOUND' });

  const base = { request: request._id, owner: request.owner, actorRole: 'admin' as const, actor: oid(adminId) };
  const data = { fileId: updated._id, fileKind: updated.kind, fileName: updated.name };
  if (patch.name !== undefined || patch.kind !== undefined || patch.description !== undefined) await recordEvent({ ...base, type: 'file_updated', data });
  if (visibilityChanged) {
    await recordEvent({ ...base, type: 'file_visibility_changed', data: { ...data, visible: Boolean(updated.customerVisible) } });
    if (updated.customerVisible) notifyFileVisible(request, updated);
  }
  return getRequest(id);
}

export async function openAdminFile(id: string, fileId: string) {
  const file = await ReviewFileModel.findOne({ _id: oid(fileId), request: oid(id) }).select('+storageKey').lean();
  if (!file) throw ApiError.notFound('الملف غير موجود', { code: 'REVIEW_FILE_NOT_FOUND' });
  return openStoredFile(file);
}

// ---------------------------------------------------------------- quotations

/**
 * Sends a new quotation version. Previous versions stay as they are (an open one becomes
 * "superseded"; accepted / rejected ones keep their decision). The request moves to offer_sent and
 * the customer must decide on the new version.
 */
export async function sendOffer(adminId: string, id: string, input: AdminOfferInput) {
  const request = await findRequest(id);
  const from = request.status as ReviewStatus;
  if (!OFFER_ALLOWED_FROM.includes(from)) {
    throw ApiError.conflict(`لا يمكن إرسال عرض سعر والطلب في حالة "${REVIEW_STATUS_LABELS[from]}"`, { code: 'INVALID_STATUS_TRANSITION' });
  }
  if (input.fileId && !(await ReviewFileModel.exists({ _id: oid(input.fileId), request: request._id }))) {
    throw ApiError.validation({ fileId: 'ملف العرض غير موجود في هذا الطلب' }, 'ملف العرض غير موجود');
  }
  const admin = oid(adminId);
  const now = new Date();
  const version = (request.currentOffer?.version ?? 0) + 1;

  let offer;
  try {
    offer = await ReviewOfferModel.create({
      request: request._id,
      owner: request.owner,
      version,
      amount: input.amount,
      currency: input.currency,
      scope: input.scope,
      includedServices: input.includedServices,
      ...(input.terms && { terms: input.terms }),
      governmentFees: {
        included: input.governmentFees.included,
        ...(input.governmentFees.amount !== undefined && { amount: input.governmentFees.amount }),
        ...(input.governmentFees.note && { note: input.governmentFees.note }),
      },
      ...(input.expiresAt && { expiresAt: input.expiresAt }),
      ...(input.fileId && { file: oid(input.fileId) }),
      status: 'sent',
      sentAt: now,
      sentBy: admin,
    });
  } catch (error) {
    if (isDuplicateKey(error)) throw statusConflict();
    throw error;
  }

  // Only if nothing changed since we read the request (status and latest version).
  const updated = await ReviewRequestModel.findOneAndUpdate(
    { _id: request._id, status: from, ...(request.currentOffer ? { 'currentOffer.version': request.currentOffer.version } : { currentOffer: { $exists: false } }) },
    { $set: { status: 'offer_sent', statusChangedAt: now, lastAdminActivityAt: now, currentOffer: { id: offer._id, version, status: 'sent' } } },
    { projection: { _id: 1 } },
  ).lean();
  if (!updated) {
    await ReviewOfferModel.deleteOne({ _id: offer._id }).catch((error: unknown) => log.error('Could not remove an unsent offer', { error: serializeError(error).message }));
    throw statusConflict();
  }

  await ReviewOfferModel.updateMany({ request: request._id, _id: { $ne: offer._id }, status: 'sent' }, { $set: { status: 'superseded' } });
  // The quotation PDF becomes available to the customer with the quotation.
  if (input.fileId) {
    await ReviewFileModel.updateOne({ _id: oid(input.fileId), request: request._id, customerVisible: false }, { $set: { customerVisible: true, visibleSince: now } });
  }
  await recordEvent({
    request: request._id,
    owner: request.owner,
    type: 'offer_sent',
    actorRole: 'admin',
    actor: admin,
    fromStatus: from,
    toStatus: 'offer_sent',
    data: { offerVersion: version },
  });
  notifyCustomer(request, 'review_request_offer_sent', `review-offer:${offer._id.toString()}`, { offerVersion: version });
  return getRequest(id);
}

