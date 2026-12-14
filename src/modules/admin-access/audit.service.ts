import { Types } from 'mongoose';
import { createLogger } from '../../utils/logger.js';
import { UserModel } from '../users/user.model.js';
import { AdminAuditLogModel, AdminMembershipModel, type AuditResult } from './admin-access.model.js';

const log = createLogger('audit');

/**
 * Append-only audit trail of the Dashboard ("Logs"). Entries are only ever inserted: no update or
 * delete function exists, and the Logs API is read-only.
 *
 * Safety: values pass through `redact` before they are stored. Secrets (passwords, tokens, OTPs,
 * hashes, keys, cookies) are replaced by "[REDACTED]", long texts are cut, deep or large values
 * are summarized, so an entry never holds a credential nor an unbounded document. Customer data
 * is minimized by the callers (sensitive routes keep only the names of the changed fields).
 */

const SECRET_KEY = /pass(word)?|token|secret|otp|hash|cookie|authorization|apikey|api_key|private|credential|session|signature|refresh/i;
const MAX_STRING = 500;
const MAX_ARRAY = 50;
const MAX_KEYS = 80;
const MAX_DEPTH = 6;
const MAX_JSON = 16_000;

export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Types.ObjectId) return value.toString();
  if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'object') return String(value);
  if (depth >= MAX_DEPTH) return '[…]';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY).map((item) => redact(item, depth + 1));
    if (value.length > MAX_ARRAY) items.push(`… +${value.length - MAX_ARRAY}`);
    return items;
  }
  if (value instanceof Map) return redact(Object.fromEntries(value), depth);
  const entries = Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS);
  const out: Record<string, unknown> = {};
  for (const [key, item] of entries) {
    // Mongo operators would not be storable as keys; they never come from a validated body anyway.
    const safeKey = key.startsWith('$') ? `_${key.slice(1)}` : key.replace(/\./g, '_');
    out[safeKey] = SECRET_KEY.test(key) ? '[REDACTED]' : redact(item, depth + 1);
  }
  return out;
}

/** Redacted value, summarized when it would be too large for one entry. */
export function auditValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  const clean = redact(value);
  const size = JSON.stringify(clean)?.length ?? 0;
  if (size <= MAX_JSON) return clean;
  if (clean && typeof clean === 'object' && !Array.isArray(clean)) return { _truncated: true, fields: Object.keys(clean as object).slice(0, MAX_KEYS) };
  return { _truncated: true };
}

/** Field names only (customer data: what changed, never the content). */
export const fieldNames = (value: unknown): { fields: string[] } | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? { fields: Object.keys(value as object).slice(0, MAX_KEYS) } : null;

export interface AuditEntry {
  actorId?: Types.ObjectId | string | null;
  /** Identity snapshot; read from the account when omitted. */
  actorEmail?: string;
  module: string;
  action: string;
  recordId?: string;
  result?: AuditResult;
  statusCode?: number | null;
  method?: string;
  path?: string;
  requestId?: string;
  before?: unknown;
  after?: unknown;
  details?: unknown;
}

async function identity(actorId: Types.ObjectId | string | null | undefined): Promise<{ email: string; name: string }> {
  if (!actorId || !Types.ObjectId.isValid(String(actorId))) return { email: '', name: '' };
  const user = await UserModel.findById(actorId, { email: 1, firstName: 1, secondName: 1 }).lean();
  return { email: user?.email ?? '', name: user ? `${user.firstName ?? ''} ${user.secondName ?? ''}`.trim() : '' };
}

/** Inserts one entry. Never throws: an audit failure is logged and never breaks the request. */
export async function recordAudit(entry: AuditEntry): Promise<void> {
  try {
    const who = await identity(entry.actorId);
    await AdminAuditLogModel.create({
      actor: entry.actorId && Types.ObjectId.isValid(String(entry.actorId)) ? new Types.ObjectId(String(entry.actorId)) : null,
      actorEmail: (entry.actorEmail ?? who.email).slice(0, 254),
      actorName: who.name.slice(0, 120),
      module: entry.module.slice(0, 40),
      action: entry.action.slice(0, 80),
      recordId: (entry.recordId ?? '').slice(0, 80),
      result: entry.result ?? 'success',
      statusCode: entry.statusCode ?? null,
      method: (entry.method ?? '').slice(0, 10),
      path: (entry.path ?? '').slice(0, 300),
      requestId: (entry.requestId ?? '').slice(0, 128),
      before: auditValue(entry.before),
      after: auditValue(entry.after),
      details: auditValue(entry.details),
    });
  } catch (error) {
    log.error('Audit entry could not be stored', { module: entry.module, action: entry.action, error: (error as Error)?.message });
  }
}

/**
 * Sign-in / sign-out of an administrator (accounts with a membership that is not removed).
 * Customers' sessions are never written to the Logs.
 */
export async function recordAdminSessionEvent(userId: string, action: 'auth.login' | 'auth.logout', meta: { requestId: string; path: string; platform: string }): Promise<void> {
  try {
    const membership = await AdminMembershipModel.exists({ user: userId, status: { $ne: 'removed' } });
    const user = membership ? null : await UserModel.exists({ _id: userId, role: 'admin' });
    if (!membership && !user) return;
    await recordAudit({ actorId: userId, module: 'auth', action, method: 'POST', path: meta.path, requestId: meta.requestId, statusCode: 200, details: { platform: meta.platform } });
  } catch (error) {
    log.error('Admin session event could not be stored', { action, error: (error as Error)?.message });
  }
}
