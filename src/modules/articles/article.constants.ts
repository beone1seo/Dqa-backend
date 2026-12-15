
export const ARTICLE_STATUSES = ['draft', 'published'] as const;
export type ArticleStatus = (typeof ARTICLE_STATUSES)[number];

export const ARTICLE_BLOCK_TYPES = ['heading', 'paragraph', 'image'] as const;
export type ArticleBlockType = (typeof ARTICLE_BLOCK_TYPES)[number];

export const ARTICLE_LIMITS = {
  title: 160,
  h1: 160,
  excerpt: 320,
  alt: 200,
  caption: 300,
  heading: 200,
  /** Characters of one paragraph (all runs together). */
  paragraph: 6000,
  runsPerParagraph: 200,
  blocks: 200,
  href: 500,
  metaTitle: 120,
  metaDescription: 320,
  keywords: 300,
  canonicalUrl: 500,
  ogTitle: 120,
  ogDescription: 320,
  search: 100,
} as const;

/** Public list page size (website "المقالات"). */
export const ARTICLES_PAGE_SIZE = 12;

/** Address of the articles on the website: /articles and /articles/<slug>. */
export const ARTICLES_BASE_PATH = '/articles';

/** Key of an optimized image: the first 32 hex characters of the SHA-256 of the uploaded bytes. */
export const IMAGE_KEY_PATTERN = /^[a-f0-9]{32}$/;

const INTERNAL_HREF = /^\/(?!\/)[A-Za-z0-9\-._~/%?#=&+]*$/;

export function linkKind(href: string): 'internal' | 'external' | null {
  if (!href || href.length > ARTICLE_LIMITS.href || /[\s"'<>\\`]/.test(href)) return null;
  if (href.startsWith('/')) return INTERNAL_HREF.test(href) ? 'internal' : null;
  try {
    const url = new URL(href);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname.includes('.')) return null;
    return 'external';
  } catch {
    return null;
  }
}
