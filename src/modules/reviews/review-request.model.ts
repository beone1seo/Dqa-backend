import { model, Schema, type InferSchemaType, type Types } from 'mongoose';
import { BLOCK_TONES } from '../questionnaires/questionnaire.constants.js';
import { appointmentFields } from '../requests/appointment.js';
import {
  ACCOUNTING_STATUSES,
  COMPANY_ROLES,
  CONTACT_PREFERENCES,
  LEGAL_ENTITIES,
  OFFER_STATUSES,
  REQUEST_SOURCES,
  REVIEW_DESCRIPTION_MAX,
  REVIEW_MAX_DOCUMENTS,
  REVIEW_STATUSES,
  TRANSACTION_VOLUMES,
} from './review.constants.js';

/**
 * A customer's review request.
 *
 * Ownership: `owner` is the signed-in user's id from the verified session, immutable. Every customer
 * query is scoped by it, so another customer's request behaves like one that does not exist.
 *
 * Attached documents are references to the customer's own documents (`customer_documents`), kept
 * in this document (`documents[]`): one atomic write creates the request with all its attachments
 * (no partial request without documents), a document can be attached to several requests without
 * copying its file, and "is this document used by a request?" is one indexed query (document
 * locking). Attachments are never removed, so the request history stays intact.
 *
 * `profile` is a snapshot of the customer details at submission (PDF p.23-24 "من أنتم"), kept for
 * historical accuracy; the account itself is not changed. `service` is a snapshot of the chosen
 * catalogue node (id + title + path at submission time).
 */

const attachmentSchema = new Schema(
  {
    document: { type: Schema.Types.ObjectId, ref: 'CustomerDocument', required: true },
    /** Customer note about this document, for this request. */
    note: { type: String, trim: true, maxlength: 500, default: undefined },
    /** 'initial' = sent with the request, 'additional' = added later (e.g. answering an information request). */
    stage: { type: String, enum: ['initial', 'additional'], required: true },
    addedAt: { type: Date, required: true },
    /**
     * Set when the customer deleted the document later (outside the active review): the request
     * keeps the attachment with the document's name at that time, so its history stays readable.
     */
    removedAt: { type: Date, default: undefined },
    removedName: { type: String, trim: true, maxlength: 200, default: undefined },
  },
  { _id: false, strict: 'throw' },
);

const profileSchema = new Schema(
  {
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    companyRole: { type: String, enum: COMPANY_ROLES, required: true },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    governorate: { type: String, required: true, trim: true, maxlength: 60 },
    area: { type: String, trim: true, maxlength: 80, default: undefined },
    companyName: { type: String, trim: true, maxlength: 120, default: undefined },
    businessActivity: { type: String, trim: true, maxlength: 160, default: undefined },
    taxOffice: { type: String, trim: true, maxlength: 120, default: undefined },
    legalEntity: { type: String, enum: LEGAL_ENTITIES, default: undefined },
    transactionVolume: { type: String, enum: TRANSACTION_VOLUMES, default: undefined },
    accountingStatus: { type: String, enum: ACCOUNTING_STATUSES, default: undefined },
  },
  { _id: false, strict: 'throw' },
);

/**
 * One answered question of a service questionnaire, with its texts and the message the customer saw:
 * a later change in the Dashboard never alters what was submitted.
 */
const answerSchema = new Schema(
  {
    questionId: { type: Schema.Types.ObjectId, required: true },
    optionId: { type: Schema.Types.ObjectId, required: true },
    stage: { type: String, default: '' },
    question: { type: String, required: true },
    answer: { type: String, required: true },
    blocks: {
      type: [
        new Schema(
          { tone: { type: String, enum: BLOCK_TONES, required: true }, title: { type: String, default: '' }, text: { type: String, default: '' }, items: { type: [String], default: [] } },
          { _id: false, strict: 'throw' },
        ),
      ],
      default: [],
    },
    /**
     * Price of the chosen answer as the customer saw it when submitting (from "أسعارنا"). A copy,
     * like the texts above: later price list changes never rewrite a submitted request. Absent =
     * the answer had no price (or the request predates answer prices).
     */
    price: {
      type: new Schema(
        {
          amount: { type: Number, required: true, min: 0 },
          currency: { type: String, default: '' },
          period: { type: String, default: '' },
          label: { type: String, default: '' },
          note: { type: String, default: '' },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
    },
  },
  { _id: false, strict: 'throw' },
);

const reviewRequestSchema = new Schema(
  {
    /** Human reference shown to customers and admins, e.g. "DQA-2026-00042". */
    number: { type: String, required: true, immutable: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    /** Client-generated id of the submission: a retried / double-clicked submit returns the same request. */
    clientKey: { type: String, required: true, immutable: true, maxlength: 64 },

    service: {
      type: new Schema(
        {
          id: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
          title: { type: String, required: true, maxlength: 200 },
          /** Slug path ("company-formation/new-company") for deep links. */
          path: { type: String, required: true, maxlength: 400 },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
      immutable: true,
    },
    /** 'questionnaire' = created from the questions of a service. Older requests: documents. */
    source: { type: String, enum: REQUEST_SOURCES, default: 'documents', immutable: true },
    /** The customer's path through the questions, in order. */
    answers: { type: [answerSchema], default: undefined, immutable: true },
    /** Latest appointment the team gave (earlier ones stay in their messages). */
    appointment: { type: appointmentFields, default: undefined },
    description: { type: String, trim: true, maxlength: REVIEW_DESCRIPTION_MAX, default: '' },
    /** Date a tax / insurance notice was received (30-day appeal windows in the PDF). */
    noticeReceivedAt: { type: Date, default: undefined },
    contactPreference: { type: String, enum: CONTACT_PREFERENCES, required: true },
    profile: { type: profileSchema, required: true },

    documents: { type: [attachmentSchema], default: [], validate: [(v: unknown[]) => v.length <= REVIEW_MAX_DOCUMENTS, 'Too many documents'] },

    status: { type: String, enum: REVIEW_STATUSES, required: true, default: 'submitted' },
    statusChangedAt: { type: Date, required: true },
    submittedAt: { type: Date, required: true, immutable: true },
    completedAt: { type: Date, default: undefined },
    lastCustomerActivityAt: { type: Date, required: true },
    lastAdminActivityAt: { type: Date, default: undefined },

    /** Latest quotation (all versions live in review_request_offers). */
    currentOffer: {
      type: new Schema(
        {
          id: { type: Schema.Types.ObjectId, ref: 'ReviewRequestOffer', required: true },
          version: { type: Number, required: true, min: 1 },
          status: { type: String, enum: OFFER_STATUSES, required: true },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
    },
    /** Admin handling the request (optional). */
    assignedAdmin: { type: Schema.Types.ObjectId, ref: 'User', default: undefined },
    /**
     * The customer deleted their account: the request was kept (it reached a quotation) with the
     * customer's personal details removed (modules/users/account-deletion.service.ts).
     */
    customerDeletedAt: { type: Date, default: undefined },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'review_requests' },
);

reviewRequestSchema.index({ number: 1 }, { unique: true, name: 'uniq_number' });
reviewRequestSchema.index({ owner: 1, clientKey: 1 }, { unique: true, name: 'uniq_owner_client_key' });
// Customer list (newest first, optional status filter) and counts.
reviewRequestSchema.index({ owner: 1, createdAt: -1, _id: -1 }, { name: 'by_owner_newest' });
reviewRequestSchema.index({ owner: 1, status: 1 }, { name: 'by_owner_status' });
// Document locking / "used by requests" lookups.
reviewRequestSchema.index({ 'documents.document': 1 }, { name: 'by_document' });
// Admin queue: status filter, waiting longest first / newest first, service filter.
reviewRequestSchema.index({ status: 1, statusChangedAt: 1 }, { name: 'by_status_waiting' });
reviewRequestSchema.index({ submittedAt: -1, _id: -1 }, { name: 'by_submitted' });
reviewRequestSchema.index({ 'service.id': 1, submittedAt: -1 }, { name: 'by_service' });

export type ReviewRequest = InferSchemaType<typeof reviewRequestSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const ReviewRequestModel = model('ReviewRequest', reviewRequestSchema);

// ---------------------------------------------------------------- request numbers

const counterSchema = new Schema({ _id: { type: String, required: true }, seq: { type: Number, required: true } }, { versionKey: false, collection: 'counters' });
const CounterModel = model('Counter', counterSchema);

/** Next value of a named counter, atomic ($inc). A number lost to a failed insert is simply skipped. */
export async function nextSequence(name: string): Promise<number> {
  const counter = await CounterModel.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' }).lean();
  return counter!.seq;
}

export async function nextRequestNumber(at = new Date()): Promise<string> {
  return `DQA-${at.getFullYear()}-${String(await nextSequence('review_request')).padStart(5, '0')}`;
}
