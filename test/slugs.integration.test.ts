/**
 * Slugs, old-address redirects, dynamic content pages, SEO defaults and the sitemap, against a
 * throwaway in-memory MongoDB (the real database is never touched).
 *
 * Run: npm test
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
const outbox = await mkdtemp(join(tmpdir(), 'dqa-outbox-'));
const documentsDir = await mkdtemp(join(tmpdir(), 'dqa-documents-'));
const uploadsDir = await mkdtemp(join(tmpdir(), 'dqa-uploads-'));

Object.assign(process.env, {
  DOTENV_CONFIG_PATH: 'test/.env.does-not-exist',
  DOTENV_CONFIG_QUIET: 'true',
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: replSet.getUri('dqa-slugs-test'),
  WEB_URL: 'https://dqaaccounting.com',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdefghijklmnop',
  OTP_HASH_SECRET: 'test-otp-secret-0123456789abcdefghijklmnopqrstu',
  SMTP_HOST: '',
  EMAIL_DEV_OUTBOX_DIR: outbox,
  VAPID_PUBLIC_KEY: '',
  VAPID_PRIVATE_KEY: '',
  TRUST_PROXY: '',
  UPLOADS_DIR: uploadsDir,
  DOCUMENTS_DIR: documentsDir,
  DOCUMENT_MAX_MB: '1',
});

const mongoose = (await import('mongoose')).default;
const { createApp } = await import('../src/app.js');
const { connectDatabase } = await import('../src/config/database.js');
const { UserModel } = await import('../src/modules/users/user.model.js');
const { ContentPageModel } = await import('../src/modules/content/content-page.model.js');
const { ensureContentPages } = await import('../src/modules/content/content-seed.js');
const { ServiceModel } = await import('../src/modules/catalog/service.model.js');
const { SlugRedirectModel } = await import('../src/modules/slugs/slug-redirect.model.js');
const { SeoPageModel } = await import('../src/modules/seo/seo.model.js');
const { SeoDefaultModel, ensureSeoDefaults } = await import('../src/modules/seo/seo-defaults.js');
const { refreshLinkParams } = await import('../src/modules/notifications/destination-links.js');

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await Promise.all([UserModel.init(), ContentPageModel.init(), ServiceModel.init(), SlugRedirectModel.init(), SeoPageModel.init(), SeoDefaultModel.init()]);
  await ensureContentPages();
  await ensureSeoDefaults();
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await mongoose.disconnect();
  await replSet.stop();
  await Promise.all([outbox, documentsDir, uploadsDir].map((dir) => rm(dir, { recursive: true, force: true })));
});

type Session = { token: string } | null;
type Result = { status: number; json: { success: boolean; data: any; code?: string; errors?: Record<string, string> } | undefined; headers: Headers; bytes: Buffer };

async function call(path: string, options: { method?: string; body?: unknown; form?: FormData; as?: Session } = {}): Promise<Result> {
  const headers: Record<string, string> = { 'X-DQA-Client': 'mobile' };
  if (options.as) headers.Authorization = `Bearer ${options.as.token}`;
  let body: string | FormData | undefined;
  if (options.form) body = options.form;
  else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${baseUrl}${path}`, { method: options.method ?? (body ? 'POST' : 'GET'), headers, body });
  const bytes = Buffer.from(await response.arrayBuffer());
  let json: Result['json'];
  if ((response.headers.get('content-type') ?? '').includes('application/json')) json = JSON.parse(bytes.toString('utf8'));
  return { status: response.status, json, headers: response.headers, bytes };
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

/** Registers, verifies and signs in a mobile account. */
async function account(email: string): Promise<{ session: Session; userId: string }> {
  phoneSeq += 1;
  const register = await call('/api/auth/register', {
    body: {
      firstName: 'محمد',
      secondName: 'أحمد',
      thirdName: 'علي',
      email,
      phone: `0101234${String(7000 + phoneSeq)}`,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      legalConsent: { accepted: true, termsVersion: '1.0', privacyVersion: '1.0' },
    },
  });
  assert.equal(register.status, 201, JSON.stringify(register.json));
  const verify = await call('/api/auth/verify-email', { body: { verificationToken: register.json!.data.verificationToken, otp: await latestCode(email) } });
  assert.equal(verify.status, 200, JSON.stringify(verify.json));
  const login = await call('/api/auth/login', { body: { identifier: email, password: PASSWORD } });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { session: { token: login.json!.data.tokens.accessToken }, userId: verify.json!.data.user.id };
}



let admin: Awaited<ReturnType<typeof account>>;

/** Calls as the web client (the sitemap / SEO tests need the website view). */
async function web(path: string): Promise<Result> {
  const response = await fetch(`${baseUrl}${path}`, { headers: { 'X-DQA-Client': 'web' } });
  const bytes = Buffer.from(await response.arrayBuffer());
  let json: Result['json'];
  if ((response.headers.get('content-type') ?? '').includes('application/json')) json = JSON.parse(bytes.toString('utf8'));
  return { status: response.status, json, headers: response.headers, bytes };
}

const createService = async (body: Record<string, unknown>) => {
  const result = await call('/api/admin/services', { body, as: admin.session });
  assert.equal(result.status, 201, JSON.stringify(result.json));
  return result.json!.data.service as { id: string; slug: string; path: string };
};
const patchService = (id: string, body: Record<string, unknown>) => call(`/api/admin/services/${id}`, { method: 'PATCH', body, as: admin.session });
const resolve = (path: string) => call(`/api/redirects/resolve?path=${encodeURIComponent(path)}`);
const pageSettings = (key: string, body: Record<string, unknown>) => call(`/api/admin/pages/${key}/settings`, { method: 'PATCH', body, as: admin.session });

describe('slugs, old addresses, dynamic pages and SEO defaults', () => {
  before(async () => {
    admin = await account('slugs-admin@example.com');
    await UserModel.updateOne({ _id: admin.userId }, { $set: { role: 'admin' } });
  });

  describe('services', () => {
    let root: { id: string; slug: string; path: string };
    let child: { id: string; slug: string; path: string };
    let grandchild: { id: string; slug: string; path: string };

    before(async () => {
      root = await createService({ title: 'تأسيس الشركات', slug: 'company-setup' });
      child = await createService({ title: 'شركة جديدة', slug: 'new-company', parentId: root.id });
      grandchild = await createService({ title: 'سجل تجاري', slug: 'commercial-register', parentId: child.id });
      assert.equal(grandchild.path, '/services/company-setup/new-company/commercial-register');
    });

    it('validates slugs: format, reserved fixed routes, uniqueness (live check too)', async () => {
      assert.equal((await call('/api/admin/services', { body: { title: 'x', slug: 'health-check' }, as: admin.session })).status, 422);
      assert.equal((await call('/api/admin/services', { body: { title: 'x', slug: 'Bad Slug' }, as: admin.session })).status, 422);
      const dup = await call('/api/admin/services', { body: { title: 'x', slug: 'company-setup' }, as: admin.session });
      assert.equal(dup.status, 409);
      assert.equal(dup.json!.code, 'SLUG_TAKEN');

      const check = (slug: string, exclude?: string) =>
        call(`/api/admin/slugs/check?kind=service&slug=${slug}${exclude ? `&exclude=${exclude}` : ''}`, { as: admin.session });
      assert.deepEqual((await check('company-setup')).json!.data, { available: false, reason: 'هذا المعرّف مستخدم لخدمة أخرى', replacesRedirect: false });
      assert.equal((await check('company-setup', root.id)).json!.data.available, true);
      assert.equal((await check('health-check')).json!.data.available, false);
      assert.equal((await check('brand-new')).json!.data.available, true);
      assert.equal((await call('/api/admin/slugs/check?kind=service&slug=x')).status, 401);
    });

    it('asks for confirmation before changing an existing slug', async () => {
      const refused = await patchService(root.id, { slug: 'company-formation' });
      assert.equal(refused.status, 409);
      assert.equal(refused.json!.code, 'SLUG_CHANGE_CONFIRMATION_REQUIRED');
      assert.equal((await ServiceModel.findById(root.id).lean())!.slug, 'company-setup');
      // Same slug, other fields: no confirmation needed.
      assert.equal((await patchService(root.id, { slug: 'company-setup', subtitle: 'نص' })).status, 200);
      assert.equal(await SlugRedirectModel.countDocuments(), 0);
    });

    it('keeps old addresses working, for the service and everything below it', async () => {
      const renamed = await patchService(root.id, { slug: 'company-formation', confirmSlugChange: true });
      assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
      assert.equal(renamed.json!.data.service.path, '/services/company-formation');

      assert.deepEqual((await resolve('/services/company-setup')).json!.data, { path: '/services/company-formation', kind: 'service' });
      assert.equal((await resolve('/services/company-setup/new-company/commercial-register')).json!.data.path, '/services/company-formation/new-company/commercial-register');
      assert.equal((await resolve('/services/Company-Setup/')).json!.data.path, '/services/company-formation');
      assert.equal((await resolve('/services/never-existed')).status, 404);
      assert.equal((await resolve('/services/company-formation')).status, 404, 'a live address has no redirect');
    });

    it('collapses several renames (no chains, no loops) and follows nested renames', async () => {
      await patchService(child.id, { slug: 'new-firm', confirmSlugChange: true });
      await patchService(root.id, { slug: 'formation', confirmSlugChange: true });
      // Old root + old child, the in-between root, every combination reaches the live address.
      for (const old of [
        '/services/company-setup/new-company/commercial-register',
        '/services/company-formation/new-company/commercial-register',
        '/services/company-setup/new-firm/commercial-register',
      ]) {
        assert.equal((await resolve(old)).json!.data.path, '/services/formation/new-firm/commercial-register', old);
      }

      // Back to an earlier slug: the live address wins, the redirect pointing at itself is dropped.
      await patchService(root.id, { slug: 'company-setup', confirmSlugChange: true });
      assert.equal(await SlugRedirectModel.exists({ fromPath: '/services/company-setup' }), null);
      assert.equal((await resolve('/services/company-setup')).status, 404);
      assert.equal((await resolve('/services/formation')).json!.data.path, '/services/company-setup');
      assert.equal((await resolve('/services/company-formation/new-company')).json!.data.path, '/services/company-setup/new-firm');
    });

    it('a new service taking an old address replaces the redirect; deleting a service drops its old addresses', async () => {
      const taker = await createService({ title: 'خدمة أخرى', slug: 'formation' });
      assert.equal(await SlugRedirectModel.exists({ fromPath: '/services/formation' }), null);
      assert.equal((await resolve('/services/formation')).status, 404);

      const gone = await createService({ title: 'مؤقتة', slug: 'temporary' });
      await patchService(gone.id, { slug: 'temporary-2', confirmSlugChange: true });
      assert.equal((await resolve('/services/temporary')).status, 200);
      assert.equal((await call(`/api/admin/services/${gone.id}?force=true`, { method: 'DELETE', as: admin.session })).status, 200);
      assert.equal((await resolve('/services/temporary')).status, 404);
      assert.equal(await SlugRedirectModel.exists({ target: gone.id }), null);
      await call(`/api/admin/services/${taker.id}?force=true`, { method: 'DELETE', as: admin.session });
    });

    it('a hidden service is never a redirect target', async () => {
      await patchService(root.id, { isActive: false });
      assert.equal((await resolve('/services/formation/new-firm')).status, 404);
      await patchService(root.id, { isActive: true });
    });

    it('notification links keep the service id and refresh the path at send time', async () => {
      const created = await call('/api/admin/notifications/campaigns', {
        body: { title: 'عرض جديد', body: 'تفاصيل العرض', webDestination: { screen: 'service', serviceId: child.id }, appDestination: null, platform: 'both', audience: { type: 'all' } },
        as: admin.session,
      });
      assert.equal(created.status, 201, JSON.stringify(created.json));
      assert.deepEqual(created.json!.data.campaign.webDestination, { screen: 'service', path: 'company-setup/new-firm', serviceId: child.id });

      // A legacy slug-path input gets the id attached when it matches a service.
      const legacy = await call('/api/admin/notifications/campaigns', {
        body: { title: 'عرض قديم', body: 'تفاصيل', webDestination: { screen: 'service', path: 'company-setup/new-firm' }, appDestination: null, platform: 'web', audience: { type: 'all' } },
        as: admin.session,
      });
      assert.equal(legacy.json!.data.campaign.webDestination.serviceId, child.id);

      await patchService(child.id, { slug: 'new-entity', confirmSlugChange: true });
      assert.deepEqual(await refreshLinkParams('service', { serviceId: child.id, path: 'company-setup/new-firm' }), {
        serviceId: child.id,
        path: 'company-setup/new-entity',
      });

      const missing = await call('/api/admin/notifications/campaigns', {
        body: { title: 'خطأ', body: 'خطأ', webDestination: { screen: 'service', serviceId: '0123456789abcdef01234567' }, appDestination: null, platform: 'web', audience: { type: 'all' } },
        as: admin.session,
      });
      assert.equal(missing.status, 422);
    });

    it('service SEO: canonical / noindex, generated defaults and restore defaults', async () => {
      const saved = await patchService(child.id, { seoTitle: 'عنوان مخصص', seoDescription: 'وصف', canonicalUrl: '/services', robotsIndex: false });
      assert.equal(saved.status, 200);
      assert.equal(saved.json!.data.service.seoDefaults.title, 'شركة جديدة');
      const tree = (await web('/api/services')).json!.data.services;
      const node = tree.find((s: { id: string }) => s.id === root.id).children[0];
      assert.deepEqual(node.seo, { title: 'عنوان مخصص', description: 'وصف', ogImageUrl: '', canonicalUrl: '/services', robotsIndex: false });
      assert.equal((await call('/api/services')).json!.data.services[0].seo, undefined, 'never sent to the app');

      // Cleared field: replaced by '' (the default applies), never kept or appended.
      await patchService(child.id, { seoTitle: '' });
      assert.equal((await ServiceModel.findById(child.id).lean())!.seoTitle, '');

      const restored = await call(`/api/admin/services/${child.id}/seo/restore-defaults`, { method: 'POST', body: {}, as: admin.session });
      assert.equal(restored.status, 200);
      const s = restored.json!.data.service;
      assert.deepEqual([s.seoTitle, s.seoDescription, s.canonicalUrl, s.robotsIndex], ['', '', '', true]);
      assert.equal(s.title, 'شركة جديدة', 'service data untouched');
    });
  });

  describe('content pages', () => {
    let custom: { key: string; slug: string };

    it('keeps the system pages at their original addresses', async () => {
      const list = (await call('/api/pages')).json!.data.pages;
      assert.deepEqual(
        list.map((p: { key: string; path: string; layout: string }) => [p.key, p.path, p.layout]),
        [
          ['about', '/about', 'sections'],
          ['privacy', '/privacy', 'legal'],
          ['terms', '/terms', 'legal'],
        ],
      );
      assert.equal((await call('/api/pages/by-slug/about')).json!.data.page.key, 'about');
    });

    it('migrates pages stored before slugs existed without changing their address', async () => {
      await ContentPageModel.collection.updateOne({ key: 'privacy' }, { $unset: { slug: '', layout: '', order: '' } });
      assert.equal((await call('/api/pages/by-slug/privacy')).json!.data.page.key, 'privacy');
      await ensureContentPages();
      const doc = (await ContentPageModel.findOne({ key: 'privacy' }).lean())!;
      assert.deepEqual([doc.slug, doc.layout, doc.order], ['privacy', 'legal', 1]);
    });

    it('creates, validates, publishes and lists a custom page', async () => {
      assert.equal((await call('/api/admin/pages', { body: { title: 'x', slug: 'login', layout: 'sections' }, as: admin.session })).status, 422);
      assert.equal((await call('/api/admin/pages', { body: { title: 'x', slug: 'about', layout: 'sections' }, as: admin.session })).status, 409);
      assert.equal((await call('/api/admin/pages', { body: { title: 'x', slug: 'x', layout: 'unknown' }, as: admin.session })).status, 422);

      const created = await call('/api/admin/pages', { body: { title: 'الأسئلة الشائعة', slug: 'faq', layout: 'sections' }, as: admin.session });
      assert.equal(created.status, 201, JSON.stringify(created.json));
      custom = created.json!.data.page;
      assert.match(custom.key, /^page-[a-f0-9]{8}$/);
      assert.equal((await call('/api/pages/by-slug/faq')).status, 404, 'a draft is not public');

      const page = (await call(`/api/admin/pages/${custom.key}`, { as: admin.session })).json!.data.page;
      const content = {
        title: 'الأسئلة الشائعة',
        heading: '',
        intro: '',
        summary: 'إجابات أهم الأسئلة عن خدمات دقة.',
        statusNote: '',
        tocHeading: '',
        sections: [{ id: 'sec1', type: 'content', title: 'عن الخدمات', blocks: [{ id: 'blk1', type: 'paragraph', text: 'نص الإجابة.' }] }],
      };
      const draft = await call(`/api/admin/pages/${custom.key}/draft`, { method: 'PUT', body: { expectedRevision: page.draftRevision, content }, as: admin.session });
      assert.equal(draft.status, 200, JSON.stringify(draft.json));
      const published = await call(`/api/admin/pages/${custom.key}/publish`, { body: { expectedRevision: draft.json!.data.page.draftRevision }, as: admin.session });
      assert.equal(published.status, 200);

      const bySlug = (await call('/api/pages/by-slug/faq')).json!.data.page;
      assert.deepEqual([bySlug.key, bySlug.path, bySlug.layout, bySlug.legal, bySlug.version], [custom.key, '/faq', 'sections', false, null]);
      const listed = (await call('/api/pages')).json!.data.pages.find((p: { key: string }) => p.key === custom.key);
      assert.equal(listed.showInMenu, true);
    });

    it('changes a page address after confirmation and redirects the old one', async () => {
      const refused = await pageSettings(custom.key, { slug: 'questions' });
      assert.equal(refused.json!.code, 'SLUG_CHANGE_CONFIRMATION_REQUIRED');
      assert.deepEqual((refused.json as any).details, { oldSlug: 'faq', newSlug: 'questions', oldPath: '/faq', newPath: '/questions' });
      assert.equal((await pageSettings(custom.key, { slug: 'terms', confirmSlugChange: true })).status, 409);
      assert.equal((await pageSettings(custom.key, { slug: 'admin', confirmSlugChange: true })).status, 422);

      const moved = await pageSettings(custom.key, { slug: 'questions', confirmSlugChange: true });
      assert.equal(moved.status, 200);
      assert.equal(moved.json!.data.page.path, '/questions');
      assert.deepEqual((await resolve('/faq')).json!.data, { path: '/questions', kind: 'page' });
      assert.equal((await resolve('/questions')).status, 404);

      // A system page too: the legal links follow the new address.
      assert.equal((await pageSettings('terms', { slug: 'terms-of-use', confirmSlugChange: true })).status, 200);
      const legal = (await call('/api/pages/legal/versions')).json!.data;
      assert.deepEqual(legal.versions, { terms: '1.0', privacy: '1.0' });
      assert.deepEqual(
        legal.documents.map((d: { key: string; path: string; title: string }) => [d.key, d.path, d.title]),
        [
          ['terms', '/terms-of-use', 'الشروط والأحكام'],
          ['privacy', '/privacy', 'سياسة الخصوصية'],
        ],
      );
      assert.equal((await resolve('/terms')).json!.data.path, '/terms-of-use');
      assert.equal((await call('/api/pages/terms')).json!.data.page.path, '/terms-of-use', 'still addressable by key');
      await pageSettings('terms', { slug: 'terms', confirmSlugChange: true });
      assert.equal((await resolve('/terms')).status, 404);
      assert.equal((await resolve('/terms-of-use')).json!.data.path, '/terms');
    });

    it('reorders pages and refuses deleting system pages', async () => {
      const keys = ['about', custom.key, 'privacy', 'terms'];
      const reordered = await call('/api/admin/pages/reorder', { method: 'PUT', body: { orderedKeys: keys }, as: admin.session });
      assert.equal(reordered.status, 200, JSON.stringify(reordered.json));
      assert.deepEqual((await call('/api/pages')).json!.data.pages.map((p: { key: string }) => p.key), keys);
      assert.equal((await call('/api/admin/pages/reorder', { method: 'PUT', body: { orderedKeys: ['about'] }, as: admin.session })).status, 422);
      const system = await call('/api/admin/pages/about', { method: 'DELETE', as: admin.session });
      assert.equal(system.status, 409);
      assert.equal(system.json!.code, 'CONTENT_PAGE_SYSTEM');
    });

    it('SEO: stored defaults, replacement on save, generated defaults and restore defaults', async () => {
      const seoOf = async (key: string) => ((await web('/api/seo/pages')).json!.data.pages as any[]).find((p) => p.key === key);

      const home = await seoOf('home');
      assert.equal(home.custom, null);
      assert.equal(home.defaults.metaTitle, 'دقة للحلول المالية والمراجعة');
      assert.equal((await seoOf('login')).defaults.robotsIndex, false);

      // The custom page has generated defaults from its name and content, at its current address.
      const faq = await seoOf(custom.key);
      assert.deepEqual([faq.path, faq.group, faq.defaults.metaTitle, faq.defaults.metaDescription], ['/questions', 'pages', 'الأسئلة الشائعة', 'إجابات أهم الأسئلة عن خدمات دقة.']);

      const body = (overrides: Record<string, unknown>) => ({
        path: '/ignored-for-built-in-pages',
        label: '',
        metaTitle: '',
        metaDescription: '',
        keywords: '',
        canonicalUrl: '',
        robotsIndex: true,
        robotsFollow: true,
        ogTitle: '',
        ogDescription: '',
        ogImageUrl: '',
        twitterCard: 'summary_large_image',
        twitterTitle: '',
        twitterDescription: '',
        twitterImageUrl: '',
        contentHeading: '',
        contentBody: '',
        ...overrides,
      });
      const save = (key: string, overrides: Record<string, unknown>) => call(`/api/admin/seo/pages/${key}`, { method: 'PUT', body: body(overrides), as: admin.session });

      assert.equal((await save('about', { metaTitle: 'عن دقة', keywords: 'محاسبة, مراجعة' })).status, 200);
      assert.equal((await save('about', { metaTitle: 'عن مكتب دقة' })).status, 200);
      const about = await seoOf('about');
      assert.equal(about.path, '/about', 'built-in / content pages keep their own address');
      assert.equal(about.custom.metaTitle, 'عن مكتب دقة', 'replaced, not appended');
      assert.equal(about.custom.keywords, '', 'a cleared field drops the previous value');
      assert.equal(await SeoPageModel.countDocuments({ key: 'about' }), 1);

      const restored = await call('/api/admin/seo/pages/about/restore-defaults', { body: {}, as: admin.session });
      assert.equal(restored.status, 200);
      assert.equal(restored.json!.data.page.custom, null);
      assert.equal((await seoOf('about')).defaults.metaTitle, 'من نحن', 'the original defaults, not the last saved values');
      assert.equal((await ContentPageModel.findOne({ key: 'about' }).lean())!.published!.title, 'من نحن', 'page content untouched');

      // A page added in "إدارة SEO" only: restore empties its values but keeps the page.
      assert.equal((await save('offers', { path: '/offers', label: 'العروض', metaTitle: 'عروض' })).status, 200);
      const offers = (await call('/api/admin/seo/pages/offers/restore-defaults', { body: {}, as: admin.session })).json!.data.page;
      assert.deepEqual([offers.path, offers.label, offers.custom.metaTitle, offers.defaults.metaTitle, offers.removable], ['/offers', 'العروض', '', 'العروض', true]);
      assert.equal((await call('/api/admin/seo/pages/offers', { method: 'DELETE', as: admin.session })).status, 200);

      // The stored defaults are never changed by edits or restores.
      const stored = await SeoDefaultModel.findOne({ key: 'about' }).lean();
      assert.equal(stored!.defaults.metaTitle, 'من نحن');
      assert.deepEqual(await ensureSeoDefaults(), []);
    });

    it('builds the sitemap from live data, without noindex pages or old addresses', async () => {
      const response = await fetch(`${baseUrl}/sitemap.xml`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') ?? '', /application\/xml/);
      const xml = await response.text();
      for (const loc of ['https://dqaaccounting.com/', 'https://dqaaccounting.com/about', 'https://dqaaccounting.com/questions', 'https://dqaaccounting.com/terms', 'https://dqaaccounting.com/services/company-setup/new-entity']) {
        assert.ok(xml.includes(`<loc>${loc}</loc>`), loc);
      }
      for (const absent of ['/login<', '/faq<', '/services/formation<', '/notifications<']) assert.ok(!xml.includes(absent), absent);

      await ServiceModel.updateOne({ slug: 'new-entity' }, { $set: { robotsIndex: false } });
      assert.ok(!(await (await fetch(`${baseUrl}/sitemap.xml`)).text()).includes('new-entity<'));
    });

    it('deletes a custom page with its SEO settings and old addresses', async () => {
      const deleted = await call(`/api/admin/pages/${custom.key}`, { method: 'DELETE', as: admin.session });
      assert.equal(deleted.status, 200);
      assert.equal((await call('/api/pages/by-slug/questions')).status, 404);
      assert.equal((await resolve('/faq')).status, 404);
      assert.equal(await SlugRedirectModel.countDocuments({ kind: 'page', fromPath: '/faq' }), 0);
      assert.equal(await SeoPageModel.exists({ key: custom.key }), null);
    });
  });
});
