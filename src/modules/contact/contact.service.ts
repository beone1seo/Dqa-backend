import { Types } from 'mongoose';
import { buildContactReplyEmail } from '../../services/email/contact-reply.template.js';
import { isEmailConfigured, sendEmail } from '../../services/email/email.service.js';
import { ApiError } from '../../utils/ApiError.js';
import { createLogger, serializeError } from '../../utils/logger.js';
import { toAsciiDigits } from '../auth/auth.rules.js';
import { ServiceModel } from '../catalog/service.model.js';
import { serviceLinkParams } from '../notifications/destination-links.js';
import { isDuplicateKey } from '../notifications/notification.publisher.js';
import { REVIEW_STATUS_LABELS, type ReviewStatus } from '../reviews/review.constants.js';
import { ReviewRequestModel } from '../reviews/review-request.model.js';
import { oid, serviceSnapshot } from '../reviews/reviews.service.js';
import { UserModel } from '../users/user.model.js';
import {
  APP_ONLY_DESTINATIONS,
  CONTACT_LIMITS,
  CONTACT_STATUS_LABELS,
  CONTACT_STATUSES,
  CONTACT_TOPIC_LABELS,
  REPLY_DESTINATION_LABELS,
  type ContactStatus,
  type ContactTopic,
  type ReplyDestination,
} from './contact.constants.js';
import { ContactMessageModel, nextContactNumber, type ContactMessage } from './contact.model.js';
import { notifyAdminsOfContact, notifyCustomerOfReply } from './contact-notifications.js';
import type { AdminReplyInput, CreateContactMessageInput, ListContactMessagesQuery, ListOwnMessagesQuery, ReplyDestinationInput } from './contact.validation.js';

/**
 * Contact messages and their conversations.
 *
 * Isolation: customer queries are always scoped by `owner` = the verified session's user id, so
 * another customer's (or a guest's) message answers 404 like a missing one. Guests can only send;
 * they have no inbox, so there is nothing they could read back. Admin functions are only mounted
 * behind requireAdmin.
 */

const log = createLogger('contact');

const notFound = () => ApiError.notFound('الرسالة غير موجودة', { code: 'CONTACT_MESSAGE_NOT_FOUND' });
const conversationFull = () =>
  ApiError.conflict('وصلت هذه المحادثة للحد الأقصى من الرسائل، يرجى إرسال استفسار جديد', { code: 'CONTACT_CONVERSATION_FULL' });

type Entry = ContactMessage['messages'][number] & { _id: Types.ObjectId };
const entries = (doc: ContactMessage) => doc.messages as unknown as Entry[];

const paramsOf = (params: unknown): Record<string, string> =>
  params instanceof Map ? (Object.fromEntries(params) as Record<string, string>) : { ...((params ?? {}) as Record<string, string>) };

const destinationView = (entry: Entry) =>
  entry.destination
    ? {
        screen: entry.destination.screen,
        params: paramsOf(entry.destination.params),
        label: entry.destination.label,
        appOnly: APP_ONLY_DESTINATIONS.has(entry.destination.screen as ReplyDestination),
      }
    : null;

const summary = (doc: ContactMessage) => ({
  id: doc._id.toString(),
  number: doc.number,
  status: doc.status as ContactStatus,
  statusLabel: CONTACT_STATUS_LABELS[doc.status as ContactStatus],
  topic: doc.topic as ContactTopic,
  topicLabel: CONTACT_TOPIC_LABELS[doc.topic as ContactTopic],
  service: doc.service ? { id: doc.service.id.toString(), title: doc.service.title, path: doc.service.path ?? '' } : null,
  createdAt: doc.createdAt.toISOString(),
  lastMessageAt: doc.lastMessageAt.toISOString(),
  lastAuthor: doc.lastAuthor === 'admin' ? ('team' as const) : ('customer' as const),
  preview: (entries(doc).at(-1)?.body ?? '').slice(0, 160),
});

/** What the customer sees: never which admin replied. */
const customerDetail = (doc: ContactMessage) => ({
  message: {
    ...summary(doc),
    messages: entries(doc).map((entry) => ({
      id: entry._id.toString(),
      author: entry.author === 'admin' ? ('team' as const) : ('customer' as const),
      body: entry.body,
      destination: destinationView(entry),
      createdAt: entry.createdAt.toISOString(),
    })),
  },
});

const pageOf = (query: { page: number; limit: number }, total: number) => ({
  page: query.page,
  limit: query.limit,
  total,
  totalPages: Math.max(1, Math.ceil(total / query.limit)),
});

// ---------------------------------------------------------------- customer

/** Saves a contact form (guest or signed-in). A guest only gets the reference number back. */
export async function submitMessage(userId: string | undefined, platform: 'web' | 'mobile', input: CreateContactMessageInput) {
  const owner = userId ? oid(userId) : null;
  const receipt = (doc: { _id: Types.ObjectId; number: string }, created: boolean) => ({
    created,
    message: { number: doc.number, ...(owner && { id: doc._id.toString() }) },
  });
  const sent = await ContactMessageModel.findOne({ owner, clientKey: input.clientKey }, { number: 1 }).lean();
  if (sent) return receipt(sent, false);

  const service = input.serviceId ? await serviceSnapshot(input.serviceId) : undefined;
  const now = new Date();
  const messageId = new Types.ObjectId();
  try {
    const doc = await ContactMessageModel.create({
      number: await nextContactNumber(now),
      owner,
      clientKey: input.clientKey,
      name: input.name,
      phone: input.phone,
      ...(input.email && { email: input.email }),
      topic: service ? 'service' : input.topic,
      ...(service && { service }),
      platform,
      status: 'new',
      lastAuthor: 'customer',
      lastMessageAt: now,
      messages: [{ _id: messageId, author: 'customer', body: input.message, createdAt: now }],
    });
    notifyAdminsOfContact(doc, 'contact_message_submitted', messageId.toString(), now);
    log.info('Contact message received', { number: doc.number, platform, guest: !owner });
    return receipt(doc, true);
  } catch (error) {
    if (isDuplicateKey(error)) {
      const again = await ContactMessageModel.findOne({ owner, clientKey: input.clientKey }, { number: 1 }).lean();
      if (again) return receipt(again, false);
    }
    throw error;
  }
}

export async function listOwnMessages(userId: string, query: ListOwnMessagesQuery) {
  const filter = { owner: oid(userId) };
  const [total, rows] = await Promise.all([
    ContactMessageModel.countDocuments(filter),
    ContactMessageModel.find(filter)
      .sort({ lastMessageAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);
  return { items: (rows as unknown as ContactMessage[]).map(summary), ...pageOf(query, total) };
}

export async function getOwnMessage(userId: string, id: string) {
  const doc = (await ContactMessageModel.findOne({ _id: oid(id), owner: oid(userId) }).lean()) as unknown as ContactMessage | null;
  if (!doc) throw notFound();
  return customerDetail(doc);
}

/** Room for one more message: the last allowed position is still empty. */
const HAS_ROOM = { [`messages.${CONTACT_LIMITS.conversationMessages - 1}`]: { $exists: false } };

/** A follow-up from the customer: an answered conversation goes back to "قيد المتابعة". */
export async function customerReply(userId: string, id: string, text: string) {
  const scope = { _id: oid(id), owner: oid(userId) };
  const now = new Date();
  const messageId = new Types.ObjectId();
  const doc = (await ContactMessageModel.findOneAndUpdate(
    { ...scope, ...HAS_ROOM },
    { $push: { messages: { _id: messageId, author: 'customer', body: text, createdAt: now } }, $set: { lastAuthor: 'customer', lastMessageAt: now } },
    { returnDocument: 'after', runValidators: true },
  ).lean()) as unknown as ContactMessage | null;
  if (!doc) {
    if (await ContactMessageModel.exists(scope)) throw conversationFull();
    throw notFound();
  }
  if (doc.status === 'replied') {
    // Only while the customer's message is still the last one (an admin may have answered meanwhile).
    const reopened = await ContactMessageModel.updateOne({ ...scope, status: 'replied', lastAuthor: 'customer' }, { $set: { status: 'in_progress' } });
    if (reopened.modifiedCount) doc.status = 'in_progress';
  }
  notifyAdminsOfContact(doc, 'contact_customer_replied', messageId.toString(), now);
  return customerDetail(doc);
}

// ---------------------------------------------------------------- admin

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const adminSummary = (doc: ContactMessage, accountEmail?: string) => ({
  ...summary(doc),
  needsReply: doc.lastAuthor === 'customer',
  platform: doc.platform,
  customer: { name: doc.name, phone: doc.phone, email: doc.email ?? null, registered: Boolean(doc.owner), accountEmail: accountEmail ?? null },
});

export async function listMessages(query: ListContactMessagesQuery) {
  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;
  if (query.topic) filter.topic = query.topic;
  if (query.serviceId) filter['service.id'] = oid(query.serviceId);
  const search = toAsciiDigits(query.search ?? '').trim();
  if (search) {
    const or: Record<string, unknown>[] = [
      { number: { $regex: escapeRegex(search.toUpperCase()) } },
      { name: { $regex: escapeRegex(search), $options: 'i' } },
      { email: { $regex: escapeRegex(search.toLowerCase()) } },
    ];
    const digits = search.replace(/[\s()+-]/g, '');
    if (/^\d{3,}$/.test(digits)) or.push({ phone: { $regex: escapeRegex(digits.replace(/^(20|0)/, '')) } });
    filter.$or = or;
  }
  const [total, rows, counts, needsReply] = await Promise.all([
    ContactMessageModel.countDocuments(filter),
    ContactMessageModel.find(filter)
      .sort({ lastMessageAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    ContactMessageModel.aggregate<{ _id: ContactStatus; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    ContactMessageModel.countDocuments({ lastAuthor: 'customer' }),
  ]);
  const byStatus = Object.fromEntries(CONTACT_STATUSES.map((status) => [status, 0])) as Record<ContactStatus, number>;
  for (const row of counts) byStatus[row._id] = row.count;
  return {
    items: (rows as unknown as ContactMessage[]).map((doc) => adminSummary(doc)),
    counters: { total: counts.reduce((sum, row) => sum + row.count, 0), byStatus, needsReply },
    ...pageOf(query, total),
  };
}

async function adminDetail(doc: ContactMessage) {
  const adminIds = [...new Set(entries(doc).flatMap((entry) => (entry.admin ? [entry.admin.toString()] : [])))].map(oid);
  const [account, admins, requests] = await Promise.all([
    doc.owner ? UserModel.findById(doc.owner, { email: 1 }).lean() : null,
    UserModel.find({ _id: { $in: adminIds } }, { firstName: 1, secondName: 1 }).lean(),
    doc.owner ? ReviewRequestModel.find({ owner: doc.owner }, { number: 1, status: 1, 'service.title': 1 }).sort({ createdAt: -1 }).limit(50).lean() : [],
  ]);
  const names = new Map(admins.map((admin) => [admin._id.toString(), [admin.firstName, admin.secondName].filter(Boolean).join(' ')]));
  return {
    message: {
      ...adminSummary(doc, account?.email),
      /** Replies reach a registered customer in the app / website; a guest only by email, when possible. */
      replyChannel: doc.owner ? ('in_app' as const) : doc.email && isEmailConfigured() ? ('email' as const) : ('none' as const),
      messages: entries(doc).map((entry) => ({
        id: entry._id.toString(),
        author: entry.author,
        authorName: entry.author === 'admin' ? (names.get(entry.admin?.toString() ?? '') ?? 'فريق دقة') : doc.name,
        body: entry.body,
        destination: destinationView(entry),
        emailDelivery: entry.emailDelivery ?? null,
        createdAt: entry.createdAt.toISOString(),
      })),
      /** This customer's review requests: possible destinations of a reply. */
      reviewRequests: requests.map((request) => ({
        id: request._id.toString(),
        number: request.number,
        statusLabel: REVIEW_STATUS_LABELS[request.status as ReviewStatus],
        serviceTitle: request.service?.title ?? null,
      })),
    },
  };
}

async function findForAdmin(id: string) {
  const doc = (await ContactMessageModel.findById(oid(id)).lean()) as unknown as ContactMessage | null;
  if (!doc) throw notFound();
  return doc;
}

export const getMessage = async (id: string) => adminDetail(await findForAdmin(id));

export async function changeStatus(id: string, status: ContactStatus) {
  const doc = (await ContactMessageModel.findByIdAndUpdate(oid(id), { $set: { status } }, { returnDocument: 'after' }).lean()) as unknown as ContactMessage | null;
  if (!doc) throw notFound();
  return adminDetail(doc);
}

interface ResolvedDestination {
  screen: ReplyDestination;
  params: Record<string, string>;
  label: string;
}

/** Checks the chosen destination and turns it into stored, id-based link parameters. */
async function resolveDestination(doc: ContactMessage, input: ReplyDestinationInput): Promise<ResolvedDestination> {
  if (!doc.owner) throw ApiError.validation({ destination: 'إضافة وجهة متاحة للعملاء المسجلين فقط' });
  const label = REPLY_DESTINATION_LABELS[input.screen];
  if ('requestId' in input) {
    // Only this customer's own requests: a link never points to someone else's record.
    const request = await ReviewRequestModel.findOne({ _id: oid(input.requestId), owner: doc.owner }, { number: 1 }).lean();
    if (!request) throw ApiError.validation({ destination: 'طلب المراجعة غير موجود لدى هذا العميل' });
    return { screen: input.screen, params: { id: request._id.toString() }, label: `${label} ${request.number}` };
  }
  if ('serviceId' in input && input.serviceId) {
    const service = await ServiceModel.findOne({ _id: oid(input.serviceId), isActive: true }, { title: 1 }).lean();
    if (!service) throw ApiError.validation({ destination: 'الخدمة غير موجودة أو غير مفعّلة' });
    return { screen: input.screen, params: await serviceLinkParams({ serviceId: input.serviceId }), label: `${label}: ${service.title}`.slice(0, 200) };
  }
  return { screen: input.screen, params: {}, label };
}

/**
 * The team's reply: stored in the conversation (status "تم الرد"), then the customer is notified in
 * their inbox. A guest has no inbox: the reply is emailed when an address was given and email is
 * configured, and the outcome is kept with the reply.
 */
export async function adminReply(adminId: string, id: string, input: AdminReplyInput) {
  const before = await findForAdmin(id);
  const destination = input.destination ? await resolveDestination(before, input.destination) : undefined;
  const now = new Date();
  const messageId = new Types.ObjectId();
  const doc = (await ContactMessageModel.findOneAndUpdate(
    { _id: before._id, ...HAS_ROOM },
    {
      $push: { messages: { _id: messageId, author: 'admin', admin: oid(adminId), body: input.body, ...(destination && { destination }), createdAt: now } },
      $set: { status: 'replied', lastAuthor: 'admin', lastMessageAt: now },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean()) as unknown as ContactMessage | null;
  if (!doc) {
    if (await ContactMessageModel.exists({ _id: before._id })) throw conversationFull();
    throw notFound();
  }
  log.info('Admin replied to a contact message', { adminId, number: doc.number });

  if (doc.owner) {
    notifyCustomerOfReply({ ...doc, owner: doc.owner }, messageId.toString(), now, destination);
    return adminDetail(doc);
  }

  const emailDelivery = await emailGuest(doc, input.body);
  const recorded = (await ContactMessageModel.findOneAndUpdate(
    { _id: doc._id, 'messages._id': messageId },
    { $set: { 'messages.$.emailDelivery': emailDelivery } },
    { returnDocument: 'after' },
  ).lean()) as unknown as ContactMessage | null;
  return adminDetail(recorded ?? doc);
}

async function emailGuest(doc: ContactMessage, reply: string): Promise<'sent' | 'failed' | 'none'> {
  if (!doc.email || !isEmailConfigured()) return 'none';
  try {
    const email = buildContactReplyEmail({ name: doc.name, number: doc.number, question: entries(doc)[0]?.body ?? '', reply });
    await sendEmail({ to: doc.email, ...email, tag: 'contact_reply' });
    return 'sent';
  } catch (error) {
    log.error('Contact reply email failed', { number: doc.number, error: serializeError(error).message });
    return 'failed';
  }
}

export async function deleteMessage(adminId: string, id: string) {
  const doc = await ContactMessageModel.findByIdAndDelete(oid(id), { projection: { number: 1 } }).lean();
  if (!doc) throw notFound();
  log.info('Admin deleted a contact message', { adminId, number: doc.number });
  return { deleted: true };
}
