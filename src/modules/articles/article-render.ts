import { SITE_NAME } from '../seo/seo-defaults.js';
import { ARTICLES_BASE_PATH } from './article.constants.js';
import type { PublicArticle, PublicArticleCard } from './article.service.js';

/**
 * Server-rendered HTML of the article pages, for search engines and link previews: the <head>
 * metadata (title, description, keywords, robots, canonical, Open Graph, Twitter, JSON-LD) and a
 * semantic copy of the content placed inside the app's root element. React replaces that copy when
 * it starts, and the website's SEO manager adopts the same tags (data-dqa-seo), so visitors and
 * crawlers get identical metadata. Every value is escaped; links and image addresses come from
 * validated data only.
 */

export interface RenderedPage {
  head: string;
  body: string;
}

const esc = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

const clean = (value: string, max: number) => {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

const absolute = (value: string, origin: string) => (value.startsWith('/') && !value.startsWith('//') ? `${origin}${value}` : value);

const dateFormat = new Intl.DateTimeFormat('ar-EG', { dateStyle: 'long', timeZone: 'Africa/Cairo' });
export const formatArticleDate = (iso: string) => dateFormat.format(new Date(iso));

interface HeadValues {
  title: string;
  description: string;
  keywords: string;
  canonical: string;
  index: boolean;
  ogType: 'website' | 'article';
  ogTitle: string;
  ogDescription: string;
  image: string;
  imageWidth?: number;
  imageHeight?: number;
  publishedAt?: string;
  updatedAt?: string;
  jsonLd?: object;
}

function head(values: HeadValues): string {
  const tags: string[] = [`<title>${esc(values.title)}</title>`];
  const meta = (attr: 'name' | 'property', key: string, content: string | undefined) => {
    if (content) tags.push(`<meta ${attr}="${key}" content="${esc(content)}" data-dqa-seo>`);
  };
  meta('name', 'description', values.description);
  meta('name', 'keywords', values.keywords);
  meta('name', 'robots', `${values.index ? 'index' : 'noindex'}, follow`);
  tags.push(`<link rel="canonical" href="${esc(values.canonical)}" data-dqa-seo>`);
  meta('property', 'og:type', values.ogType);
  meta('property', 'og:site_name', SITE_NAME);
  meta('property', 'og:locale', 'ar_EG');
  meta('property', 'og:title', values.ogTitle);
  meta('property', 'og:description', values.ogDescription);
  meta('property', 'og:url', values.canonical);
  meta('property', 'og:image', values.image);
  if (values.image && values.imageWidth && values.imageHeight) {
    meta('property', 'og:image:width', String(values.imageWidth));
    meta('property', 'og:image:height', String(values.imageHeight));
  }
  meta('property', 'article:published_time', values.publishedAt);
  meta('property', 'article:modified_time', values.updatedAt);
  meta('name', 'twitter:card', values.image ? 'summary_large_image' : 'summary');
  meta('name', 'twitter:title', values.ogTitle);
  meta('name', 'twitter:description', values.ogDescription);
  meta('name', 'twitter:image', values.image);
  if (values.jsonLd) {
    // "<" escaped so the JSON can never close the script element.
    tags.push(`<script type="application/ld+json" data-dqa-article-ld>${JSON.stringify(values.jsonLd).replace(/</g, '\\u003c')}</script>`);
  }
  return tags.join('\n    ');
}

/** The effective metadata of an article (same rules as the website's SEO manager). */
export function articleMeta(article: PublicArticle, origin: string, apiOrigin: string) {
  const s = article.seo;
  const title = clean(s.metaTitle || `${article.title} | ${SITE_NAME}`, 140);
  const description = clean(s.metaDescription || article.excerpt, 320);
  const canonical = absolute(s.canonicalUrl, origin) || `${origin}${article.path}`;
  const ogImage = s.ogImageUrl || article.cover?.url || '';
  return {
    title,
    description,
    keywords: clean(s.keywords, 300),
    canonical,
    index: s.index,
    ogTitle: clean(s.ogTitle || s.metaTitle || article.title, 120),
    ogDescription: clean(s.ogDescription || description, 320),
    image: ogImage ? absolute(ogImage, apiOrigin) : '',
  };
}

function runsHtml(runs: Extract<PublicArticle['content'][number], { type: 'paragraph' }>['runs']): string {
  return runs
    .map((run) => {
      let html = esc(run.text).replace(/\n/g, '<br>');
      if (run.bold) html = `<strong>${html}</strong>`;
      if (run.href) {
        // Same titles as the website's article view (ArticleContent.jsx).
        const title = run.external ? `${run.text} (موقع خارجي، يفتح في نافذة جديدة)` : `الانتقال إلى: ${run.text}`;
        html = `<a href="${esc(run.href)}" title="${esc(title)}"${run.external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${html}</a>`;
      }
      return html;
    })
    .join('');
}

const img = (src: string, alt: string, width: number, height: number, lazy: boolean) =>
  `<img src="${esc(src)}" alt="${esc(alt)}" width="${width}" height="${height}"${lazy ? ' loading="lazy"' : ''} decoding="async">`;

export function renderArticle(article: PublicArticle, origin: string, apiOrigin: string): RenderedPage {
  const meta = articleMeta(article, origin, apiOrigin);
  const imageWidth = article.seo.ogImageUrl ? undefined : article.cover?.width;
  const imageHeight = article.seo.ogImageUrl ? undefined : article.cover?.height;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    // A Meta Title entered in the Dashboard replaces the generated one everywhere, structured data included.
    headline: clean(article.seo.metaTitle || article.h1, 110),
    description: meta.description,
    ...(meta.image && { image: [meta.image] }),
    datePublished: article.publishedAt,
    dateModified: article.updatedAt,
    inLanguage: 'ar',
    mainEntityOfPage: { '@type': 'WebPage', '@id': meta.canonical },
    publisher: { '@type': 'Organization', name: SITE_NAME, url: `${origin}/` },
  };

  const blocks = article.content
    .map((block) => {
      if (block.type === 'heading') return `<h2>${esc(block.text)}</h2>`;
      if (block.type === 'paragraph') return `<p>${runsHtml(block.runs)}</p>`;
      const caption = block.caption ? `<figcaption>${esc(block.caption)}</figcaption>` : '';
      return `<figure>${img(absolute(block.url, apiOrigin), block.alt, block.width, block.height, true)}${caption}</figure>`;
    })
    .join('\n');

  const body = [
    '<main class="article-prerender">',
    `<nav aria-label="مسار التنقل"><a href="/" title="الصفحة الرئيسية لموقع دقة">الرئيسية</a> / <a href="${ARTICLES_BASE_PATH}" title="كل مقالات دقة">المقالات</a></nav>`,
    '<article>',
    `<h1>${esc(article.h1)}</h1>`,
    `<p><time datetime="${esc(article.publishedAt)}">${esc(formatArticleDate(article.publishedAt))}</time></p>`,
    article.cover ? img(absolute(article.cover.url, apiOrigin), article.cover.alt || article.title, article.cover.width, article.cover.height, false) : '',
    article.excerpt ? `<p>${esc(article.excerpt)}</p>` : '',
    blocks,
    '</article>',
    '</main>',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    head: head({
      ...meta,
      ogType: 'article',
      ...(imageWidth && imageHeight && { imageWidth, imageHeight }),
      publishedAt: article.publishedAt,
      updatedAt: article.updatedAt,
      jsonLd,
    }),
    body,
  };
}

/** SEO values of the list page ("المقالات" in "إدارة SEO"): custom values, else its defaults. */
export interface ListPageSeo {
  metaTitle: string;
  metaDescription: string;
  keywords: string;
  canonicalUrl: string;
  index: boolean;
  ogTitle: string;
  ogDescription: string;
  ogImageUrl: string;
}

export function renderArticleList(cards: readonly PublicArticleCard[], seo: ListPageSeo, origin: string, apiOrigin: string): RenderedPage {
  const title = clean(seo.metaTitle || `المقالات | ${SITE_NAME}`, 140);
  const description = clean(seo.metaDescription, 320);
  const canonical = absolute(seo.canonicalUrl, origin) || `${origin}${ARTICLES_BASE_PATH}`;
  const image = seo.ogImageUrl ? absolute(seo.ogImageUrl, apiOrigin) : '';
  const items = cards
    .map(
      (card) =>
        `<li><article><h2><a href="${esc(card.path)}" title="${esc(`قراءة مقال «${card.title}»`)}">${esc(card.title)}</a></h2>${card.excerpt ? `<p>${esc(card.excerpt)}</p>` : ''}<p><time datetime="${esc(card.publishedAt)}">${esc(formatArticleDate(card.publishedAt))}</time></p></article></li>`,
    )
    .join('\n');
  return {
    head: head({
      title,
      description,
      keywords: clean(seo.keywords, 300),
      canonical,
      index: seo.index,
      ogType: 'website',
      ogTitle: clean(seo.ogTitle || seo.metaTitle || 'المقالات', 120),
      ogDescription: clean(seo.ogDescription || description, 320),
      image,
    }),
    body: ['<main class="article-prerender">', '<h1>المقالات</h1>', description ? `<p>${esc(description)}</p>` : '', `<ul>\n${items}\n</ul>`, '</main>'].filter(Boolean).join('\n'),
  };
}

/** Places a rendered page into the website's built index.html (null when the template is not one). */
export function injectIntoTemplate(template: string, page: RenderedPage): string | null {
  const root = '<div id="root"></div>';
  if (!template.includes(root) || !/<\/head>/i.test(template)) return null;
  const withoutTitle = template.replace(/<title>[\s\S]*?<\/title>\s*/i, '');
  // Function replacers: "$&", "$'"... in article text must stay literal.
  return withoutTitle
    .replace(/<\/head>/i, () => `    ${page.head}\n  </head>`)
    .replace(root, () => `<div id="root">${page.body}</div>`);
}
