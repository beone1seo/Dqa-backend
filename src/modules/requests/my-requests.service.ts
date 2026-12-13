import { Types, type PipelineStage } from 'mongoose';
import { CONTACT_STATUS_LABELS, CONTACT_TOPIC_LABELS, type ContactStatus, type ContactTopic } from '../contact/contact.constants.js';
import { ContactMessageModel } from '../contact/contact.model.js';
import { AWAITING_CUSTOMER, REQUEST_SOURCE_LABELS, REVIEW_STATUS_LABELS, type RequestSource, type ReviewStatus } from '../reviews/review.constants.js';
import { ReviewRequestModel } from '../reviews/review-request.model.js';
import { appointmentView, type Appointment } from './appointment.js';
import type { MyRequestsQuery } from './my-requests.routes.js';

/**
 * "طلباتي": everything the signed-in customer sent to DQA in one list: service requests from the
 * questionnaires, document review requests and contact form messages. It only reads the existing
 * records (each keeps its own detail endpoint); both sides are matched by owner first, so another
 * customer's record can never appear.
 */

interface Row {
  _id: Types.ObjectId;
  kind: 'request' | 'contact';
  source?: RequestSource;
  number: string;
  status: string;
  serviceTitle?: string;
  topic?: ContactTopic;
  appointment?: Appointment;
  createdAt: Date;
  lastActivityAt: Date;
}

const SOURCE_FILTERS: Record<NonNullable<MyRequestsQuery['type']>, { requests: Record<string, unknown> | null; contact: boolean }> = {
  service: { requests: { source: 'questionnaire' }, contact: false },
  documents: { requests: { source: { $in: ['documents', null] } }, contact: false },
  contact: { requests: null, contact: true },
};

const requestFields = {
  kind: { $literal: 'request' },
  source: { $ifNull: ['$source', 'documents'] },
  number: 1,
  status: 1,
  serviceTitle: '$service.title',
  appointment: 1,
  createdAt: 1,
  lastActivityAt: { $max: ['$submittedAt', '$statusChangedAt', '$lastCustomerActivityAt', '$lastAdminActivityAt'] },
};
const contactFields = {
  kind: { $literal: 'contact' },
  number: 1,
  status: 1,
  serviceTitle: '$service.title',
  topic: 1,
  appointment: { $last: { $filter: { input: '$messages.appointment', as: 'item', cond: { $ne: [{ $type: '$$item' }, 'missing'] } } } },
  createdAt: 1,
  lastActivityAt: '$lastMessageAt',
};

export async function listMyRequests(userId: string, query: MyRequestsQuery) {
  const owner = new Types.ObjectId(userId);
  const wanted = query.type ? SOURCE_FILTERS[query.type] : { requests: {}, contact: true };
  const page: PipelineStage.FacetPipelineStage[] = [{ $sort: { lastActivityAt: -1, _id: -1 } }, { $skip: (query.page - 1) * query.limit }, { $limit: query.limit }];
  const contactPart = [{ $match: { owner } }, { $project: contactFields }];

  const rows = wanted.requests
    ? await ReviewRequestModel.aggregate<Row>([
        { $match: { owner, ...wanted.requests } },
        { $project: requestFields },
        ...(wanted.contact ? [{ $unionWith: { coll: ContactMessageModel.collection.name, pipeline: contactPart } } as PipelineStage] : []),
        ...page,
      ])
    : await ContactMessageModel.aggregate<Row>([...contactPart, ...page]);

  const [service, all, contact] = await Promise.all([
    ReviewRequestModel.countDocuments({ owner, source: 'questionnaire' }),
    ReviewRequestModel.countDocuments({ owner }),
    ContactMessageModel.countDocuments({ owner }),
  ]);
  const counts = { all: all + contact, service, documents: all - service, contact };
  const total = counts[query.type ?? 'all'];
  return {
    items: rows.map(itemView),
    counts,
    page: query.page,
    limit: query.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
  };
}

function itemView(row: Row) {
  const base = {
    id: row._id.toString(),
    kind: row.kind,
    number: row.number,
    status: row.status,
    appointment: appointmentView(row.appointment),
    createdAt: row.createdAt.toISOString(),
    lastActivityAt: row.lastActivityAt.toISOString(),
  };
  if (row.kind === 'contact') {
    return {
      ...base,
      source: 'contact' as const,
      sourceLabel: 'رسالة تواصل',
      title: row.serviceTitle ?? CONTACT_TOPIC_LABELS[row.topic ?? 'general'],
      statusLabel: CONTACT_STATUS_LABELS[row.status as ContactStatus],
      awaitingCustomer: false,
    };
  }
  const source = row.source ?? 'documents';
  return {
    ...base,
    source,
    sourceLabel: REQUEST_SOURCE_LABELS[source],
    title: row.serviceTitle ?? 'طلب مراجعة مستندات',
    statusLabel: REVIEW_STATUS_LABELS[row.status as ReviewStatus],
    awaitingCustomer: AWAITING_CUSTOMER.includes(row.status as ReviewStatus),
  };
}
