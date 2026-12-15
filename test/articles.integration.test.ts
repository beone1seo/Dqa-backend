/**
 * "المقالات": Dashboard management, image optimization and clean-up, public APIs, SEO (sitemap,
 * prerendered pages) and permissions, against a throwaway in-memory MongoDB and temporary folders
 * (the real database, uploads and website are never touched).
 *
 * Run: npm test
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import sharp from 'sharp';

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
const outbox = await mkdtemp(join(tmpdir(), 'dqa-outbox-'));
const documentsDir = await mkdtemp(join(tmpdir(), 'dqa-documents-'));
const uploadsDir = await mkdtemp(join(tmpdir(), 'dqa-uploads-'));
const websiteDir = await mkdtemp(join(tmpdir(), 'dqa-website-'));

// The website folder the API may write into (as on Hostinger): its .htaccess and built index.html.
await writeFile(join(websiteDir, '.htaccess'), '# BEGIN DQA-REDIRECTS\n# END DQA-REDIRECTS\n');
await writeFile(
  join(websiteDir, 'index.html'),
  '<!doctype html>\n<html lang="ar" dir="rtl">\n  <head>\n    <meta charset="UTF-8" />\n    <title>DQA</title>\n    <script type="module" src="/assets/index-abc.js"></script>\n  </head>\n  <body>\n    <div id="root"></div>\n  </body>\n</html>\n',
);

Object.assign(process.env, {
  DOTENV_CONFIG_PATH: 'test/.env.does-not-exist',
  DOTENV_CONFIG_QUIET: 'true',
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: replSet.getUri('dqa-articles-test'),
  WEB_URL: 'https://dqaaccounting.com',
  SITE_URL: 'https://dqaaccounting.com',
  API_PUBLIC_URL: 'https://api.dqaaccounting.com',
  WEBSITE_HTACCESS_PATH: join(websiteDir, '.htaccess'),
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdefghijklmnop',
  OTP_HASH_SECRET: 'test-otp-secret-0123456789abcdefghijklmnopqrstu',
  SMTP_HOST: '',
  EMAIL_DEV_OUTBOX_DIR: outbox,
  VAPID_PUBLIC_KEY: '',
  VAPID_PRIVATE_KEY: '',
  TRUST_PROXY: '',
  UPLOADS_DIR: uploadsDir,
  DOCUMENTS_DIR: documentsDir,
});

const mongoose = (await import('mongoose')).default;
const { createApp } = await import('../src/app.js');
const { connectDatabase } = await import('../src/config/database.js');
const { UserModel } = await import('../src/modules/users/user.model.js');
const { ArticleModel } = await import('../src/modules/articles/article.model.js');
const { ServiceModel } = await import('../src/modules/catalog/service.model.js');
const { migrateExistingAdmins } = await import('../src/modules/admin-access/admin-access.js');
const { matchPolicy } = await import('../src/modules/admin-access/admin-policy.js');
const { runArticlePrerender, getPrerenderState } = await import('../src/modules/articles/article-prerender.js');
const { sweepArticleImages } = await import('../src/modules/articles/article-images.js');
const { injectIntoTemplate } = await import('../src/modules/articles/article-render.js');
const { linkKind } = await import('../src/modules/articles/article.constants.js');
const { SlugRedirectModel } = await import('../src/modules/slugs/slug-redirect.model.js');

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await Promise.all([UserModel.init(), ArticleModel.init()]);
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await mongoose.disconnect();
  await replSet.stop();
  await Promise.all([outbox, documentsDir, uploadsDir, websiteDir].map((dir) => rm(dir, { recursive: true, force: true })));
});

type Session = { token: string } | null;
type Result = { status: number; json: { success: boolean; data: any; code?: string; errors?: Record<string, string> } | undefined; text: string; headers: Headers };

async function call(path: string, options: { method?: string; body?: unknown; as?: Session; client?: 'web' | 'mobile' | null } = {}): Promise<Result> {
  const headers: Record<string, string> = {};
  if (options.client !== null) headers['X-DQA-Client'] = options.client ?? 'web';
  if (options.as) headers.Authorization = `Bearer ${options.as.token}`;
  const method = options.method ?? (options.body !== undefined ? 'POST' : 'GET');
  const payload = options.body ?? (['POST', 'PUT', 'PATCH'].includes(method) ? {} : undefined);
  let body: string | undefined;
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(payload);
  }
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body });
  const text = await response.text();
  const json = (response.headers.get('content-type') ?? '').includes('application/json') ? JSON.parse(text) : undefined;
  return { status: response.status, json, text, headers: response.headers };
}

async function upload(buffer: Buffer, as: Session, name = 'photo.png'): Promise<Result> {
  const form = new FormData();
  form.append('image', new Blob([new Uint8Array(buffer)]), name);
  const response = await fetch(`${baseUrl}/api/admin/articles/images`, {
    method: 'POST',
    headers: { 'X-DQA-Client': 'web', ...(as && { Authorization: `Bearer ${as.token}` }) },
    body: form,
  });
  const text = await response.text();
  return { status: response.status, json: JSON.parse(text), text, headers: response.headers };
}

async function latestCode(email: string): Promise<string> {
  const deadline = Date.now() + 4000;
  for (;;) {
    const files = (await readdir(outbox)).filter((name) => name.includes('email_verification')).sort().reverse();
    for (const name of files) {
      const mail = JSON.parse(await readFile(join(outbox, name), 'utf8')) as { to: string; text: string };
      const code = mail.to === email ? mail.text.match(/\b\d{6}\b/)?.[0] : undefined;
      if (code) return code;
    }
    if (Date.now() > deadline) throw new Error(`no verification email for ${email}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

const PASSWORD = 'Dqa!Secure2026';
let phoneSeq = 0;

async function account(email: string): Promise<Session> {
  phoneSeq += 1;
  const register = await call('/api/auth/register', {
    client: 'mobile',
    body: {
      firstName: 'محمد',
      secondName: 'أحمد',
      thirdName: 'علي',
      email,
      phone: `0101239${String(7000 + phoneSeq)}`,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      legalConsent: { accepted: true, termsVersion: '1.0', privacyVersion: '1.0' },
    },
  });
  assert.equal(register.status, 201, register.text);
  const verify = await call('/api/auth/verify-email', { client: 'mobile', body: { verificationToken: register.json!.data.verificationToken, otp: await latestCode(email) } });
  assert.equal(verify.status, 200, verify.text);
  const login = await call('/api/auth/login', { client: 'mobile', body: { identifier: email, password: PASSWORD } });
  assert.equal(login.status, 200, login.text);
  return { token: login.json!.data.tokens.accessToken };
}

const solid = (width: number, height: number, color: { r: number; g: number; b: number }) =>
  sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();

const articlesDir = () => join(uploadsDir, 'articles');
const fileExists = (name: string) => stat(join(articlesDir(), name)).then(() => true, () => false);
/** Images released right after an upload are left to the sweep (another admin may be saving it). */
const age = async (name: string, hours: number) => {
  const when = new Date(Date.now() - hours * 60 * 60_000);
  await utimes(join(articlesDir(), name), when, when);
};

function fullArticle(cover: string, inline: string, overrides: Record<string, unknown> = {}) {
  return {
    title: 'دليل الإقرار الضريبي <script>alert(1)</script> $& خطوة بخطوة',
    h1: 'كيف تقدم الإقرار الضريبي؟',
    slug: 'tax-return-guide',
    excerpt: 'خطوات تقديم الإقرار الضريبي للشركات الصغيرة.',
    cover: { key: cover, alt: 'غلاف المقال' },
    content: [
      { type: 'heading', text: 'المستندات المطلوبة' },
      {
        type: 'paragraph',
        runs: [
          { t: '  جهّز ' },
          { t: 'الفواتير', b: true },
          { t: ' و', b: false },
          { t: 'خدماتنا', l: '/services' },
          { t: ' و' },
          { t: 'مصلحة الضرائب', l: 'https://eta.gov.eg', b: true },
          { t: '.  ' },
        ],
      },
      { type: 'image', key: inline, alt: 'نموذج', caption: 'نموذج الإقرار' },
    ],
    seo: {
      metaTitle: 'الإقرار الضريبي | دقة',
      metaDescription: 'دليل عملي لتقديم الإقرار الضريبي.',
      keywords: 'ضرائب, إقرار',
      canonicalUrl: '',
      ogTitle: '',
      ogDescription: '',
      ogImage: null,
      index: true,
    },
    ...overrides,
  };
}

describe('articles', () => {
  let admin: Session;
  let customer: Session;
  let coverKey = '';
  let inlineKey = '';
  let articleId = '';

  before(async () => {
    admin = await account('articles-owner@example.com');
    const user = await UserModel.findOne({ email: 'articles-owner@example.com' });
    await UserModel.updateOne({ _id: user!._id }, { $set: { role: 'admin' } });
    await migrateExistingAdmins();
    customer = await account('articles-customer@example.com');
  });

  describe('image uploads', () => {
    it('resizes, converts to WebP, strips metadata and stores the optimized file only', async () => {
      const big = await solid(3000, 2000, { r: 200, g: 100, b: 50 });
      const result = await upload(big, admin);
      assert.equal(result.status, 201, result.text);
      const { key, url, width, height } = result.json!.data;
      assert.match(key, /^[a-f0-9]{32}$/);
      assert.equal(url, `/uploads/articles/${key}.webp`);
      assert.equal(width, 1600);
      assert.equal(height, 1067);
      const names = await readdir(articlesDir());
      assert.deepEqual(names, [`${key}.webp`], 'no original, temporary file or variant is kept');
      const meta = await sharp(join(articlesDir(), `${key}.webp`)).metadata();
      assert.equal(meta.format, 'webp');
      assert.equal(meta.exif, undefined);
      coverKey = key;

      const served = await fetch(`${baseUrl}${url}`);
      assert.equal(served.status, 200);
      assert.equal(served.headers.get('content-type'), 'image/webp');
    });

    it('stores an identical upload once', async () => {
      const again = await upload(await solid(3000, 2000, { r: 200, g: 100, b: 50 }), admin);
      assert.equal(again.status, 201, again.text);
      assert.equal(again.json!.data.key, coverKey);
      assert.equal((await readdir(articlesDir())).length, 1);
    });

    it('keeps small images at their size', async () => {
      const small = await upload(await solid(400, 300, { r: 10, g: 120, b: 200 }), admin);
      assert.equal(small.status, 201, small.text);
      assert.equal(small.json!.data.width, 400);
      inlineKey = small.json!.data.key;
    });

    it('refuses files that are not PNG, JPEG or WebP images', async () => {
      const text = await upload(Buffer.from('not an image at all'), admin, 'x.png');
      assert.equal(text.status, 422, text.text);
      const svg = await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), admin, 'x.svg');
      assert.equal(svg.status, 422, svg.text);
      // A PNG signature followed by garbage is caught by the decoder.
      const broken = await upload(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]), admin, 'x.png');
      assert.equal(broken.status, 422, broken.text);
    });

    it('is for administrators with article permissions only', async () => {
      const result = await upload(await solid(10, 10, { r: 1, g: 2, b: 3 }), customer);
      assert.equal(result.status, 403, result.text);
    });
  });

  describe('Dashboard management', () => {
    it('creates drafts that are not public', async () => {
      const created = await call('/api/admin/articles', { as: admin, body: { title: 'مسودة بدون بيانات' } });
      assert.equal(created.status, 201, created.text);
      assert.equal(created.json!.data.article.status, 'draft');
      assert.equal(created.json!.data.article.slug, '');
      articleId = created.json!.data.article.id;

      const list = await call('/api/articles');
      assert.equal(list.status, 200, list.text);
      assert.equal(list.json!.data.articles.length, 0);
    });

    it('refuses to publish an incomplete article, naming what is missing', async () => {
      const publish = await call(`/api/admin/articles/${articleId}/publish`, { as: admin, method: 'POST' });
      assert.equal(publish.status, 422, publish.text);
      assert.deepEqual(Object.keys(publish.json!.errors!).sort(), ['content', 'cover', 'excerpt', 'slug']);
    });

    it('validates links, images, slugs and unknown fields', async () => {
      const base = fullArticle(coverKey, inlineKey);
      const badLink = await call(`/api/admin/articles/${articleId}`, {
        as: admin,
        method: 'PUT',
        body: { ...base, content: [{ type: 'paragraph', runs: [{ t: 'x', l: 'javascript:alert(1)' }] }] },
      });
      assert.equal(badLink.status, 422, badLink.text);
      for (const href of ['//evil.com/x', 'data:text/html,hi', 'mailto:a@b.c', 'services', 'https://user:pw@evil.com']) assert.equal(linkKind(href), null, href);
      assert.equal(linkKind('/services/tax?x=1#a'), 'internal');
      assert.equal(linkKind('https://eta.gov.eg/ar'), 'external');

      const missingImage = await call(`/api/admin/articles/${articleId}`, { as: admin, method: 'PUT', body: { ...base, cover: { key: 'a'.repeat(32), alt: '' } } });
      assert.equal(missingImage.status, 422, missingImage.text);
      assert.ok(missingImage.json!.errors!.cover);

      const badSlug = await call(`/api/admin/articles/${articleId}`, { as: admin, method: 'PUT', body: { ...base, slug: 'مقال عربي' } });
      assert.equal(badSlug.status, 422, badSlug.text);

      const unknown = await call(`/api/admin/articles/${articleId}`, { as: admin, method: 'PUT', body: { ...base, html: '<b>x</b>' } });
      assert.equal(unknown.status, 400, unknown.text);
    });

    it('saves rich content compactly and publishes it', async () => {
      const saved = await call(`/api/admin/articles/${articleId}`, { as: admin, method: 'PUT', body: fullArticle(coverKey, inlineKey) });
      assert.equal(saved.status, 200, saved.text);
      const runs = saved.json!.data.article.content[1].runs;
      // Outer spaces trimmed, "b: false" dropped, neighbours with the same formatting merged.
      assert.deepEqual(runs, [
        { t: 'جهّز ', b: false, l: '' },
        { t: 'الفواتير', b: true, l: '' },
        { t: ' و', b: false, l: '' },
        { t: 'خدماتنا', b: false, l: '/services' },
        { t: ' و', b: false, l: '' },
        { t: 'مصلحة الضرائب', b: true, l: 'https://eta.gov.eg' },
        { t: '.', b: false, l: '' },
      ]);
      const stored = await ArticleModel.findById(articleId).lean();
      assert.deepEqual(stored!.cover, { key: coverKey, w: 1600, h: 1067, alt: 'غلاف المقال' }, 'dimensions come from the file');
      assert.equal(JSON.stringify(stored).includes('base64'), false);
      // The cover's list thumbnail exists, the inline image has none.
      assert.ok(await fileExists(`${coverKey}-sm.webp`));
      assert.equal(await fileExists(`${inlineKey}-sm.webp`), false);

      const publish = await call(`/api/admin/articles/${articleId}/publish`, { as: admin, method: 'POST' });
      assert.equal(publish.status, 200, publish.text);
      assert.equal(publish.json!.data.article.status, 'published');
      assert.ok(publish.json!.data.article.publishedAt);
    });

    it('refuses a slug used by another article', async () => {
      const other = await call('/api/admin/articles', { as: admin, body: { title: 'مقال آخر', slug: 'tax-return-guide' } });
      assert.equal(other.status, 409, other.text);
      assert.equal(other.json!.code, 'ARTICLE_SLUG_TAKEN');
      assert.ok(other.json!.errors!.slug);
    });

    it('keeps a published article complete', async () => {
      const broken = await call(`/api/admin/articles/${articleId}`, { as: admin, method: 'PUT', body: { ...fullArticle(coverKey, inlineKey), cover: null } });
      assert.equal(broken.status, 422, broken.text);
    });

    it('lists articles with their status and the prerender state', async () => {
      const list = await call('/api/admin/articles?status=published', { as: admin });
      assert.equal(list.status, 200, list.text);
      assert.equal(list.json!.data.articles.length, 1);
      assert.equal(list.json!.data.counts.published, 1);
      assert.equal(list.json!.data.articles[0].coverUrl, `/uploads/articles/${coverKey}-sm.webp`);
      assert.ok(list.json!.data.prerender.status);
      const search = await call(`/api/admin/articles?q=${encodeURIComponent('الإقرار')}`, { as: admin });
      assert.equal(search.json!.data.articles.length, 1);
    });

    it('offers the website pages as internal link targets', async () => {
      const targets = await call('/api/admin/articles/link-targets', { as: admin });
      assert.equal(targets.status, 200, targets.text);
      const paths = targets.json!.data.targets.map((target: { path: string }) => target.path);
      assert.ok(paths.includes('/services'));
      assert.ok(paths.includes('/articles/tax-return-guide'));
    });

    it('is closed to customers and guests, and every route has a policy', async () => {
      assert.equal((await call('/api/admin/articles', { as: customer })).status, 403);
      assert.equal((await call('/api/admin/articles')).status, 401);
      assert.equal(matchPolicy('GET', '/articles')?.rule.page, 'articles');
      assert.equal(matchPolicy('POST', `/articles/${articleId}/publish`)?.rule.action, 'publish');
      assert.equal(matchPolicy('DELETE', `/articles/${articleId}`)?.rule.action, 'delete');
      assert.equal(matchPolicy('GET', '/articles/link-targets')?.rule.anyOf?.length, 2);
    });
  });

  describe('public website', () => {
    it('lists and shows published articles only, without internal data', async () => {
      const list = await call('/api/articles');
      assert.equal(list.status, 200, list.text);
      assert.equal(list.headers.get('cache-control'), 'no-cache');
      const [card] = list.json!.data.articles;
      assert.equal(card.path, '/articles/tax-return-guide');
      assert.equal(card.cover.thumbUrl, `/uploads/articles/${coverKey}-sm.webp`);
      assert.deepEqual(list.json!.data.pagination, { page: 1, limit: 12, total: 1, pages: 1 });

      const page = await call('/api/articles/tax-return-guide');
      assert.equal(page.status, 200, page.text);
      const article = page.json!.data.article;
      assert.equal(article.h1, 'كيف تقدم الإقرار الضريبي؟');
      assert.equal(article.content[1].runs[5].external, true);
      assert.equal(article.content[1].runs[3].external, false);
      assert.equal(article.content[2].width, 400);
      assert.equal(JSON.stringify(article).includes(articleId), false, 'no ids');
      assert.equal(article.seo.metaTitle, 'الإقرار الضريبي | دقة');

      assert.equal((await call('/api/articles/unknown-article')).status, 404);
    });

    it('lists published articles in the sitemap and the SEO registry', async () => {
      const sitemap = await fetch(`${baseUrl}/sitemap.xml`).then((response) => response.text());
      assert.match(sitemap, /<loc>https:\/\/dqaaccounting\.com\/articles\/tax-return-guide<\/loc>/);
      assert.match(sitemap, /<loc>https:\/\/dqaaccounting\.com\/articles<\/loc>/);
      const seo = await call('/api/seo/pages');
      assert.ok(seo.json!.data.pages.some((page: { key: string; path: string }) => page.key === 'articles' && page.path === '/articles'));
    });
  });

  describe('prerendered pages', () => {
    it('serves the pages to the website build, escaped and complete', async () => {
      const result = await call('/api/articles/prerender', { client: null });
      assert.equal(result.status, 200, result.text);
      const files = result.json!.data.files as { path: string; head: string; body: string }[];
      assert.deepEqual(files.map((file) => file.path), ['prerender/articles.html', 'prerender/articles/tax-return-guide.html']);
      const page = files[1]!;
      assert.match(page.head, /<title>الإقرار الضريبي \| دقة<\/title>/);
      assert.match(page.head, /<meta name="description" content="دليل عملي لتقديم الإقرار الضريبي\." data-dqa-seo>/);
      assert.match(page.head, /<meta name="keywords" content="ضرائب, إقرار" data-dqa-seo>/);
      assert.match(page.head, /<link rel="canonical" href="https:\/\/dqaaccounting\.com\/articles\/tax-return-guide" data-dqa-seo>/);
      assert.match(page.head, /<meta property="og:type" content="article" data-dqa-seo>/);
      assert.match(page.head, new RegExp(`<meta property="og:image" content="https://api\\.dqaaccounting\\.com/uploads/articles/${coverKey}\\.webp" data-dqa-seo>`));
      assert.match(page.head, /"@type":"Article"/);
      assert.match(page.body, /<h1>كيف تقدم الإقرار الضريبي؟<\/h1>/);
      assert.match(page.body, /<h2>المستندات المطلوبة<\/h2>/);
      assert.match(page.body, /<strong>الفواتير<\/strong>/);
      assert.match(page.body, /<a href="\/services" title="الانتقال إلى: خدماتنا">خدماتنا<\/a>/);
      assert.match(page.body, /<a href="https:\/\/eta\.gov\.eg" title="مصلحة الضرائب \(موقع خارجي، يفتح في نافذة جديدة\)" target="_blank" rel="noopener noreferrer"><strong>مصلحة الضرائب<\/strong><\/a>/);
      assert.match(page.body, /<img src="https:\/\/api\.dqaaccounting\.com\/uploads\/articles\/[a-f0-9]{32}\.webp" alt="نموذج" width="400" height="300" loading="lazy"/);
      assert.match(files[0]!.body, /&lt;script&gt;alert\(1\)&lt;\/script&gt; \$&amp; خطوة/);
      assert.equal(files.some((file) => file.body.includes('<script>alert')), false);

      // "$&" in the text stays literal when inserted into the template.
      const html = injectIntoTemplate('<html><head><title>x</title></head><body><div id="root"></div></body></html>', files[0]!)!;
      assert.match(html, /\$&amp; خطوة/);
      assert.equal(html.includes('<title>x</title>'), false);
    });

    it('writes the pages into the website folder and removes them when unpublished', async () => {
      await runArticlePrerender();
      assert.equal(getPrerenderState().status, 'synced', JSON.stringify(getPrerenderState()));
      const file = join(websiteDir, 'prerender', 'articles', 'tax-return-guide.html');
      const html = await readFile(file, 'utf8');
      assert.match(html, /<script type="module" src="\/assets\/index-abc\.js"><\/script>/, 'the app still starts');
      assert.match(html, /<div id="root"><main class="article-prerender">/);
      assert.equal((html.match(/<title>/g) ?? []).length, 1);
      assert.ok(await stat(join(websiteDir, 'prerender', 'articles.html')));

      const unpublish = await call(`/api/admin/articles/${articleId}/unpublish`, { as: admin, method: 'POST' });
      assert.equal(unpublish.status, 200, unpublish.text);
      assert.equal((await call('/api/articles/tax-return-guide')).status, 404);
      await runArticlePrerender();
      assert.equal(await stat(file).then(() => true, () => false), false);

      const republish = await call(`/api/admin/articles/${articleId}/publish`, { as: admin, method: 'POST' });
      assert.equal(republish.json!.data.article.publishedAt, unpublish.json!.data.article.publishedAt, 'first publication date kept');
    });
  });

  describe('custom Meta Title and Meta Description', () => {
    const SITE = 'دقة للحلول المالية والمراجعة';
    const ids: string[] = [];
    const base = (slug: string, title: string, excerpt: string, seo: Record<string, unknown> = {}) => ({
      title,
      slug,
      excerpt,
      cover: { key: coverKey, alt: 'غلاف' },
      content: [{ type: 'heading', text: 'مقدمة' }],
      seo: { metaTitle: '', metaDescription: '', keywords: '', canonicalUrl: '', ogTitle: '', ogDescription: '', ogImage: null, index: true, ...seo },
    });
    /** The <head> tags of the page as written into the website folder (what crawlers receive). */
    const servedHead = async (slug: string) => {
      await runArticlePrerender();
      assert.equal(getPrerenderState().status, 'synced', JSON.stringify(getPrerenderState()));
      const html = await readFile(join(websiteDir, 'prerender', 'articles', `${slug}.html`), 'utf8');
      const head = html.slice(0, html.indexOf('</head>'));
      const tag = (re: RegExp) => [...head.matchAll(re)].map((m) => m[1]);
      return {
        head,
        titles: tag(/<title>([^<]*)<\/title>/g),
        description: tag(/<meta name="description" content="([^"]*)"/g),
        ogTitle: tag(/<meta property="og:title" content="([^"]*)"/g),
        ogDescription: tag(/<meta property="og:description" content="([^"]*)"/g),
        twitterTitle: tag(/<meta name="twitter:title" content="([^"]*)"/g),
        twitterDescription: tag(/<meta name="twitter:description" content="([^"]*)"/g),
        ld: JSON.parse(/<script type="application\/ld\+json"[^>]*>([^<]*)<\/script>/.exec(head)![1]!),
      };
    };
    const assertOnly = (served: Awaited<ReturnType<typeof servedHead>>, title: string, description: string, generated: string[]) => {
      assert.deepEqual(served.titles, [title], 'exactly one <title>, the custom one as written');
      assert.deepEqual(served.description, [description]);
      assert.deepEqual(served.ogTitle, [title]);
      assert.deepEqual(served.ogDescription, [description]);
      assert.deepEqual(served.twitterTitle, [title]);
      assert.deepEqual(served.twitterDescription, [description]);
      assert.equal(served.ld.description, description);
      for (const value of generated) assert.equal(served.head.includes(value), false, `no generated value "${value}" in the head`);
    };

    it('a new article: the values entered replace the generated ones, from saving to publishing', async () => {
      const created = await call('/api/admin/articles', {
        as: admin,
        body: base('custom-seo-new', 'عنوان المقال الداخلي', 'وصف مختصر مولد', { metaTitle: 'عنوان بحث مخصص', metaDescription: 'وصف بحث مخصص كتبه المسؤول' }),
      });
      assert.equal(created.status, 201, created.text);
      ids.push(created.json!.data.article.id);
      assert.equal(created.json!.data.article.seo.metaTitle, 'عنوان بحث مخصص', 'saved as entered');
      const published = await call(`/api/admin/articles/${ids[0]}/publish`, { as: admin, method: 'POST' });
      assert.equal(published.status, 200, published.text);
      const api = (await call('/api/articles/custom-seo-new')).json!.data.article.seo;
      assert.equal(api.metaTitle, 'عنوان بحث مخصص');
      assert.equal(api.metaDescription, 'وصف بحث مخصص كتبه المسؤول');
      assertOnly(await servedHead('custom-seo-new'), 'عنوان بحث مخصص', 'وصف بحث مخصص كتبه المسؤول', ['عنوان المقال الداخلي', 'وصف مختصر مولد', `| ${SITE}</title>`]);
    });

    it('an existing published article: adding, editing and clearing the values updates the served HTML', async () => {
      const created = await call('/api/admin/articles', { as: admin, body: base('custom-seo-existing', 'مقال قديم', 'ملخص قديم') });
      ids.push(created.json!.data.article.id);
      const id = ids[1]!;
      await call(`/api/admin/articles/${id}/publish`, { as: admin, method: 'POST' });
      const before = await servedHead('custom-seo-existing');
      assert.deepEqual(before.titles, [`مقال قديم | ${SITE}`], 'without a Meta Title: the generated one');
      assert.deepEqual(before.description, ['ملخص قديم']);

      const save = (seo: Record<string, unknown>) => call(`/api/admin/articles/${id}`, { as: admin, method: 'PUT', body: base('custom-seo-existing', 'مقال قديم', 'ملخص قديم', seo) });
      assert.equal((await save({ metaTitle: 'عنوان جديد للبحث', metaDescription: 'وصف جديد للبحث' })).status, 200);
      assertOnly(await servedHead('custom-seo-existing'), 'عنوان جديد للبحث', 'وصف جديد للبحث', ['مقال قديم', 'ملخص قديم', `| ${SITE}</title>`]);

      assert.equal((await save({ metaTitle: 'عنوان معدل مرة ثانية', metaDescription: 'وصف معدل مرة ثانية' })).status, 200);
      assertOnly(await servedHead('custom-seo-existing'), 'عنوان معدل مرة ثانية', 'وصف معدل مرة ثانية', ['عنوان جديد للبحث', 'وصف جديد للبحث', 'مقال قديم']);

      // Explicit Open Graph values still win for the share card only.
      assert.equal((await save({ metaTitle: 'عنوان البحث', metaDescription: 'وصف البحث', ogTitle: 'عنوان المشاركة', ogDescription: 'وصف المشاركة' })).status, 200);
      const shared = await servedHead('custom-seo-existing');
      assert.deepEqual(shared.titles, ['عنوان البحث']);
      assert.deepEqual(shared.description, ['وصف البحث']);
      assert.deepEqual(shared.ogTitle, ['عنوان المشاركة']);
      assert.deepEqual(shared.twitterTitle, ['عنوان المشاركة']);

      assert.equal((await save({})).status, 200);
      const cleared = await servedHead('custom-seo-existing');
      assert.deepEqual(cleared.titles, [`مقال قديم | ${SITE}`], 'cleared: back to the generated title');
      assert.deepEqual(cleared.description, ['ملخص قديم']);
    });

    it('a draft edited before publishing serves only the latest values', async () => {
      const created = await call('/api/admin/articles', { as: admin, body: base('custom-seo-draft', 'مسودة', 'ملخص المسودة', { metaTitle: 'عنوان أول', metaDescription: 'وصف أول' }) });
      ids.push(created.json!.data.article.id);
      const id = ids[2]!;
      await call(`/api/admin/articles/${id}`, { as: admin, method: 'PUT', body: base('custom-seo-draft', 'مسودة', 'ملخص المسودة', { metaTitle: 'عنوان نهائي', metaDescription: 'وصف نهائي' }) });
      await call(`/api/admin/articles/${id}/publish`, { as: admin, method: 'POST' });
      assertOnly(await servedHead('custom-seo-draft'), 'عنوان نهائي', 'وصف نهائي', ['عنوان أول', 'وصف أول', 'ملخص المسودة']);
    });

    after(async () => {
      for (const id of ids) await call(`/api/admin/articles/${id}`, { as: admin, method: 'DELETE' });
      await runArticlePrerender();
    });
  });

  describe('image clean-up', () => {
    it('keeps images still used by another article or a service, removes them when unused', async () => {
      // A second article uses the same inline image; a service uses the cover's address.
      const second = await call('/api/admin/articles', {
        as: admin,
        body: { title: 'مقال ثانٍ', content: [{ type: 'image', key: inlineKey, alt: '', caption: '' }] },
      });
      assert.equal(second.status, 201, second.text);
      await ServiceModel.create({ slug: 'image-user', title: 'خدمة', imageUrl: `/uploads/articles/${coverKey}.webp` }).catch(() => null);
      await age(`${coverKey}.webp`, 2);
      await age(`${inlineKey}.webp`, 2);

      const removed = await call(`/api/admin/articles/${articleId}`, { as: admin, method: 'DELETE' });
      assert.equal(removed.status, 200, removed.text);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.ok(await fileExists(`${inlineKey}.webp`), 'used by the second article');
      const serviceUsesCover = await ServiceModel.exists({ imageUrl: `/uploads/articles/${coverKey}.webp` });
      assert.equal(await fileExists(`${coverKey}.webp`), Boolean(serviceUsesCover), 'kept only while a service uses it');
      assert.equal(await fileExists(`${coverKey}-sm.webp`), false, 'no cover uses it any more');

      const removedSecond = await call(`/api/admin/articles/${second.json!.data.article.id}`, { as: admin, method: 'DELETE' });
      assert.equal(removedSecond.status, 200, removedSecond.text);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await fileExists(`${inlineKey}.webp`), false);
    });

    it('sweeps uploads that were never saved, after a grace period', async () => {
      const fresh = await upload(await solid(50, 50, { r: 5, g: 5, b: 5 }), admin);
      const stale = await upload(await solid(60, 60, { r: 9, g: 9, b: 9 }), admin);
      await age(`${stale.json!.data.key}.webp`, 25);
      await sweepArticleImages();
      assert.ok(await fileExists(`${fresh.json!.data.key}.webp`), 'the admin may still be writing');
      assert.equal(await fileExists(`${stale.json!.data.key}.webp`), false);
    });
  });
  describe('old addresses (slug changes)', () => {
    const resolve = (path: string) => call(`/api/redirects/resolve?path=${encodeURIComponent(path)}`);
    const rules = async () => (await call('/api/redirects/htaccess', { client: null })).text;
    const rule = (from: string, to: string) => `RewriteRule ^articles/${from}/?$ https://%{HTTP_HOST}/articles/${to} [R=301,L,NC]`;
    let id = '';
    let images: [string, string] = ['', ''];

    before(async () => {
      const cover = await upload(await solid(400, 300, { r: 30, g: 140, b: 90 }), admin);
      const inline = await upload(await solid(300, 200, { r: 90, g: 30, b: 140 }), admin);
      images = [cover.json!.data.key, inline.json!.data.key];
      const created = await call('/api/admin/articles', { as: admin, body: fullArticle(...images, { slug: 'redirect-old' }) });
      assert.equal(created.status, 201, created.text);
      id = created.json!.data.article.id;
      const published = await call(`/api/admin/articles/${id}/publish`, { as: admin, method: 'POST' });
      assert.equal(published.status, 200, published.text);
    });

    const rename = async (slug: string) => {
      const saved = await call(`/api/admin/articles/${id}`, { as: admin, method: 'PUT', body: fullArticle(...images, { slug }) });
      assert.equal(saved.status, 200, saved.text);
    };

    it('a published article keeps its old address: 301 rule and in-app resolution to the current one', async () => {
      await rename('redirect-new');
      const resolved = await resolve('/articles/redirect-old');
      assert.equal(resolved.status, 200, resolved.text);
      assert.deepEqual(resolved.json!.data, { path: '/articles/redirect-new', kind: 'article' });
      assert.ok((await rules()).includes(rule('redirect-old', 'redirect-new')));
      assert.equal((await call('/api/articles/redirect-new')).status, 200);
    });

    it('renamed again: every old address leads straight to the current one (no chain), live addresses are never redirected', async () => {
      await rename('redirect-third');
      const text = await rules();
      assert.ok(text.includes(rule('redirect-old', 'redirect-third')));
      assert.ok(text.includes(rule('redirect-new', 'redirect-third')));
      assert.ok(!text.includes('RewriteRule ^articles/redirect-third/'), 'the live address is never a source');

      // Taking an old address back: it is live again, the other old address follows.
      await rename('redirect-old');
      assert.equal((await resolve('/articles/redirect-old')).status, 404);
      assert.deepEqual((await resolve('/articles/redirect-third')).json!.data, { path: '/articles/redirect-old', kind: 'article' });
      const after = await rules();
      assert.ok(!after.includes('RewriteRule ^articles/redirect-old/'));
      assert.ok(after.includes(rule('redirect-new', 'redirect-old')));
    });

    it('a draft that was never published records no old address', async () => {
      const draft = await call('/api/admin/articles', { as: admin, body: { title: 'مسودة', slug: 'never-public' } });
      assert.equal(draft.status, 201, draft.text);
      const draftId = draft.json!.data.article.id;
      const saved = await call(`/api/admin/articles/${draftId}`, { as: admin, method: 'PUT', body: { title: 'مسودة', slug: 'never-public-2' } });
      assert.equal(saved.status, 200, saved.text);
      assert.equal(await SlugRedirectModel.countDocuments({ fromPath: '/articles/never-public' }), 0);
      await call(`/api/admin/articles/${draftId}`, { as: admin, method: 'DELETE' });
    });

    it('unpublished: old addresses lead nowhere; deleted: they are removed', async () => {
      const unpublished = await call(`/api/admin/articles/${id}/unpublish`, { as: admin, method: 'POST' });
      assert.equal(unpublished.status, 200, unpublished.text);
      assert.equal((await resolve('/articles/redirect-new')).status, 404);
      assert.ok(!(await rules()).includes('RewriteRule ^articles/'));

      const removed = await call(`/api/admin/articles/${id}`, { as: admin, method: 'DELETE' });
      assert.equal(removed.status, 200, removed.text);
      assert.equal(await SlugRedirectModel.countDocuments({ kind: 'article' }), 0);
    });
  });
});
