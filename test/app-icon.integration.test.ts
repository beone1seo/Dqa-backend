/**
 * "أيقونة التطبيق": the seasonal launcher icon selection (GET /api/app-icon and the Dashboard),
 * against a throwaway in-memory MongoDB (the real database is never touched).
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
  MONGO_URI: replSet.getUri('dqa-app-icon-test'),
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
});

const mongoose = (await import('mongoose')).default;
const { createApp } = await import('../src/app.js');
const { connectDatabase } = await import('../src/config/database.js');
const { UserModel } = await import('../src/modules/users/user.model.js');

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await UserModel.init();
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
type Result = { status: number; json: { success: boolean; data: any; code?: string; errors?: Record<string, string> } | undefined; text: string };

async function call(path: string, options: { method?: string; body?: unknown; as?: Session; client?: 'web' | 'mobile' } = {}): Promise<Result> {
  const headers: Record<string, string> = { 'X-DQA-Client': options.client ?? 'mobile' };
  if (options.as) headers.Authorization = `Bearer ${options.as.token}`;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${baseUrl}${path}`, { method: options.method ?? (body ? 'POST' : 'GET'), headers, body });
  const text = await response.text();
  const json = (response.headers.get('content-type') ?? '').includes('application/json') ? JSON.parse(text) : undefined;
  return { status: response.status, json, text };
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
      phone: `0101236${String(7000 + phoneSeq)}`,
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


const { matchPolicy } = await import('../src/modules/admin-access/admin-policy.js');
const { ADMIN_PAGES } = await import('../src/modules/admin-access/permissions.js');

let admin: Awaited<ReturnType<typeof account>>;
let customer: Awaited<ReturnType<typeof account>>;

describe('app icon (seasonal launcher icons)', () => {
  before(async () => {
    admin = await account('icon-admin@example.com');
    await UserModel.updateOne({ _id: admin.userId }, { $set: { role: 'admin' } });
    customer = await account('icon-customer@example.com');
  });

  it('serves the default icon to every app user until one is activated', async () => {
    for (const client of ['mobile', 'web'] as const) {
      const guest = await call('/api/app-icon', { client });
      assert.equal(guest.status, 200, guest.text);
      assert.deepEqual(guest.json!.data, { icon: 'default', updatedAt: null });
    }
    assert.equal((await call('/api/app-icon', { as: customer.session })).json!.data.icon, 'default');
  });

  it('is managed in the Dashboard only', async () => {
    assert.equal((await call('/api/admin/app-icon')).status, 401);
    assert.equal((await call('/api/admin/app-icon', { as: customer.session })).status, 403);
    assert.equal((await call('/api/admin/app-icon', { method: 'PUT', body: { selected: 'eid', active: true }, as: customer.session })).status, 403);
    const view = await call('/api/admin/app-icon', { as: admin.session });
    assert.equal(view.status, 200, view.text);
    assert.deepEqual(view.json!.data.icons.map((icon: any) => icon.key), ['default', 'ramadan', 'eid']);
    assert.equal(view.json!.data.effective, 'default');
    // Its own Dashboard page; delegated administrators need app-icon view / edit.
    assert.deepEqual([...ADMIN_PAGES['app-icon'].actions], ['view', 'edit']);
    assert.deepEqual([matchPolicy('GET', '/app-icon')?.rule.page, matchPolicy('GET', '/app-icon')?.rule.action], ['app-icon', 'view']);
    assert.deepEqual([matchPolicy('PUT', '/app-icon')?.rule.page, matchPolicy('PUT', '/app-icon')?.rule.action], ['app-icon', 'edit']);
  });

  it('activates, switches and deactivates the selected icon', async () => {
    const put = (body: unknown) => call('/api/admin/app-icon', { method: 'PUT', body, as: admin.session });
    const ramadan = await put({ selected: 'ramadan', active: true });
    assert.equal(ramadan.status, 200, ramadan.text);
    assert.deepEqual([ramadan.json!.data.selected, ramadan.json!.data.active, ramadan.json!.data.effective], ['ramadan', true, 'ramadan']);
    assert.ok(ramadan.json!.data.updatedBy);
    const publicView = (await call('/api/app-icon')).json!.data;
    assert.equal(publicView.icon, 'ramadan');
    assert.ok(publicView.updatedAt);

    assert.equal((await put({ selected: 'eid', active: true })).json!.data.effective, 'eid');
    assert.equal((await call('/api/app-icon')).json!.data.icon, 'eid');

    const off = await put({ selected: 'eid', active: false });
    assert.deepEqual([off.json!.data.selected, off.json!.data.active, off.json!.data.effective], ['eid', false, 'default'], 'the choice is kept while switched off');
    assert.equal((await call('/api/app-icon')).json!.data.icon, 'default');

    const plain = await put({ selected: 'default', active: true });
    assert.deepEqual([plain.json!.data.active, plain.json!.data.effective], [false, 'default'], 'the default icon is never stored as active');
  });

  it('rejects unknown icons and extra fields', async () => {
    const put = (body: unknown) => call('/api/admin/app-icon', { method: 'PUT', body, as: admin.session });
    assert.equal((await put({ selected: 'christmas', active: true })).status, 422);
    assert.equal((await put({ selected: 'eid' })).status, 422);
    assert.equal((await put({ selected: 'eid', active: 'yes' })).status, 422);
    assert.equal((await put({ selected: 'eid', active: true, extra: 1 })).status, 400);
    assert.equal((await call('/api/app-icon')).json!.data.icon, 'default', 'nothing saved');
  });
});
