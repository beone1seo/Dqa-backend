import type { NextFunction, Request, Response } from 'express';
import { UserModel } from '../modules/users/user.model.js';
import { ApiError } from '../utils/ApiError.js';
import { getAuth } from './auth.middleware.js';

/**
 * Admin-only routes. Must run after `requireAuth`. The role is read from the database on every
 * request (never from the token), so revoking a role takes effect immediately. Normal users get
 * 403 ADMIN_REQUIRED; the response never reveals anything about the admin resources.
 */
export async function requireAdmin(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { userId } = getAuth(res);
    const user = await UserModel.findById(userId).select({ role: 1, isEmailVerified: 1 }).lean();
    if (!user || user.role !== 'admin' || !user.isEmailVerified) {
      throw ApiError.forbidden('هذه الصفحة متاحة لمديري النظام فقط', { code: 'ADMIN_REQUIRED' });
    }
    res.locals.adminId = userId;
    next();
  } catch (error) {
    next(error);
  }
}
