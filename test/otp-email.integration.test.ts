/**
 * One-time codes by email, end to end: the registration and password-reset emails as written
 * (hosted logo, no attachment, code only in the body), and the codes themselves (wrong, expired,
 * single use). Throwaway in-memory MongoDB and the development outbox: no email is ever sent.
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
const outbox = await mkdtemp(join(tmpdir(), 'dqa-otp-outbox-'));

Object.assign(process.env, {
  DOTENV_CONFIG_PATH: 'test/.env.does-not-exist',
  DOTENV_CONFIG_QUIET: 'true',
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: replSet.getUri('dqa-otp-email-test'),
  WEB_URL: 'https://dqaaccounting.com',
  API_PUBLIC_URL: 'https://api.dqaaccounting.com',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdefghijklmnop',
  OTP_HASH_SECRET: 'test-otp-secret-0123456789abcdefghijklmnopqrstu',
  SMTP_HOST: '',
  EMAIL_DEV_OUTBOX_DIR: outbox,
  VAPID_PUBLIC_KEY: '',
  VAPID_PRIVATE_KEY: '',
  TRUST_PROXY: '',
});

const mongoose = (await import('mongoose')).default;
const { createApp } = await import('../src/app.js');
const { connectDatabase } = await import('../src/config/database.js');
const { UserModel } = await import('../src/modules/users/user.model.js');
const { OtpModel } = await import('../src/modules/auth/models/otp.model.js');

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await Promise.all([UserModel.init(), OtpModel.init()]);
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await mongoose.disconnect();
  await replSet.stop();
  await rm(outbox, { recursive: true, force: true });
});

type Result = { status: number; json: any; text: string };
async function call(path: string, body: unknown): Promise<Result> {
  const response = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'X-DQA-Client': 'mobile', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, json: text.startsWith('{') ? JSON.parse(text) : undefined, text };
}

type Mail = { to: string; subject: string; text: string; html: string; attachments?: unknown };
async function latestMail(to: string, tag: string, seen = 0): Promise<Mail & { code: string; count: number }> {
  const deadline = Date.now() + 4000;
  for (;;) {
    const files = (await readdir(outbox)).filter((name) => name.includes(`_${tag}_`)).sort();
    const mails = await Promise.all(files.map(async (name) => JSON.parse(await readFile(join(outbox, name), 'utf8')) as Mail));
    const mine = mails.filter((mail) => mail.to === to);
    const last = mine.at(-1);
    if (last && mine.length > seen) return { ...last, code: last.text.match(/\b\d{6}\b/)![0], count: mine.length };
    if (Date.now() > deadline) throw new Error(`no ${tag} email for ${to}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

const PASSWORD = 'Dqa!Secure2026';
const NEW_PASSWORD = 'Dqa!Renewed2027';
let phone = 0;
const register = async (email: string) => {
  phone += 1;
  const result = await call('/api/auth/register', {
    firstName: 'محمد',
    secondName: 'أحمد',
    thirdName: 'علي',
    email,
    phone: `0101555${String(1000 + phone)}`,
    password: PASSWORD,
    confirmPassword: PASSWORD,
    legalConsent: { accepted: true, termsVersion: '1.0', privacyVersion: '1.0' },
  });
  assert.equal(result.status, 201, result.text);
  return result.json.data.verificationToken as string;
};

const LOGO_URL = 'https://api.dqaaccounting.com/email-assets/dqa-logo-email-v1.png';
function assertWellFormed(mail: Mail & { code: string }) {
  assert.ok(mail.html.includes(`src="${LOGO_URL}"`), 'hosted logo');
  assert.ok(!mail.html.includes('cid:'));
  assert.equal(mail.attachments, undefined, 'no attachment');
  assert.ok(!mail.subject.includes(mail.code), 'the code is never in the subject');
  assert.ok(mail.html.includes(mail.code) && mail.text.includes(mail.code));
}

describe('OTP emails and codes', () => {
  it('registration: a branded email, a wrong code is refused, the right one works once', async () => {
    const token = await register('first@example.com');
    const mail = await latestMail('first@example.com', 'email_verification');
    assertWellFormed(mail);
    assert.match(mail.subject, /تفعيل/);

    const wrong = String((Number(mail.code) + 1) % 1_000_000).padStart(6, '0');
    const refused = await call('/api/auth/verify-email', { verificationToken: token, otp: wrong });
    assert.equal(refused.status, 400);
    assert.equal(refused.json.code, 'OTP_INVALID');

    const verified = await call('/api/auth/verify-email', { verificationToken: token, otp: mail.code });
    assert.equal(verified.status, 200, verified.text);
    const again = await call('/api/auth/verify-email', { verificationToken: token, otp: mail.code });
    assert.notEqual(again.status, 200, 'a code cannot be used twice');
    const stored = await OtpModel.findOne({ user: verified.json.data.user.id, purpose: 'email_verification' }).lean();
    assert.ok(stored?.consumedAt, 'consumed');
    assert.ok(!JSON.stringify(stored).includes(mail.code), 'the code is stored hashed only');
  });

  it('registration: an expired code is refused', async () => {
    const token = await register('late@example.com');
    const mail = await latestMail('late@example.com', 'email_verification');
    const user = await UserModel.findOne({ email: 'late@example.com' }).lean();
    await OtpModel.updateOne({ user: user!._id, purpose: 'email_verification' }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await call('/api/auth/verify-email', { verificationToken: token, otp: mail.code });
    assert.equal(expired.status, 400);
    assert.equal(expired.json.code, 'OTP_EXPIRED');
    assert.equal((await UserModel.findOne({ email: 'late@example.com' }).lean())!.isEmailVerified, false);
  });

  it('password reset: a branded email, an expired or used code is refused, the reset works once', async () => {
    const before = (await readdir(outbox)).length;
    assert.equal((await call('/api/auth/forgot-password', { email: 'first@example.com' })).status, 200);
    const mail = await latestMail('first@example.com', 'password_reset');
    assert.ok((await readdir(outbox)).length > before);
    assertWellFormed(mail);
    assert.match(mail.subject, /كلمة المرور/);

    const user = await UserModel.findOne({ email: 'first@example.com' }).lean();
    const otp = await OtpModel.findOne({ user: user!._id, purpose: 'password_reset' }).lean();
    await OtpModel.updateOne({ _id: otp!._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await call('/api/auth/verify-reset-otp', { email: 'first@example.com', otp: mail.code })).status, 400, 'expired');
    await OtpModel.updateOne({ _id: otp!._id }, { $set: { expiresAt: otp!.expiresAt } });

    const granted = await call('/api/auth/verify-reset-otp', { email: 'first@example.com', otp: mail.code });
    assert.equal(granted.status, 200, granted.text);
    assert.equal((await call('/api/auth/verify-reset-otp', { email: 'first@example.com', otp: mail.code })).status, 400, 'a code cannot be used twice');

    const body = { resetToken: granted.json.data.resetToken, newPassword: NEW_PASSWORD, confirmNewPassword: NEW_PASSWORD };
    assert.equal((await call('/api/auth/reset-password', body)).status, 200);
    assert.equal((await call('/api/auth/reset-password', body)).status, 401, 'the reset grant is single use');
    assert.equal((await call('/api/auth/login', { identifier: 'first@example.com', password: NEW_PASSWORD })).status, 200);
    assert.equal((await call('/api/auth/login', { identifier: 'first@example.com', password: PASSWORD })).status, 401);
  });
});
