import type { AdminAction, AdminPage } from './permissions.js';

/**
 * Central authorization table of the Dashboard API (every route under /api/admin).
 *
 * Each rule maps a method + path (relative to /api/admin) to the permission it needs. The first
 * matching rule applies. A request that matches no rule is reserved to owners (secure default: a
 * new endpoint is never open to delegated administrators by accident).
 *
 *  - page/action:  the (page, action) pair required.
 *  - anyOf:        any one of these pairs (shared helpers such as the image upload or the price
 *                  picker used by several pages).
 *  - anyAdmin:     every active administrator (own access summary, icon list).
 *  - owner:        owners only (administrator, role and invitation management).
 *  - entity:       record type whose before / after values the audit trail captures.
 *  - auditRead:    a read that is itself audited (customer file downloads).
 *  - sensitive:    customer data: the audit trail keeps only the field names of the request body.
 */
export type EntityKind =
  | 'service'
  | 'health-question'
  | 'campaign'
  | 'pricing-section'
  | 'questionnaire-flow'
  | 'flow-question'
  | 'content-page'
  | 'calculator-tool'
  | 'seo-page'
  | 'article';

export interface PolicyRule {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  pattern: RegExp;
  page?: AdminPage;
  action?: AdminAction;
  anyOf?: readonly (readonly [AdminPage, AdminAction])[];
  anyAdmin?: true;
  owner?: true;
  entity?: EntityKind;
  auditRead?: true;
  sensitive?: true;
}

const ID = '(?<id>[^/]+)';
const SUB = '(?<sub>[^/]+)';
const r = (method: PolicyRule['method'], path: string, rest: Omit<PolicyRule, 'method' | 'pattern'>): PolicyRule => ({
  method,
  pattern: new RegExp(`^${path}/?$`),
  ...rest,
});

const IMAGE_UPLOADERS = [
  ['services', 'create'],
  ['services', 'edit'],
  ['pages', 'create'],
  ['pages', 'edit'],
  ['notifications', 'create'],
  ['notifications', 'edit'],
] as const;

export const ADMIN_POLICY: readonly PolicyRule[] = [
  // ------------------------------------------------------------- shared
  r('GET', '/access/me', { anyAdmin: true }),
  r('GET', '/icons', { anyAdmin: true }),
  r('POST', '/uploads/image', { anyOf: IMAGE_UPLOADERS }),
  r('GET', '/slugs/check', { anyOf: [['services', 'view'], ['pages', 'view']] }),
  r('GET', '/redirects/sync', { anyOf: [['services', 'view'], ['pages', 'view'], ['seo', 'view']] }),
  r('POST', '/redirects/sync', { anyOf: [['services', 'edit'], ['pages', 'edit'], ['seo', 'edit']] }),
  r('GET', '/redirects', { anyOf: [['services', 'view'], ['pages', 'view'], ['seo', 'view']] }),
  // Price picker of the services and questionnaire editors (existing "Our Prices" items).
  r('GET', '/pricing/options', { anyOf: [['pricing', 'view'], ['services', 'view'], ['questionnaires', 'view']] }),

  r('GET', '/overview', { page: 'overview', action: 'view' }),

  // ------------------------------------------------------------- services and sub-services
  r('GET', '/services', { page: 'services', action: 'view' }),
  r('POST', '/services', { page: 'services', action: 'create', entity: 'service' }),
  r('PUT', '/services/reorder', { page: 'services', action: 'edit' }),
  r('GET', `/services/${ID}`, { page: 'services', action: 'view' }),
  r('PATCH', `/services/${ID}`, { page: 'services', action: 'edit', entity: 'service' }),
  r('GET', `/services/${ID}/impact`, { page: 'services', action: 'view' }),
  r('POST', `/services/${ID}/seo/restore-defaults`, { page: 'services', action: 'edit', entity: 'service' }),
  r('DELETE', `/services/${ID}`, { page: 'services', action: 'delete', entity: 'service' }),

  // ------------------------------------------------------------- health check
  r('GET', '/health-check', { page: 'health-check', action: 'view' }),
  r('PUT', '/health-check/settings', { page: 'health-check', action: 'edit' }),
  r('POST', '/health-check/questions', { page: 'health-check', action: 'create', entity: 'health-question' }),
  r('PUT', '/health-check/questions/reorder', { page: 'health-check', action: 'edit' }),
  r('PATCH', `/health-check/questions/${ID}`, { page: 'health-check', action: 'edit', entity: 'health-question' }),
  r('GET', `/health-check/questions/${ID}/impact`, { page: 'health-check', action: 'view' }),
  r('DELETE', `/health-check/questions/${ID}`, { page: 'health-check', action: 'delete', entity: 'health-question' }),

  // ------------------------------------------------------------- users
  r('GET', '/users', { page: 'users', action: 'view' }),
  r('GET', '/users/details', { page: 'users', action: 'view' }),

  // ------------------------------------------------------------- customer documents (read-only)
  r('GET', '/documents/summary', { page: 'documents', action: 'view' }),
  r('GET', '/documents/customers', { page: 'documents', action: 'view' }),
  r('GET', '/documents/customers/documents', { page: 'documents', action: 'view' }),
  r('GET', `/documents/${ID}/customer`, { page: 'documents', action: 'view' }),
  r('GET', `/documents/${ID}/file`, { page: 'documents', action: 'export', auditRead: true, sensitive: true }),

  // ------------------------------------------------------------- notification campaigns
  r('GET', '/notifications/config', { page: 'notifications', action: 'view' }),
  r('GET', '/notifications/campaigns', { page: 'notifications', action: 'view' }),
  r('POST', '/notifications/campaigns', { page: 'notifications', action: 'create', entity: 'campaign' }),
  r('GET', `/notifications/campaigns/${ID}`, { page: 'notifications', action: 'view' }),
  r('PATCH', `/notifications/campaigns/${ID}`, { page: 'notifications', action: 'edit', entity: 'campaign' }),
  r('DELETE', `/notifications/campaigns/${ID}`, { page: 'notifications', action: 'delete', entity: 'campaign' }),
  r('POST', `/notifications/campaigns/${ID}/send`, { page: 'notifications', action: 'publish', entity: 'campaign' }),

  // ------------------------------------------------------------- managed content pages
  r('GET', '/pages', { page: 'pages', action: 'view' }),
  r('POST', '/pages', { page: 'pages', action: 'create' }),
  r('PUT', '/pages/reorder', { page: 'pages', action: 'edit' }),
  r('PATCH', `/pages/${ID}/settings`, { page: 'pages', action: 'edit', entity: 'content-page' }),
  r('DELETE', `/pages/${ID}`, { page: 'pages', action: 'delete', entity: 'content-page' }),
  r('GET', `/pages/${ID}`, { page: 'pages', action: 'view' }),
  r('PUT', `/pages/${ID}/draft`, { page: 'pages', action: 'edit', entity: 'content-page' }),
  r('POST', `/pages/${ID}/publish`, { page: 'pages', action: 'publish', entity: 'content-page' }),
  r('POST', `/pages/${ID}/discard`, { page: 'pages', action: 'edit', entity: 'content-page' }),

  // ------------------------------------------------------------- "Our Prices"
  r('GET', '/pricing', { page: 'pricing', action: 'view' }),
  r('PUT', '/pricing/settings', { page: 'pricing', action: 'edit' }),
  r('POST', '/pricing/sections', { page: 'pricing', action: 'create' }),
  r('PUT', '/pricing/sections/reorder', { page: 'pricing', action: 'edit' }),
  r('PATCH', `/pricing/sections/${ID}`, { page: 'pricing', action: 'edit', entity: 'pricing-section' }),
  r('DELETE', `/pricing/sections/${ID}`, { page: 'pricing', action: 'delete', entity: 'pricing-section' }),
  r('POST', `/pricing/sections/${ID}/items`, { page: 'pricing', action: 'create', entity: 'pricing-section' }),
  r('PUT', `/pricing/sections/${ID}/items/reorder`, { page: 'pricing', action: 'edit', entity: 'pricing-section' }),
  r('PATCH', `/pricing/sections/${ID}/items/${SUB}`, { page: 'pricing', action: 'edit', entity: 'pricing-section' }),
  r('DELETE', `/pricing/sections/${ID}/items/${SUB}`, { page: 'pricing', action: 'delete', entity: 'pricing-section' }),

  // ------------------------------------------------------------- app icon
  r('GET', '/app-icon', { page: 'app-icon', action: 'view' }),
  r('PUT', '/app-icon', { page: 'app-icon', action: 'edit' }),
  // ------------------------------------------------------------- calculators
  r('GET', '/calculators', { page: 'calculators', action: 'view' }),
  r('PUT', '/calculators/settings', { page: 'calculators', action: 'edit' }),
  r('PUT', '/calculators/pages/reorder', { page: 'calculators', action: 'edit' }),
  r('PATCH', `/calculators/pages/${ID}`, { page: 'calculators', action: 'edit' }),
  r('PUT', `/calculators/pages/${ID}/tools/reorder`, { page: 'calculators', action: 'edit' }),
  r('PATCH', `/calculators/tools/${ID}`, { page: 'calculators', action: 'edit', entity: 'calculator-tool' }),
  r('PUT', `/calculators/tools/${ID}/draft`, { page: 'calculators', action: 'edit', entity: 'calculator-tool' }),
  r('DELETE', `/calculators/tools/${ID}/draft`, { page: 'calculators', action: 'edit', entity: 'calculator-tool' }),
  r('POST', `/calculators/tools/${ID}/publish`, { page: 'calculators', action: 'publish', entity: 'calculator-tool' }),
  r('PUT', `/calculators/tools/${ID}/content`, { page: 'calculators', action: 'edit', entity: 'calculator-tool' }),
  r('PUT', `/calculators/tools/${ID}/questions`, { page: 'calculators', action: 'edit', entity: 'calculator-tool' }),
  r('GET', `/calculators/tools/${ID}/outcomes`, { page: 'calculators', action: 'view' }),
  r('POST', `/calculators/tools/${ID}/outcomes/approve-all`, { page: 'calculators', action: 'publish' }),
  r('PATCH', `/calculators/tools/${ID}/outcomes/${SUB}`, { page: 'calculators', action: 'publish' }),
  r('PUT', `/calculators/tools/${ID}/outcomes/${SUB}/fee`, { page: 'calculators', action: 'edit' }),
  r('DELETE', `/calculators/tools/${ID}/outcomes/${SUB}/fee`, { page: 'calculators', action: 'edit' }),
  r('GET', `/calculators/tools/${ID}/fee-changes`, { page: 'calculators', action: 'view' }),
  r('POST', `/calculators/tools/${ID}/restore`, { page: 'calculators', action: 'edit', entity: 'calculator-tool' }),

  // ------------------------------------------------------------- contact details and messages
  r('GET', '/contact/settings', { page: 'contact', action: 'view' }),
  r('PUT', '/contact/settings', { page: 'contact', action: 'edit' }),
  r('GET', '/contact/messages', { page: 'messages', action: 'view' }),
  r('GET', `/contact/messages/${ID}`, { page: 'messages', action: 'view' }),
  r('PATCH', `/contact/messages/${ID}/status`, { page: 'messages', action: 'edit', sensitive: true }),
  r('POST', `/contact/messages/${ID}/replies`, { page: 'messages', action: 'reply', sensitive: true }),
  r('DELETE', `/contact/messages/${ID}`, { page: 'messages', action: 'delete', sensitive: true }),

  // ------------------------------------------------------------- service questionnaires
  r('GET', '/questionnaires', { page: 'questionnaires', action: 'view' }),
  r('GET', `/questionnaires/${ID}`, { page: 'questionnaires', action: 'view' }),
  r('PUT', `/questionnaires/${ID}/settings`, { page: 'questionnaires', action: 'edit', entity: 'questionnaire-flow' }),
  r('PUT', `/questionnaires/${ID}/pricing`, { page: 'questionnaires', action: 'edit', entity: 'questionnaire-flow' }),
  r('POST', `/questionnaires/${ID}/questions`, { page: 'questionnaires', action: 'create' }),
  r('PUT', `/questionnaires/${ID}/questions/reorder`, { page: 'questionnaires', action: 'edit' }),
  r('PATCH', `/questionnaires/${ID}/questions/${SUB}`, { page: 'questionnaires', action: 'edit', entity: 'flow-question' }),
  r('DELETE', `/questionnaires/${ID}/questions/${SUB}`, { page: 'questionnaires', action: 'delete', entity: 'flow-question' }),

  // ------------------------------------------------------------- articles
  r('GET', '/articles', { page: 'articles', action: 'view' }),
  r('POST', '/articles', { page: 'articles', action: 'create', entity: 'article' }),
  r('POST', '/articles/images', { anyOf: [['articles', 'create'], ['articles', 'edit']] }),
  r('GET', '/articles/link-targets', { anyOf: [['articles', 'create'], ['articles', 'edit']] }),
  r('GET', `/articles/${ID}`, { page: 'articles', action: 'view' }),
  r('PUT', `/articles/${ID}`, { page: 'articles', action: 'edit', entity: 'article' }),
  r('POST', `/articles/${ID}/publish`, { page: 'articles', action: 'publish', entity: 'article' }),
  r('POST', `/articles/${ID}/unpublish`, { page: 'articles', action: 'publish', entity: 'article' }),
  r('DELETE', `/articles/${ID}`, { page: 'articles', action: 'delete', entity: 'article' }),

  // ------------------------------------------------------------- SEO
  r('GET', '/seo/pages', { page: 'seo', action: 'view' }),
  r('PUT', `/seo/pages/${ID}`, { page: 'seo', action: 'edit', entity: 'seo-page' }),
  r('POST', `/seo/pages/${ID}/restore-defaults`, { page: 'seo', action: 'edit', entity: 'seo-page' }),
  r('DELETE', `/seo/pages/${ID}`, { page: 'seo', action: 'edit', entity: 'seo-page' }),

  // ------------------------------------------------------------- customer review requests
  r('POST', `/review-requests/${ID}/files`, { page: 'review-requests', action: 'create', sensitive: true }),
  r('GET', '/review-requests', { page: 'review-requests', action: 'view' }),
  r('GET', '/review-requests/reviewers', { page: 'review-requests', action: 'view' }),
  r('GET', `/review-requests/${ID}`, { page: 'review-requests', action: 'view' }),
  r('GET', `/review-requests/${ID}/events`, { page: 'review-requests', action: 'view' }),
  r('POST', `/review-requests/${ID}/status`, { page: 'review-requests', action: 'edit', sensitive: true }),
  r('POST', `/review-requests/${ID}/assign`, { page: 'review-requests', action: 'edit', sensitive: true }),
  r('POST', `/review-requests/${ID}/notes`, { page: 'review-requests', action: 'edit', sensitive: true }),
  r('POST', `/review-requests/${ID}/messages`, { page: 'review-requests', action: 'reply', sensitive: true }),
  r('POST', `/review-requests/${ID}/offers`, { page: 'review-requests', action: 'reply', sensitive: true }),
  r('GET', `/review-requests/${ID}/files/${SUB}`, { page: 'review-requests', action: 'export', auditRead: true, sensitive: true }),
  r('PATCH', `/review-requests/${ID}/files/${SUB}`, { page: 'review-requests', action: 'edit', sensitive: true }),

  // ------------------------------------------------------------- administrators and logs
  r('GET', '/access/catalog', { page: 'admins', action: 'view' }),
  r('GET', '/access/admins', { page: 'admins', action: 'view' }),
  r('GET', '/access/roles', { page: 'admins', action: 'view' }),
  r('GET', '/access/invitations', { page: 'admins', action: 'view' }),
  // Administrators and invitations: the service also limits a delegated administrator to its own
  // permissions and never lets anyone act on an owner or on themselves (admin-access.service.ts).
  r('POST', '/access/lookup', { page: 'admins', action: 'create' }),
  r('POST', '/access/search', { page: 'admins', action: 'create' }),
  r('POST', '/access/invitations', { page: 'admins', action: 'create' }),
  r('POST', `/access/invitations/${ID}/revoke`, { page: 'admins', action: 'delete' }),
  r('PATCH', `/access/admins/${ID}`, { page: 'admins', action: 'edit' }),
  r('POST', `/access/admins/${ID}/deactivate`, { page: 'admins', action: 'edit' }),
  r('POST', `/access/admins/${ID}/activate`, { page: 'admins', action: 'edit' }),
  r('DELETE', `/access/admins/${ID}`, { page: 'admins', action: 'delete' }),
  // Roles apply to many administrators at once: owners only.
  r('POST', '/access/roles', { owner: true }),
  r('PATCH', `/access/roles/${ID}`, { owner: true }),
  r('DELETE', `/access/roles/${ID}`, { owner: true }),
  r('GET', '/logs', { page: 'logs', action: 'view' }),
  r('GET', `/logs/${ID}`, { page: 'logs', action: 'view' }),
];

export interface MatchedRule {
  rule: PolicyRule;
  recordId: string;
  subId: string;
}

/** The rule of a request (null: none, i.e. owners only). */
export function matchPolicy(method: string, path: string): MatchedRule | null {
  const clean = path.split('?')[0] ?? path;
  for (const rule of ADMIN_POLICY) {
    if (rule.method !== method) continue;
    const match = rule.pattern.exec(clean);
    if (match) return { rule, recordId: decodeURIComponent(match.groups?.id ?? ''), subId: decodeURIComponent(match.groups?.sub ?? '') };
  }
  return null;
}

/** Page shown in the audit trail for a rule. */
export function moduleOf(rule: PolicyRule | null, path: string): string {
  if (rule?.page) return rule.page;
  if (rule?.anyOf?.[0]) return rule.anyOf[0][0];
  if (path.startsWith('/access')) return 'admins';
  return path.split('/')[1] || 'dashboard';
}
