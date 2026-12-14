/**
 * Prerendered article pages when API_PUBLIC_URL is not set (as documented in .env.example: "the
 * origin of the last Dashboard request is used"), against a throwaway in-memory MongoDB and
 * temporary folders. In its own file because the configuration is read once per process.
 *
 * Run: npm test
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, it } from 'node:test';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
const outbox = await mkdtemp(join(tmpdir(), 'dqa-outbox-'));
const uploadsDir = await mkdtemp(join(tmpdir(), 'dqa-uploads-'));
const documentsDir = await mkdtemp(join(tmpdir(), 'dqa-documents-'));
const websiteDir = await mkdtemp(join(tmpdir(), 'dqa-website-'));
await writeFile(join(websiteDir, '.htaccess'), '# BEGIN DQA-REDIRECTS\n# END DQA-REDIRECTS\n');
await writeFile(join(websiteDir, 'index.html'), '<!doctype html>\n<html><head><title>DQA</title></head><body><div id="root"></div></body></html>\n');

Object.assign(process.env, {
  DOTENV_CONFIG_PATH: 'test/.env.does-not-exist',
  DOTENV_CONFIG_QUIET: 'true',
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: replSet.getUri('dqa-prerender-origin-test'),
  WEB_URL: 'https://dqaaccounting.com',
  SITE_URL: '',
  API_PUBLIC_URL: '',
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
const { migrateExistingAdmins } = await import('../src/modules/admin-access/admin-access.js');
const { getPrerenderState, runArticlePrerender } = await import('../src/modules/articles/article-prerender.js');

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
  await Promise.all([outbox, uploadsDir, documentsDir, websiteDir].map((dir) => rm(dir, { recursive: true, force: true })));
});

async function call(path: string, body?: unknown, token?: string) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-DQA-Client': 'mobile', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await response.json()) as { data: any };
  return { status: response.status, data: json.data };
}

const PASSWORD = 'Dqa!Secure2026';
const EMAIL = 'prerender-owner@example.com';

async function adminToken(): Promise<string> {
  const register = await call('/api/auth/register', {
    firstName: 'محمد', secondName: 'أحمد', thirdName: 'علي', email: EMAIL, phone: '01012397001', password: PASSWORD, confirmPassword: PASSWORD,
    legalConsent: { accepted: true, termsVersion: '1.0', privacyVersion: '1.0' },
  });
  assert.equal(register.status, 201);
  let otp: string | undefined;
  for (let tries = 0; !otp && tries < 100; tries += 1) {
    const mail = (await readdir(outbox)).find((name) => name.includes('email_verification'));
    if (mail) otp = (JSON.parse(await readFile(join(outbox, mail), 'utf8')) as { text: string }).text.match(/\b\d{6}\b/)?.[0];
    else await new Promise((resolve) => setTimeout(resolve, 40));
  }
  await call('/api/auth/verify-email', { verificationToken: register.data.verificationToken, otp });
  await UserModel.updateOne({ email: EMAIL }, { $set: { role: 'admin' } });
  await migrateExistingAdmins();
  return (await call('/api/auth/login', { identifier: EMAIL, password: PASSWORD })).data.tokens.accessToken;
}

it('recovers from an unknown API origin as soon as an admin opens the articles list', async () => {
  // Server start: nobody has used the Dashboard yet, so the API's own origin is unknown.
  await runArticlePrerender();
  assert.equal(getPrerenderState().failure?.code, 'NO_ORIGIN');

  // Public requests never set it (their Host header is not trusted).
  await call('/api/articles');
  await runArticlePrerender();
  assert.equal(getPrerenderState().failure?.code, 'NO_ORIGIN');

  // Reading the list is enough: no warning in this very response, and the pages get written.
  const list = await call('/api/admin/articles', undefined, await adminToken());
  assert.equal(list.status, 200);
  assert.equal(list.data.prerender.status, 'pending');
  assert.equal(list.data.prerender.failure, null);

  await runArticlePrerender();
  assert.equal(getPrerenderState().status, 'synced', JSON.stringify(getPrerenderState()));
  assert.match(await readFile(join(websiteDir, 'prerender', 'articles.html'), 'utf8'), /https:\/\/dqaaccounting\.com\/articles/);
});
