import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { UserModel } from '../users/user.model.js';
import { CAMPAIGN_LIMITS, CampaignModel, type Campaign, type CampaignStatus } from './campaign.model.js';
import type { CreateCampaignInput, DestinationInput, ListCampaignsQuery, SendCampaignInput, UpdateCampaignInput } from './campaign.validation.js';
import { kickCampaignWorker } from './campaign.worker.js';
import { pageLinkParams, serviceLinkParams } from './destination-links.js';
import { isDuplicateKey } from './notification.publisher.js';
import { env } from '../../config/env.js';

/**
 * Admin notification campaigns (Dashboard "إدارة الإشعارات"). Saving creates or edits a draft and
 * never sends anything; only POST /:id/send (after the Dashboard's confirmation step) queues the
 * campaign for the background sender (campaign.worker.ts).
 * Recipients are addressed by email; internal user ids never leave the server.
 */

const notFound = () => ApiError.notFound('الإشعار غير موجود', { code: 'CAMPAIGN_NOT_FOUND' });
const oid = (value: string) => new Types.ObjectId(value);
const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type StoredDestination = { screen: string; params?: unknown } | null | undefined;
type PublicDestination = { screen: string; path?: string; serviceId?: string; pageKey?: string; url?: string } | null;

/** Input -> stored link. Services and pages are stored by their stable id / key (plus the current path). */
async function toStoredDestination(input: DestinationInput | undefined) {
  if (!input) return null;
  if (input.screen === 'service') {
    const value = input as { serviceId?: string; path?: string };
    return { screen: 'service', params: await serviceLinkParams({ serviceId: value.serviceId, path: value.path }) };
  }
  if (input.screen === 'page' && 'pageKey' in input) return { screen: 'page', params: await pageLinkParams(input.pageKey) };
  if (input.screen === 'link' && 'url' in input) return { screen: 'link', params: { url: input.url } };
  return { screen: input.screen };
}

function toPublicDestination(stored: StoredDestination): PublicDestination {
  if (!stored) return null;
  const params = stored.params instanceof Map ? Object.fromEntries(stored.params) : ((stored.params ?? {}) as Record<string, string>);
  return {
    screen: stored.screen,
    ...(typeof params.path === 'string' && { path: params.path }),
    ...(typeof params.serviceId === 'string' && { serviceId: params.serviceId }),
    ...(typeof params.key === 'string' && stored.screen === 'page' && { pageKey: params.key }),
    ...(typeof params.url === 'string' && { url: params.url }),
  };
}

interface PersonSummary {
  fullName: string;
  email: string;
  phone: string;
}

const tally = (value: { accepted?: number; failed?: number; unavailable?: number } | null | undefined) => ({
  accepted: value?.accepted ?? 0,
  failed: value?.failed ?? 0,
  unavailable: value?.unavailable ?? 0,
});

export interface AdminCampaign {
  id: string;
  title: string;
  body: string;
  webDestination: PublicDestination;
  appDestination: PublicDestination;
  platform: Campaign['platform'];
  audience: { type: 'all' | 'user'; user: PersonSummary | null };
  status: CampaignStatus;
  createdBy: PersonSummary | null;
  sentBy: PersonSummary | null;
  createdAt: string;
  updatedAt: string;
  queuedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  lastError: string | null;
  stats: {
    targeted: number;
    inboxCreated: number;
    duplicates: number;
    pushDisabled: number;
    noDevices: number;
    web: { accepted: number; failed: number; unavailable: number };
    mobile: { accepted: number; failed: number; unavailable: number };
  };
}

async function peopleById(ids: (Types.ObjectId | null | undefined)[]): Promise<Map<string, PersonSummary>> {
  const unique = [...new Set(ids.filter(Boolean).map((id) => id!.toString()))];
  if (unique.length === 0) return new Map();
  const users = await UserModel.find({ _id: { $in: unique.map(oid) } }, { firstName: 1, secondName: 1, thirdName: 1, email: 1, phone: 1 }).lean();
  return new Map(
    users.map((user) => [
      user._id.toString(),
      { fullName: [user.firstName, user.secondName, user.thirdName].filter(Boolean).join(' '), email: user.email, phone: user.phone },
    ]),
  );
}

type CampaignLean = Campaign;

async function toAdminCampaigns(docs: CampaignLean[]): Promise<AdminCampaign[]> {
  const people = await peopleById(docs.flatMap((doc) => [doc.createdBy, doc.sentBy, doc.audience?.user]));
  const person = (id: Types.ObjectId | null | undefined) => (id ? people.get(id.toString()) ?? null : null);
  return docs.map((doc) => ({
    id: doc._id.toString(),
    title: doc.title,
    body: doc.body,
    webDestination: toPublicDestination(doc.webDestination),
    appDestination: toPublicDestination(doc.appDestination),
    platform: doc.platform,
    audience: { type: doc.audience.type as 'all' | 'user', user: person(doc.audience.user) },
    status: (doc.status ?? 'draft') as CampaignStatus,
    createdBy: person(doc.createdBy),
    sentBy: person(doc.sentBy),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    queuedAt: iso(doc.queuedAt),
    startedAt: iso(doc.startedAt),
    completedAt: iso(doc.completedAt),
    lastError: doc.lastError ?? null,
    stats: {
      targeted: doc.stats?.targeted ?? 0,
      inboxCreated: doc.stats?.inboxCreated ?? 0,
      duplicates: doc.stats?.duplicates ?? 0,
      pushDisabled: doc.stats?.pushDisabled ?? 0,
      noDevices: doc.stats?.noDevices ?? 0,
      web: tally(doc.stats?.web),
      mobile: tally(doc.stats?.mobile),
    },
  }));
}

async function toAdminCampaign(doc: CampaignLean): Promise<AdminCampaign> {
  return (await toAdminCampaigns([doc]))[0]!;
}

/** The specific recipient, by email (any existing account). */
async function audienceOf(input: CreateCampaignInput['audience']) {
  if (input.type === 'all') return { type: 'all' as const, user: null };
  const user = await UserModel.findOne({ email: input.email }, { _id: 1 }).lean();
  if (!user) throw ApiError.validation({ 'audience.email': 'المستخدم غير موجود' }, 'المستخدم المحدد غير موجود');
  return { type: 'user' as const, user: user._id };
}

/** Limits and channel availability for the Dashboard form. */
export function getCampaignConfig() {
  return {
    limits: CAMPAIGN_LIMITS,
    channels: { web: Boolean(env.webPush), mobile: true },
  };
}

export async function listCampaigns(query: ListCampaignsQuery) {
  const filter: Record<string, unknown> = {};
  const search = (query.search ?? '').trim();
  if (search) {
    const re = { $regex: escapeRegex(search), $options: 'i' };
    filter.$or = [{ title: re }, { body: re }];
  }
  if (query.status) filter.status = query.status;
  const [total, docs] = await Promise.all([
    CampaignModel.countDocuments(filter),
    CampaignModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);
  return {
    items: await toAdminCampaigns(docs as unknown as CampaignLean[]),
    page: query.page,
    limit: query.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
  };
}

export async function getCampaign(id: string): Promise<AdminCampaign> {
  const doc = await CampaignModel.findById(oid(id)).lean();
  if (!doc) throw notFound();
  return toAdminCampaign(doc as unknown as CampaignLean);
}

/** Saves a new draft. A retried request with the same `requestKey` returns the first draft. */
export async function createCampaign(input: CreateCampaignInput, adminId: string): Promise<AdminCampaign> {
  if (input.requestKey) {
    const existing = await CampaignModel.findOne({ requestKey: input.requestKey }).lean();
    if (existing) return toAdminCampaign(existing as unknown as CampaignLean);
  }
  const audience = await audienceOf(input.audience);
  try {
    const created = await new CampaignModel({
      title: input.title,
      body: input.body,
      webDestination: await toStoredDestination(input.webDestination),
      appDestination: await toStoredDestination(input.appDestination),
      platform: input.platform,
      audience,
      status: 'draft',
      ...(input.requestKey && { requestKey: input.requestKey }),
      createdBy: oid(adminId),
    }).save();
    return getCampaign(created._id.toString());
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const existing = await CampaignModel.findOne({ requestKey: input.requestKey }).lean();
      if (existing) return toAdminCampaign(existing as unknown as CampaignLean);
    }
    throw error;
  }
}

const notEditable = () =>
  ApiError.conflict('لا يمكن تعديل إشعار بعد إرساله', { code: 'CAMPAIGN_NOT_EDITABLE' });

export async function updateCampaign(id: string, input: UpdateCampaignInput): Promise<AdminCampaign> {
  const set: Record<string, unknown> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.body !== undefined) set.body = input.body;
  if (input.webDestination !== undefined) set.webDestination = await toStoredDestination(input.webDestination);
  if (input.appDestination !== undefined) set.appDestination = await toStoredDestination(input.appDestination);
  if (input.platform !== undefined) set.platform = input.platform;
  if (input.audience !== undefined) set.audience = await audienceOf(input.audience);
  // Conditional update: a campaign queued meanwhile is never changed.
  const updated = await CampaignModel.findOneAndUpdate({ _id: oid(id), status: 'draft' }, { $set: set }, { returnDocument: 'after' }).lean();
  if (!updated) {
    if (await CampaignModel.exists({ _id: oid(id) })) throw notEditable();
    throw notFound();
  }
  return toAdminCampaign(updated as unknown as CampaignLean);
}

export async function deleteCampaign(id: string): Promise<{ deleted: true }> {
  const result = await CampaignModel.deleteOne({ _id: oid(id), status: 'draft' });
  if (result.deletedCount !== 1) {
    if (await CampaignModel.exists({ _id: oid(id) })) throw ApiError.conflict('لا يمكن حذف إشعار تم إرساله، يبقى في السجل', { code: 'CAMPAIGN_NOT_DELETABLE' });
    throw notFound();
  }
  return { deleted: true };
}

/**
 * Queues a draft (or resumes a failed campaign) for sending. The confirmation must name the saved
 * platform and audience, so what the admin confirmed is what is sent. Sending twice never sends
 * twice: only a draft / failed campaign moves to "queued" (atomic), and recipients already
 * processed are skipped by the inbox's unique (user, eventKey) index.
 */
export async function sendCampaign(id: string, input: SendCampaignInput, adminId: string): Promise<{ campaign: AdminCampaign; alreadySent: boolean }> {
  const current = await CampaignModel.findById(oid(id)).lean();
  if (!current) throw notFound();
  if (current.platform !== input.platform || current.audience.type !== input.audience) {
    throw ApiError.conflict('تغيرت بيانات الإشعار، راجع التأكيد وحاول مرة أخرى', { code: 'CAMPAIGN_CONFIRMATION_MISMATCH' });
  }
  if (current.audience.type === 'user' && !(await UserModel.exists({ _id: current.audience.user }))) {
    throw ApiError.conflict('المستخدم المحدد لم يعد موجوداً، عدّل المستلم', { code: 'CAMPAIGN_RECIPIENT_MISSING' });
  }

  const queued = await CampaignModel.findOneAndUpdate(
    { _id: oid(id), status: { $in: ['draft', 'failed'] } },
    { $set: { status: 'queued', queuedAt: new Date(), sentBy: oid(adminId), lastError: null, 'progress.leaseUntil': null } },
    { returnDocument: 'after' },
  ).lean();

  if (!queued) return { campaign: await getCampaign(id), alreadySent: true };
  kickCampaignWorker();
  return { campaign: await toAdminCampaign(queued as unknown as CampaignLean), alreadySent: false };
}
