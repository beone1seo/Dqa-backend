/**
 * Managed content pages ("إدارة الصفحات" in the Dashboard): من نحن, سياسة الخصوصية, الشروط والأحكام.
 *
 * Their text lives only here (database), never in the website or the mobile app: both clients
 * render the published version through GET /api/pages/:key with their own design components.
 * The design is protected by construction: a page is a list of typed sections (each type maps to
 * one component of the approved design), a section holds typed blocks, every text is plain text
 * (no HTML) with hard length limits, icons come from a fixed list and images from the Dashboard
 * upload or an https URL.
 */

/**
 * System pages: created at start-up, never deletable (their slug and content stay editable).
 * Admins add any number of custom pages next to them (key "page-<random>").
 */
export const CONTENT_PAGE_KEYS = ['about', 'privacy', 'terms'] as const;
export type SystemPageKey = (typeof CONTENT_PAGE_KEYS)[number];
/** Any page key: a system key or a custom page key. */
export type ContentPageKey = string;
export const isSystemPage = (key: string): key is SystemPageKey => (CONTENT_PAGE_KEYS as readonly string[]).includes(key);

/** Stable page identifier (also the page's SEO key): lower-case words and dashes. */
export const CONTENT_PAGE_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Legal documents: their publication can issue a new version that registration must accept. */
export const LEGAL_PAGE_KEYS = ['terms', 'privacy'] as const satisfies readonly SystemPageKey[];
export type LegalPageKey = (typeof LEGAL_PAGE_KEYS)[number];
export const isLegalPage = (key: string): key is LegalPageKey => (LEGAL_PAGE_KEYS as readonly string[]).includes(key);

/**
 * Page layouts (one design each, shared by the website and the app):
 *  - sections: the "من نحن" design (hero, content cards, features grid, spotlight band),
 *  - legal:    the legal document design (numbered sections, table of contents, update date).
 */
export const PAGE_LAYOUTS = ['sections', 'legal'] as const;
export type PageLayout = (typeof PAGE_LAYOUTS)[number];

/** Initial settings of the system pages (their addresses before slugs were editable). */
export const SYSTEM_PAGE_SETTINGS: Record<SystemPageKey, { slug: string; layout: PageLayout; order: number }> = {
  about: { slug: 'about', layout: 'sections', order: 0 },
  privacy: { slug: 'privacy', layout: 'legal', order: 1 },
  terms: { slug: 'terms', layout: 'legal', order: 2 },
};

/** Dashboard names of the system pages. */
export const CONTENT_PAGE_LABELS: Record<SystemPageKey, string> = { about: 'من نحن', privacy: 'سياسة الخصوصية', terms: 'الشروط والأحكام' };

/** Most custom pages an organisation can create (keeps the menus and the sitemap sane). */
export const MAX_CUSTOM_PAGES = 50;

/**
 * Section types (one design component each):
 *  - hero:      navy band: badge, title, subtitle and an optional image (من نحن),
 *  - content:   white card: icon + title, then blocks (paragraphs, lists, images...). On the legal
 *               pages it is one numbered legal section (`highlight` = orange-bordered card),
 *  - features:  title + cards grid (icon, title, text), numbered automatically (لماذا يثق بنا),
 *  - spotlight: navy band: eyebrow, name + description with an icon, closing line, call to action.
 */
export const CONTENT_SECTION_TYPES = ['hero', 'content', 'features', 'spotlight'] as const;
export type ContentSectionType = (typeof CONTENT_SECTION_TYPES)[number];

export const SECTION_TYPES_BY_LAYOUT: Record<PageLayout, readonly ContentSectionType[]> = {
  sections: ['hero', 'content', 'features', 'spotlight'],
  legal: ['content'],
};

/** Blocks of a content section. */
export const CONTENT_BLOCK_TYPES = ['paragraph', 'heading', 'list', 'image', 'note'] as const;
export type ContentBlockType = (typeof CONTENT_BLOCK_TYPES)[number];

export const LIST_STYLES = ['bullet', 'check', 'number'] as const;
export const CONTENT_TONES = ['orange', 'navy'] as const;

/** Where a call to action may lead (internal destinations only: no free links). */
export const CTA_TARGETS = ['contact', 'services', 'health-check', 'register'] as const;
export type CtaTarget = (typeof CTA_TARGETS)[number];

/**
 * Icons an admin may pick (Material Symbols Outlined names). Every one exists on the website
 * (font ligatures) and in the mobile app's glyph map (src/design-system/icons.ts).
 */
export const CONTENT_ICONS = [
  'verified',
  'verified_user',
  'account_balance',
  'workspace_premium',
  'devices',
  'hub',
  'person_check',
  'info',
  'description',
  'gavel',
  'shield',
  'lock',
  'handshake',
  'groups',
  'trending_up',
  'business_center',
  'calculate',
  'fact_check',
  'corporate_fare',
  'request_quote',
  'receipt_long',
  'savings',
  'payments',
  'support_agent',
  'engineering',
  'rocket_launch',
  'check_circle',
  'badge',
  'health_and_safety',
  'price_check',
  'account_balance_wallet',
  'schedule',
] as const;
export type ContentIcon = (typeof CONTENT_ICONS)[number];

/** Hard limits (characters / counts), shared with the Dashboard editor. */
export const CONTENT_LIMITS = {
  title: 80,
  heading: 160,
  intro: 600,
  summary: 300,
  statusNote: 80,
  tocHeading: 80,
  sections: 40,
  sectionTitle: 160,
  sectionSubtitle: 300,
  badge: 60,
  blocks: 30,
  paragraph: 3000,
  blockHeading: 160,
  listItems: 30,
  listItem: 600,
  note: 600,
  imageAlt: 160,
  caption: 200,
  features: 12,
  featureTitle: 100,
  featureText: 600,
  ctaLabel: 40,
  name: 100,
} as const;

/** Version of the legal documents before they were managed here (accepted by existing users). */
export const INITIAL_LEGAL_VERSION = '1.0';
