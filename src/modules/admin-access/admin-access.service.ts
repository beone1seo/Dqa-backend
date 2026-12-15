import { createHash, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { dispatchNotification } from '../notifications/notification.publisher.js';
import { UserModel } from '../users/user.model.js';
import { ensureOwnerMembership, permissionsOf, type AdminAccess } from './admin-access.js';
import { AdminAuditLogModel, AdminInvitationModel, AdminMembershipModel, AdminRoleModel, type AdminInvitation, type AdminMembership, type AdminRole } from './admin-access.model.js';
import type { InviteInput, LogsQuery, RoleInput, RoleUpdateInput, UpdateAdminInput } from './admin-access.validation.js';
import { recordAudit } from './audit.service.js';
import { isSubset, normalizePermissions, permissionCatalog, permissionDiff, type PermissionMap } from './permissions.js';

/**
 * "إدارة المسؤولين والصلاحيات": invitations, administrators, roles and the Logs.
 *
 * Rules enforced here (the route permissions are checked before, by requireAdmin):
 *  - Only existing, verified DQA accounts can be invited; no account is ever created here.
 *  - Access is granted only when the invited account accepts its invitation (pending grants
 *    nothing). The invitation reference is 32 random bytes, stored as a SHA-256 hash, bound to the
 *    invited account, single-use (atomic pending -> accepted/rejected) and expires.
 *  - Nobody changes their own access (no self-escalation). Owners are never modified by delegated
 *    administrators, and the last active owner can never be demoted, deactivated or removed.
 *  - A delegated administrator grants only permissions it holds itself, and manages only
 *    administrators whose permissions it holds entirely.
 *  - Removing access never deletes the account: the membership is marked removed and the account
 *    becomes a normal user again.
 */

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ADMINS = 500;

const hashReference = (reference: string) => createHash('sha256').update(reference).digest('hex');
const oid = (id: string | Types.ObjectId) => new Types.ObjectId(id.toString());
const fullName = (user: { firstName?: string | null; secondName?: string | null; thirdName?: string | null } | null | undefined) =>
  user ? [user.firstName, user.secondName, user.thirdName].filter(Boolean).join(' ') : '';

const notFound = (message: string, code: string) => ApiError.notFound(message, { code });
const conflict = (message: string, code: string) => ApiError.conflict(message, { code });
const forbidden = (message: string, code = 'ADMIN_PERMISSION_DENIED') => ApiError.forbidden(message, { code });

export interface AuditNote {
  action: string;
  recordId: string;
  before?: unknown;
  after?: unknown;
  details?: unknown;
}

// ---------------------------------------------------------------- access summaries

/** The signed-in administrator's own access (the Dashboard's sidebar and route guards). */
export function myAccess(access: AdminAccess) {
  return { isOwner: access.isOwner, role: access.roleName, permissions: access.permissions, catalog: permissionCatalog() };
}

export function catalog() {
  return permissionCatalog();
}

/** Access a request would grant: a role (its permissions) or custom permissions. */
async function grantedAccess(input: { roleId?: string | null | undefined; permissions?: Record<string, string[] | undefined> | undefined }) {
  if (input.roleId && input.permissions && Object.keys(input.permissions).length) {
    throw ApiError.validation({ roleId: 'اختر دوراً أو صلاحيات مخصصة، وليس الاثنين معاً' }, 'بيانات غير صالحة');
  }
  if (input.roleId) {
    const role = (await AdminRoleModel.findById(oid(input.roleId)).lean()) as AdminRole | null;
    if (!role) throw ApiError.validation({ roleId: 'الدور المختار غير موجود' }, 'بيانات غير صالحة');
    return { role: role._id, permissions: {} as PermissionMap, effective: normalizePermissions(role.permissions as Record<string, string[]>), roleName: role.name };
  }
  const permissions = normalizePermissions(input.permissions ?? {});
  if (!Object.keys(permissions).length) throw ApiError.validation({ permissions: 'اختر دوراً أو صلاحية واحدة على الأقل' }, 'بيانات غير صالحة');
  return { role: null, permissions, effective: permissions, roleName: null };
}

function assertDelegable(actor: AdminAccess, effective: PermissionMap) {
  if (!actor.isOwner && !isSubset(effective, actor.permissions)) {
    throw forbidden('لا يمكنك منح صلاحيات لا تملكها', 'DELEGATION_EXCEEDED');
  }
}

// ---------------------------------------------------------------- lookup and invitations

async function existingAccount(email: string) {
  const user = await UserModel.findOne({ email: email.toLowerCase() }, { firstName: 1, secondName: 1, thirdName: 1, email: 1, isEmailVerified: 1, role: 1 }).lean();
  if (!user) throw notFound('لا يوجد حساب مسجل بهذا البريد الإلكتروني. يجب أن يكون للمدعو حساب في دقة أولاً.', 'ACCOUNT_NOT_FOUND');
  return user;
}

/** Marks pending invitations past their expiry as expired (lazily, before reads and writes). */
async function expireInvitations(filter: Record<string, unknown> = {}) {
  await AdminInvitationModel.updateMany({ ...filter, status: 'pending', expiresAt: { $lte: new Date() } }, { $set: { status: 'expired' } });
}

const SEARCH_LIMIT = 20;
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Registered accounts whose email contains `query` anywhere (case-insensitive, literal text: the
 * query is escaped, never used as a pattern). At most SEARCH_LIMIT matches; each one says whether
 * it can be invited (the invitation itself re-checks everything in createInvitation).
 */
export async function searchAccounts(actor: AdminAccess, query: string) {
  const term = query.trim().toLowerCase();
  const users = await UserModel.find(
    { email: { $regex: escapeRegex(term) } },
    { firstName: 1, secondName: 1, thirdName: 1, email: 1, isEmailVerified: 1, role: 1 },
  )
    .sort({ email: 1 })
    .limit(SEARCH_LIMIT + 1)
    .lean();
  const page = users.slice(0, SEARCH_LIMIT);
  const ids = page.map((user) => user._id);
  if (ids.length) await expireInvitations({ user: { $in: ids } });
  const [memberships, pending] = await Promise.all([
    AdminMembershipModel.find({ user: { $in: ids } }, { user: 1, status: 1 }).lean(),
    AdminInvitationModel.find({ user: { $in: ids }, status: 'pending' }, { user: 1 }).lean(),
  ]);
  const membershipOf = new Map(memberships.map((m) => [m.user.toString(), m.status as string]));
  const pendingOf = new Set(pending.map((invitation) => invitation.user.toString()));
  return {
    accounts: page.map((user) => {
      const id = user._id.toString();
      const status = membershipOf.get(id);
      // Active or inactive members can't be invited (createInvitation refuses both); a legacy
      // administrator without membership counts as active.
      const membership = status === 'active' || status === 'inactive' ? status : user.role === 'admin' && !status ? 'active' : null;
      return {
        account: { id, name: fullName(user), email: user.email, verified: Boolean(user.isEmailVerified) },
        self: id === actor.userId,
        membership,
        pendingInvitation: pendingOf.has(id),
      };
    }),
    hasMore: users.length > SEARCH_LIMIT,
  };
}

/** An account before inviting it (the Dashboard shows who will be invited). */
export async function lookupAccount(actor: AdminAccess, email: string) {
  const user = await existingAccount(email);
  await expireInvitations({ user: user._id });
  const membership = (await AdminMembershipModel.findOne({ user: user._id }, { status: 1, isOwner: 1 }).lean()) as Pick<AdminMembership, 'status' | 'isOwner'> | null;
  const pending = await AdminInvitationModel.exists({ user: user._id, status: 'pending' });
  const isAdmin = user.role === 'admin' && (!membership || membership.status !== 'removed');
  return {
    account: { id: user._id.toString(), name: fullName(user), email: user.email, verified: Boolean(user.isEmailVerified) },
    self: user._id.toString() === actor.userId,
    membership: isAdmin ? (membership?.status ?? 'active') : null,
    pendingInvitation: Boolean(pending),
  };
}

export async function createInvitation(actor: AdminAccess, input: InviteInput): Promise<{ invitation: ReturnType<typeof invitationView>; audit: AuditNote }> {
  const user = await existingAccount(input.email);
  if (user._id.toString() === actor.userId) throw conflict('لا يمكنك دعوة نفسك', 'SELF_INVITATION');
  if (!user.isEmailVerified) throw conflict('هذا الحساب لم يؤكد بريده الإلكتروني بعد، ولا يمكن دعوته قبل التأكيد', 'ACCOUNT_NOT_VERIFIED');

  // Legacy administrators (role admin without membership) are migrated first: they are members.
  const membership = user.role === 'admin' ? await ensureOwnerMembership(user._id) : await AdminMembershipModel.findOne({ user: user._id }).lean();
  if (membership && membership.status === 'active') throw conflict('هذا الحساب مسؤول بالفعل في لوحة التحكم', 'ALREADY_ADMIN');
  if (membership && membership.status === 'inactive') throw conflict('هذا الحساب مسؤول موقوف حالياً؛ أعد تفعيله من قائمة المسؤولين بدلاً من دعوته', 'ADMIN_INACTIVE');

  await expireInvitations({ user: user._id });
  if (await AdminInvitationModel.exists({ user: user._id, status: 'pending' })) {
    throw conflict('توجد دعوة معلقة لهذا الحساب بالفعل. ألغها أولاً لإرسال دعوة جديدة.', 'INVITATION_PENDING');
  }

  const granted = await grantedAccess(input);
  assertDelegable(actor, granted.effective);

  const reference = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  let invitation: AdminInvitation;
  try {
    const created = await AdminInvitationModel.create({
      user: user._id,
      email: user.email,
      status: 'pending',
      tokenHash: hashReference(reference),
      expiresAt,
      role: granted.role,
      permissions: granted.permissions,
      invitedBy: oid(actor.userId),
    });
    invitation = created.toObject() as AdminInvitation;
  } catch (error) {
    // Concurrent invitation of the same account (unique pending index).
    if ((error as { code?: number })?.code === 11000) throw conflict('توجد دعوة معلقة لهذا الحساب بالفعل', 'INVITATION_PENDING');
    throw error;
  }

  const inviter = await UserModel.findById(actor.userId, { firstName: 1, secondName: 1 }).lean();
  dispatchNotification({
    userId: user._id,
    type: 'admin_invitation',
    eventKey: `admin-invitation:${invitation._id.toString()}`,
    adminInvitation: { reference, inviterName: fullName(inviter), expiresAt },
  });

  const view = invitationView(invitation, { name: fullName(user), roleName: granted.roleName, invitedBy: fullName(inviter) });
  return {
    invitation: view,
    audit: { action: 'admins.invitation.create', recordId: invitation._id.toString(), after: { email: user.email, role: granted.roleName, permissions: granted.effective, expiresAt } },
  };
}

function invitationView(invitation: AdminInvitation, extra: { name: string; roleName: string | null; invitedBy: string }) {
  return {
    id: invitation._id.toString(),
    email: invitation.email,
    name: extra.name,
    status: invitation.status,
    role: invitation.role ? { id: invitation.role.toString(), name: extra.roleName ?? '' } : null,
    permissions: normalizePermissions(invitation.permissions as Record<string, string[]>),
    invitedBy: extra.invitedBy,
    expiresAt: invitation.expiresAt.toISOString(),
    respondedAt: invitation.respondedAt ? invitation.respondedAt.toISOString() : null,
    createdAt: invitation.createdAt.toISOString(),
  };
}

export async function listInvitations(status: string) {
  await expireInvitations();
  const filter: Record<string, unknown> = status === 'all' ? {} : { status };
  const rows = (await AdminInvitationModel.find(filter)
    .sort({ createdAt: -1 })
    .limit(200)
    .lean()) as AdminInvitation[];
  const userIds = [...new Set(rows.flatMap((row) => [row.user.toString(), row.invitedBy.toString()]))].map(oid);
  const roleIds = [...new Set(rows.map((row) => row.role?.toString()).filter((id): id is string => Boolean(id)))].map(oid);
  const [users, roles] = await Promise.all([
    UserModel.find({ _id: { $in: userIds } }, { firstName: 1, secondName: 1, thirdName: 1 }).lean(),
    AdminRoleModel.find({ _id: { $in: roleIds } }, { name: 1 }).lean(),
  ]);
  const names = new Map(users.map((user) => [user._id.toString(), fullName(user)]));
  const roleNames = new Map(roles.map((role) => [role._id.toString(), role.name]));
  return rows.map((row) =>
    invitationView(row, { name: names.get(row.user.toString()) ?? '', roleName: row.role ? (roleNames.get(row.role.toString()) ?? null) : null, invitedBy: names.get(row.invitedBy.toString()) ?? '' }),
  );
}

export async function revokeInvitation(actor: AdminAccess, id: string): Promise<{ audit: AuditNote }> {
  await expireInvitations({ _id: oid(id) });
  const invitation = (await AdminInvitationModel.findById(oid(id)).lean()) as AdminInvitation | null;
  if (!invitation) throw notFound('الدعوة غير موجودة', 'INVITATION_NOT_FOUND');
  if (!actor.isOwner) {
    const offered = invitation.role ? (await permissionsOf({ isOwner: false, role: invitation.role, permissions: {} })).permissions : normalizePermissions(invitation.permissions as Record<string, string[]>);
    if (!isSubset(offered, actor.permissions)) throw forbidden('لا يمكنك إلغاء دعوة تمنح صلاحيات لا تملكها', 'DELEGATION_EXCEEDED');
  }
  const updated = await AdminInvitationModel.findOneAndUpdate(
    { _id: invitation._id, status: 'pending' },
    { $set: { status: 'revoked', revokedBy: oid(actor.userId), respondedAt: new Date() } },
    { new: true },
  ).lean();
  if (!updated) throw conflict('لا يمكن إلغاء هذه الدعوة لأنها لم تعد معلقة', 'INVITATION_NOT_PENDING');
  return { audit: { action: 'admins.invitation.revoke', recordId: id, before: { status: 'pending', email: invitation.email }, after: { status: 'revoked' } } };
}

// ---------------------------------------------------------------- the invited account

async function invitationFor(userId: string, reference: string) {
  const invitation = (await AdminInvitationModel.findOne({ tokenHash: hashReference(reference) }).lean()) as AdminInvitation | null;
  // Same answer for an unknown reference and for another account's invitation: nothing leaks.
  if (!invitation || invitation.user.toString() !== userId) throw notFound('الدعوة غير موجودة أو غير موجهة لحسابك', 'INVITATION_NOT_FOUND');
  if (invitation.status === 'pending' && invitation.expiresAt.getTime() <= Date.now()) {
    await AdminInvitationModel.updateOne({ _id: invitation._id, status: 'pending' }, { $set: { status: 'expired' } });
    invitation.status = 'expired';
  }
  return invitation;
}

/** What the invited account sees before answering (no internal ids). */
export async function getInvitationForUser(userId: string, reference: string) {
  const invitation = await invitationFor(userId, reference);
  const [inviter, role] = await Promise.all([
    UserModel.findById(invitation.invitedBy, { firstName: 1, secondName: 1 }).lean(),
    invitation.role ? AdminRoleModel.findById(invitation.role, { name: 1, permissions: 1 }).lean() : null,
  ]);
  const permissions = role ? normalizePermissions(role.permissions as Record<string, string[]>) : normalizePermissions(invitation.permissions as Record<string, string[]>);
  const pages = permissionCatalog().pages.filter((page) => permissions[page.key as keyof PermissionMap]?.length).map((page) => page.label);
  return {
    status: invitation.status,
    invitedBy: fullName(inviter),
    role: role?.name ?? null,
    pages,
    expiresAt: invitation.expiresAt.toISOString(),
  };
}

/**
 * Accept or reject. The pending -> answered transition is one atomic update, so a reference is
 * used at most once even when two responses race; access is granted only after it succeeded.
 */
export async function respondToInvitation(userId: string, reference: string, decision: 'accept' | 'reject', meta: { requestId: string; path: string }) {
  const invitation = await invitationFor(userId, reference);
  if (invitation.status !== 'pending') {
    const messages: Record<string, string> = {
      accepted: 'تم قبول هذه الدعوة بالفعل',
      rejected: 'تم رفض هذه الدعوة بالفعل',
      revoked: 'تم إلغاء هذه الدعوة',
      expired: 'انتهت صلاحية هذه الدعوة',
    };
    throw conflict(messages[invitation.status] ?? 'هذه الدعوة لم تعد متاحة', `INVITATION_${invitation.status.toUpperCase()}`);
  }

  const user = await UserModel.findById(userId, { isEmailVerified: 1, email: 1 }).lean();
  if (!user?.isEmailVerified) throw conflict('أكد بريدك الإلكتروني أولاً', 'ACCOUNT_NOT_VERIFIED');

  const answered = await AdminInvitationModel.findOneAndUpdate(
    { _id: invitation._id, status: 'pending', expiresAt: { $gt: new Date() } },
    { $set: { status: decision === 'accept' ? 'accepted' : 'rejected', respondedAt: new Date() } },
    { new: true },
  ).lean();
  if (!answered) throw conflict('هذه الدعوة لم تعد متاحة', 'INVITATION_NOT_PENDING');

  if (decision === 'accept') {
    const now = new Date();
    const existing = await AdminMembershipModel.findOne({ user: invitation.user }).lean();
    // An active or inactive membership cannot exist here (invitations are refused for them), but
    // an owner is never downgraded by an invitation in any case.
    if (existing?.isOwner && existing.status !== 'removed') {
      await UserModel.updateOne({ _id: invitation.user }, { $set: { role: 'admin' } });
    } else {
      await AdminMembershipModel.updateOne(
        { user: invitation.user },
        {
          $set: {
            status: 'active',
            isOwner: false,
            role: invitation.role ?? null,
            permissions: normalizePermissions(invitation.permissions as Record<string, string[]>),
            grantedBy: invitation.invitedBy,
            invitation: invitation._id,
            activatedAt: now,
            deactivatedAt: null,
            removedAt: null,
          },
        },
        { upsert: true },
      );
      await UserModel.updateOne({ _id: invitation.user }, { $set: { role: 'admin' } });
    }
  }

  await recordAudit({
    actorId: userId,
    actorEmail: user.email,
    module: 'admins',
    action: decision === 'accept' ? 'admins.invitation.accept' : 'admins.invitation.reject',
    recordId: invitation._id.toString(),
    method: 'POST',
    path: meta.path,
    requestId: meta.requestId,
    statusCode: 200,
    after: { status: decision === 'accept' ? 'accepted' : 'rejected' },
  });
  return { status: decision === 'accept' ? 'accepted' : 'rejected' };
}

// ---------------------------------------------------------------- administrators

type MemberUser = { _id: Types.ObjectId; firstName?: string; secondName?: string; thirdName?: string; email: string; lastLoginAt?: Date | null };

async function memberView(membership: AdminMembership, user: MemberUser | undefined, roles: Map<string, AdminRole>, viewer: AdminAccess) {
  const role = membership.role ? roles.get(membership.role.toString()) : undefined;
  const { permissions } = await permissionsOf(membership);
  return {
    id: membership._id.toString(),
    userId: membership.user.toString(),
    name: fullName(user),
    email: user?.email ?? '',
    status: membership.status,
    isOwner: membership.isOwner,
    isSelf: membership.user.toString() === viewer.userId,
    role: role ? { id: role._id.toString(), name: role.name } : null,
    permissions,
    customPermissions: !membership.isOwner && !membership.role,
    activatedAt: membership.activatedAt ? membership.activatedAt.toISOString() : null,
    lastLoginAt: user?.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    createdAt: membership.createdAt.toISOString(),
  };
}

export async function listAdmins(viewer: AdminAccess) {
  const memberships = (await AdminMembershipModel.find({ status: { $in: ['active', 'inactive'] } })
    .sort({ isOwner: -1, createdAt: 1 })
    .limit(MAX_ADMINS)
    .lean()) as AdminMembership[];
  const [users, roles] = await Promise.all([
    UserModel.find({ _id: { $in: memberships.map((m) => m.user) } }, { firstName: 1, secondName: 1, thirdName: 1, email: 1, lastLoginAt: 1 }).lean(),
    AdminRoleModel.find({}).limit(500).lean() as unknown as Promise<AdminRole[]>,
  ]);
  const byId = new Map(users.map((user) => [user._id.toString(), user as unknown as MemberUser]));
  const roleMap = new Map(roles.map((role) => [role._id.toString(), role]));
  return Promise.all(memberships.map((m) => memberView(m, byId.get(m.user.toString()), roleMap, viewer)));
}

/** Loads a membership an actor may manage (never itself, never an owner unless the actor is one). */
async function manageable(actor: AdminAccess, id: string) {
  const membership = (await AdminMembershipModel.findById(oid(id)).lean()) as AdminMembership | null;
  if (!membership || membership.status === 'removed') throw notFound('المسؤول غير موجود', 'ADMIN_NOT_FOUND');
  if (membership.user.toString() === actor.userId) throw forbidden('لا يمكنك تعديل صلاحياتك أو حالتك بنفسك', 'SELF_MODIFICATION');
  if (membership.isOwner && !actor.isOwner) throw forbidden('لا يمكن تعديل المسؤول الرئيسي', 'OWNER_PROTECTED');
  const current = await permissionsOf(membership);
  if (!actor.isOwner && !isSubset(current.permissions, actor.permissions)) {
    throw forbidden('لا يمكنك إدارة مسؤول يملك صلاحيات لا تملكها', 'DELEGATION_EXCEEDED');
  }
  return { membership, current };
}

/** Another active owner remains after `excluded` loses ownership or access. */
async function assertAnotherOwner(excluded: Types.ObjectId) {
  const others = await AdminMembershipModel.countDocuments({ _id: { $ne: excluded }, status: 'active', isOwner: true });
  if (others < 1) throw conflict('لا يمكن تنفيذ هذا الإجراء على آخر مسؤول رئيسي نشط', 'LAST_OWNER');
}

async function snapshot(membership: AdminMembership) {
  const { permissions, roleName } = await permissionsOf(membership);
  return { status: membership.status, isOwner: membership.isOwner, role: roleName, permissions };
}

export async function updateAdmin(actor: AdminAccess, id: string, input: UpdateAdminInput, viewer: AdminAccess) {
  const { membership, current } = await manageable(actor, id);
  const set: Record<string, unknown> = {};

  if (input.isOwner !== undefined && input.isOwner !== membership.isOwner) {
    if (!actor.isOwner) throw forbidden('تعيين المسؤول الرئيسي متاح للمسؤولين الرئيسيين فقط', 'OWNER_ONLY');
    if (!input.isOwner) await assertAnotherOwner(membership._id);
    set.isOwner = input.isOwner;
  }
  if (input.roleId !== undefined || input.permissions !== undefined) {
    const granted = await grantedAccess(input);
    assertDelegable(actor, granted.effective);
    set.role = granted.role;
    set.permissions = granted.permissions;
  } else if (set.isOwner === false && !membership.role && !Object.keys(normalizePermissions(membership.permissions as Record<string, string[]>)).length) {
    // A demoted owner keeps nothing implicit: its new access must be chosen explicitly.
    throw ApiError.validation({ permissions: 'اختر دوراً أو صلاحيات للمسؤول بعد إلغاء صفة المسؤول الرئيسي' }, 'بيانات غير صالحة');
  }
  if (!Object.keys(set).length) throw ApiError.validation({}, 'لا توجد تغييرات');

  await AdminMembershipModel.updateOne({ _id: membership._id }, { $set: set });
  const saved = (await AdminMembershipModel.findById(membership._id).lean()) as AdminMembership;
  const after = await snapshot(saved);
  const diff = permissionDiff(current.permissions, after.permissions);
  return {
    admin: (await listAdmins(viewer)).find((item) => item.id === id) ?? null,
    audit: {
      action: set.isOwner !== undefined ? 'admins.owner.change' : 'admins.permissions.change',
      recordId: id,
      before: await snapshot(membership),
      after,
      details: diff,
    } satisfies AuditNote,
  };
}

export async function setAdminActive(actor: AdminAccess, id: string, active: boolean) {
  const { membership } = await manageable(actor, id);
  if (membership.status === (active ? 'active' : 'inactive')) {
    throw conflict(active ? 'هذا المسؤول مفعل بالفعل' : 'هذا المسؤول موقوف بالفعل', active ? 'ADMIN_ALREADY_ACTIVE' : 'ADMIN_ALREADY_INACTIVE');
  }
  if (!active && membership.isOwner) await assertAnotherOwner(membership._id);
  const now = new Date();
  await AdminMembershipModel.updateOne({ _id: membership._id }, { $set: active ? { status: 'active', activatedAt: now, deactivatedAt: null } : { status: 'inactive', deactivatedAt: now } });
  if (active) await UserModel.updateOne({ _id: membership.user }, { $set: { role: 'admin' } });
  return { audit: { action: active ? 'admins.activate' : 'admins.deactivate', recordId: id, before: { status: membership.status }, after: { status: active ? 'active' : 'inactive' } } satisfies AuditNote };
}

/** Removes Dashboard access; the account itself stays (it becomes a normal user). */
export async function removeAdmin(actor: AdminAccess, id: string) {
  const { membership } = await manageable(actor, id);
  if (membership.isOwner) await assertAnotherOwner(membership._id);
  await AdminMembershipModel.updateOne({ _id: membership._id }, { $set: { status: 'removed', removedAt: new Date() } });
  await UserModel.updateOne({ _id: membership.user }, { $set: { role: 'user' } });
  return { audit: { action: 'admins.remove', recordId: id, before: await snapshot(membership), after: { status: 'removed' } } satisfies AuditNote };
}

// ---------------------------------------------------------------- roles (owners)

async function roleUsage(roleId: Types.ObjectId) {
  const [admins, invitations] = await Promise.all([
    AdminMembershipModel.countDocuments({ role: roleId, status: { $in: ['active', 'inactive'] } }),
    AdminInvitationModel.countDocuments({ role: roleId, status: 'pending' }),
  ]);
  return { admins, invitations };
}

async function roleView(role: AdminRole) {
  return {
    id: role._id.toString(),
    name: role.name,
    description: role.description ?? '',
    permissions: normalizePermissions(role.permissions as Record<string, string[]>),
    usage: await roleUsage(role._id),
    updatedAt: role.updatedAt.toISOString(),
  };
}

export async function listRoles() {
  const roles = (await AdminRoleModel.find({}).sort({ name: 1 }).limit(500).lean()) as AdminRole[];
  return Promise.all(roles.map(roleView));
}

const roleNameTaken = () => conflict('يوجد دور بهذا الاسم بالفعل', 'ROLE_NAME_TAKEN');

export async function createRole(actor: AdminAccess, input: RoleInput) {
  const permissions = normalizePermissions(input.permissions);
  if (!Object.keys(permissions).length) throw ApiError.validation({ permissions: 'اختر صلاحية واحدة على الأقل' }, 'بيانات غير صالحة');
  try {
    const role = await AdminRoleModel.create({
      name: input.name,
      nameKey: input.name.trim().toLowerCase(),
      description: input.description ?? '',
      permissions,
      createdBy: oid(actor.userId),
      updatedBy: oid(actor.userId),
    });
    const view = await roleView(role.toObject() as AdminRole);
    return { role: view, audit: { action: 'admins.role.create', recordId: view.id, after: { name: view.name, permissions } } satisfies AuditNote };
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) throw roleNameTaken();
    throw error;
  }
}

export async function updateRole(actor: AdminAccess, id: string, input: RoleUpdateInput) {
  const role = (await AdminRoleModel.findById(oid(id)).lean()) as AdminRole | null;
  if (!role) throw notFound('الدور غير موجود', 'ROLE_NOT_FOUND');
  const set: Record<string, unknown> = { updatedBy: oid(actor.userId) };
  if (input.name !== undefined) Object.assign(set, { name: input.name, nameKey: input.name.trim().toLowerCase() });
  if (input.description !== undefined) set.description = input.description;
  if (input.permissions !== undefined) {
    const permissions = normalizePermissions(input.permissions);
    if (!Object.keys(permissions).length) throw ApiError.validation({ permissions: 'اختر صلاحية واحدة على الأقل' }, 'بيانات غير صالحة');
    set.permissions = permissions;
  }
  try {
    await AdminRoleModel.updateOne({ _id: role._id }, { $set: set });
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) throw roleNameTaken();
    throw error;
  }
  const saved = (await AdminRoleModel.findById(role._id).lean()) as AdminRole;
  const before = normalizePermissions(role.permissions as Record<string, string[]>);
  const after = normalizePermissions(saved.permissions as Record<string, string[]>);
  return {
    role: await roleView(saved),
    audit: {
      action: 'admins.role.edit',
      recordId: id,
      before: { name: role.name, permissions: before },
      after: { name: saved.name, permissions: after },
      details: permissionDiff(before, after),
    } satisfies AuditNote,
  };
}

export async function deleteRole(id: string) {
  const role = (await AdminRoleModel.findById(oid(id)).lean()) as AdminRole | null;
  if (!role) throw notFound('الدور غير موجود', 'ROLE_NOT_FOUND');
  const usage = await roleUsage(role._id);
  if (usage.admins || usage.invitations) {
    throw ApiError.conflict('لا يمكن حذف دور مستخدم. انقل المسؤولين والدعوات المعلقة إلى دور آخر أولاً.', { code: 'ROLE_IN_USE', details: usage });
  }
  await AdminRoleModel.deleteOne({ _id: role._id });
  return { audit: { action: 'admins.role.delete', recordId: id, before: { name: role.name, permissions: normalizePermissions(role.permissions as Record<string, string[]>) } } satisfies AuditNote };
}

// ---------------------------------------------------------------- Logs (read-only)

/** Start of a calendar day in Egypt time (the Dashboard's dates), with the day's real UTC offset. */
function dayStart(date: string): Date {
  const noon = new Date(`${date}T12:00:00.000Z`);
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', timeZoneName: 'longOffset' }).formatToParts(noon).find((part) => part.type === 'timeZoneName')?.value ?? '';
  const match = /GMT([+-]\d{2}):?(\d{2})?/.exec(zone);
  return new Date(`${date}T00:00:00.000${match ? `${match[1]}:${match[2] ?? '00'}` : '+02:00'}`);
}

export async function listLogs(query: LogsQuery) {
  const filter: Record<string, unknown> = {};
  if (query.email) filter.actorEmail = { $regex: escapeRegex(query.email), $options: 'i' };
  if (query.module) filter.module = query.module;
  if (query.action) filter.action = { $regex: `^${escapeRegex(query.action)}` };
  if (query.result) filter.result = query.result;
  if (query.from || query.to) {
    const range: Record<string, Date> = {};
    if (query.from) range.$gte = dayStart(query.from);
    if (query.to) range.$lt = new Date(dayStart(query.to).getTime() + 24 * 60 * 60 * 1000);
    filter.createdAt = range;
  }
  const skip = (query.page - 1) * query.limit;
  const [items, total] = await Promise.all([
    AdminAuditLogModel.find(filter, { before: 0, after: 0, details: 0 }).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(query.limit).lean(),
    AdminAuditLogModel.countDocuments(filter).maxTimeMS(5000),
  ]);
  return {
    items: items.map((item) => ({
      id: item._id.toString(),
      actorEmail: item.actorEmail,
      actorName: item.actorName,
      module: item.module,
      action: item.action,
      recordId: item.recordId,
      result: item.result,
      statusCode: item.statusCode ?? null,
      createdAt: item.createdAt.toISOString(),
    })),
    page: query.page,
    limit: query.limit,
    total,
    pages: Math.max(1, Math.ceil(total / query.limit)),
  };
}

export async function getLog(id: string) {
  const item = await AdminAuditLogModel.findById(oid(id)).lean();
  if (!item) throw notFound('السجل غير موجود', 'LOG_NOT_FOUND');
  return {
    id: item._id.toString(),
    actorId: item.actor ? item.actor.toString() : null,
    actorEmail: item.actorEmail,
    actorName: item.actorName,
    module: item.module,
    action: item.action,
    recordId: item.recordId,
    result: item.result,
    statusCode: item.statusCode ?? null,
    method: item.method,
    path: item.path,
    requestId: item.requestId,
    before: item.before ?? null,
    after: item.after ?? null,
    details: item.details ?? null,
    createdAt: item.createdAt.toISOString(),
  };
}

/** Distinct modules and actions present in the Logs (filters), bounded. */
export async function logFilters() {
  const [modules, actions] = await Promise.all([AdminAuditLogModel.distinct('module'), AdminAuditLogModel.distinct('action')]);
  return { modules: modules.slice(0, 100).sort(), actions: actions.slice(0, 300).sort() };
}
