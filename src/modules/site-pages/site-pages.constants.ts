/**
 * Fixed website pages whose content is managed in "إدارة الصفحات" (header + extra sections).
 * Their addresses are fixed routes of the website (not editable slugs), and their SEO stays in
 * "إدارة SEO" (this module never reads or writes SEO data).
 */
export const SITE_PAGE_KEYS = [
  'home',
  'services',
  'health-check',
  'pricing',
  'articles',
  'contact',
  'calculator-tax',
  'financial-advisor',
  'financial-references',
] as const;
export type SitePageKey = (typeof SITE_PAGE_KEYS)[number];
export const isSitePageKey = (key: string): key is SitePageKey => (SITE_PAGE_KEYS as readonly string[]).includes(key);

export interface SitePageDefinition {
  key: SitePageKey;
  /** Dashboard name. */
  label: string;
  /** Website address (fixed route). */
  path: string;
  /** One line shown under the name in the Dashboard. */
  description: string;
  /**
   * The page header is already managed in another Dashboard section (no duplicate editor here):
   * the page has no managed header, only extra sections.
   */
  heroManagedIn?: { label: string; path: string };
  /** The page is shown to signed-in users only (the website asks guests to log in first). */
  signedInOnly?: boolean;
}

export const SITE_PAGES: readonly SitePageDefinition[] = [
  { key: 'home', label: 'الرئيسية', path: '/', description: 'واجهة الصفحة الرئيسية وأزرارها، وأقسام إضافية قبل قسم التواصل.' },
  { key: 'services', label: 'جميع الخدمات', path: '/services', description: 'واجهة دليل الخدمات. الخدمات نفسها تُدار من «إدارة الخدمات».' },
  {
    key: 'health-check',
    label: 'الفحص السريع',
    path: '/health-check',
    description: 'أقسام إضافية أسفل الفحص السريع.',
    heroManagedIn: { label: 'إدارة الفحص السريع', path: '/admin/health-check' },
  },
  {
    key: 'pricing',
    label: 'أسعارنا',
    path: '/pricing',
    description: 'أقسام إضافية أسفل قائمة الأسعار.',
    heroManagedIn: { label: 'إدارة الأسعار', path: '/admin/pricing' },
  },
  { key: 'articles', label: 'المقالات', path: '/articles', description: 'واجهة صفحة المقالات. المقالات نفسها تُدار من «المقالات».' },
  { key: 'contact', label: 'تواصل معنا', path: '/contact', description: 'واجهة صفحة التواصل. بيانات التواصل تُدار من «بيانات التواصل».' },
  {
    key: 'calculator-tax',
    label: 'الآلة الحاسبة',
    path: '/calculator/tax',
    description: 'واجهة صفحة الحاسبات الضريبية. الحاسبات وقواعدها تُدار من «إدارة الآلة الحاسبة».',
    signedInOnly: true,
  },
  {
    key: 'financial-advisor',
    label: 'المستشار المالي',
    path: '/calculator/advisor',
    description: 'واجهة صفحة المستشار المالي. أسئلة المستشار ونتائجه تُدار من «إدارة الآلة الحاسبة».',
    signedInOnly: true,
  },
  {
    key: 'financial-references',
    label: 'المراجع المالية والضريبية',
    path: '/calculator/references',
    description: 'واجهة صفحة المراجع المالية والضريبية. الجداول تُدار من «إدارة الآلة الحاسبة».',
    signedInOnly: true,
  },
];

export const sitePageDefinition = (key: SitePageKey): SitePageDefinition => SITE_PAGES.find((page) => page.key === key) as SitePageDefinition;

/** Section types a site page can add below its built-in content (its header is the page hero). */
export const SITE_SECTION_TYPES = ['content', 'features', 'spotlight'] as const;

/**
 * Where a header button may lead: internal destinations of the website, or "custom" with an
 * internal address (starting with "/"). No external links.
 */
export const SITE_LINK_TARGETS = [
  'contact',
  'consultation',
  'services',
  'home-services',
  'health-check',
  'pricing',
  'articles',
  'about',
  'calculator-tax',
  'financial-advisor',
  'financial-references',
  'register',
  'login',
  'custom',
] as const;
export type SiteLinkTarget = (typeof SITE_LINK_TARGETS)[number];

export const SITE_BUTTON_STYLES = ['primary', 'secondary'] as const;

export const SITE_PAGE_LIMITS = {
  badge: 60,
  heroTitle: 160,
  heroSubtitle: 300,
  heroDescription: 600,
  imageAlt: 160,
  buttons: 4,
  buttonLabel: 60,
  href: 200,
} as const;
