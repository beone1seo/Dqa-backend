import { getPublicSlugPaths, SERVICES_BASE_PATH } from '../catalog/services.service.js';
import { ServiceModel } from '../catalog/service.model.js';
import { listPublicPages } from '../content/content.service.js';
import { ArticleModel } from '../articles/article.model.js';
import { ARTICLES_BASE_PATH } from '../articles/article.constants.js';
import { seoIndexingByKey } from './seo.service.js';

/**
 * sitemap.xml of the public website, built from the live data on every request (cached by the
 * client / crawler for an hour):
 *
 *  - fixed pages of the SEO registry with a concrete route (no "*" / ":"), indexable,
 *  - every published content page at its current address (custom pages included),
 *  - every public service and sub-service at its current slug path,
 *  - every published article (/articles/<slug>) unless set to noindex or canonical elsewhere.
 *
 * A page set to noindex, or whose canonical URL points to another address, is left out (a sitemap
 * lists canonical URLs only). Old addresses (redirects) are never listed.
 */

interface SitemapUrl {
  loc: string;
  lastmod?: Date | null;
}

const escapeXml = (value: string) =>
  value.replace(/[<>&'"]/g, (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[char]!);

/** True when a canonical value means "this page itself" ('' or the page's own address). */
function isSelfCanonical(canonical: string, path: string, origin: string): boolean {
  if (!canonical) return true;
  const target = canonical.startsWith('/') ? `${origin}${canonical}` : canonical;
  return target.replace(/\/+$/, '') === `${origin}${path}`.replace(/\/+$/, '');
}

export async function buildSitemap(origin: string): Promise<string> {
  const [indexing, pages, slugPaths] = await Promise.all([seoIndexingByKey(), listPublicPages(), getPublicSlugPaths()]);
  const urls = new Map<string, SitemapUrl>();
  const add = (path: string, lastmod?: Date | null) => {
    if (!urls.has(path)) urls.set(path, { loc: `${origin}${path === '/' ? '/' : path}`, lastmod: lastmod ?? null });
  };

  // Content pages (their SEO settings decide indexing).
  const pageKeys = new Set(pages.map((page) => page.key));
  for (const page of pages) {
    const seo = indexing.get(page.key);
    if (seo && (!seo.index || !isSelfCanonical(seo.canonicalUrl, page.path, origin))) continue;
    add(page.path, page.publishedAt ? new Date(page.publishedAt) : null);
  }

  // Other fixed pages of the registry (home, services, health check, pages added in "إدارة SEO").
  for (const [key, seo] of indexing) {
    if (pageKeys.has(key) || seo.dynamic || !seo.index) continue;
    if (!isSelfCanonical(seo.canonicalUrl, seo.path, origin)) continue;
    add(seo.path);
  }

  // Services: the "service pages" settings apply to all of them, each service can opt out itself.
  const servicePages = indexing.get('service-detail');
  if (!servicePages || servicePages.index) {
    const ids = [...slugPaths.keys()];
    const nodes = await ServiceModel.find({ _id: { $in: ids } }, { robotsIndex: 1, canonicalUrl: 1, updatedAt: 1 }).lean();
    const byId = new Map(nodes.map((node) => [node._id.toString(), node]));
    for (const [id, parts] of slugPaths) {
      const node = byId.get(id);
      const path = `${SERVICES_BASE_PATH}/${parts.join('/')}`;
      if (node?.robotsIndex === false || !isSelfCanonical(node?.canonicalUrl ?? '', path, origin)) continue;
      add(path, (node as { updatedAt?: Date } | undefined)?.updatedAt ?? null);
    }
  }

  // Articles: each one's own SEO settings decide (the list page /articles is a registry page above).
  const articles = await ArticleModel.find({ status: 'published', slug: { $type: 'string' } }, { slug: 1, 'seo.index': 1, 'seo.canonicalUrl': 1, updatedAt: 1 })
    .sort({ publishedAt: -1 })
    .limit(5000)
    .lean();
  for (const article of articles) {
    const path = `${ARTICLES_BASE_PATH}/${article.slug}`;
    if (article.seo?.index === false || !isSelfCanonical(article.seo?.canonicalUrl ?? '', path, origin)) continue;
    add(path, article.updatedAt);
  }

  const body = [...urls.values()]
    .map((url) => `  <url><loc>${escapeXml(url.loc)}</loc>${url.lastmod ? `<lastmod>${url.lastmod.toISOString()}</lastmod>` : ''}</url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}
