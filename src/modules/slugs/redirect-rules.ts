import { createHash } from 'node:crypto';
import { getPublicSlugPaths, SERVICES_BASE_PATH } from '../catalog/services.service.js';
import { ContentPageModel } from '../content/content-page.model.js';
import { ArticleModel } from '../articles/article.model.js';
import { ARTICLES_BASE_PATH } from '../articles/article.constants.js';
import { resolveRedirect } from './redirect-resolver.js';
import { RESERVED_PAGE_SLUGS } from './reserved-routes.js';
import { SlugRedirectModel, type RedirectKind } from './slug-redirect.model.js';


export const REDIRECT_BLOCK_BEGIN = '# BEGIN DQA-REDIRECTS';
export const REDIRECT_BLOCK_END = '# END DQA-REDIRECTS';

/** Upper bound of generated rules (the .htaccess is read on every request). */
const MAX_RULES = 3000;
/** Characters a source or destination may contain (slugs are lower-case a-z, 0-9 and "-"). */
const SAFE_PATH = /^\/[a-z0-9/-]+$/;

export interface RedirectRule {
  kind: RedirectKind;
  /** Old address ("/services/old"). */
  from: string;
  /** Current address ("/services/new"). */
  to: string;
  /** Also covers everything below `from` (an old parent service address): /from/x -> /to/x. */
  prefix: boolean;
}

/** Every live public address the rules must never redirect. */
async function livePaths(): Promise<{ services: Set<string>; pages: Set<string> }> {
  const [slugPaths, pages, articles] = await Promise.all([
    getPublicSlugPaths(),
    ContentPageModel.find({ published: { $ne: null } }, { slug: 1, key: 1 }).lean(),
    ArticleModel.find({ status: 'published', slug: { $type: 'string' } }, { slug: 1 }).lean(),
  ]);
  const services = new Set([...slugPaths.values()].map((parts) => `${SERVICES_BASE_PATH}/${parts.join('/')}`));
  const pagePaths = new Set(pages.map((page) => `/${(page as { slug?: string; key: string }).slug ?? (page as { key: string }).key}`));
  // Published articles count as live pages ("/articles/<slug>").
  for (const article of articles) pagePaths.add(`${ARTICLES_BASE_PATH}/${article.slug}`);
  return { services, pages: pagePaths };
}

/** True when `path` is a reserved fixed route of the website (never redirected). */
function isReservedTopLevel(path: string): boolean {
  const first = path.split('/')[1] ?? '';
  if (path.startsWith(`${SERVICES_BASE_PATH}/`) || /^\/articles\/[a-z0-9-]+$/.test(path)) return false;
  return path !== SERVICES_BASE_PATH && RESERVED_PAGE_SLUGS.has(first);
}

export async function buildRedirectRules(): Promise<RedirectRule[]> {
  const [entries, live] = await Promise.all([SlugRedirectModel.find({}, { kind: 1, fromPath: 1 }).lean(), livePaths()]);
  const isLive = (path: string) => live.services.has(path) || live.pages.has(path);
  const liveUnder = (prefix: string) => [...live.services].some((path) => path.startsWith(`${prefix}/`));

  const exact = new Map<string, RedirectRule>();
  const prefixes = new Map<string, RedirectRule>();

  const addExact = async (kind: RedirectKind, from: string) => {
    if (exact.has(from) || isLive(from) || isReservedTopLevel(from) || !SAFE_PATH.test(from)) return null;
    const resolved = await resolveRedirect(from);
    if (!resolved || resolved.path === from || !SAFE_PATH.test(resolved.path) || !isLive(resolved.path)) return null;
    const rule: RedirectRule = { kind, from, to: resolved.path, prefix: false };
    exact.set(from, rule);
    return rule;
  };

  for (const entry of entries) {
    if (exact.size >= MAX_RULES) break;
    const rule = await addExact(entry.kind, entry.fromPath);
    if (!rule || rule.kind !== 'service') continue;

    // Current sub-services of the renamed service, reached through its old address.
    for (const path of live.services) {
      if (exact.size >= MAX_RULES) break;
      if (path.startsWith(`${rule.to}/`)) await addExact('service', `${rule.from}${path.slice(rule.to.length)}`);
    }
    // Old sub-service addresses recorded under its current address: straight to the final address
    // (the prefix rule below would first lead to another old address: two redirects in a row).
    for (const other of entries) {
      if (exact.size >= MAX_RULES) break;
      if (other.kind === 'service' && other.fromPath.startsWith(`${rule.to}/`)) await addExact('service', `${rule.from}${other.fromPath.slice(rule.to.length)}`);
    }
    // Anything else below the old address (e.g. an old child address): same suffix under the new
    // address; the website resolves the rest. Never when a live address sits below the old one.
    if (!liveUnder(rule.from) && !prefixes.has(rule.from)) prefixes.set(rule.from, { ...rule, prefix: true });
  }

  const byPath = (a: RedirectRule, b: RedirectRule) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0);
  return [
    ...[...exact.values()].sort(byPath),
    // Longest prefix first, so the most specific old parent wins.
    ...[...prefixes.values()].sort((a, b) => b.from.length - a.from.length || byPath(a, b)),
  ].slice(0, MAX_RULES);
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The managed .htaccess block for `rules` (BEGIN / END markers included, no trailing newline). */
export function renderRedirectBlock(rules: readonly RedirectRule[]): string {
  const lines = [
    REDIRECT_BLOCK_BEGIN,
    '  # Old addresses of services, pages and articles (slug changes): permanent redirects to the current',
    '  # address. Generated by the DQA API from its redirect records; edits here are overwritten.',
  ];
  for (const rule of rules) {
    const source = escapeRegex(rule.from.slice(1));
    lines.push(
      rule.prefix
        ? `  RewriteRule ^${source}/(.+)$ https://%{HTTP_HOST}${rule.to}/$1 [R=301,L,NC]`
        : `  RewriteRule ^${source}/?$ https://%{HTTP_HOST}${rule.to} [R=301,L,NC]`,
    );
  }
  lines.push(`  ${REDIRECT_BLOCK_END}`);
  return lines.join('\n');
}

/** Short fingerprint of a block (compared across syncs, shown to admins). */
export const blockHash = (block: string) => createHash('sha256').update(block).digest('hex').slice(0, 16);

export function replaceRedirectBlock(content: string, block: string): string | null {
  const begin = content.indexOf(REDIRECT_BLOCK_BEGIN);
  const endMarker = content.indexOf(REDIRECT_BLOCK_END, begin + REDIRECT_BLOCK_BEGIN.length);
  if (begin === -1 || endMarker === -1) return null;
  if (content.indexOf(REDIRECT_BLOCK_BEGIN, begin + 1) !== -1) return null;
  const end = endMarker + REDIRECT_BLOCK_END.length;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  // The template indents the BEGIN marker; keep the file's own indentation in front of it.
  return content.slice(0, begin) + block.replace(/\n/g, eol) + content.slice(end);
}
