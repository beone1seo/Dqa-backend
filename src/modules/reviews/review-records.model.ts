import { model, Schema, type InferSchemaType, type Types } from 'mongoose';
import { DOCUMENT_EXTENSIONS, DOCUMENT_FILE_TYPES } from '../documents/document.model.js';
import { appointmentFields } from '../requests/appointment.js';
import { destinationFields } from '../requests/reply-destination.js';
import { OFFER_CURRENCIES, OFFER_STATUSES, REVIEW_EVENT_TYPES, REVIEW_FILE_KINDS, REVIEW_MESSAGE_MAX, REVIEW_STATUSES } from './review.constants.js';

/**
 * Records attached to a review request. Each carries `owner` (the request's customer, immutable)
 * besides `request`, so customer queries are always scoped by owner as well (defence in depth).
 */

// ---------------------------------------------------------------- messages and internal notes

/**
 * Conversation of a request. `visibility: 'internal'` = admin-only note: customer queries always
 * filter on `visibility: 'customer'` and the customer serializer has no field for internal notes.
 */
const messageSchema = new Schema(
  {
    request: { type: Schema.Types.ObjectId, ref: 'ReviewRequest', required: true, immutable: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    authorRole: { type: String, enum: ['customer', 'admin'], required: true, immutable: true },
    author: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    /**
     * message: free message; info_request: DQA asks for documents / information; customer_reply:
     * the customer's answer; review_summary: result of the review; note: internal admin note.
     */
    kind: { type: String, enum: ['message', 'info_request', 'customer_reply', 'review_summary', 'note'], required: true, immutable: true },
    visibility: { type: String, enum: ['customer', 'internal'], required: true, immutable: true },
    body: { type: String, required: true, trim: true, maxlength: REVIEW_MESSAGE_MAX, immutable: true },
    /** Customer documents sent with a customer reply. */
    documents: { type: [Schema.Types.ObjectId], ref: 'CustomerDocument', default: undefined, immutable: true },
    /** Admin messages: the page the customer is sent to, and the appointment given. */
    destination: { type: destinationFields, default: undefined, immutable: true },
    appointment: { type: appointmentFields, default: undefined, immutable: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, strict: 'throw', versionKey: false, collection: 'review_request_messages' },
);
messageSchema.index({ request: 1, visibility: 1, createdAt: 1 }, { name: 'by_request_visibility' });

export type ReviewMessage = InferSchemaType<typeof messageSchema> & { _id: Types.ObjectId; createdAt: Date };
export const ReviewMessageModel = model('ReviewRequestMessage', messageSchema);

// ---------------------------------------------------------------- DQA files (reports, deliverables)

/**
 * A file DQA uploads to a request. Stored in the same private storage as customer documents (under
 * the customer's folder, random name), never served statically. Customers see and download it only
 * while `customerVisible` is true; they can never change or delete it.
 */
const fileSchema = new Schema(
  {
    request: { type: Schema.Types.ObjectId, ref: 'ReviewRequest', required: true, immutable: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    kind: { type: String, enum: REVIEW_FILE_KINDS, required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 1000, default: undefined },
    originalName: { type: String, required: true, maxlength: 255, immutable: true },
    storageKey: { type: String, required: true, immutable: true, select: false },
    extension: { type: String, enum: DOCUMENT_EXTENSIONS, required: true, immutable: true },
    mimeType: { type: String, enum: Object.values(DOCUMENT_FILE_TYPES), required: true, immutable: true },
    size: { type: Number, required: true, min: 1, immutable: true },
    sha256: { type: String, required: true, immutable: true, select: false },
    customerVisible: { type: Boolean, required: true, default: false },
    /** First time the file was made available to the customer. */
    visibleSince: { type: Date, default: undefined },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'review_request_files' },
);
fileSchema.index({ request: 1, createdAt: 1 }, { name: 'by_request' });
fileSchema.index({ owner: 1, customerVisible: 1, createdAt: -1 }, { name: 'by_owner_visible' });
fileSchema.index({ storageKey: 1 }, { unique: true, name: 'uniq_storage_key' });

export type ReviewFile = InferSchemaType<typeof fileSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const ReviewFileModel = model('ReviewRequestFile', fileSchema);

// ---------------------------------------------------------------- quotations

/**
 * One version of a custom quotation. Sent versions are never edited: a revision is a new version
 * (the previous open one becomes `superseded`); the customer's decision is recorded on the version
 * it was made on, so an accepted quotation can never change under the customer's approval.
 */
const offerSchema = new Schema(
  {
    request: { type: Schema.Types.ObjectId, ref: 'ReviewRequest', required: true, immutable: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    version: { type: Number, required: true, min: 1, immutable: true },
    amount: { type: Number, required: true, min: 0, immutable: true },
    currency: { type: String, enum: OFFER_CURRENCIES, required: true, immutable: true },
    /** Service and scope of work. */
    scope: { type: String, required: true, trim: true, maxlength: 3000, immutable: true },
    includedServices: { type: [{ type: String, trim: true, maxlength: 200 }], default: [], immutable: true },
    terms: { type: String, trim: true, maxlength: 3000, default: undefined, immutable: true },
    /** Government fees and taxes, kept apart from DQA's fees. */
    governmentFees: {
      type: new Schema(
        {
          included: { type: Boolean, required: true },
          amount: { type: Number, min: 0, default: undefined },
          note: { type: String, trim: true, maxlength: 500, default: undefined },
        },
        { _id: false, strict: 'throw' },
      ),
      required: true,
      immutable: true,
    },
    expiresAt: { type: Date, default: undefined, immutable: true },
    /** Optional quotation PDF (a review_request_files entry of the same request). */
    file: { type: Schema.Types.ObjectId, ref: 'ReviewRequestFile', default: undefined, immutable: true },
    status: { type: String, enum: OFFER_STATUSES, required: true, default: 'sent' },
    sentAt: { type: Date, required: true, immutable: true },
    sentBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    decision: {
      type: new Schema(
        {
          value: { type: String, enum: ['accepted', 'rejected'], required: true },
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User', required: true },
          reason: { type: String, trim: true, maxlength: 1000, default: undefined },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
    },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'review_request_offers' },
);
offerSchema.index({ request: 1, version: 1 }, { unique: true, name: 'uniq_request_version' });

export type ReviewOffer = InferSchemaType<typeof offerSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const ReviewOfferModel = model('ReviewRequestOffer', offerSchema);

// ---------------------------------------------------------------- audit trail

/** Append-only audit trail: never updated or deleted through the API. */
const eventSchema = new Schema(
  {
    request: { type: Schema.Types.ObjectId, ref: 'ReviewRequest', required: true, immutable: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    type: { type: String, enum: REVIEW_EVENT_TYPES, required: true, immutable: true },
    actorRole: { type: String, enum: ['customer', 'admin'], required: true, immutable: true },
    actor: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    fromStatus: { type: String, enum: REVIEW_STATUSES, default: undefined, immutable: true },
    toStatus: { type: String, enum: REVIEW_STATUSES, default: undefined, immutable: true },
    /** Small, non-sensitive details (ids, counts, versions, file kind). */
    data: {
      type: new Schema(
        {
          offerVersion: Number,
          documentCount: Number,
          fileId: Schema.Types.ObjectId,
          fileKind: String,
          fileName: String,
          visible: Boolean,
          assignedTo: Schema.Types.ObjectId,
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
      immutable: true,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false }, strict: 'throw', versionKey: false, collection: 'review_request_events' },
);
eventSchema.index({ request: 1, createdAt: 1, _id: 1 }, { name: 'by_request' });

export type ReviewEvent = InferSchemaType<typeof eventSchema> & { _id: Types.ObjectId; createdAt: Date };
export const ReviewEventModel = model('ReviewRequestEvent', eventSchema);
