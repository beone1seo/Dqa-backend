import type { NextFunction, Request, Response } from 'express';
import { isAllowedOrigin } from '../config/cors.js';
import { ApiError } from '../utils/ApiError.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/**
 * Deepest nesting accepted. 8 fits the Dashboard page editor (draft > sections > section > blocks >
 * block > list items) and still refuses pathological payloads.
 */
const MAX_DEPTH = 8;

/** True if the value contains MongoDB operator keys ($gt, $where, ...), dotted paths or prototype keys. */
function hasDangerousKeys(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return true;
  if (Array.isArray(value)) return value.some((item) => hasDangerousKeys(item, depth + 1));
  if (value === null || typeof value !== 'object') return false;
  return Object.keys(value).some(
    (key) =>
      key.startsWith('$') ||
      key.includes('[$') || // bracket syntax (a[$ne]=x) in case an extended query parser is ever enabled
      key.includes('.') ||
      FORBIDDEN_KEYS.has(key) ||
      hasDangerousKeys((value as Record<string, unknown>)[key], depth + 1),
  );
}

/**
 * Defense in depth against NoSQL operator injection and prototype pollution: rejects bodies and
 * query strings containing `$`-prefixed or dotted keys before any handler sees them.
 * Request bodies are additionally validated by strict Zod schemas (allow-listed fields only).
 */
export function rejectOperatorInjection(req: Request, _res: Response, next: NextFunction): void {
  if (hasDangerousKeys(req.body) || hasDangerousKeys(req.query)) {
    return next(ApiError.badRequest('طلب غير صالح'));
  }
  next();
}

/** Mutating requests must send JSON. Rejects form posts (a classic CSRF vector) and other media types. */
export function requireJson(req: Request, _res: Response, next: NextFunction): void {
  if (['POST', 'PUT', 'PATCH'].includes(req.method) && !req.is('application/json')) {
    return next(new ApiError(415, 'يجب إرسال البيانات بصيغة JSON', { code: 'UNSUPPORTED_MEDIA_TYPE' }));
  }
  next();
}

export type ClientPlatform = 'web' | 'mobile';
export const CLIENT_HEADER = 'x-dqa-client';

/**
 * Every auth/API request identifies its client via the X-DQA-Client header ("web" or "mobile").
 *  - It decides how sessions are delivered (HttpOnly cookies for web, response body for mobile).
 *  - Being a custom header, it forces a CORS preflight in browsers, so other sites cannot forge
 *    cookie-authenticated requests (CSRF). Browser requests must also come from an allowed Origin.
 */
export function requireClient(req: Request, res: Response, next: NextFunction): void {
  const client = req.get(CLIENT_HEADER);
  if (client !== 'web' && client !== 'mobile') {
    return next(ApiError.badRequest('طلب غير صالح: نوع التطبيق غير معروف', { code: 'CLIENT_REQUIRED' }));
  }
  const origin = req.get('origin');
  if (origin && !isAllowedOrigin(origin)) {
    return next(ApiError.forbidden('هذا الموقع غير مسموح له بالوصول إلى الخدمة', { code: 'ORIGIN_NOT_ALLOWED' }));
  }
  res.locals.client = client satisfies ClientPlatform;
  next();
}

export function getClient(res: Response): ClientPlatform {
  return res.locals.client === 'mobile' ? 'mobile' : 'web';
}
