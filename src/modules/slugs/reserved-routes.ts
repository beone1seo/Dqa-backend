/**
 * Public URL segments that belong to fixed routes of the website or the mobile app. A content page
 * lives at the top level of the site (/<slug>) and a service under /services/<slug>/..., so a slug
 * equal to one of these words would be hidden by (or would hide) a fixed route. They are refused
 * with a clear message instead.
 *
 * Kept in one place for the backend: the Dashboard asks GET /api/admin/slugs/check, so neither
 * client keeps its own copy.
 */

/** First path segment of fixed routes (website React Router + Expo Router + backend paths). */
export const RESERVED_PAGE_SLUGS: ReadonlySet<string> = new Set([
  // Website routes
  'pricing',
  'calculator',
  'login',
  'register',
  'verify-email',
  'forgot-password',
  'verify-reset-otp',
  'reset-password',
  'reset-success',
  'documents',
  'profile',
  'notifications',
  'contact',
  'messages',
  'requests',
  'services',
  'health-check',
  'admin',
  'articles',
  // Stable key-based address of a content page (/pages/<key>), redirected to its current slug.
  'pages',
  // Mobile app screens
  'legal',
  'legal-modal',
  'onboarding',
  'reviews',
  'explore',
  // Backend / hosting paths and conventional names
  'api',
  'api-docs',
  'uploads',
  'assets',
  'health',
  'index',
  'home',
  'search',
  'sitemap',
  'robots',
  'favicon',
  'sw',
  'well-known',
  // Prerendered article pages (website folder, see modules/articles/article-prerender.ts).
  'prerender',
]);

/** Segments under /services that are fixed screens (website and app): /services/health-check. */
export const RESERVED_SERVICE_SLUGS: ReadonlySet<string> = new Set(['health-check', 'index', 'search']);

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SLUG_MAX_LENGTH = 80;

export const reservedSlugMessage = 'هذا المعرّف محجوز لصفحة ثابتة في الموقع أو التطبيق، اختر معرّفاً مختلفاً';
export const invalidSlugMessage = 'المعرّف يجب أن يحتوي على حروف إنجليزية صغيرة وأرقام وشرطات فقط';
