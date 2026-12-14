/**
 * Account deletion integration tests (POST /api/auth/delete-account), against a throwaway in-memory
 * MongoDB replica set and temporary document storage. The real backend/.env and database are never
 * read or touched; emails go to a temporary dev outbox.
 *
 * Run: npm test
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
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
  MONGO_URI: replSet.getUri('dqa-account-deletion-test'),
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
const { Types } = mongoose;
const { createApp } = await import('../src/app.js');
const { connectDatabase } = await import('../src/config/database.js');
const { UserModel } = await import('../src/modules/users/user.model.js');
const { SessionModel } = await import('../src/modules/auth/models/session.model.js');
const { CustomerDocumentModel } = await import('../src/modules/documents/document.model.js');
const { ContactMessageModel } = await import('../src/modules/contact/contact.model.js');
const { NotificationModel } = await import('../src/modules/notifications/notification.model.js');
const { PushSubscriptionModel } = await import('../src/modules/notifications/push-subscription.model.js');
const { ReviewRequestModel } = await import('../src/modules/reviews/review-request.model.js');
const { ReviewEventModel, ReviewMessageModel, ReviewOfferModel } = await import('../src/modules/reviews/review-records.model.js');

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  // The unique indexes are part of what the deletion works with: built before any record exists.
  await Promise.all([UserModel, ReviewRequestModel, ReviewOfferModel, ContactMessageModel, NotificationModel, PushSubscriptionModel].map((model) => model.init()));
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

type Session = { token: string; refreshToken: string } | null;
type Result = { status: number; json: { success: boolean; data: any; code?: string } };

async function call(path: string, options: { body?: unknown; as?: Session } = {}): Promise<Result> {
  const headers: Record<string, string> = { 'X-DQA-Client': 'mobile' };
  if (options.as) headers.Authorization = `Bearer ${options.as.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.body === undefined ? 'GET' : 'POST',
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
  const { accessToken, refreshToken } = verify.json.data.tokens as { accessToken: string; refreshToken: string };
  return { session: { token: accessToken, refreshToken }, userId: verify.json.data.user.id as string };
}

const remove = (as: Session, body: unknown = { confirm: true }) => call('/api/auth/delete-account', { as, body });

/** A stored file and its document record, as an upload leaves them. */
async function storedDocument(ownerId: string) {
  const storageKey = `${ownerId}/${new Types.ObjectId().toString()}${'0'.repeat(8)}.pdf`;
  await mkdir(join(documentsDir, ownerId), { recursive: true });
  await writeFile(join(documentsDir, storageKey), '%PDF-1.4 test');
  const _id = new Types.ObjectId();
  await CustomerDocumentModel.collection.insertOne({ _id, owner: new Types.ObjectId(ownerId), name: 'بطاقة ضريبية', storageKey });
  return { id: _id, file: join(documentsDir, storageKey) };
}

/** Seeds one request of every kind the deletion handles, with its related records. */
async function seed(ownerId: string, documentId: Types.ObjectId) {
  const owner = new Types.ObjectId(ownerId);
  const now = new Date();
  const base = {
    owner, service: { id: new Types.ObjectId(), title: 'الفحص الضريبي', path: 'tax-inspection' }, status: 'under_review', description: 'تفاصيل خاصة بالعميل',
    contactPreference: 'call', statusChangedAt: now, submittedAt: now, lastCustomerActivityAt: now,
  };
  const profile = { fullName: 'محمد أحمد علي', companyRole: 'owner', phone: '+201012345678', governorate: 'القاهرة', companyName: 'شركة النور' };
  const quoted = new Types.ObjectId();
  const plain = new Types.ObjectId();
  // Through the model, so the requests are ones the API could have stored (clientKey is required, unique per owner).
  await ReviewRequestModel.create([
    { _id: quoted, number: `REQ-${quoted}`, clientKey: `key-${quoted}`, ...base, profile, documents: [{ document: documentId, note: 'ملاحظة', stage: 'initial', addedAt: now }] },
    { _id: plain, number: `REQ-${plain}`, clientKey: `key-${plain}`, ...base, profile },
  ]);
  await ReviewOfferModel.collection.insertOne({ request: quoted, owner, version: 1, amount: 1500, status: 'rejected', decision: { value: 'rejected', at: new Date(), by: owner, reason: 'سبب شخصي' } });
  await ReviewMessageModel.collection.insertMany([quoted, plain].map((request) => ({ request, owner, authorRole: 'customer', author: owner, body: 'رسالة' })));
  await ReviewEventModel.collection.insertMany([quoted, plain].map((request) => ({ request, owner, type: 'created', actorRole: 'customer', actor: owner, data: { fileName: 'بطاقة.pdf' } })));
  await ContactMessageModel.collection.insertOne({ owner, clientKey: `key-${quoted}`, number: `MSG-${quoted}`, name: 'محمد', phone: '+201012345678', messages: [] });
  await NotificationModel.collection.insertOne({ user: owner, type: 'new_login', title: 'تسجيل دخول', body: 'جديد', eventKey: `seed:${ownerId}` });
  await PushSubscriptionModel.collection.insertOne({ key: `expo:${ownerId}`, user: owner, channel: 'expo', token: `ExponentPushToken[${ownerId}]` });
  return { quoted, plain };
}

describe('account deletion', () => {
  let alice: Awaited<ReturnType<typeof account>>;
  let bob: Awaited<ReturnType<typeof account>>;

  before(async () => {
    alice = await account('alice-delete@example.com', '01012350001');
    bob = await account('bob-delete@example.com', '01012350002');
  });

  it('guests get 401 and the confirmation is required', async () => {
    assert.equal((await remove(null)).status, 401);
    assert.equal((await remove(alice.session, {})).status, 422);
    assert.equal((await remove(alice.session, { confirm: false })).status, 422);
    // Naming another account is an unknown field: refused as a malformed request (the API's contract for
    // strict schemas, see api.test.ts), and neither account is touched.
    const other = await remove(alice.session, { confirm: true, userId: bob.userId });
    assert.equal(other.status, 400);
    assert.equal(other.json.code, 'BAD_REQUEST');
    assert.ok(await UserModel.exists({ _id: alice.userId }));
    assert.ok(await UserModel.exists({ _id: bob.userId }));
    assert.equal((await call('/api/auth/me', { as: alice.session })).status, 200, 'a refused request does not end the session');
  });

  it('deletes only the signed-in account, keeping quoted requests anonymized', async () => {
    const aliceDoc = await storedDocument(alice.userId);
    const bobDoc = await storedDocument(bob.userId);
    const { quoted, plain } = await seed(alice.userId, aliceDoc.id);
    const bobRequests = await seed(bob.userId, bobDoc.id);

    const { status, json } = await remove(alice.session);
    assert.equal(status, 200, JSON.stringify(json));
    assert.deepEqual(json.data, { deleted: true, retainedRequests: 1 });

    const owner = new Types.ObjectId(alice.userId);
    assert.equal(await UserModel.exists({ _id: owner }), null);
    assert.equal(await SessionModel.countDocuments({ user: owner }), 0);
    assert.equal(await CustomerDocumentModel.countDocuments({ owner }), 0);
    await assert.rejects(stat(aliceDoc.file), { code: 'ENOENT' });
    assert.equal(await ContactMessageModel.countDocuments({ owner }), 0);
    assert.equal(await NotificationModel.countDocuments({ user: owner }), 0);
    assert.equal(await PushSubscriptionModel.countDocuments({ user: owner }), 0);
    assert.equal(await ReviewMessageModel.countDocuments({ owner }), 0);

    // Without a quotation: gone with its history.
    assert.equal(await ReviewRequestModel.exists({ _id: plain }), null);
    assert.equal(await ReviewEventModel.countDocuments({ request: plain }), 0);

    // With a quotation: the business record stays, without the customer's personal details.
    const kept = (await ReviewRequestModel.collection.findOne({ _id: quoted }))!;
    assert.equal(kept.profile.fullName, 'عميل محذوف');
    assert.equal(kept.profile.phone, '-');
    assert.equal(kept.profile.companyName, undefined);
    assert.equal(kept.description, '');
    assert.ok(kept.customerDeletedAt instanceof Date);
    assert.equal(kept.documents[0].removedName, 'مستند محذوف');
    assert.equal(kept.documents[0].note, undefined);
    assert.ok(kept.documents[0].removedAt instanceof Date);
    const offer = (await ReviewOfferModel.collection.findOne({ request: quoted }))!;
    assert.equal(offer.amount, 1500);
    assert.equal(offer.decision.value, 'rejected');
    assert.equal(offer.decision.reason, undefined);
    const event = (await ReviewEventModel.collection.findOne({ request: quoted }))!;
    assert.equal(event.data.fileName, undefined);

    // Bob is untouched.
    const bobOwner = new Types.ObjectId(bob.userId);
    assert.ok(await UserModel.exists({ _id: bobOwner }));
    assert.equal(await CustomerDocumentModel.countDocuments({ owner: bobOwner }), 1);
    await stat(bobDoc.file);
    assert.equal(await ReviewRequestModel.countDocuments({ owner: bobOwner }), 2);
    assert.equal(await ReviewMessageModel.countDocuments({ owner: bobOwner }), 2);
    assert.equal(await ContactMessageModel.countDocuments({ owner: bobOwner }), 1);
    assert.ok((await NotificationModel.countDocuments({ user: bobOwner })) >= 1);
    assert.equal(await PushSubscriptionModel.countDocuments({ user: bobOwner }), 1);
    assert.equal((await ReviewRequestModel.collection.findOne({ _id: bobRequests.quoted }))!.profile.fullName, 'محمد أحمد علي');
    assert.equal((await call('/api/auth/me', { as: bob.session })).status, 200);
  });

  it('the deleted account cannot be used again', async () => {
    // Its own account, so this does not depend on the test above.
    const carol = await account('carol-delete@example.com', '01012350004');
    assert.equal((await call('/api/auth/me', { as: carol.session })).status, 200);
    assert.equal((await remove(carol.session)).status, 200);

    assert.equal((await call('/api/auth/me', { as: carol.session })).status, 401);
    assert.equal((await remove(carol.session)).status, 401);
    assert.equal((await call('/api/auth/refresh', { body: { refreshToken: carol.session.refreshToken } })).status, 401);
    const login = await call('/api/auth/login', { body: { identifier: 'carol-delete@example.com', password: PASSWORD } });
    assert.equal(login.status, 401);
  });

  it('refuses admin accounts', async () => {
    const admin = await account('admin-delete@example.com', '01012350003');
    await UserModel.updateOne({ _id: admin.userId }, { $set: { role: 'admin' } });
    const result = await remove(admin.session);
    assert.equal(result.status, 403);
    assert.equal(result.json.code, 'ADMIN_ACCOUNT_DELETION_FORBIDDEN');
    assert.ok(await UserModel.exists({ _id: admin.userId }));
  });
});
