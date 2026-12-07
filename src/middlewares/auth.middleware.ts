import type { NextFunction, Request, Response } from 'express';
import { readAccessCookie } from '../modules/auth/auth.cookies.js';
import { isSessionActive, verifyAccessToken, type AccessTokenClaims } from '../modules/auth/token.service.js';
import { ApiError } from '../utils/ApiError.js';

/** Reads the access token from `Authorization: Bearer` (mobile) or the HttpOnly cookie (web). */
function readAccessToken(req: Request): string | undefined {
  const header = req.get('authorization');
  if (header) {
    const [scheme, token] = header.split(' ');
    return scheme?.toLowerCase() === 'bearer' && token && token.length < 2048 ? token : undefined;
  }
  return readAccessCookie(req);
}

/**
 * Protects a route: only signed-in users with an active session pass. Guests (no token) receive
 * 401, so guest mode never grants access to authenticated APIs.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const token = readAccessToken(req);
    if (!token) throw ApiError.unauthorized('يجب تسجيل الدخول للوصول إلى هذه الخدمة', { code: 'AUTH_REQUIRED' });
    const claims = verifyAccessToken(token);
    if (!(await isSessionActive(claims.sessionId, claims.userId))) {
      throw ApiError.unauthorized('انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى', { code: 'SESSION_REVOKED' });
    }
    res.locals.auth = claims satisfies AccessTokenClaims;
    next();
  } catch (error) {
    next(error);
  }
}

export function getAuth(res: Response): AccessTokenClaims {
  const auth = res.locals.auth as AccessTokenClaims | undefined;
  if (!auth) throw ApiError.unauthorized();
  return auth;
}

/**
 * Like requireAuth, but guests (no token) pass through without an identity. A token that is present
 * but invalid or revoked is still rejected with 401, so clients refresh their session instead of
 * silently being treated as guests.
 */
export async function optionalAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!readAccessToken(req)) return next();
  return requireAuth(req, res, next);
}

export function getOptionalAuth(res: Response): AccessTokenClaims | undefined {
  return res.locals.auth as AccessTokenClaims | undefined;
}
