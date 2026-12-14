import type { NextFunction, Request, Response } from 'express';
import { getAdminAccess, type AdminAccess } from '../modules/admin-access/admin-access.js';
import { matchPolicy, moduleOf, type MatchedRule } from '../modules/admin-access/admin-policy.js';
import { loadAuditEntity } from '../modules/admin-access/audit-entities.js';
import { fieldNames, recordAudit, redact } from '../modules/admin-access/audit.service.js';
import { hasPermission } from '../modules/admin-access/permissions.js';
import { ApiError } from '../utils/ApiError.js';
import { getAuth } from './auth.middleware.js';
import { getRequestId } from './request-context.middleware.js';

/**
 * Admin-only routes (everything under /api/admin). Must run after `requireAuth`.
 *
 * 1. Access is read from the database on every request (never from the token): the account must
 *    be a verified administrator with an active membership. Revoking, deactivating or changing
 *    permissions takes effect on the very next request. Normal users get 403 ADMIN_REQUIRED and
 *    learn nothing about the admin resources.
 * 2. Authorization: the request must match a rule of the central policy (admin-policy.ts) whose
 *    permission the administrator holds. Unknown routes are reserved to owners. Delegated
 *    administrators get 403 ADMIN_PERMISSION_DENIED ("غير مصرح لك بالوصول").
 * 3. Audit: every change (any non-GET request) and every audited read (customer file downloads)
 *    is written to the append-only Logs when the response finishes, with its result, request id
 *    and the record's state before and after, when the route names one.
 */

export const getAdminAccessOf = (res: Response): AdminAccess => res.locals.adminAccess as AdminAccess;

/** Extra audit information a handler may attach (richer action name, before / after values). */
export interface AuditAnnotation {
  action?: string;
  recordId?: string;
  before?: unknown;
  after?: unknown;
  details?: unknown;
}
export const annotateAudit = (res: Response, annotation: AuditAnnotation) => {
  res.locals.audit = { ...(res.locals.audit as AuditAnnotation | undefined), ...annotation };
};

const denied = () => ApiError.forbidden('غير مصرح لك بالوصول', { code: 'ADMIN_PERMISSION_DENIED' });

function allowed(access: AdminAccess, matched: MatchedRule | null): boolean {
  if (access.isOwner) return true;
  const rule = matched?.rule;
  if (!rule || rule.owner) return false;
  if (rule.anyAdmin) return true;
  if (rule.anyOf) return rule.anyOf.some(([page, action]) => hasPermission(access.permissions, page, action));
  return Boolean(rule.page && rule.action && hasPermission(access.permissions, rule.page, rule.action));
}

const shouldAudit = (method: string, matched: MatchedRule | null) => method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' ? true : Boolean(matched?.rule.auditRead);

function actionName(matched: MatchedRule | null, method: string, path: string): string {
  const rule = matched?.rule;
  if (rule?.page && rule.action) return `${rule.page}.${rule.action}`;
  return `${moduleOf(rule ?? null, path)}.${method.toLowerCase()}`;
}

function startAudit(req: Request, res: Response, userId: string, matched: MatchedRule | null, deniedAccess: boolean) {
  const method = req.method;
  const path = req.path;
  const rule = matched?.rule;
  const entity = rule?.entity && matched ? loadAuditEntity(rule.entity, matched.recordId, matched.subId) : Promise.resolve(null);
  res.on('finish', () => {
    void (async () => {
      // The request body as the route saw it; customer data: field names only.
      const body = req.body as unknown;
      const annotation = (res.locals.audit as AuditAnnotation | undefined) ?? {};
      const before = deniedAccess ? null : (annotation.before ?? (await entity.catch(() => null)));
      const success = res.statusCode < 400;
      const after =
        annotation.after ??
        (success && rule?.entity && matched && method !== 'DELETE' ? await loadAuditEntity(rule.entity, matched.recordId, matched.subId).catch(() => null) : null);
      const request = rule?.sensitive ? fieldNames(body) : body && typeof body === 'object' && Object.keys(body as object).length ? { body: redact(body) } : null;
      await recordAudit({
        actorId: userId,
        module: moduleOf(rule ?? null, path),
        action: deniedAccess ? 'access.denied' : (annotation.action ?? actionName(matched, method, path)),
        recordId: annotation.recordId ?? matched?.subId ?? matched?.recordId ?? '',
        result: success ? 'success' : 'failure',
        statusCode: res.statusCode,
        method,
        path: req.originalUrl.split('?')[0] ?? path,
        requestId: getRequestId(res) ?? '',
        before: rule?.sensitive ? null : before,
        after: rule?.sensitive ? null : after,
        details: annotation.details ?? request,
      });
    })();
  });
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { userId } = getAuth(res);
    const access = await getAdminAccess(userId);
    if (!access) throw ApiError.forbidden('هذه الصفحة متاحة لمديري النظام فقط', { code: 'ADMIN_REQUIRED' });
    res.locals.adminId = userId;
    res.locals.adminAccess = access;
    // Dashboard data is private: never stored by a shared cache (routes may set a stricter value).
    res.setHeader('Cache-Control', 'private, no-store');

    const matched = matchPolicy(req.method, req.path);
    const permitted = allowed(access, matched);
    if (!permitted || shouldAudit(req.method, matched)) startAudit(req, res, String(userId), matched, !permitted);
    if (!permitted) throw denied();
    next();
  } catch (error) {
    next(error);
  }
}
