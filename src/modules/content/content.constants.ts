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

export const CONTENT_PAGE_KEYS = ['about', 'privacy', 'terms'] as const;
export type ContentPageKey = (typeof CONTENT_PAGE_KEYS)[number];

/** Legal documents: their publication can issue a new version that registration must accept. */
export const LEGAL_PAGE_KEYS = ['terms', 'privacy'] as const satisfies readonly ContentPageKey[];
export type LegalPageKey = (typeof LEGAL_PAGE_KEYS)[number];
export const isLegalPage = (key: ContentPageKey): key is LegalPageKey => (LEGAL_PAGE_KEYS as readonly string[]).includes(key);

/** Website route of each page (SEO key = page key, see the website's seo-pages.js). */
export const CONTENT_PAGE_PATHS: Record<ContentPageKey, string> = { about: '/about', privacy: '/privacy', terms: '/terms' };

export const CONTENT_PAGE_LABELS: Record<ContentPageKey, string> = { about: 'من نحن', privacy: 'سياسة الخصوصية', terms: 'الشروط والأحكام' };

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

export const SECTION_TYPES_BY_PAGE: Record<ContentPageKey, readonly ContentSectionType[]> = {
  about: ['hero', 'content', 'features', 'spotlight'],
  privacy: ['content'],
  terms: ['content'],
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
