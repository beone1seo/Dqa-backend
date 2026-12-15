import { z } from 'zod';
import { ADMIN_ACTIONS, ADMIN_PAGE_KEYS } from './permissions.js';

const objectId = z.string({ error: 'معرّف غير صالح' }).regex(/^[a-f0-9]{24}$/i, 'معرّف غير صالح');
const email = z.string({ error: 'البريد الإلكتروني مطلوب' }).trim().toLowerCase().min(3, 'البريد الإلكتروني مطلوب').max(254).email('بريد إلكتروني غير صالح');

/** page -> actions; unknown pages or actions are refused (never silently dropped). */
export const permissionMapSchema = z
  .partialRecord(z.enum(ADMIN_PAGE_KEYS as [string, ...string[]], { error: 'صفحة غير معروفة' }), z.array(z.enum(ADMIN_ACTIONS, { error: 'صلاحية غير معروفة' })).max(ADMIN_ACTIONS.length))
  .refine((value) => Object.keys(value).length <= ADMIN_PAGE_KEYS.length, 'قيمة غير صالحة');

/** Access granted: a role, or custom permissions (exactly one of them). */
const accessFields = {
  roleId: objectId.nullable().optional(),
  permissions: permissionMapSchema.optional(),
};

export const idParamsSchema = z.strictObject({ id: objectId });
export const lookupSchema = z.strictObject({ email });
/** Part of an email (matched anywhere in the address): 2+ characters, no spaces. */
export const accountSearchSchema = z.strictObject({
  query: z
    .string({ error: 'اكتب جزءاً من البريد الإلكتروني' })
    .trim()
    .min(2, 'اكتب حرفين على الأقل من البريد الإلكتروني')
    .max(254, 'النص طويل جداً')
    .regex(/^\S+$/, 'البريد الإلكتروني لا يحتوي على مسافات'),
});
export const inviteSchema = z.strictObject({ email, ...accessFields });
export const updateAdminSchema = z
  .strictObject({ ...accessFields, isOwner: z.boolean({ error: 'قيمة غير صالحة' }).optional() })
  .refine((value) => value.roleId !== undefined || value.permissions !== undefined || value.isOwner !== undefined, 'لا توجد تغييرات');

export const roleSchema = z.strictObject({
  name: z.string({ error: 'اسم الدور مطلوب' }).trim().min(2, 'اسم الدور مطلوب').max(80, 'اسم الدور طويل جداً'),
  description: z.string().trim().max(400, 'الوصف طويل جداً').optional(),
  permissions: permissionMapSchema,
});
export const roleUpdateSchema = roleSchema.partial().refine((value) => Object.keys(value).length > 0, 'لا توجد تغييرات');

export const invitationsQuerySchema = z.strictObject({
  status: z.enum(['pending', 'accepted', 'rejected', 'revoked', 'expired', 'all']).default('pending'),
});

/** Invitation reference: 43 base64url characters (32 random bytes). */
export const invitationReference = z.string({ error: 'الدعوة غير صالحة' }).regex(/^[A-Za-z0-9_-]{43}$/, 'الدعوة غير صالحة');
export const invitationParamsSchema = z.strictObject({ reference: invitationReference });
export const respondSchema = z.strictObject({ decision: z.enum(['accept', 'reject'], { error: 'اختر القبول أو الرفض' }) });

const isoDate = z.iso.date({ error: 'تاريخ غير صالح' });
export const logsQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(5).max(100).default(25),
  email: z.string().trim().toLowerCase().max(254).optional(),
  module: z.string().trim().max(40).regex(/^[a-z-]*$/, 'قيمة غير صالحة').optional(),
  action: z.string().trim().max(80).regex(/^[a-z0-9.-]*$/i, 'قيمة غير صالحة').optional(),
  result: z.enum(['success', 'failure']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export type InviteInput = z.infer<typeof inviteSchema>;
export type UpdateAdminInput = z.infer<typeof updateAdminSchema>;
export type RoleInput = z.infer<typeof roleSchema>;
export type RoleUpdateInput = z.infer<typeof roleUpdateSchema>;
export type LogsQuery = z.infer<typeof logsQuerySchema>;
