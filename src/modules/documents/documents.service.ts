import type { ReadStream } from 'node:fs';
import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import { createLogger } from '../../utils/logger.js';
import { ReviewRequestModel } from '../reviews/review-request.model.js';
import { REVIEW_STATUS_LABELS, type ReviewStatus } from '../reviews/review.constants.js';
import { UserModel } from '../users/user.model.js';
import {
  CustomerDocumentModel,
  type CustomerDocument,
  DOCUMENT_CATEGORIES,
  DOCUMENT_EXTENSIONS,
  DOCUMENT_FILE_TYPES,
  PUBLIC_DOCUMENT_FIELDS,
  toPublicDocument,
  type DocumentCategory,
  type DocumentExtension,
  type PublicDocument,
} from './document.model.js';
import { assertStorageReady, detectDocumentType, fileNameExtension, openDocumentFile, removeDocumentFile, sanitizeFileName, storeDocumentFile } from './document-storage.js';
import type { ListDocumentsQuery, UpdateDocumentInput, UploadDocumentFields } from './documents.validation.js';

/**
 * The signed-in customer's documents. Strict isolation: every query is scoped by the owner id of
 * the verified session (`ownerScope`), so a document of another customer behaves exactly like one
 * that does not exist (404 DOCUMENT_NOT_FOUND) for reading, downloading, renaming and deleting.
 * Request bodies never carry an owner (strict schemas) and `owner` is immutable in the model.
 */

const log = createLogger('documents');

/** Safety cap per account (storage abuse); far above normal use. */
export const MAX_DOCUMENTS_PER_USER = 500;

const oid = (value: string) => new Types.ObjectId(value);
const ownerScope = (userId: string) => ({ owner: oid(userId) });

export const documentNotFound = () => ApiError.notFound('المستند غير موجود أو تم حذفه', { code: 'DOCUMENT_NOT_FOUND' });

/** Accepted extensions as typed by users (jpeg is a JPG). */
const CLIENT_EXTENSIONS = new Set<string>([...DOCUMENT_EXTENSIONS, 'jpeg']);

/** A review request a document is attached to (shown on the document in "مستنداتي"). */
export interface LinkedRequest {
  id: string;
  number: string;
  status: ReviewStatus;
  statusLabel: string;
}

/** Customer view of a document: `requests` it is attached to; `locked` = cannot be deleted. */
export type CustomerDocumentView = PublicDocument & { requests: LinkedRequest[]; locked: boolean };

export const documentLocked = () =>
  ApiError.conflict('لا يمكن حذف مستند مرفق بطلب مراجعة، فهو جزء من سجل الطلب. يمكنك تعديل اسمه أو ملاحظاته فقط', { code: 'DOCUMENT_LOCKED' });

/** Review requests of `userId` using each of `ids` (one query for a whole page, no N+1). */
export async function linkedRequests(userId: string, ids: Types.ObjectId[]): Promise<Map<string, LinkedRequest[]>> {
  const result = new Map<string, LinkedRequest[]>();
  if (!ids.length) return result;
  const requests = await ReviewRequestModel.find({ ...ownerScope(userId), 'documents.document': { $in: ids } }, { number: 1, status: 1, 'documents.document': 1 })
    .sort({ createdAt: -1 })
    .lean();
  const wanted = new Set(ids.map(String));
  for (const request of requests) {
    const link = { id: request._id.toString(), number: request.number, status: request.status as ReviewStatus, statusLabel: REVIEW_STATUS_LABELS[request.status as ReviewStatus] };
    for (const attachment of request.documents) {
      const key = attachment.document.toString();
      if (!wanted.has(key)) continue;
      const list = result.get(key) ?? [];
      if (!list.some((item) => item.id === link.id)) list.push(link);
      result.set(key, list);
    }
  }
  return result;
}

function withLinks(doc: PublicDocument, links: Map<string, LinkedRequest[]>): CustomerDocumentView {
  const requests = links.get(doc.id) ?? [];
  return { ...doc, requests, locked: requests.length > 0 };
}

export interface DocumentPage {
  items: CustomerDocumentView[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export async function listDocuments(userId: string, query: ListDocumentsQuery): Promise<DocumentPage> {
  const filter: Record<string, unknown> = ownerScope(userId);
  if (query.category) filter.category = query.category;
  // Plain-text match on the name (escaped: never a user-supplied regular expression).
  if (query.search) filter.name = { $regex: query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  const [total, docs] = await Promise.all([
    CustomerDocumentModel.countDocuments(filter),
    CustomerDocumentModel.find(filter, PUBLIC_DOCUMENT_FIELDS)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);
  const links = await linkedRequests(userId, docs.map((doc) => doc._id));
  return {
    items: docs.map((doc) => withLinks(toPublicDocument(doc), links)),
    page: query.page,
    limit: query.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
  };
}

export interface DocumentSummary {
  /** All the customer's documents (every category). */
  total: number;
  byCategory: Record<DocumentCategory, number>;
  lastUploadedAt: string | null;
  /** Bytes used by all the customer's files. */
  totalBytes: number;
  limits: { maxFileBytes: number; maxDocuments: number; fileTypes: string[] };
}

/** Counts from the database (not from a page of results). */
export async function getDocumentSummary(userId: string): Promise<DocumentSummary> {
  const rows = await CustomerDocumentModel.aggregate<{ _id: DocumentCategory; count: number; last: Date; bytes: number }>([
    { $match: ownerScope(userId) },
    { $group: { _id: '$category', count: { $sum: 1 }, last: { $max: '$createdAt' }, bytes: { $sum: '$size' } } },
  ]);
  const byCategory = Object.fromEntries(DOCUMENT_CATEGORIES.map((c) => [c, 0])) as Record<DocumentCategory, number>;
  let last: Date | null = null;
  for (const row of rows) {
    if (row._id in byCategory) byCategory[row._id] = row.count;
    if (!last || row.last > last) last = row.last;
  }
  return {
    total: rows.reduce((sum, row) => sum + row.count, 0),
    byCategory,
    lastUploadedAt: last ? last.toISOString() : null,
    totalBytes: rows.reduce((sum, row) => sum + row.bytes, 0),
    limits: {
      maxFileBytes: env.documents.maxFileBytes,
      maxDocuments: MAX_DOCUMENTS_PER_USER,
      fileTypes: DOCUMENT_EXTENSIONS.map((e) => e.toUpperCase()),
    },
  };
}

export async function getDocument(userId: string, id: string): Promise<CustomerDocumentView> {
  const doc = await CustomerDocumentModel.findOne({ _id: oid(id), ...ownerScope(userId) }, PUBLIC_DOCUMENT_FIELDS).lean();
  if (!doc) throw documentNotFound();
  return withLinks(toPublicDocument(doc), await linkedRequests(userId, [doc._id]));
}

/** Runs before the multipart body is read, so a full account never uploads megabytes for nothing. */
export async function assertCanUpload(userId: string): Promise<void> {
  // Refuse before anything is received when files could not be kept permanently (503).
  assertStorageReady();
  const [account, count] = await Promise.all([
    UserModel.exists({ _id: oid(userId) }),
    CustomerDocumentModel.countDocuments(ownerScope(userId)),
  ]);
  if (!account) throw ApiError.unauthorized('الحساب غير موجود، يرجى تسجيل الدخول مرة أخرى', { code: 'ACCOUNT_NOT_FOUND' });
  if (count >= MAX_DOCUMENTS_PER_USER) {
    throw ApiError.conflict(`وصلت للحد الأقصى (${MAX_DOCUMENTS_PER_USER} مستند). احذف مستندات قديمة لإضافة مستند جديد`, { code: 'DOCUMENT_LIMIT_REACHED' });
  }
}

export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
  size: number;
}

/**
 * Checks an uploaded file by its real content (PDF / JPG / PNG magic bytes) and its client name
 * (allowed extension matching the content). Shared by customer documents and DQA request files.
 */
export function inspectUploadedFile(file: UploadedFile | undefined): { extension: DocumentExtension; originalName: string; buffer: Buffer } {
  if (!file) throw ApiError.validation({ file: 'اختر ملف المستند' });
  if (file.size === 0 || file.buffer.length === 0) throw ApiError.validation({ file: 'الملف فارغ' });

  const extension = detectDocumentType(file.buffer);
  if (!extension) throw ApiError.validation({ file: 'نوع الملف غير مدعوم. الصيغ المدعومة: PDF وJPG وPNG' }, 'نوع الملف غير مدعوم');

  const originalName = sanitizeFileName(file.originalname, `document.${extension}`);
  const clientExtension = fileNameExtension(originalName);
  if (clientExtension && !CLIENT_EXTENSIONS.has(clientExtension)) {
    throw ApiError.validation({ file: 'امتداد الملف غير مدعوم. الصيغ المدعومة: PDF وJPG وPNG' }, 'نوع الملف غير مدعوم');
  }
  if (clientExtension && (clientExtension === 'jpeg' ? 'jpg' : clientExtension) !== extension) {
    throw ApiError.validation({ file: 'محتوى الملف لا يطابق امتداده' }, 'نوع الملف غير مدعوم');
  }

  return { extension, originalName, buffer: file.buffer };
}

/**
 * Validates the file by its real content, writes it to private storage, then records it. If the
 * record cannot be saved the file is removed again, so no orphaned file or record is left behind.
 */
export async function createDocument(
  userId: string,
  platform: 'web' | 'mobile',
  fields: UploadDocumentFields,
  file: UploadedFile | undefined,
): Promise<CustomerDocumentView> {
  const { extension, originalName, buffer } = inspectUploadedFile(file);

  await assertCanUpload(userId);

  const stored = await storeDocumentFile(userId, extension, buffer);
  try {
    const doc = await CustomerDocumentModel.create({
      owner: oid(userId),
      name: fields.name,
      category: fields.category,
      ...(fields.notes ? { notes: fields.notes } : {}),
      ...(fields.docType ? { docType: fields.docType } : {}),
      originalName,
      storageKey: stored.key,
      extension,
      mimeType: DOCUMENT_FILE_TYPES[extension],
      size: buffer.length,
      sha256: stored.sha256,
      uploadedFrom: platform,
    });
    return { ...toPublicDocument(doc), requests: [], locked: false };
  } catch (error) {
    await removeDocumentFile(stored.key);
    throw error;
  }
}

/** Only name, category and notes can change; owner, file and dates never do. */
export async function updateDocument(userId: string, id: string, input: UpdateDocumentInput): Promise<CustomerDocumentView> {
  const set: Record<string, unknown> = {};
  const unset: Record<string, ''> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.category !== undefined) set.category = input.category;
  if (input.notes !== undefined) {
    if (input.notes) set.notes = input.notes;
    else unset.notes = '';
  }
  // Metadata only: the file itself never changes, so a document attached to a request stays valid.
  if (input.docType !== undefined) {
    if (input.docType) set.docType = input.docType;
    else unset.docType = '';
  }
  const update: Record<string, unknown> = {};
  if (Object.keys(set).length) update.$set = set;
  if (Object.keys(unset).length) update.$unset = unset;

  const doc = await CustomerDocumentModel.findOneAndUpdate({ _id: oid(id), ...ownerScope(userId) }, update, {
    returnDocument: 'after',
    runValidators: true,
    projection: PUBLIC_DOCUMENT_FIELDS,
  }).lean();
  if (!doc) throw documentNotFound();
  return withLinks(toPublicDocument(doc), await linkedRequests(userId, [doc._id]));
}

/**
 * Deletes the record first (the document disappears at once), then its file. A document attached
 * to any review request is part of that request's history: 409 DOCUMENT_LOCKED.
 */
export async function deleteDocument(userId: string, id: string): Promise<{ deleted: true }> {
  if (await ReviewRequestModel.exists({ ...ownerScope(userId), 'documents.document': oid(id) })) throw documentLocked();
  const doc = await CustomerDocumentModel.findOneAndDelete({ _id: oid(id), ...ownerScope(userId) }).select('+storageKey').lean();
  if (!doc) throw documentNotFound();
  await removeDocumentFile(doc.storageKey);
  return { deleted: true };
}

export interface OpenedDocument {
  document: PublicDocument;
  stream: ReadStream;
  size: number;
}

/**
 * Loads a document matching `filter` (customers: id + owner; admins: id) with its file. A record
 * whose file is missing from storage (lost disk) is reported in the server log and answered 404.
 */
export async function openDocument(filter: Record<string, unknown>): Promise<OpenedDocument> {
  const doc = await CustomerDocumentModel.findOne(filter, PUBLIC_DOCUMENT_FIELDS).select('+storageKey').lean<CustomerDocument>();
  if (!doc) throw documentNotFound();
  const file = await openDocumentFile(doc.storageKey);
  if (!file) {
    log.error('Document file missing from storage (check DOCUMENTS_DIR persistence)', { documentId: doc._id.toString() });
    throw ApiError.notFound('ملف المستند غير متاح حالياً، تواصل مع فريق دقة', { code: 'DOCUMENT_FILE_MISSING' });
  }
  return { document: toPublicDocument(doc), stream: file.stream, size: file.size };
}

export const openOwnDocument = (userId: string, id: string) => openDocument({ _id: oid(id), ...ownerScope(userId) });
