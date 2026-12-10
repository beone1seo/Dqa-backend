import type { ReadStream } from 'node:fs';
import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import { createLogger } from '../../utils/logger.js';
import { UserModel } from '../users/user.model.js';
import {
  CustomerDocumentModel,
  DOCUMENT_CATEGORIES,
  DOCUMENT_EXTENSIONS,
  DOCUMENT_FILE_TYPES,
  PUBLIC_DOCUMENT_FIELDS,
  toPublicDocument,
  type DocumentCategory,
  type PublicDocument,
} from './document.model.js';
import { detectDocumentType, fileNameExtension, openDocumentFile, removeDocumentFile, sanitizeFileName, storeDocumentFile } from './document-storage.js';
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

export interface DocumentPage {
  items: PublicDocument[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export async function listDocuments(userId: string, query: ListDocumentsQuery): Promise<DocumentPage> {
  const filter: Record<string, unknown> = ownerScope(userId);
  if (query.category) filter.category = query.category;
  const [total, docs] = await Promise.all([
    CustomerDocumentModel.countDocuments(filter),
    CustomerDocumentModel.find(filter, PUBLIC_DOCUMENT_FIELDS)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);
  return {
    items: docs.map(toPublicDocument),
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
  limits: { maxFileBytes: number; maxDocuments: number; fileTypes: string[] };
}

/** Counts from the database (not from a page of results). */
export async function getDocumentSummary(userId: string): Promise<DocumentSummary> {
  const rows = await CustomerDocumentModel.aggregate<{ _id: DocumentCategory; count: number; last: Date }>([
    { $match: ownerScope(userId) },
    { $group: { _id: '$category', count: { $sum: 1 }, last: { $max: '$createdAt' } } },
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
    limits: {
      maxFileBytes: env.documents.maxFileBytes,
      maxDocuments: MAX_DOCUMENTS_PER_USER,
      fileTypes: DOCUMENT_EXTENSIONS.map((e) => e.toUpperCase()),
    },
  };
}

export async function getDocument(userId: string, id: string): Promise<PublicDocument> {
  const doc = await CustomerDocumentModel.findOne({ _id: oid(id), ...ownerScope(userId) }, PUBLIC_DOCUMENT_FIELDS).lean();
  if (!doc) throw documentNotFound();
  return toPublicDocument(doc);
}

/** Runs before the multipart body is read, so a full account never uploads megabytes for nothing. */
export async function assertCanUpload(userId: string): Promise<void> {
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
 * Validates the file by its real content, writes it to private storage, then records it. If the
 * record cannot be saved the file is removed again, so no orphaned file or record is left behind.
 */
export async function createDocument(
  userId: string,
  platform: 'web' | 'mobile',
  fields: UploadDocumentFields,
  file: UploadedFile | undefined,
): Promise<PublicDocument> {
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

  await assertCanUpload(userId);

  const stored = await storeDocumentFile(userId, extension, file.buffer);
  try {
    const doc = await CustomerDocumentModel.create({
      owner: oid(userId),
      name: fields.name,
      category: fields.category,
      ...(fields.notes ? { notes: fields.notes } : {}),
      originalName,
      storageKey: stored.key,
      extension,
      mimeType: DOCUMENT_FILE_TYPES[extension],
      size: file.buffer.length,
      sha256: stored.sha256,
      uploadedFrom: platform,
    });
    return toPublicDocument(doc);
  } catch (error) {
    await removeDocumentFile(stored.key);
    throw error;
  }
}

/** Only name, category and notes can change; owner, file and dates never do. */
export async function updateDocument(userId: string, id: string, input: UpdateDocumentInput): Promise<PublicDocument> {
  const set: Record<string, unknown> = {};
  const unset: Record<string, ''> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.category !== undefined) set.category = input.category;
  if (input.notes !== undefined) {
    if (input.notes) set.notes = input.notes;
    else unset.notes = '';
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
  return toPublicDocument(doc);
}

/** Deletes the record first (the document disappears at once), then its file. */
export async function deleteDocument(userId: string, id: string): Promise<{ deleted: true }> {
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
  const doc = await CustomerDocumentModel.findOne(filter, PUBLIC_DOCUMENT_FIELDS).select('+storageKey').lean();
  if (!doc) throw documentNotFound();
  const file = await openDocumentFile(doc.storageKey);
  if (!file) {
    log.error('Document file missing from storage (check DOCUMENTS_DIR persistence)', { documentId: doc._id.toString() });
    throw ApiError.notFound('ملف المستند غير متاح حالياً، تواصل مع فريق دقة', { code: 'DOCUMENT_FILE_MISSING' });
  }
  return { document: toPublicDocument(doc), stream: file.stream, size: file.size };
}

export const openOwnDocument = (userId: string, id: string) => openDocument({ _id: oid(id), ...ownerScope(userId) });
