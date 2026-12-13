import { Types, type PipelineStage } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { createLogger } from '../../utils/logger.js';
import {
  CustomerDocumentModel,
  DOCUMENT_CATEGORIES,
  PUBLIC_DOCUMENT_FIELDS,
  toPublicDocument,
  type DocumentCategory,
  type PublicDocument,
} from '../documents/document.model.js';
import { openDocument, type OpenedDocument } from '../documents/documents.service.js';
import { UserModel } from '../users/user.model.js';
import type { AdminCustomerDocumentsQuery, AdminCustomersQuery } from '../documents/documents.validation.js';
import { userSearchFilter } from './admin-users.service.js';

/**
 * Documents management (Admin Dashboard): customers with their document counts, one customer's
 * documents, and the files themselves. Read-only: admins view and download, they never edit, move
 * or delete customer documents. Every document returned carries its owner, so the dashboard always
 * shows whose document it is. Counts come from the database, never from a page of results.
 * Customers are addressed by email (as on the users page): no internal user ids leave the server.
 */

const log = createLogger('admin-documents');

/** Customers = every account that is not an admin. */
const CUSTOMER_FILTER = { role: { $ne: 'admin' } } as const;

const fullName = (u: { firstName: string; secondName: string; thirdName: string }) =>
  [u.firstName, u.secondName, u.thirdName].filter(Boolean).join(' ');
const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);

export async function getDocumentsSummary() {
  const [totalCustomers, totalDocuments, stats] = await Promise.all([
    UserModel.countDocuments(CUSTOMER_FILTER),
    CustomerDocumentModel.countDocuments({}),
    CustomerDocumentModel.aggregate<{ owners: number; bytes: number }>([
      { $group: { _id: '$owner', bytes: { $sum: '$size' } } },
      { $group: { _id: null, owners: { $sum: 1 }, bytes: { $sum: '$bytes' } } },
    ]),
  ]);
  return {
    totalCustomers,
    totalDocuments,
    customersWithDocuments: stats[0]?.owners ?? 0,
    totalBytes: stats[0]?.bytes ?? 0,
  };
}

export interface AdminDocumentCustomer {
  email: string;
  fullName: string;
  phone: string;
  isEmailVerified: boolean;
  createdAt: string;
  documentsCount: number;
  lastUploadedAt: string | null;
  totalBytes: number;
}

interface CustomerRow {
  firstName: string;
  secondName: string;
  thirdName: string;
  email: string;
  phone: string;
  isEmailVerified: boolean;
  createdAt: Date;
  stats: { count: number; last: Date | null; bytes: number }[];
}

/** Per-customer document figures, through the { owner, createdAt } index. */
const statsLookup: PipelineStage = {
  $lookup: {
    from: CustomerDocumentModel.collection.name,
    localField: '_id',
    foreignField: 'owner',
    pipeline: [{ $group: { _id: null, count: { $sum: 1 }, last: { $max: '$createdAt' }, bytes: { $sum: '$size' } } }],
    as: 'stats',
  },
};

const PROFILE = { firstName: 1, secondName: 1, thirdName: 1, email: 1, phone: 1, isEmailVerified: 1, createdAt: 1, stats: 1 } as const;

export async function listDocumentCustomers(query: AdminCustomersQuery) {
  const search = userSearchFilter(query.search);
  const match = search ? { $and: [CUSTOMER_FILTER, search] } : CUSTOMER_FILTER;
  const skip = (query.page - 1) * query.limit;

  // Sorting by a user field pages first and looks up only that page; sorting by document figures
  // needs them for every matching customer first.
  let pipeline: PipelineStage[];
  if (query.sort === 'newest' || query.sort === 'name') {
    const sort: Record<string, 1 | -1> =
      query.sort === 'name' ? { firstName: 1, secondName: 1, thirdName: 1, _id: 1 } : { createdAt: -1, _id: -1 };
    pipeline = [{ $match: match }, { $sort: sort }, { $skip: skip }, { $limit: query.limit }, statsLookup, { $project: PROFILE }];
  } else {
    const sort: Record<string, 1 | -1> =
      query.sort === 'documents' ? { documentsCount: -1, lastUploadedAt: -1, _id: 1 } : { lastUploadedAt: -1, documentsCount: -1, _id: 1 };
    pipeline = [
      { $match: match },
      statsLookup,
      {
        $addFields: {
          documentsCount: { $ifNull: [{ $first: '$stats.count' }, 0] },
          lastUploadedAt: { $ifNull: [{ $first: '$stats.last' }, null] },
        },
      },
      { $sort: sort },
      { $skip: skip },
      { $limit: query.limit },
      { $project: PROFILE },
    ];
  }

  const [total, rows] = await Promise.all([
    UserModel.countDocuments(match),
    UserModel.aggregate<CustomerRow>(pipeline).collation(query.sort === 'name' ? { locale: 'ar', strength: 1 } : { locale: 'simple' }),
  ]);

  const items: AdminDocumentCustomer[] = rows.map((row) => ({
    email: row.email,
    fullName: fullName(row),
    phone: row.phone,
    isEmailVerified: row.isEmailVerified,
    createdAt: iso(row.createdAt) ?? '',
    documentsCount: row.stats[0]?.count ?? 0,
    lastUploadedAt: iso(row.stats[0]?.last),
    totalBytes: row.stats[0]?.bytes ?? 0,
  }));
  return { items, page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) };
}

export interface AdminDocument extends PublicDocument {
  /** Always present: whose document this is. */
  owner: { email: string; fullName: string };
}

/** One customer (by email) and a page of their documents, newest first. */
export async function getCustomerDocuments(query: AdminCustomerDocumentsQuery) {
  const user = await UserModel.findOne({ email: query.email }, { firstName: 1, secondName: 1, thirdName: 1, email: 1, phone: 1, isEmailVerified: 1, createdAt: 1, role: 1 }).lean();
  if (!user) throw ApiError.notFound('العميل غير موجود', { code: 'USER_NOT_FOUND' });

  const owner = { owner: user._id };
  const filter: Record<string, unknown> = { ...owner };
  if (query.category) filter.category = query.category;

  const [total, docs, perCategory] = await Promise.all([
    CustomerDocumentModel.countDocuments(filter),
    CustomerDocumentModel.find(filter, PUBLIC_DOCUMENT_FIELDS)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    CustomerDocumentModel.aggregate<{ _id: DocumentCategory; count: number; bytes: number; last: Date }>([
      { $match: owner },
      { $group: { _id: '$category', count: { $sum: 1 }, bytes: { $sum: '$size' }, last: { $max: '$createdAt' } } },
    ]),
  ]);

  const byCategory = Object.fromEntries(DOCUMENT_CATEGORIES.map((c) => [c, 0])) as Record<DocumentCategory, number>;
  for (const row of perCategory) if (row._id in byCategory) byCategory[row._id] = row.count;
  const lastUploaded = perCategory.reduce<Date | null>((last, row) => (!last || row.last > last ? row.last : last), null);

  const ownerInfo = { email: user.email, fullName: fullName(user) };
  return {
    customer: {
      ...ownerInfo,
      phone: user.phone,
      isEmailVerified: user.isEmailVerified,
      role: user.role === 'admin' ? 'admin' : 'user',
      createdAt: iso((user as unknown as { createdAt: Date }).createdAt) ?? '',
      documentsCount: perCategory.reduce((sum, row) => sum + row.count, 0),
      totalBytes: perCategory.reduce((sum, row) => sum + row.bytes, 0),
      lastUploadedAt: iso(lastUploaded),
      byCategory,
    },
    items: docs.map((doc): AdminDocument => ({ ...toPublicDocument(doc), owner: ownerInfo })),
    page: query.page,
    limit: query.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
  };
}

/** The customer a document belongs to (upload notifications carry the document id only). */
export async function getDocumentCustomer(id: string) {
  const doc = await CustomerDocumentModel.findById(id, { owner: 1 }).lean();
  const user = doc && (await UserModel.findById(doc.owner, { email: 1 }).lean());
  if (!user) throw ApiError.notFound('المستند غير موجود أو قام العميل بحذفه', { code: 'DOCUMENT_NOT_FOUND' });
  return { email: user.email };
}

/** Any customer's document file (admins only). Each access is recorded in the server log. */
export async function openDocumentForAdmin(adminId: string, id: string): Promise<OpenedDocument> {
  const opened = await openDocument({ _id: new Types.ObjectId(id) });
  log.info('Admin opened a customer document', { adminId, documentId: id });
  return opened;
}
