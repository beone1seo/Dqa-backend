/**
 * Profile integration tests ("حسابي": GET / PATCH /api/profile, and the password change it links to),
 * against a throwaway in-memory MongoDB replica set. The real backend/.env and database are never
 * read or touched; emails go to a temporary dev outbox.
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

Object.assign(process.env, {
  DOTENV_CONFIG_PATH: 'test/.env.does-not-exist',
  DOTENV_CONFIG_QUIET: 'true',
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: replSet.getUri('dqa-profile-test'),
  WEB_URL: 'https://dqaaccounting.com',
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
  await rm(outbox, { recursive: true, force: true });
});

type Session = { token: string } | null;
type Result = { status: number; json: { success: boolean; data: any; code?: string; errors?: Record<string, string> } };

async function call(path: string, options: { method?: string; body?: unknown; as?: Session } = {}): Promise<Result> {
  const headers: Record<string, string> = { 'X-DQA-Client': 'mobile' };
  if (options.as) headers.Authorization = `Bearer ${options.as.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
  });
  return { status: response.status, json: (await response.json()) as Result['json'] };
}

async function latestCode(email: string, purpose: string): Promise<string> {
  const deadline = Date.now() + 4000;
  for (;;) {
    for (const name of (await readdir(outbox)).filter((file) => file.includes(purpose)).sort().reverse()) {
      const mail = JSON.parse(await readFile(join(outbox, name), 'utf8')) as { to: string; text: string };
      const code = mail.to === email ? mail.text.match(/\b\d{6}\b/)?.[0] : undefined;
      if (code) return code;
    }
    if (Date.now() > deadline) throw new Error(`no ${purpose} email for ${email}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

const PASSWORD = 'Dqa!Secure2026';
const login = (identifier: string, password = PASSWORD) => call('/api/auth/login', { body: { identifier, password } });
const save = (as: Session, body: unknown) => call('/api/profile', { method: 'PATCH', as, body });

async function account(email: string, phone: string) {
  const register = await call('/api/auth/register', {
    body: {
      firstName: 'محمد', secondName: 'أحمد', thirdName: 'علي', email, phone,
      password: PASSWORD, confirmPassword: PASSWORD,
      legalConsent: { accepted: true, termsVersion: '1.0', privacyVersion: '1.0' },
    },
  });
  assert.equal(register.status, 201, JSON.stringify(register.json));
  const verify = await call('/api/auth/verify-email', {
    body: { verificationToken: register.json.data.verificationToken, otp: await latestCode(email, 'email_verification') },
  });
  assert.equal(verify.status, 200, JSON.stringify(verify.json));
  return { session: { token: verify.json.data.tokens.accessToken as string }, userId: verify.json.data.user.id as string };
}

const ALICE = 'alice-profile@example.com';
const BOB = 'bob-profile@example.com';

describe('own profile', () => {
  let alice: Awaited<ReturnType<typeof account>>;
  let bob: Awaited<ReturnType<typeof account>>;

  before(async () => {
    alice = await account(ALICE, '01012340001');
    bob = await account(BOB, '01012340002');
  });

  it('guests get 401', async () => {
    assert.equal((await call('/api/profile')).status, 401);
    assert.equal((await save(null, { firstName: 'سارة' })).status, 401);
  });

  it('a new account has its registration data and lists what is missing', async () => {
    const { status, json } = await call('/api/profile', { as: alice.session });
    assert.equal(status, 200);
    assert.equal(json.data.user.email, ALICE);
    assert.equal(json.data.profile.taxRegistrationNumber, null);
    assert.equal(json.data.completion.complete, false);
    assert.deepEqual(json.data.completion.missingFields, ['accountType', 'companyRole', 'headquarters']);
    assert.equal(JSON.stringify(json).includes('asswordHash'), false);
  });

  it('saves the details normalized, and only for the signed-in account', async () => {
    const { status, json } = await save(alice.session, {
      accountType: 'company',
      companyRole: 'owner',
      companyName: '  شركة النور للتجارة  ',
      taxRegistrationNumber: '١٢٣-456-789',
      commercialRegisterNumber: '',
      headquarters: 'القاهرة — مدينة نصر',
      additionalPhone: '01112345678',
      legalEntity: 'llc',
      annualTransactionVolume: 'under_1m',
    });
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(json.data.profile.companyName, 'شركة النور للتجارة');
    assert.equal(json.data.profile.taxRegistrationNumber, '123456789');
    assert.equal(json.data.profile.commercialRegisterNumber, null);
    assert.equal(json.data.profile.additionalPhone, '+201112345678');
    assert.equal(json.data.user.annualTransactionVolume, 'under_1m');
    assert.deepEqual(json.data.completion, { complete: true, missingFields: [] });

    const other = await call('/api/profile', { as: bob.session });
    assert.equal(other.json.data.profile.companyName, null, "another account's profile is untouched");
    assert.equal((await UserModel.findById(bob.userId).lean())!.profile, undefined);
  });

  it('a partial update keeps the other fields; null clears an optional one', async () => {
    const { json } = await save(alice.session, { additionalPhone: null, taxOffice: 'مأمورية مدينة نصر' });
    assert.equal(json.data.profile.additionalPhone, null);
    assert.equal(json.data.profile.taxOffice, 'مأمورية مدينة نصر');
    assert.equal(json.data.profile.companyName, 'شركة النور للتجارة');
  });

  it('company name and tax number are optional: missing, empty or null', async () => {
    const details = { accountType: 'company', companyRole: 'owner', headquarters: 'الجيزة', legalEntity: 'llc' };
    for (const optional of [{}, { companyName: '', taxRegistrationNumber: '' }, { companyName: null, taxRegistrationNumber: null }]) {
      const { status, json } = await save(bob.session, { ...details, ...optional });
      assert.equal(status, 200, JSON.stringify(json));
      assert.deepEqual([json.data.profile.companyName, json.data.profile.taxRegistrationNumber], [null, null]);
      assert.deepEqual(json.data.completion, { complete: true, missingFields: [] });
    }
  });

  it('rejects invalid values per field', async () => {
    const { status, json } = await save(alice.session, {
      firstName: '1', accountType: 'bank', taxRegistrationNumber: '12345', commercialRegisterNumber: 'abc',
      additionalPhone: '123', headquarters: '', phone: '555',
    });
    assert.equal(status, 422);
    assert.deepEqual(Object.keys(json.errors!).sort(), ['accountType', 'additionalPhone', 'commercialRegisterNumber', 'firstName', 'headquarters', 'phone', 'taxRegistrationNumber']);
    assert.equal((await save(alice.session, {})).status, 422);
  });

  it('refuses the owner, role, email and password fields (nothing is changed)', async () => {
    for (const field of [{ id: bob.userId }, { userId: bob.userId }, { role: 'admin' }, { email: 'x@example.com' }, { passwordHash: 'x' }, { profile: { companyName: 'x' } }, { isEmailVerified: false }]) {
      assert.equal((await save(alice.session, { firstName: 'سارة', ...field })).status, 400, JSON.stringify(field));
    }
    const user = await UserModel.findById(alice.userId).lean();
    assert.deepEqual([user!.firstName, user!.role, user!.email], ['محمد', 'user', ALICE]);
  });

  it('changes the name and phone; the new phone signs in and the old one stops working', async () => {
    const { status, json } = await save(alice.session, { firstName: 'سارة', phone: '٠١٠١٢٣٤٠٠٠٩' });
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal(json.data.user.firstName, 'سارة');
    assert.equal(json.data.user.phone, '+201012340009');
    assert.equal((await login('01012340009')).status, 200);
    assert.equal((await login('01012340001')).status, 401);
    assert.equal((await save(alice.session, { phone: '01012340009' })).status, 200, 'keeping the same number is not a conflict');
  });

  it("refuses another account's phone number", async () => {
    const { status, json } = await save(alice.session, { firstName: 'منى', phone: '01012340002' });
    assert.equal(status, 409);
    assert.equal(json.code, 'DUPLICATE_ACCOUNT');
    assert.ok(json.errors!.phone);
    assert.equal((await UserModel.findById(alice.userId).lean())!.firstName, 'سارة', 'nothing is saved');
  });

  it('a pending registration keeps its number at first, and releases it once abandoned', async () => {
    const pending = await call('/api/auth/register', {
      body: {
        firstName: 'علي', secondName: 'حسن', thirdName: 'محمود', email: 'pending-profile@example.com', phone: '01012340005',
        password: PASSWORD, confirmPassword: PASSWORD, legalConsent: { accepted: true, termsVersion: '1.0', privacyVersion: '1.0' },
      },
    });
    assert.equal(pending.status, 201);
    assert.equal((await save(bob.session, { phone: '01012340005' })).status, 409);
    await UserModel.collection.updateOne({ email: 'pending-profile@example.com' }, { $set: { createdAt: new Date(Date.now() - 31 * 60 * 1000) } });
    assert.equal((await save(bob.session, { phone: '01012340005' })).status, 200);
    assert.equal(await UserModel.countDocuments({ email: 'pending-profile@example.com' }), 0);
  });

  it('two accounts claiming one number at once: exactly one gets it', async () => {
    const results = await Promise.all([save(alice.session, { phone: '01512340000' }), save(bob.session, { phone: '01512340000' })]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  });

  it('change password needs the current one, keeps this session and ends the others', async () => {
    const other = await login(ALICE);
    const otherSession = { token: other.json.data.tokens.accessToken as string };
    const change = (currentPassword: string, newPassword: string) =>
      call('/api/auth/change-password', { as: alice.session, body: { currentPassword, newPassword, confirmNewPassword: newPassword } });

    const wrong = await change('Wrong!Pass1', 'Dqa!Changed2026');
    assert.equal(wrong.status, 422);
    assert.ok(wrong.json.errors!.currentPassword);
    assert.equal((await change(PASSWORD, 'Dqa!Changed2026')).status, 200);
    assert.equal((await call('/api/profile', { as: alice.session })).status, 200);
    assert.equal((await call('/api/profile', { as: otherSession })).status, 401);
    assert.equal((await login(ALICE)).status, 401);
    assert.equal((await login(ALICE, 'Dqa!Changed2026')).status, 200);
  });

  it('a signed-in user who forgot the password recovers it with the login OTP flow', async () => {
    const forgot = await call('/api/auth/forgot-password', { as: alice.session, body: { email: ALICE } });
    assert.equal(forgot.status, 200);
    const verified = await call('/api/auth/verify-reset-otp', { as: alice.session, body: { email: ALICE, otp: await latestCode(ALICE, 'password_reset') } });
    assert.equal(verified.status, 200, JSON.stringify(verified.json));
    const reset = await call('/api/auth/reset-password', {
      as: alice.session,
      body: { resetToken: verified.json.data.resetToken, newPassword: 'Dqa!Recovered26', confirmNewPassword: 'Dqa!Recovered26' },
    });
    assert.equal(reset.status, 200, JSON.stringify(reset.json));
    assert.equal((await call('/api/profile', { as: alice.session })).status, 401, 'every session is revoked');
    assert.equal((await login(ALICE, 'Dqa!Recovered26')).status, 200);
  });
});
