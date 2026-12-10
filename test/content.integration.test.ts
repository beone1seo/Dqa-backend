/**
 * Managed content pages (من نحن, سياسة الخصوصية, الشروط والأحكام) integration tests, against a
 * throwaway in-memory MongoDB. The real database is never touched.
 *
 * Covers: initial pages published once, public read of the published copy only, admin-only
 * editing, validation (plain text, limits, section types per page, unique ids), draft / publish /
 * discard, concurrent edits (409), and legal versions driving registration.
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
  MONGO_URI: replSet.getUri('dqa-content-test'),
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
const { hasCurrentLegalConsent } = await import('../src/modules/legal/legal-documents.js');
const { LEGAL_CONSENT_MESSAGES } = await import('../src/modules/auth/auth.validation.js');

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await Promise.all([UserModel.init(), ContentPageModel.init()]);
  await ensureContentPages();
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
let customer: Awaited<ReturnType<typeof account>>;

const register = (email: string, terms: string, privacy: string) => {
  phoneSeq += 1;
  return call('/api/auth/register', {
    body: {
      firstName: 'سارة',
      secondName: 'محمد',
      thirdName: 'علي',
      email,
      phone: `0101234${String(7500 + phoneSeq)}`,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      legalConsent: { accepted: true, termsVersion: terms, privacyVersion: privacy },
    },
  });
};

describe('managed content pages', () => {
  before(async () => {
    admin = await account('content-admin@example.com');
    customer = await account('content-customer@example.com');
    await UserModel.updateOne({ _id: admin.userId }, { $set: { role: 'admin' } });
  });

  it('creates the three pages once, already published, and never overwrites them', async () => {
    assert.equal(await ContentPageModel.countDocuments(), 3);
    await ContentPageModel.updateOne({ key: 'about' }, { $set: { 'published.title': 'معدّل' } });
    assert.deepEqual(await ensureContentPages(), []);
    assert.equal((await ContentPageModel.findOne({ key: 'about' }).lean())!.published!.title, 'معدّل');
    await ContentPageModel.updateOne({ key: 'about' }, { $set: { 'published.title': 'من نحن' } });
  });

  it('serves the published pages to guests (web and mobile), 404 for anything else', async () => {
    const about = await call('/api/pages/about');
    assert.equal(about.status, 200);
    const page = about.json!.data.page;
    assert.equal(page.key, 'about');
    assert.equal(page.version, null);
    assert.deepEqual(page.sections.map((s: { type: string }) => s.type), ['hero', 'content', 'features', 'spotlight']);
    assert.equal(about.headers.get('cache-control'), 'no-cache');

    const terms = await call('/api/pages/terms');
    assert.equal(terms.json!.data.page.version, '1.0');
    assert.ok(terms.json!.data.page.sections.length > 0);
    assert.ok(terms.json!.data.page.sections.every((s: { type: string }) => s.type === 'content'));

    assert.equal((await call('/api/pages/unknown')).status, 404);
    assert.equal((await call('/api/pages/Not_A_Key')).status, 422);
    const versions = await call('/api/pages/legal/versions');
    assert.deepEqual(versions.json!.data.versions, { terms: '1.0', privacy: '1.0' });
  });

  it('is managed by admins only', async () => {
    assert.equal((await call('/api/admin/pages')).status, 401);
    assert.equal((await call('/api/admin/pages', { as: customer.session })).status, 403);
    const list = await call('/api/admin/pages', { as: admin.session });
    assert.equal(list.status, 200);
    assert.deepEqual(list.json!.data.pages.map((p: { key: string }) => p.key), ['about', 'privacy', 'terms']);
    assert.ok(list.json!.data.config.icons.includes('verified'));
  });

  it('saves drafts invisibly, then publishes them; edits, reorders, adds and deletes sections', async () => {
    const current = (await call('/api/admin/pages/about', { as: admin.session })).json!.data.page;
    const [hero, office, trust, lead] = current.draft.sections;
    const added = { id: 'newsect1', type: 'content', title: 'رؤيتنا', icon: 'trending_up', blocks: [
      { id: 'newblk01', type: 'heading', text: 'إلى أين نتجه' },
      { id: 'newblk02', type: 'paragraph', text: 'نص <b>بدون</b> تنسيق\n\n\n\nفقرة ثانية' },
      { id: 'newblk03', type: 'list', style: 'check', items: ['أولاً', 'ثانياً'] },
      { id: 'newblk04', type: 'image', url: '/uploads/services/vision.png', alt: 'صورة الرؤية' },
      { id: 'newblk05', type: 'note', text: 'ملاحظة مهمة' },
    ] };
    // Reorder (spotlight first), edit (hero title), add (new section), delete (office section).
    const content = { ...current.draft, sections: [lead, { ...hero, title: 'عنوان جديد' }, trust, added] };
    const saved = await call('/api/admin/pages/about/draft', { as: admin.session, method: 'PUT', body: { expectedRevision: current.draftRevision, content } });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const draft = saved.json!.data.page;
    assert.equal(draft.hasUnpublishedChanges, true);
    assert.equal(draft.draft.sections[3].blocks[1].text, 'نص <b>بدون</b> تنسيق\n\nفقرة ثانية');
    assert.ok(!draft.draft.sections.some((s: { id: string }) => s.id === office.id));

    // Visitors still see the published page.
    const before = (await call('/api/pages/about')).json!.data.page;
    assert.equal(before.sections[0].type, 'hero');

    const published = await call('/api/admin/pages/about/publish', { as: admin.session, body: { expectedRevision: draft.draftRevision } });
    assert.equal(published.status, 200, JSON.stringify(published.json));
    assert.equal(published.json!.data.page.hasUnpublishedChanges, false);
    const after = (await call('/api/pages/about')).json!.data.page;
    assert.deepEqual(after.sections.map((s: { id: string }) => s.id), [lead.id, hero.id, trust.id, 'newsect1']);
    assert.equal(after.sections[1].title, 'عنوان جديد');
    assert.equal(after.revision, before.revision + 1);
  });

  it('refuses invalid content with field errors and keeps the design rules', async () => {
    const current = (await call('/api/admin/pages/terms', { as: admin.session })).json!.data.page;
    const save = (content: unknown, expectedRevision = current.draftRevision) =>
      call('/api/admin/pages/terms/draft', { as: admin.session, method: 'PUT', body: { expectedRevision, content } });

    const hero = await save({ ...current.draft, sections: [{ id: 'herox001', type: 'hero', title: 'غير مسموح' }] });
    assert.equal(hero.status, 422);
    assert.ok(hero.json!.errors!['content.sections.0.type']);

    const long = await save({ ...current.draft, sections: [{ id: 'longx001', type: 'content', title: 'ب'.repeat(200), blocks: [] }] });
    assert.equal(long.status, 422);
    assert.ok(long.json!.errors!['content.sections.0.title']);

    const dup = await save({ ...current.draft, sections: [current.draft.sections[0], current.draft.sections[0]] });
    assert.equal(dup.status, 422);

    const badImage = await save({ ...current.draft, sections: [{ id: 'imgx0001', type: 'content', title: 'صورة', blocks: [{ id: 'imgb0001', type: 'image', url: 'javascript:alert(1)', alt: 'x' }] }] });
    assert.equal(badImage.status, 422);

    const extra = await save({ ...current.draft, script: '<script>' });
    assert.equal(extra.status, 400);

    const stale = await save(current.draft, current.draftRevision + 5);
    assert.equal(stale.status, 409);
    assert.equal(stale.json?.code, 'CONTENT_PAGE_CONFLICT');
  });

  it('discards unpublished changes', async () => {
    const current = (await call('/api/admin/pages/privacy', { as: admin.session })).json!.data.page;
    const saved = await call('/api/admin/pages/privacy/draft', {
      as: admin.session,
      method: 'PUT',
      body: { expectedRevision: current.draftRevision, content: { ...current.draft, sections: [] } },
    });
    assert.equal(saved.json!.data.page.hasUnpublishedChanges, true);
    const discarded = await call('/api/admin/pages/privacy/discard', { as: admin.session, body: { expectedRevision: saved.json!.data.page.draftRevision } });
    assert.equal(discarded.status, 200, JSON.stringify(discarded.json));
    assert.equal(discarded.json!.data.page.hasUnpublishedChanges, false);
    assert.equal(discarded.json!.data.page.draft.sections.length, current.published.sections.length);
  });

  it('a legal page published as a new version changes what registration must accept', async () => {
    const current = (await call('/api/admin/pages/terms', { as: admin.session })).json!.data.page;
    const sections = [...current.draft.sections];
    sections[0] = { ...sections[0], title: `${sections[0].title} (محدّث)` };
    const saved = await call('/api/admin/pages/terms/draft', { as: admin.session, method: 'PUT', body: { expectedRevision: current.draftRevision, content: { ...current.draft, sections } } });
    const published = await call('/api/admin/pages/terms/publish', {
      as: admin.session,
      body: { expectedRevision: saved.json!.data.page.draftRevision, newLegalVersion: true },
    });
    assert.equal(published.json!.data.page.legalVersion, '1.1');
    assert.deepEqual((await call('/api/pages/legal/versions')).json!.data.versions, { terms: '1.1', privacy: '1.0' });
    assert.equal((await call('/api/pages/terms')).json!.data.page.version, '1.1');

    for (const [terms, privacy] of [['0.9', '1.0'], ['1.1', '99.0'], ['1.0', '1.0']]) {
      const refused = await register(`content-${terms}-${privacy}@example.com`, terms!, privacy!);
      assert.equal(refused.status, 422, `${terms}/${privacy}`);
      assert.equal(refused.json!.errors!.legalConsent, LEGAL_CONSENT_MESSAGES.outdated);
    }
    assert.equal(await hasCurrentLegalConsent({ termsVersion: '1.1', privacyVersion: '1.0' }), true);
    assert.equal(await hasCurrentLegalConsent({ termsVersion: '1.0', privacyVersion: '1.0' }), false);
    assert.equal(await hasCurrentLegalConsent(undefined), false);
    const outdated = await register('content-old@example.com', '1.0', '1.0');
    assert.equal(outdated.status, 422);
    assert.ok(outdated.json!.errors!.legalConsent);
    const accepted = await register('content-new@example.com', '1.1', '1.0');
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    const user = await UserModel.findOne({ email: 'content-new@example.com' }).lean();
    assert.equal(user!.legalConsent!.termsVersion, '1.1');
  });
});
