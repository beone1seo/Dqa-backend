import { ApiError } from '../../utils/ApiError.js';
import { ANNUAL_TRANSACTION_VOLUME_LABELS, toAsciiDigits, type AnnualTransactionVolume } from '../auth/auth.rules.js';
import { SessionModel } from '../auth/models/session.model.js';
import { PushSubscriptionModel } from '../notifications/push-subscription.model.js';
import { UserModel, type User } from '../users/user.model.js';
import type { ListUsersQuery } from './admin.validation.js';

/** MongoDB filter document (kept loose: built only from validated, allow-listed query values). */
type Filter = Record<string, unknown>;

/**
 * Users management (Admin Dashboard). Read-only and readable: no internal ids, password hashes,
 * tokens, verification hashes or lockout counters ever leave the server. A user is addressed by
 * their (unique) email address.
 */

export type AccountStatus = 'active' | 'pending' | 'locked';

export const ACCOUNT_STATUS_LABELS: Record<AccountStatus, string> = {
  active: 'نشط',
  pending: 'بانتظار تأكيد البريد',
  locked: 'مقفل مؤقتاً',
};

export interface AdminUser {
  fullName: string;
  firstName: string;
  secondName: string;
  thirdName: string;
  email: string;
  phone: string;
  role: 'user' | 'admin';
  status: AccountStatus;
  statusLabel: string;
  isEmailVerified: boolean;
  emailVerifiedAt: string | null;
  annualTransactionVolume: string | null;
  annualTransactionVolumeLabel: string | null;
  pushEnabled: boolean;
  legalConsent: { termsVersion: string; privacyVersion: string; acceptedAt: string } | null;
  createdAt: string;
  lastLoginAt: string | null;
  passwordChangedAt: string | null;
}

export interface AdminUserDetails extends AdminUser {
  activeSessions: { platform: 'web' | 'mobile'; signedInAt: string; lastUsedAt: string }[];
  pushDevices: { platform: string; lastSeenAt: string }[];
}

/** Only readable profile fields are ever loaded (sensitive fields are also `select: false`). */
const SAFE_FIELDS = {
  firstName: 1,
  secondName: 1,
  thirdName: 1,
  email: 1,
  phone: 1,
  role: 1,
  isEmailVerified: 1,
  emailVerifiedAt: 1,
  annualTransactionVolume: 1,
  notificationSettings: 1,
  legalConsent: 1,
  createdAt: 1,
  lastLoginAt: 1,
  passwordChangedAt: 1,
  lockedUntil: 1,
} as const;

type SafeUser = Pick<
  User,
  | 'firstName'
  | 'secondName'
  | 'thirdName'
  | 'email'
  | 'phone'
  | 'role'
  | 'isEmailVerified'
  | 'emailVerifiedAt'
  | 'annualTransactionVolume'
  | 'notificationSettings'
  | 'legalConsent'
  | 'lastLoginAt'
  | 'passwordChangedAt'
  | 'lockedUntil'
> & { createdAt: Date };

const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);

function statusOf(user: SafeUser, now: number): AccountStatus {
  if (!user.isEmailVerified) return 'pending';
  if (user.lockedUntil && new Date(user.lockedUntil).getTime() > now) return 'locked';
  return 'active';
}

function toAdminUser(user: SafeUser, now = Date.now()): AdminUser {
  const status = statusOf(user, now);
  const volume = (user.annualTransactionVolume ?? null) as AnnualTransactionVolume | null;
  return {
    fullName: [user.firstName, user.secondName, user.thirdName].filter(Boolean).join(' '),
    firstName: user.firstName,
    secondName: user.secondName,
    thirdName: user.thirdName,
    email: user.email,
    phone: user.phone,
    role: user.role === 'admin' ? 'admin' : 'user',
    status,
    statusLabel: ACCOUNT_STATUS_LABELS[status],
    isEmailVerified: user.isEmailVerified,
    emailVerifiedAt: iso(user.emailVerifiedAt),
    annualTransactionVolume: volume,
    annualTransactionVolumeLabel: volume ? ANNUAL_TRANSACTION_VOLUME_LABELS[volume] ?? null : null,
    pushEnabled: user.notificationSettings?.pushEnabled ?? true,
    legalConsent: user.legalConsent
      ? { termsVersion: user.legalConsent.termsVersion, privacyVersion: user.legalConsent.privacyVersion, acceptedAt: iso(user.legalConsent.acceptedAt) ?? '' }
      : null,
    createdAt: iso(user.createdAt) ?? '',
    lastLoginAt: iso(user.lastLoginAt),
    passwordChangedAt: iso(user.passwordChangedAt),
  };
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Arabic-insensitive pattern: alef / ya / ta marbuta forms match each other. */
function arabicPattern(word: string): string {
  return escapeRegex(word)
    .replace(/[اأإآ]/g, '[اأإآ]')
    .replace(/[يى]/g, '[يى]')
    .replace(/[هة]/g, '[هة]');
}

/**
 * Search by name (every word matches one of the three name parts, Arabic-insensitive), email or
 * phone. Null when the search is empty. Shared with the documents management page.
 */
export function userSearchFilter(rawSearch: string | undefined): Filter | null {
  const search = toAsciiDigits(rawSearch ?? '').trim().replace(/\s+/g, ' ');
  if (!search) return null;
  const or: Filter[] = [{ email: { $regex: escapeRegex(search.toLowerCase()) } }];
  const digits = search.replace(/[\s()+-]/g, '');
  if (/^\d{3,}$/.test(digits)) {
    // 010..., 2010..., +2010...: search the national part of the stored +20 number.
    const national = digits.replace(/^(20|0)/, '');
    or.push({ phone: { $regex: escapeRegex(national) } });
  }
  // Every word must match one of the three name parts.
  const words = search.split(' ').filter(Boolean).slice(0, 5);
  or.push({
    $and: words.map((word) => {
      const re = { $regex: arabicPattern(word), $options: 'i' };
      return { $or: [{ firstName: re }, { secondName: re }, { thirdName: re }] };
    }),
  });
  return { $or: or };
}

function buildFilter(query: ListUsersQuery, now: Date): Filter {
  const and: Filter[] = [];

  const search = userSearchFilter(query.search);
  if (search) and.push(search);

  if (query.status === 'pending') and.push({ isEmailVerified: false });
  if (query.status === 'active') and.push({ isEmailVerified: true, $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] });
  if (query.status === 'locked') and.push({ isEmailVerified: true, lockedUntil: { $gt: now } });

  if (query.role === 'admin') and.push({ role: 'admin' });
  if (query.role === 'user') and.push({ role: { $ne: 'admin' } });

  if (query.volume === 'none') and.push({ annualTransactionVolume: null });
  else if (query.volume) and.push({ annualTransactionVolume: query.volume });

  if (query.push === 'enabled') and.push({ 'notificationSettings.pushEnabled': { $ne: false } });
  if (query.push === 'disabled') and.push({ 'notificationSettings.pushEnabled': false });

  if (query.from || query.to) {
    const range: { $gte?: Date; $lt?: Date } = {};
    if (query.from) range.$gte = new Date(`${query.from}T00:00:00.000Z`);
    if (query.to) range.$lt = new Date(new Date(`${query.to}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000);
    and.push({ createdAt: range });
  }

  return and.length > 0 ? { $and: and } : {};
}

const SORTS = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  name: { firstName: 1, secondName: 1, thirdName: 1, _id: 1 },
  lastLogin: { lastLoginAt: -1, _id: -1 },
} as const;

export async function listUsers(query: ListUsersQuery) {
  const now = new Date();
  const filter = buildFilter(query, now);
  const page = query.page;
  const limit = query.limit;
  const [total, users] = await Promise.all([
    UserModel.countDocuments(filter),
    UserModel.find(filter, SAFE_FIELDS)
      .sort(SORTS[query.sort])
      .skip((page - 1) * limit)
      .limit(limit)
      .collation(query.sort === 'name' ? { locale: 'ar', strength: 1 } : { locale: 'simple' })
      .lean(),
  ]);
  return {
    items: (users as unknown as SafeUser[]).map((user) => toAdminUser(user, now.getTime())),
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

export async function getUserDetails(email: string): Promise<AdminUserDetails> {
  const user = await UserModel.findOne({ email }, { ...SAFE_FIELDS, _id: 1 }).lean();
  if (!user) throw ApiError.notFound('المستخدم غير موجود', { code: 'USER_NOT_FOUND' });
  const now = new Date();
  const [sessions, devices] = await Promise.all([
    SessionModel.find({ user: user._id, revokedAt: null, expiresAt: { $gt: now } }, { platform: 1, createdAt: 1, lastUsedAt: 1 })
      .sort({ lastUsedAt: -1 })
      .limit(20)
      .lean(),
    PushSubscriptionModel.find({ user: user._id }, { platform: 1, lastSeenAt: 1 }).sort({ lastSeenAt: -1 }).limit(20).lean(),
  ]);
  return {
    ...toAdminUser(user as unknown as SafeUser, now.getTime()),
    activeSessions: sessions.map((s) => ({
      platform: s.platform as 'web' | 'mobile',
      signedInAt: iso((s as unknown as { createdAt: Date }).createdAt) ?? '',
      lastUsedAt: iso(s.lastUsedAt) ?? '',
    })),
    pushDevices: devices.map((d) => ({ platform: d.platform, lastSeenAt: iso(d.lastSeenAt) ?? '' })),
  };
}
