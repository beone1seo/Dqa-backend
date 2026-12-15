import type { Types } from 'mongoose';
import { toPublicDocument, type PublicDocument } from '../documents/document.model.js';
import { appointmentView, type Appointment } from '../requests/appointment.js';
import { destinationView } from '../requests/reply-destination.js';
import {
  ACCOUNTING_STATUS_LABELS,
  AWAITING_CUSTOMER,
  COMPANY_ROLE_LABELS,
  CONTACT_PREFERENCE_LABELS,
  CUSTOMER_DOCUMENTS_ALLOWED,
  isClosed,
  LEGAL_ENTITY_LABELS,
  OFFER_STATUS_LABELS,
  REQUEST_SOURCE_LABELS,
  REVIEW_FILE_KIND_LABELS,
  REVIEW_STATUS_LABELS,
  type ContactPreference,
  type OfferStatus,
  type RequestSource,
  type ReviewEventType,
  type ReviewFileKind,
  type ReviewStatus,
} from './review.constants.js';
import type { ReviewEvent, ReviewFile, ReviewMessage, ReviewOffer } from './review-records.model.js';
import type { ReviewRequest } from './review-request.model.js';

/**
 * Client representations of review requests. Customer views never contain internal notes,
 * internal events, hidden DQA files, storage keys, checksums or admin identities ("فريق دقة").
 */

const iso = (date: Date | null | undefined) => (date ? new Date(date).toISOString() : null);

type Labelled<T extends string> = { value: T; label: string } | null;
const labelled = <T extends string>(value: T | null | undefined, labels: Record<T, string>): Labelled<T> =>
  value ? { value, label: labels[value] } : null;

export function profileView(profile: ReviewRequest['profile']) {
  return {
    fullName: profile.fullName,
    companyRole: labelled(profile.companyRole as keyof typeof COMPANY_ROLE_LABELS, COMPANY_ROLE_LABELS),
    phone: profile.phone,
    governorate: profile.governorate,
    area: profile.area ?? null,
    companyName: profile.companyName ?? null,
    businessActivity: profile.businessActivity ?? null,
    taxOffice: profile.taxOffice ?? null,
    legalEntity: labelled(profile.legalEntity as keyof typeof LEGAL_ENTITY_LABELS | undefined, LEGAL_ENTITY_LABELS),
    transactionVolume: profile.transactionVolume ?? null,
    accountingStatus: labelled(profile.accountingStatus as keyof typeof ACCOUNTING_STATUS_LABELS | undefined, ACCOUNTING_STATUS_LABELS),
  };
}

type RequestLike = Pick<
  ReviewRequest,
  'number' | 'service' | 'description' | 'noticeReceivedAt' | 'contactPreference' | 'documents' | 'status' | 'statusChangedAt' | 'submittedAt' | 'completedAt' | 'currentOffer'
> &
  Partial<Pick<ReviewRequest, 'source' | 'appointment'>> & { _id: Types.ObjectId; updatedAt: Date };

/** List item / header of a request (both audiences). */
export function requestSummaryView(request: RequestLike) {
  const status = request.status as ReviewStatus;
  const source = (request.source ?? 'documents') as RequestSource;
  return {
    id: request._id.toString(),
    number: request.number,
    source,
    sourceLabel: REQUEST_SOURCE_LABELS[source],
    status,
    statusLabel: REVIEW_STATUS_LABELS[status],
    service: request.service ? { id: request.service.id.toString(), title: request.service.title, path: request.service.path } : null,
    description: request.description ?? '',
    noticeReceivedAt: iso(request.noticeReceivedAt),
    contactPreference: { value: request.contactPreference as ContactPreference, label: CONTACT_PREFERENCE_LABELS[request.contactPreference as ContactPreference] },
    /** Documents still attached (a document the customer deleted later is not counted). */
    documentCount: request.documents?.filter((attachment) => !attachment.removedAt).length ?? 0,
    currentOffer: request.currentOffer
      ? { id: request.currentOffer.id.toString(), version: request.currentOffer.version, status: request.currentOffer.status as OfferStatus }
      : null,
    submittedAt: iso(request.submittedAt)!,
    statusChangedAt: iso(request.statusChangedAt)!,
    updatedAt: iso(request.updatedAt)!,
    completedAt: iso(request.completedAt),
    /** The customer has something to do (answer an information request, decide on a quotation). */
    awaitingCustomer: AWAITING_CUSTOMER.includes(status),
    appointment: appointmentView(request.appointment),
  };
}

/** The customer's answers as submitted (empty for document review requests). */
export const answersView = (answers: ReviewRequest['answers'] | undefined) =>
  (answers ?? []).map((answer) => ({
    stage: answer.stage ?? '',
    question: answer.question,
    answer: answer.answer,
    blocks: (answer.blocks ?? []).map((block) => ({ tone: block.tone, title: block.title ?? '', text: block.text ?? '', items: [...(block.items ?? [])] })),
    /** The answer's price when the request was submitted (null: none). */
    price: answer.price && Number(answer.price.amount) > 0
      ? { amount: answer.price.amount, currency: answer.price.currency ?? '', period: answer.price.period ?? '', label: answer.price.label ?? '', note: answer.price.note ?? '' }
      : null,
  }));

/** A hydrated or lean message (lean Map fields are plain objects). */
interface MessageExtras {
  destination?: { screen: string; params?: unknown; label: string } | null | undefined;
  appointment?: Appointment | null | undefined;
}

/** What an admin message carries besides its text. */
export const messageExtrasView = (message: MessageExtras) => ({
  destination: destinationView(message.destination),
  appointment: appointmentView(message.appointment),
});

/** What the customer may do now (the server enforces the same rules). */
export function customerActions(request: RequestLike) {
  const status = request.status as ReviewStatus;
  return {
    canAddDocuments: CUSTOMER_DOCUMENTS_ALLOWED.includes(status),
    canReply: !isClosed(status),
    canDecideOffer: status === 'offer_sent' && request.currentOffer?.status === 'sent',
  };
}

type DocumentLean = Parameters<typeof toPublicDocument>[0];

/** A customer document as attached to a request. */
export function attachedDocumentView(doc: DocumentLean, attachment: ReviewRequest['documents'][number]): PublicDocument & { requestNote: string | null; stage: string; addedAt: string } {
  return { ...toPublicDocument(doc), requestNote: attachment.note ?? null, stage: attachment.stage, addedAt: iso(attachment.addedAt)! };
}

type FileLean = Omit<ReviewFile, 'storageKey' | 'sha256' | 'uploadedBy'>;

export function fileView(file: FileLean) {
  const kind = file.kind as ReviewFileKind;
  return {
    id: file._id.toString(),
    kind,
    kindLabel: REVIEW_FILE_KIND_LABELS[kind],
    name: file.name,
    description: file.description ?? null,
    originalName: file.originalName,
    fileType: file.extension.toUpperCase(),
    extension: file.extension,
    mimeType: file.mimeType,
    size: file.size,
    uploadedAt: iso(file.createdAt)!,
    /** Shown to customers from this date (null while hidden). */
    availableAt: iso(file.visibleSince),
  };
}

export function offerView(offer: ReviewOffer, files: Map<string, ReturnType<typeof fileView>>) {
  const status = offer.status as OfferStatus;
  const expired = status === 'sent' && Boolean(offer.expiresAt && new Date(offer.expiresAt).getTime() < Date.now());
  return {
    id: offer._id.toString(),
    version: offer.version,
    amount: offer.amount,
    currency: offer.currency,
    scope: offer.scope,
    includedServices: offer.includedServices ?? [],
    terms: offer.terms ?? null,
    governmentFees: {
      included: offer.governmentFees.included,
      amount: offer.governmentFees.amount ?? null,
      note: offer.governmentFees.note ?? null,
    },
    expiresAt: iso(offer.expiresAt),
    expired,
    file: offer.file ? (files.get(offer.file.toString()) ?? null) : null,
    status,
    statusLabel: expired ? 'انتهت صلاحية العرض' : OFFER_STATUS_LABELS[status],
    sentAt: iso(offer.sentAt)!,
    decision: offer.decision ? { value: offer.decision.value, at: iso(offer.decision.at)!, reason: offer.decision.reason ?? null } : null,
  };
}

export function customerMessageView(message: Omit<ReviewMessage, keyof MessageExtras> & MessageExtras) {
  return {
    id: message._id.toString(),
    author: message.authorRole === 'customer' ? ('customer' as const) : ('dqa' as const),
    kind: message.kind,
    body: message.body,
    documentIds: (message.documents ?? []).map(String),
    ...messageExtrasView(message),
    createdAt: iso(message.createdAt)!,
  };
}

export function customerEventView(event: ReviewEvent) {
  return {
    id: event._id.toString(),
    type: event.type as ReviewEventType,
    actor: event.actorRole === 'customer' ? ('customer' as const) : ('dqa' as const),
    fromStatus: (event.fromStatus as ReviewStatus | undefined) ?? null,
    toStatus: (event.toStatus as ReviewStatus | undefined) ?? null,
    toStatusLabel: event.toStatus ? REVIEW_STATUS_LABELS[event.toStatus as ReviewStatus] : null,
    data: {
      offerVersion: event.data?.offerVersion ?? null,
      documentCount: event.data?.documentCount ?? null,
      fileKind: event.data?.fileKind ?? null,
      fileName: event.data?.fileName ?? null,
    },
    at: iso(event.createdAt)!,
  };
}
