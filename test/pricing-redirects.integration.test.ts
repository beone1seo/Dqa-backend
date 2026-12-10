/**
 * "أسعارنا" (public + "إدارة الأسعار"), the public page list, and the server-side 301 rules of old
 * addresses (generated .htaccess block, synchronization into the website's .htaccess), against a
 * throwaway in-memory MongoDB (the real database is never touched).
 *
 * Run: npm test
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
const outbox = await mkdtemp(join(tmpdir(), 'dqa-outbox-'));
const documentsDir = await mkdtemp(join(tmpdir(), 'dqa-documents-'));
const uploadsDir = await mkdtemp(join(tmpdir(), 'dqa-uploads-'));
const siteDir = await mkdtemp(join(tmpdir(), 'dqa-site-'));
const htaccess = join(siteDir, '.htaccess');

/** The parts of the website's public/.htaccess that matter here: rules around the managed block. */
const TEMPLATE = [
  'RewriteEngine On',
  '  RewriteRule (^|/)\\.(?!well-known(/|$)) - [F,L]',
  '  # BEGIN DQA-REDIRECTS',
  '  # END DQA-REDIRECTS',
  '  RewriteRule ^ /index.html [L]',
  '',
].join('\n');
await writeFile(htaccess, TEMPLATE);

Object.assign(process.env, {
  DOTENV_CONFIG_PATH: 'test/.env.does-not-exist',
  DOTENV_CONFIG_QUIET: 'true',
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: replSet.getUri('dqa-pricing-test'),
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
  WEBSITE_HTACCESS_PATH: htaccess,
});

const mongoose = (await import('mongoose')).default;
const { createApp } = await import('../src/app.js');
const { connectDatabase } = await import('../src/config/database.js');
const { UserModel } = await import('../src/modules/users/user.model.js');
const { ContentPageModel } = await import('../src/modules/content/content-page.model.js');
const { ensureContentPages } = await import('../src/modules/content/content-seed.js');
const { ServiceModel } = await import('../src/modules/catalog/service.model.js');
const { SlugRedirectModel } = await import('../src/modules/slugs/slug-redirect.model.js');
const { PricingSectionModel, PricingSettingsModel } = await import('../src/modules/pricing/pricing.model.js');
const { ensureInitialPricing } = await import('../src/modules/pricing/pricing-seed.js');
const { runRedirectSync } = await import('../src/modules/slugs/redirect-sync.js');

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await Promise.all([UserModel.init(), ContentPageModel.init(), ServiceModel.init(), SlugRedirectModel.init(), PricingSectionModel.init(), PricingSettingsModel.init()]);
  await ensureContentPages();
  await ensureInitialPricing();
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await mongoose.disconnect();
  await replSet.stop();
  await Promise.all([outbox, documentsDir, uploadsDir, siteDir].map((dir) => rm(dir, { recursive: true, force: true })));
});

type Session = { token: string } | null;
type Result = { status: number; json: { success: boolean; data: any; code?: string } | undefined; text: string; headers: Headers };

async function call(path: string, options: { method?: string; body?: unknown; as?: Session; client?: 'web' | 'mobile' | null } = {}): Promise<Result> {
  const headers: Record<string, string> = {};
  if (options.client !== null) headers['X-DQA-Client'] = options.client ?? 'mobile';
  if (options.as) headers.Authorization = `Bearer ${options.as.token}`;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${baseUrl}${path}`, { method: options.method ?? (body ? 'POST' : 'GET'), headers, body });
  const text = await response.text();
  const json = (response.headers.get('content-type') ?? '').includes('application/json') ? JSON.parse(text) : undefined;
  return { status: response.status, json, text, headers: response.headers };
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

async function account(email: string): Promise<{ session: Session; userId: string }> {
  phoneSeq += 1;
  const register = await call('/api/auth/register', {
    body: {
      firstName: 'محمد',
      secondName: 'أحمد',
      thirdName: 'علي',
      email,
      phone: `0101235${String(7000 + phoneSeq)}`,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      legalConsent: { accepted: true, termsVersion: '1.0', privacyVersion: '1.0' },
    },
  });
  assert.equal(register.status, 201, register.text);
  const verify = await call('/api/auth/verify-email', { body: { verificationToken: register.json!.data.verificationToken, otp: await latestCode(email) } });
  assert.equal(verify.status, 200, verify.text);
  const login = await call('/api/auth/login', { body: { identifier: email, password: PASSWORD } });
  assert.equal(login.status, 200, login.text);
  return { session: { token: login.json!.data.tokens.accessToken }, userId: verify.json!.data.user.id };
}

let admin: Awaited<ReturnType<typeof account>>;
let customer: Awaited<ReturnType<typeof account>>;

describe('pricing, page list and server-side redirects', () => {
  before(async () => {
    admin = await account('pricing-admin@example.com');
    await UserModel.updateOne({ _id: admin.userId }, { $set: { role: 'admin' } });
    customer = await account('pricing-customer@example.com');
  });

  describe('أسعارنا (public)', () => {
    it('serves the seeded price list to visitors of both clients', async () => {
      for (const client of ['web', 'mobile'] as const) {
        const result = await call('/api/pricing', { client });
        assert.equal(result.status, 200, result.text);
        assert.ok(result.json!.data.settings.currency, 'page texts come from the backend');
        assert.ok(result.json!.data.sections.length > 0, 'sections come from the backend');
        for (const section of result.json!.data.sections) assert.ok(section.items.length > 0);
      }
    });
  });

  describe('إدارة الأسعار', () => {
    it('is for admins only', async () => {
      assert.equal((await call('/api/admin/pricing')).status, 401);
      assert.equal((await call('/api/admin/pricing', { as: customer.session })).status, 403);
      assert.equal((await call('/api/admin/pricing', { as: admin.session })).status, 200);
    });

    it('adds, edits, hides, reorders and deletes sections and items, seen by the public API', async () => {
      const created = await call('/api/admin/pricing/sections', { body: { title: 'خدمات إضافية', icon: 'calculate', layout: 'list' }, as: admin.session });
      assert.equal(created.status, 201, created.text);
      const section = created.json!.data.section;
      assert.equal(section.isActive, true);
      assert.equal(section.shortTitle, '', 'optional fields left out take their defaults');

      const one = await call(`/api/admin/pricing/sections/${section.id}/items`, { body: { title: 'بند أول', amount: 1500, period: 'شهريًا' }, as: admin.session });
      assert.equal(one.status, 201, one.text);
      const two = await call(`/api/admin/pricing/sections/${section.id}/items`, { body: { title: 'بند ثانٍ', amount: '2,000'.replace(',', '') }, as: admin.session });
      assert.equal(two.status, 201, two.text);
      const [first, second] = two.json!.data.section.items;

      const publicSection = async () => ((await call('/api/pricing')).json!.data.sections as any[]).find((entry) => entry.id === section.id);
      assert.deepEqual((await publicSection()).items.map((item: any) => item.title), ['بند أول', 'بند ثانٍ']);

      const reordered = await call(`/api/admin/pricing/sections/${section.id}/items/reorder`, { method: 'PUT', body: { orderedIds: [second.id, first.id] }, as: admin.session });
      assert.equal(reordered.status, 200, reordered.text);
      assert.deepEqual((await publicSection()).items.map((item: any) => item.title), ['بند ثانٍ', 'بند أول']);

      const edited = await call(`/api/admin/pricing/sections/${section.id}/items/${first.id}`, { method: 'PATCH', body: { amount: 1750, isActive: false }, as: admin.session });
      assert.equal(edited.status, 200, edited.text);
      assert.deepEqual((await publicSection()).items.map((item: any) => item.title), ['بند ثانٍ'], 'an inactive item is hidden from visitors');

      const hidden = await call(`/api/admin/pricing/sections/${section.id}`, { method: 'PATCH', body: { isActive: false }, as: admin.session });
      assert.equal(hidden.status, 200, hidden.text);
      assert.equal(await publicSection(), undefined, 'an inactive section is hidden from visitors');

      assert.equal((await call(`/api/admin/pricing/sections/${section.id}/items/${second.id}`, { method: 'DELETE', as: admin.session })).status, 200);
      assert.equal((await call(`/api/admin/pricing/sections/${section.id}`, { method: 'DELETE', as: admin.session })).status, 200);
      assert.equal(await PricingSectionModel.exists({ _id: section.id }), null);
    });
  });

  describe('content pages (من نحن)', () => {
    it('lists the published pages and serves من نحن by its key', async () => {
      const list = await call('/api/pages', { client: 'web' });
      assert.equal(list.status, 200, list.text);
      assert.ok((list.json!.data.pages as any[]).some((page) => page.key === 'about'));
      const about = await call('/api/pages/about', { client: 'web' });
      assert.equal(about.status, 200, about.text);
    });
  });

  describe('server-side 301 rules', () => {
    it('reports the real synchronization state to admins only', async () => {
      assert.equal((await call('/api/admin/redirects/sync', { as: customer.session })).status, 403);
      const state = await call('/api/admin/redirects/sync', { as: admin.session });
      assert.equal(state.status, 200, state.text);
      assert.equal(state.json!.data.configured, true);
    });

    it('turns a slug change into a 301 rule, served for the build and written into .htaccess', async () => {
      const created = await call('/api/admin/services', { body: { title: 'خدمة التحويل', slug: 'old-redirect-service' }, as: admin.session });
      assert.equal(created.status, 201, created.text);
      const service = created.json!.data.service;
      const renamed = await call(`/api/admin/services/${service.id}`, { method: 'PATCH', body: { slug: 'new-redirect-service', confirmSlugChange: true }, as: admin.session });
      assert.equal(renamed.status, 200, renamed.text);

      const block = await call('/api/redirects/htaccess', { client: null });
      assert.equal(block.status, 200, block.text);
      assert.match(block.text, /^# BEGIN DQA-REDIRECTS/);
      const rule = 'RewriteRule ^services/old-redirect-service/?$ https://%{HTTP_HOST}/services/new-redirect-service [R=301,L,NC]';
      assert.ok(block.text.includes(rule), block.text);
      assert.ok(!/RewriteRule \^services\/new-redirect-service/.test(block.text), 'the current address is never redirected');

      const synced = await call('/api/admin/redirects/sync', { body: {}, as: admin.session });
      assert.equal(synced.status, 200, synced.text);
      assert.equal(synced.json!.data.status, 'synced', JSON.stringify(synced.json!.data));
      const file = await readFile(htaccess, 'utf8');
      assert.ok(file.includes(rule), file);
      assert.ok(file.indexOf(rule) < file.indexOf('RewriteRule ^ /index.html'), 'rules come before the SPA fallback');
      assert.ok(file.startsWith('RewriteEngine On') && file.endsWith('RewriteRule ^ /index.html [L]\n'), 'the rest of the file is kept');

      // A website deployment replaces .htaccess with the template: the next sync restores the rules.
      await writeFile(htaccess, TEMPLATE);
      await runRedirectSync();
      assert.ok((await readFile(htaccess, 'utf8')).includes(rule));
    });

    it('reports a failure instead of claiming success when the markers are missing', async () => {
      await writeFile(htaccess, 'RewriteEngine On\n');
      const result = await call('/api/admin/redirects/sync', { body: {}, as: admin.session });
      assert.equal(result.json!.data.status, 'failed');
      assert.equal(result.json!.data.failure.code, 'MARKERS_MISSING');
      assert.equal(await readFile(htaccess, 'utf8'), 'RewriteEngine On\n', 'the file is left untouched');
      await writeFile(htaccess, TEMPLATE);
    });
  });
});
