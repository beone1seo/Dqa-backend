/**
 * "إدارة المسؤولين والصلاحيات": the permission model of the Admin Dashboard.
 *
 * A permission is a (page, action) pair. Pages are the real Dashboard pages (website ADMIN_NAV);
 * each page lists only the actions that exist on it. Effective permissions are always explicit:
 * a role name alone grants nothing, only the (page, action) pairs it holds.
 *
 *  - Owners (main administrators) hold every permission and alone manage administrators, roles
 *    and invitations. They cannot be modified by delegated administrators, and the last active
 *    owner can never be removed, deactivated or demoted.
 *  - Delegated administrators hold exactly the pairs of their role or of their custom set.
 *
 * Every Dashboard API call is authorized on the server against these pairs (admin-policy.ts);
 * the website only mirrors them to hide what cannot be used.
 */

export const ADMIN_ACTIONS = ['view', 'create', 'edit', 'reply', 'delete', 'publish', 'export'] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

export const ADMIN_ACTION_LABELS: Record<AdminAction, string> = {
  view: 'مشاهدة',
  create: 'إضافة',
  edit: 'تعديل',
  reply: 'الرد',
  delete: 'حذف',
  publish: 'نشر أو اعتماد',
  export: 'تصدير أو تحميل',
};

/** Dashboard pages, in sidebar order, with the actions that exist on each. */
export const ADMIN_PAGES = {
  overview: { label: 'نظرة عامة', actions: ['view'] },
  services: { label: 'إدارة الخدمات والخدمات الفرعية', actions: ['view', 'create', 'edit', 'delete'] },
  'health-check': { label: 'الفحص السريع', actions: ['view', 'create', 'edit', 'delete'] },
  questionnaires: { label: 'أسئلة الخدمات', actions: ['view', 'create', 'edit', 'delete'] },
  users: { label: 'المستخدمون', actions: ['view'] },
  messages: { label: 'رسائل التواصل', actions: ['view', 'reply', 'edit', 'delete'] },
  'review-requests': { label: 'طلبات العملاء', actions: ['view', 'reply', 'edit', 'create', 'export'] },
  documents: { label: 'مستندات العملاء', actions: ['view', 'export'] },
  notifications: { label: 'إدارة الإشعارات', actions: ['view', 'create', 'edit', 'delete', 'publish'] },
  pages: { label: 'إدارة الصفحات', actions: ['view', 'create', 'edit', 'delete', 'publish'] },
  articles: { label: 'المقالات', actions: ['view', 'create', 'edit', 'delete', 'publish'] },
  pricing: { label: 'إدارة الأسعار', actions: ['view', 'create', 'edit', 'delete'] },
  calculators: { label: 'إدارة الآلة الحاسبة', actions: ['view', 'edit', 'publish'] },
  contact: { label: 'بيانات التواصل', actions: ['view', 'edit'] },
  'app-icon': { label: 'أيقونة التطبيق', actions: ['view', 'edit'] },
  seo: { label: 'إدارة SEO', actions: ['view', 'edit'] },
  /** Invite (create), change access / activate (edit), remove access (delete): only within the
   *  delegator's own permissions, never on owners; roles are managed by owners only. */
  admins: { label: 'إدارة المسؤولين والصلاحيات', actions: ['view', 'create', 'edit', 'delete'] },
  logs: { label: 'Logs', actions: ['view'] },
} as const satisfies Record<string, { label: string; actions: readonly AdminAction[] }>;

export type AdminPage = keyof typeof ADMIN_PAGES;
export const ADMIN_PAGE_KEYS = Object.keys(ADMIN_PAGES) as AdminPage[];

/** Stored and returned shape: page -> granted actions (pages without access are absent). */
export type PermissionMap = Partial<Record<AdminPage, AdminAction[]>>;

export const isAdminPage = (value: unknown): value is AdminPage => typeof value === 'string' && Object.prototype.hasOwnProperty.call(ADMIN_PAGES, value);

const pageActions = (page: AdminPage): readonly AdminAction[] => ADMIN_PAGES[page].actions;

/**
 * Keeps only real (page, action) pairs, in the catalogue's order. Any other action on a page
 * implies "view" (a page cannot be edited without being opened).
 */
export function normalizePermissions(input: Record<string, readonly string[] | undefined> | null | undefined): PermissionMap {
  const result: PermissionMap = {};
  for (const page of ADMIN_PAGE_KEYS) {
    const requested = new Set(input?.[page] ?? []);
    if (!requested.size) continue;
    const actions = pageActions(page).filter((action) => requested.has(action));
    if (!actions.length) continue;
    if (!actions.includes('view')) actions.unshift('view');
    result[page] = actions;
  }
  return result;
}

/** Every permission (owners). */
export function allPermissions(): PermissionMap {
  return Object.fromEntries(ADMIN_PAGE_KEYS.map((page) => [page, [...pageActions(page)]])) as PermissionMap;
}

export const hasPermission = (permissions: PermissionMap, page: AdminPage, action: AdminAction): boolean => Boolean(permissions[page]?.includes(action));

/** The catalogue as the Dashboard shows it (permission matrix). */
export function permissionCatalog() {
  return {
    actions: ADMIN_ACTIONS.map((key) => ({ key, label: ADMIN_ACTION_LABELS[key] })),
    pages: ADMIN_PAGE_KEYS.map((key) => ({ key, label: ADMIN_PAGES[key].label, actions: [...pageActions(key)] })),
  };
}

/** Pairs that differ between two maps (audit trail of grants and revocations). */
export function permissionDiff(before: PermissionMap, after: PermissionMap) {
  const granted: string[] = [];
  const revoked: string[] = [];
  for (const page of ADMIN_PAGE_KEYS) {
    const was = new Set(before[page] ?? []);
    const now = new Set(after[page] ?? []);
    for (const action of now) if (!was.has(action)) granted.push(`${page}:${action}`);
    for (const action of was) if (!now.has(action)) revoked.push(`${page}:${action}`);
  }
  return { granted, revoked };
}

/** True when every pair of `inner` is also in `outer` (delegation: grant only what you hold). */
export function isSubset(inner: PermissionMap, outer: PermissionMap): boolean {
  return ADMIN_PAGE_KEYS.every((page) => (inner[page] ?? []).every((action) => outer[page]?.includes(action)));
}
