import { model, Schema, type InferSchemaType, type Types } from 'mongoose';

/**
 * "إدارة المسؤولين والصلاحيات" collections.
 *
 *  - admin_memberships: one per DQA account that is (or was) a Dashboard administrator. The account
 *    itself is never created or deleted here; `users.role` stays the coarse "may open the
 *    Dashboard" flag and is kept in step with the membership (active -> admin, otherwise user).
 *    Effective permissions: owners hold everything; others hold their role's pairs (`role` set) or
 *    their own custom pairs (`permissions`, when no role is set).
 *  - admin_roles: named permission sets created by owners.
 *  - admin_invitations: an owner invites an existing account; access is granted only when the
 *    invited account accepts. The token is stored as a SHA-256 hash, used once, and expires.
 *  - admin_audit_logs: append-only audit trail (no update or delete API exists).
 */

export const MEMBERSHIP_STATUSES = ['active', 'inactive', 'removed'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

/** page -> actions, validated against permissions.ts before every write. */
const permissionsField = { type: Schema.Types.Mixed, default: () => ({}) };

const membershipSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: MEMBERSHIP_STATUSES, required: true, default: 'active' },
    /** Main administrator: every permission, manages administrators. */
    isOwner: { type: Boolean, required: true, default: false },
    role: { type: Schema.Types.ObjectId, ref: 'AdminRole', default: null },
    /** Custom pairs, used when no role is set. */
    permissions: permissionsField,
    /** Who granted the access (null: migrated from the earlier single admin role). */
    grantedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    invitation: { type: Schema.Types.ObjectId, ref: 'AdminInvitation', default: null },
    activatedAt: { type: Date, default: null },
    deactivatedAt: { type: Date, default: null },
    removedAt: { type: Date, default: null },
  },
  { timestamps: true, strict: 'throw', versionKey: false, minimize: false, collection: 'admin_memberships' },
);
membershipSchema.index({ user: 1 }, { unique: true, name: 'uniq_user' });
membershipSchema.index({ status: 1, isOwner: 1 }, { name: 'by_status_owner' });
membershipSchema.index({ role: 1 }, { name: 'by_role' });

export type AdminMembership = InferSchemaType<typeof membershipSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const AdminMembershipModel = model('AdminMembership', membershipSchema);

const roleSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    /** Lower-case name, unique (no two roles with the same name). */
    nameKey: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 400, default: '' },
    permissions: permissionsField,
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, strict: 'throw', versionKey: false, minimize: false, collection: 'admin_roles' },
);
roleSchema.index({ nameKey: 1 }, { unique: true, name: 'uniq_name' });

export type AdminRole = InferSchemaType<typeof roleSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const AdminRoleModel = model('AdminRole', roleSchema);

export const INVITATION_STATUSES = ['pending', 'accepted', 'rejected', 'revoked', 'expired'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

const invitationSchema = new Schema(
  {
    /** The invited existing account (and its email at invitation time). */
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    status: { type: String, enum: INVITATION_STATUSES, required: true, default: 'pending' },
    /** SHA-256 of the random token carried by the invitation notification. Never the token itself. */
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    /** Access granted on acceptance: a role, or custom pairs. */
    role: { type: Schema.Types.ObjectId, ref: 'AdminRole', default: null },
    permissions: permissionsField,
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    respondedAt: { type: Date, default: null },
    revokedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, strict: 'throw', versionKey: false, minimize: false, collection: 'admin_invitations' },
);
invitationSchema.index({ tokenHash: 1 }, { unique: true, name: 'uniq_token' });
// At most one pending invitation per account.
invitationSchema.index({ user: 1 }, { unique: true, partialFilterExpression: { status: 'pending' }, name: 'uniq_pending_user' });
invitationSchema.index({ status: 1, createdAt: -1 }, { name: 'by_status_date' });

export type AdminInvitation = InferSchemaType<typeof invitationSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const AdminInvitationModel = model('AdminInvitation', invitationSchema);

export const AUDIT_RESULTS = ['success', 'failure'] as const;
export type AuditResult = (typeof AUDIT_RESULTS)[number];

const auditLogSchema = new Schema(
  {
    /** The administrator (or the account, for invitation responses and security events). */
    actor: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /** Identity at the time of the event (kept if the account changes or is deleted). */
    actorEmail: { type: String, trim: true, lowercase: true, maxlength: 254, default: '' },
    actorName: { type: String, trim: true, maxlength: 120, default: '' },
    /** Dashboard page / module ("services", "pricing", "admins", "auth", ...). */
    module: { type: String, required: true, maxlength: 40 },
    /** Event, e.g. "services.edit", "admins.invitation.create", "auth.login". */
    action: { type: String, required: true, maxlength: 80 },
    recordId: { type: String, maxlength: 80, default: '' },
    result: { type: String, enum: AUDIT_RESULTS, required: true, default: 'success' },
    statusCode: { type: Number, default: null },
    method: { type: String, maxlength: 10, default: '' },
    path: { type: String, maxlength: 300, default: '' },
    requestId: { type: String, maxlength: 128, default: '' },
    /** Relevant before / after values (redacted, size-capped) and other context. */
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },
    details: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, strict: 'throw', versionKey: false, minimize: false, collection: 'admin_audit_logs' },
);
auditLogSchema.index({ createdAt: -1 }, { name: 'by_date' });
auditLogSchema.index({ module: 1, createdAt: -1 }, { name: 'by_module_date' });
auditLogSchema.index({ actorEmail: 1, createdAt: -1 }, { name: 'by_actor_date' });
auditLogSchema.index({ action: 1, createdAt: -1 }, { name: 'by_action_date' });

export type AdminAuditLog = InferSchemaType<typeof auditLogSchema> & { _id: Types.ObjectId; createdAt: Date };
export const AdminAuditLogModel = model('AdminAuditLog', auditLogSchema);
