import type { Types } from 'mongoose';
import { SlugRedirectModel, type RedirectKind } from './slug-redirect.model.js';

/**
 * Writes of the old-address table (no dependency on the catalogue or the pages, so both can use it).
 * Resolution lives in redirect-resolver.ts.
 */

/** Lower-case path without a trailing slash ("/Services/A/" -> "/services/a"). */
export function normalizePath(path: string): string {
  const clean = `/${path.trim().replace(/^\/+|\/+$/g, '')}`.toLowerCase();
  return clean.replace(/\/{2,}/g, '/');
}

/**
 * Remembers that `fromPath` was the address of `target`. Called after a slug change or a move. An
 * existing entry for the same old path is re-pointed (the latest owner of an address wins).
 */
export async function recordRedirect(kind: RedirectKind, fromPath: string, target: Types.ObjectId): Promise<void> {
  const path = normalizePath(fromPath);
  await SlugRedirectModel.updateOne({ fromPath: path }, { $set: { kind, target } }, { upsert: true });
}

/**
 * Live content now uses `paths`: old-address entries for them are dropped, so an address always
 * opens what currently lives there (and a renamed item that takes its old slug back has no entry
 * pointing at itself).
 */
export async function releasePaths(paths: readonly string[]): Promise<number> {
  if (paths.length === 0) return 0;
  const result = await SlugRedirectModel.deleteMany({ fromPath: { $in: paths.map(normalizePath) } });
  return result.deletedCount;
}

/** Deleted items: their old addresses lead nowhere any more. */
export async function removeRedirectsTo(targets: readonly Types.ObjectId[]): Promise<number> {
  if (targets.length === 0) return 0;
  const result = await SlugRedirectModel.deleteMany({ target: { $in: targets } });
  return result.deletedCount;
}

/** True when `path` is the old address of something (a new item taking it would replace that redirect). */
export async function isRedirectPath(path: string): Promise<boolean> {
  return Boolean(await SlugRedirectModel.exists({ fromPath: normalizePath(path) }));
}
