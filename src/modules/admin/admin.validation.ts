import { z } from 'zod';
import { ANNUAL_TRANSACTION_VOLUMES, normalizeEmail } from '../auth/auth.rules.js';

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'صيغة التاريخ يجب أن تكون YYYY-MM-DD')
  .refine((value) => !Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()), 'تاريخ غير صالح');

/** GET /api/admin/users query string (Express gives strings; numbers are coerced and bounded). */
export const listUsersQuerySchema = z.strictObject({
  search: z.string().max(100, 'نص البحث طويل جداً').optional(),
  status: z.enum(['active', 'pending', 'locked']).optional(),
  role: z.enum(['user', 'admin']).optional(),
  volume: z.enum([...ANNUAL_TRANSACTION_VOLUMES, 'none']).optional(),
  push: z.enum(['enabled', 'disabled']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  sort: z.enum(['newest', 'oldest', 'name', 'lastLogin']).default('newest'),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(5).max(100).default(20),
});

export const userDetailsQuerySchema = z.strictObject({
  email: z
    .string({ error: 'البريد الإلكتروني مطلوب' })
    .max(254)
    .transform((value) => normalizeEmail(value)),
});

export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;
