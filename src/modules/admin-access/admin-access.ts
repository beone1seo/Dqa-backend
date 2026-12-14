import type { Types } from 'mongoose';
import { createLogger } from '../../utils/logger.js';
import { UserModel } from '../users/user.model.js';
import { AdminMembershipModel, AdminRoleModel, type AdminMembership } from './admin-access.model.js';
import { allPermissions, normalizePermissions, type PermissionMap } from './permissions.js';

const log = createLogger('admin-access');

/** Effective Dashboard access of one account (null: not an active administrator). */
export interface AdminAccess {
  userId: string;
  membershipId: string;
  isOwner: boolean;
  roleId: string | null;
  roleName: string | null;
  permissions: PermissionMap;
}

type MembershipLean = AdminMembership;

/**
 * Accounts that are administrators by the earlier single `role: admin` (or the admin:create
 * script) and have no membership yet become owners: they keep exactly the full access they had.
 * A membership that exists (even removed or inactive) is never recreated, so a removed
 * administrator cannot come back this way (removal also resets the role to `user`).
 */
export async function ensureOwnerMembership(userId: Types.ObjectId | string): Promise<MembershipLean | null> {
  const existing = (await AdminMembershipModel.findOne({ user: userId }).lean()) as MembershipLean | null;
  if (existing) return existing;
  const user = await UserModel.findById(userId, { role: 1 }).lean();
  if (user?.role !== 'admin') return null;
  try {
    await AdminMembershipModel.create({ user: userId, status: 'active', isOwner: true, activatedAt: new Date() });
    log.info('Existing administrator migrated to owner', { userId: String(userId) });
  } catch (error) {
    // A concurrent request created it first (unique index on user).
    if ((error as { code?: number })?.code !== 11000) throw error;
  }
  return (await AdminMembershipModel.findOne({ user: userId }).lean()) as MembershipLean | null;
}

/** Effective permissions of a membership (owners: all; role: the role's; else its custom set). */
export async function permissionsOf(membership: Pick<MembershipLean, 'isOwner' | 'role' | 'permissions'>): Promise<{ permissions: PermissionMap; roleName: string | null }> {
  if (membership.isOwner) return { permissions: allPermissions(), roleName: null };
  if (membership.role) {
    const role = await AdminRoleModel.findById(membership.role, { name: 1, permissions: 1 }).lean();
    // A deleted role grants nothing (roles in use cannot be deleted; this is only a safety net).
    return { permissions: role ? normalizePermissions(role.permissions as Record<string, string[]>) : {}, roleName: role?.name ?? null };
  }
  return { permissions: normalizePermissions(membership.permissions as Record<string, string[]>), roleName: null };
}

/**
 * Access of an account, read from the database on every call (never from the token): a change of
 * role, permissions or status applies to the very next request.
 */
export async function getAdminAccess(userId: Types.ObjectId | string): Promise<AdminAccess | null> {
  const user = await UserModel.findById(userId, { role: 1, isEmailVerified: 1 }).lean();
  if (!user || user.role !== 'admin' || !user.isEmailVerified) return null;
  const membership = await ensureOwnerMembership(userId);
  if (!membership || membership.status !== 'active') return null;
  const { permissions, roleName } = await permissionsOf(membership);
  return {
    userId: String(userId),
    membershipId: membership._id.toString(),
    isOwner: membership.isOwner,
    roleId: membership.role ? membership.role.toString() : null,
    roleName,
    permissions,
  };
}

/** One-time startup pass: every existing administrator gets its owner membership (logged once). */
export async function migrateExistingAdmins(): Promise<number> {
  const admins = await UserModel.find({ role: 'admin' }, { _id: 1 }).lean();
  let created = 0;
  for (const admin of admins) {
    const before = await AdminMembershipModel.exists({ user: admin._id });
    if (before) continue;
    if (await ensureOwnerMembership(admin._id)) created += 1;
  }
  return created;
}

export async function migrateExistingAdminsOnStartup(): Promise<void> {
  try {
    const created = await migrateExistingAdmins();
    if (created) log.info('Administrators migrated to owner memberships', { created });
  } catch (error) {
    log.error('Could not migrate administrators', { error: (error as Error)?.message });
  }
}
