/**
 * Review requests integration tests, against a throwaway in-memory MongoDB replica set and a
 * temporary private documents folder. The real backend/.env, database and storage are never read or
 * touched; emails go to a temporary dev outbox.
 *
 * Covers: customer isolation (requests, documents, offers, files), idempotent submission, document
 * locking, the status workflow enforced on the server, internal notes never reaching customers,
 * customer-visible DQA files, quotation versioning and decisions, and duplicate-free notifications.
 *
 * Run: npm test
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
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
  MONGO_URI: replSet.getUri('dqa-reviews-test'),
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
const { CustomerDocumentModel } = await import('../src/modules/documents/document.model.js');
const { UserModel } = await import('../src/modules/users/user.model.js');
const { NotificationModel } = await import('../src/modules/notifications/notification.model.js');
const { ReviewRequestModel } = await import('../src/modules/reviews/review-request.model.js');
const { ServiceModel } = await import('../src/modules/catalog/service.model.js');

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await Promise.all([UserModel.init(), CustomerDocumentModel.init(), NotificationModel.init(), ReviewRequestModel.init()]);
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
      phone: `0101234${String(6000 + phoneSeq)}`,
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

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

function uploadForm(fields: Record<string, string>, file?: { bytes: Buffer; name: string; type: string }) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  if (file) form.append('file', new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
  return form;
}

const upload = async (as: Session, name = 'البطاقة الضريبية'): Promise<string> => {
  const result = await call('/api/documents', { as, form: uploadForm({ name, category: 'tax', docType: 'tax_card' }, { bytes: PDF, name: 'card.pdf', type: 'application/pdf' }) });
  assert.equal(result.status, 201, JSON.stringify(result.json));
  return result.json!.data.document.id;
};

const PROFILE = { fullName: 'محمد أحمد علي', companyRole: 'owner', phone: '01012345678', governorate: 'القاهرة', legalEntity: 'llc' };

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('review requests', () => {
  let alice: Awaited<ReturnType<typeof account>>;
  let bob: Awaited<ReturnType<typeof account>>;
  let admin: Awaited<ReturnType<typeof account>>;
  let aliceDocs: string[] = [];
  let bobDoc = '';
  let requestId = '';

  before(async () => {
    alice = await account('alice-reviews@example.com');
    bob = await account('bob-reviews@example.com');
    admin = await account('admin-reviews@example.com');
    await UserModel.updateOne({ _id: admin.userId }, { $set: { role: 'admin' } });
    aliceDocs = [await upload(alice.session, 'السجل التجاري'), await upload(alice.session, 'نموذج 19'), await upload(alice.session, 'مستند عام')];
    bobDoc = await upload(bob.session);
  });

  it('requires a signed-in customer', async () => {
    assert.equal((await call('/api/review-requests')).status, 401);
    assert.equal((await call('/api/review-requests', { body: {} })).status, 401);
  });

  it('a general upload creates no review request and no review notification', async () => {
    assert.equal(await ReviewRequestModel.countDocuments({ owner: alice.userId }), 0);
    await settle();
    assert.equal(await NotificationModel.countDocuments({ user: alice.userId, type: { $regex: '^review_request_' } }), 0);
  });

  it('creates a request once per clientKey, only with the customer own documents', async () => {
    const body = {
      clientKey: 'alice-key-0001',
      description: 'مراجعة مجانية',
      contactPreference: 'whatsapp',
      profile: PROFILE,
      documents: [{ id: aliceDocs[0], note: 'سارية' }, { id: aliceDocs[1] }],
    };
    // Another customer's document: same answer as a missing one.
    const foreign = await call('/api/review-requests', { as: alice.session, body: { ...body, clientKey: 'alice-key-foreign', documents: [{ id: bobDoc }] } });
    assert.equal(foreign.status, 404);
    assert.equal(foreign.json?.code, 'DOCUMENT_NOT_FOUND');
    // No owner / status fields accepted from the client.
    const forged = await call('/api/review-requests', { as: alice.session, body: { ...body, clientKey: 'alice-key-forged', status: 'accepted', owner: bob.userId } });
    assert.ok([400, 422].includes(forged.status), String(forged.status));

    const created = await call('/api/review-requests', { as: alice.session, body });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    requestId = created.json!.data.request.id;
    assert.match(created.json!.data.request.number, /^DQA-\d{4}-\d{5}$/);
    assert.equal(created.json!.data.request.status, 'submitted');

    const again = await call('/api/review-requests', { as: alice.session, body });
    assert.equal(again.status, 200);
    assert.equal(again.json!.data.request.id, requestId);
    assert.equal(await ReviewRequestModel.countDocuments({ owner: alice.userId }), 1);

    await settle();
    assert.equal(await NotificationModel.countDocuments({ user: alice.userId, type: 'review_request_submitted' }), 1);
    assert.equal(await NotificationModel.countDocuments({ user: admin.userId, type: 'review_request_submitted' }), 1);
  });

  it('isolates requests between customers', async () => {
    assert.equal((await call(`/api/review-requests/${requestId}`, { as: bob.session })).status, 404);
    assert.equal((await call(`/api/review-requests/${requestId}/messages`, { as: bob.session, body: { body: 'test' } })).status, 404);
    assert.equal((await call(`/api/review-requests/${requestId}/documents`, { as: bob.session, body: { documents: [{ id: bobDoc }] } })).status, 404);
    const bobList = await call('/api/review-requests', { as: bob.session });
    assert.equal(bobList.json!.data.total, 0);
    // Customers have no access to admin endpoints.
    assert.equal((await call('/api/admin/review-requests', { as: alice.session })).status, 403);
    assert.equal((await call(`/api/admin/review-requests/${requestId}/status`, { as: alice.session, body: { status: 'completed' } })).status, 403);
  });

  it('an attached document is not locked before the review starts; metadata stays editable', async () => {
    const rename = await call(`/api/documents/${aliceDocs[0]}`, { as: alice.session, method: 'PATCH', body: { name: 'السجل التجاري 2026' } });
    assert.equal(rename.status, 200);
    const list = await call('/api/documents', { as: alice.session });
    const attached = list.json!.data.items.find((d: { id: string }) => d.id === aliceDocs[0]);
    assert.equal(attached.locked, false);
    assert.equal(attached.requests[0].id, requestId);
    assert.equal(attached.requests[0].locksDeletion, false);
    assert.equal(attached.docType, 'tax_card');
    // A general document is deletable.
    const spare = await upload(alice.session, 'مؤقت');
    assert.equal((await call(`/api/documents/${spare}`, { as: alice.session, method: 'DELETE' })).status, 200);
  });

  it('enforces the admin status workflow and keeps internal notes away from customers', async () => {
    const skip = await call(`/api/admin/review-requests/${requestId}/status`, { as: admin.session, body: { status: 'completed' } });
    assert.equal(skip.status, 409);
    assert.equal(skip.json?.code, 'INVALID_STATUS_TRANSITION');
    const noMessage = await call(`/api/admin/review-requests/${requestId}/status`, { as: admin.session, body: { status: 'info_required' } });
    assert.equal(noMessage.status, 422);

    assert.equal((await call(`/api/admin/review-requests/${requestId}/status`, { as: admin.session, body: { status: 'under_review' } })).status, 200);
    const note = await call(`/api/admin/review-requests/${requestId}/notes`, { as: admin.session, body: { body: 'ملاحظة داخلية سرية جداً' } });
    assert.equal(note.status, 200);
    assert.equal(note.json!.data.internalNotes.length, 1);
    const info = await call(`/api/admin/review-requests/${requestId}/status`, {
      as: admin.session,
      body: { status: 'info_required', message: 'برجاء إرفاق آخر ميزانية معتمدة' },
    });
    assert.equal(info.status, 200);

    const view = await call(`/api/review-requests/${requestId}`, { as: alice.session });
    assert.equal(view.status, 200);
    const text = JSON.stringify(view.json);
    assert.ok(!text.includes('ملاحظة داخلية سرية جداً'), 'internal note leaked to the customer');
    assert.equal(view.json!.data.internalNotes, undefined);
    assert.ok(view.json!.data.timeline.every((e: { type: string }) => e.type !== 'internal_note'));
    assert.equal(view.json!.data.request.status, 'info_required');
    assert.equal(view.json!.data.messages.at(-1).kind, 'info_request');

    // The customer answers with a new document: back to "submitted".
    const reply = await call(`/api/review-requests/${requestId}/messages`, {
      as: alice.session,
      body: { body: 'تم إرفاق الميزانية', documents: [{ id: aliceDocs[2] }] },
    });
    assert.equal(reply.status, 200, JSON.stringify(reply.json));
    assert.equal(reply.json!.data.request.status, 'submitted');
    assert.equal(reply.json!.data.documents.length, 3);
    await settle();
    assert.equal(await NotificationModel.countDocuments({ user: alice.userId, type: 'review_request_info_required' }), 1);
    assert.equal(await NotificationModel.countDocuments({ user: admin.userId, type: 'review_request_customer_replied' }), 1);
  });

  it('shows DQA files to the customer only once made available', async () => {
    const form = uploadForm({ kind: 'review_report', name: 'تقرير المراجعة', customerVisible: 'false' }, { bytes: PDF, name: 'report.pdf', type: 'application/pdf' });
    const uploaded = await call(`/api/admin/review-requests/${requestId}/files`, { as: admin.session, form });
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.json));
    const fileId = uploaded.json!.data.files[0].id;

    assert.equal((await call(`/api/review-requests/${requestId}`, { as: alice.session })).json!.data.files.length, 0);
    assert.equal((await call(`/api/review-requests/${requestId}/files/${fileId}`, { as: alice.session })).status, 404);

    const shown = await call(`/api/admin/review-requests/${requestId}/files/${fileId}`, { as: admin.session, method: 'PATCH', body: { customerVisible: true } });
    assert.equal(shown.status, 200);
    const download = await call(`/api/review-requests/${requestId}/files/${fileId}`, { as: alice.session });
    assert.equal(download.status, 200);
    assert.ok(download.bytes.equals(PDF));
    assert.equal(download.headers.get('cache-control'), 'private, no-store');
    assert.equal((await call(`/api/review-requests/${requestId}/files/${fileId}`, { as: bob.session })).status, 404);

    // Hiding and showing again does not notify twice.
    await call(`/api/admin/review-requests/${requestId}/files/${fileId}`, { as: admin.session, method: 'PATCH', body: { customerVisible: false } });
    await call(`/api/admin/review-requests/${requestId}/files/${fileId}`, { as: admin.session, method: 'PATCH', body: { customerVisible: true } });
    await settle();
    assert.equal(await NotificationModel.countDocuments({ user: alice.userId, type: 'review_request_deliverable_added' }), 1);
  });

  it('versions quotations and lets only the customer decide on the latest one', async () => {
    const offer = { amount: 7500, scope: 'اعتماد ميزانية لغرض الضرائب', includedServices: ['مراجعة القوائم'], governmentFees: { included: false, note: 'الرسوم الحكومية تُسدد منفصلة' } };
    const tooEarly = await call(`/api/admin/review-requests/${requestId}/offers`, { as: admin.session, body: offer });
    assert.equal(tooEarly.status, 409);

    await call(`/api/admin/review-requests/${requestId}/status`, { as: admin.session, body: { status: 'under_review' } });
    const v1 = await call(`/api/admin/review-requests/${requestId}/offers`, { as: admin.session, body: offer });
    assert.equal(v1.status, 200, JSON.stringify(v1.json));
    const v2 = await call(`/api/admin/review-requests/${requestId}/offers`, { as: admin.session, body: { ...offer, amount: 9000 } });
    assert.equal(v2.status, 200);

    const view = await call(`/api/review-requests/${requestId}`, { as: alice.session });
    const [latest, first] = view.json!.data.offers;
    assert.equal(view.json!.data.offers.length, 2);
    assert.equal(latest.version, 2);
    assert.equal(latest.amount, 9000);
    assert.equal(first.status, 'superseded');
    assert.equal(view.json!.data.request.actions.canDecideOffer, true);

    assert.equal((await call(`/api/review-requests/${requestId}/offers/${first.id}/accept`, { as: alice.session, body: {} })).status, 409);
    assert.equal((await call(`/api/review-requests/${requestId}/offers/${latest.id}/accept`, { as: bob.session, body: {} })).status, 404);
    const accepted = await call(`/api/review-requests/${requestId}/offers/${latest.id}/accept`, { as: alice.session, body: {} });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    assert.equal(accepted.json!.data.request.status, 'accepted');
    assert.equal(accepted.json!.data.offers[0].decision.value, 'accepted');
    // Deciding twice is refused.
    assert.equal((await call(`/api/review-requests/${requestId}/offers/${latest.id}/reject`, { as: alice.session, body: {} })).status, 409);

    const done = await call(`/api/admin/review-requests/${requestId}/status`, { as: admin.session, body: { status: 'completed' } });
    assert.equal(done.status, 200);
    const events = await call(`/api/admin/review-requests/${requestId}/events?limit=100`, { as: admin.session });
    const types = events.json!.data.items.map((e: { type: string }) => e.type);
    for (const type of ['created', 'status_changed', 'internal_note', 'info_requested', 'customer_message', 'offer_sent', 'offer_accepted', 'file_uploaded']) {
      assert.ok(types.includes(type), `missing audit event ${type}`);
    }
    await settle();
    assert.equal(await NotificationModel.countDocuments({ user: alice.userId, type: 'review_request_offer_sent' }), 2);
    assert.equal(await NotificationModel.countDocuments({ user: admin.userId, type: 'review_request_offer_accepted' }), 1);
    assert.equal(await NotificationModel.countDocuments({ user: alice.userId, type: 'review_request_completed' }), 1);
  });

  it('a request made from a service page uses the public catalogue id (entry point B)', async () => {
    const main = await ServiceModel.create({ slug: 'audit', title: 'المراجعة والميزانيات', order: 0 });
    await ServiceModel.create({ slug: 'annual-audit', title: 'مراجعة الميزانية السنوية', parent: main._id, ancestors: [main._id], order: 0 });
    const tree = await call('/api/services');
    assert.equal(tree.status, 200);
    const child = tree.json!.data.services.find((n: { slug: string }) => n.slug === 'audit').children[0];
    assert.match(child.id, /^[a-f0-9]{24}$/);
    const created = await call('/api/review-requests', {
      as: bob.session,
      body: { clientKey: 'bob-service-0001', serviceId: child.id, contactPreference: 'office', profile: { ...PROFILE, phone: '01098765432' }, documents: [{ id: bobDoc }] },
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json!.data.request.service.title, 'مراجعة الميزانية السنوية');
    assert.equal(created.json!.data.request.service.path, 'audit/annual-audit');
  });

  it('admin queue: search, filters and counters', async () => {
    const list = await call('/api/admin/review-requests?search=0101234&sort=oldest', { as: admin.session });
    assert.equal(list.status, 200);
    assert.ok(list.json!.data.total >= 1);
    assert.equal(list.json!.data.items[0].customer.email, 'alice-reviews@example.com');
    const filtered = await call('/api/admin/review-requests?status=submitted', { as: admin.session });
    // Only Bob's service request is still submitted (Alice's is completed).
    assert.equal(filtered.json!.data.total, 1);
    assert.ok(filtered.json!.data.items.every((r: { status: string }) => r.status === 'submitted'));
    assert.equal(list.json!.data.counters.byStatus.completed, 1);
  });
});

/**
 * Deletion rule: a document can be deleted by its owner except while at least one review request
 * using it is under_review. Leaving under_review unlocks it, returning to under_review locks it again.
 * Requests that used a deleted document keep the attachment (marked removed, with its name) and a
 * "document_removed" audit event.
 */
describe('deleting documents used by review requests', () => {
  let carol: Awaited<ReturnType<typeof account>>;
  let dave: Awaited<ReturnType<typeof account>>;
  let reviewer: Awaited<ReturnType<typeof account>>;
  let keySeq = 0;

  before(async () => {
    carol = await account('carol-lock@example.com');
    dave = await account('dave-lock@example.com');
    reviewer = await account('reviewer-lock@example.com');
    await UserModel.updateOne({ _id: reviewer.userId }, { $set: { role: 'admin' } });
  });

  const newRequest = async (documentIds: string[]) => {
    keySeq += 1;
    const res = await call('/api/review-requests', {
      as: carol.session,
      body: { clientKey: `carol-lock-${String(keySeq).padStart(4, '0')}`, contactPreference: 'call', profile: PROFILE, documents: documentIds.map((id) => ({ id })) },
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return { id: res.json!.data.request.id as string, number: res.json!.data.request.number as string };
  };
  const moveTo = async (requestId: string, status: string) => {
    const body = status === 'info_required' ? { status, message: 'برجاء استكمال المستندات المطلوبة' } : { status };
    const res = await call(`/api/admin/review-requests/${requestId}/status`, { as: reviewer.session, body });
    assert.equal(res.status, 200, JSON.stringify(res.json));
  };
  const remove = (id: string, as: Session = carol.session) => call(`/api/documents/${id}`, { as, method: 'DELETE' });
  const lockedOf = async (id: string) => (await call(`/api/documents/${id}`, { as: carol.session })).json!.data.document.locked as boolean;
  const messageOf = (result: Result) => String((result.json as { message?: string } | undefined)?.message ?? '');

  it('before the review starts (submitted) the owner can delete it; the request keeps its history', async () => {
    const doc = await upload(carol.session, 'مستند قبل المراجعة');
    const request = await newRequest([doc]);
    assert.equal(await lockedOf(doc), false);

    const del = await remove(doc);
    assert.equal(del.status, 200, JSON.stringify(del.json));
    assert.equal(await CustomerDocumentModel.exists({ _id: doc }), null);
    assert.equal((await remove(doc)).status, 404);

    const stored = await ReviewRequestModel.findById(request.id).lean();
    assert.equal(stored!.documents[0]!.removedName, 'مستند قبل المراجعة');
    assert.ok(stored!.documents[0]!.removedAt);
    const view = await call(`/api/review-requests/${request.id}`, { as: carol.session });
    assert.equal(view.status, 200);
    assert.equal(view.json!.data.request.documentCount, 0);
    assert.ok(view.json!.data.timeline.some((e: { type: string }) => e.type === 'document_removed'));
    const events = await call(`/api/admin/review-requests/${request.id}/events?limit=100`, { as: reviewer.session });
    assert.ok(events.json!.data.items.some((e: { type: string }) => e.type === 'document_removed'));
  });

  it('is locked while the request is under_review, unlocked after it leaves, and locked again when it returns', async () => {
    const doc = await upload(carol.session, 'مستند قيد المراجعة');
    const request = await newRequest([doc]);

    await moveTo(request.id, 'under_review');
    assert.equal(await lockedOf(doc), true);
    const blocked = await remove(doc);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.json?.code, 'DOCUMENT_LOCKED');
    assert.ok(messageOf(blocked).includes(request.number));
    assert.ok(await CustomerDocumentModel.exists({ _id: doc }));
    // Still readable and editable while locked.
    assert.equal((await call(`/api/documents/${doc}/file`, { as: carol.session })).status, 200);
    assert.equal((await call(`/api/documents/${doc}`, { as: carol.session, method: 'PATCH', body: { notes: 'ملاحظة' } })).status, 200);

    await moveTo(request.id, 'info_required');
    assert.equal(await lockedOf(doc), false);

    await moveTo(request.id, 'under_review');
    assert.equal(await lockedOf(doc), true);
    assert.equal((await remove(doc)).status, 409);

    await moveTo(request.id, 'reviewed');
    assert.equal(await lockedOf(doc), false);
    assert.equal((await remove(doc)).status, 200);
  });

  it('with several requests it stays locked while at least one of them is under_review', async () => {
    const doc = await upload(carol.session, 'مستند مشترك');
    const first = await newRequest([doc]);
    const second = await newRequest([doc]);

    await moveTo(first.id, 'under_review');
    assert.equal((await remove(doc)).status, 409);

    await moveTo(second.id, 'under_review');
    await moveTo(first.id, 'info_required');
    const stillLocked = await remove(doc);
    assert.equal(stillLocked.status, 409);
    assert.ok(messageOf(stillLocked).includes(second.number));

    await moveTo(second.id, 'info_required');
    const list = await call('/api/documents', { as: carol.session });
    const item = list.json!.data.items.find((d: { id: string }) => d.id === doc);
    assert.equal(item.locked, false);
    assert.equal(item.requests.length, 2);
    assert.ok(item.requests.every((r: { locksDeletion: boolean }) => !r.locksDeletion));

    assert.equal((await remove(doc)).status, 200);
    for (const request of [first, second]) {
      const stored = await ReviewRequestModel.findById(request.id).lean();
      assert.equal(stored!.documents[0]!.removedName, 'مستند مشترك');
    }
  });

  it('another customer can never delete the document, locked or not (same answer as a missing one)', async () => {
    const doc = await upload(carol.session, 'مستند خاص');
    const res = await remove(doc, dave.session);
    assert.equal(res.status, 404);
    assert.equal(res.json?.code, 'DOCUMENT_NOT_FOUND');
    assert.ok(await CustomerDocumentModel.exists({ _id: doc }));
    const request = await newRequest([doc]);
    await moveTo(request.id, 'under_review');
    assert.equal((await remove(doc, dave.session)).status, 404);
    assert.equal((await call(`/api/documents/${doc}`, { method: 'DELETE' })).status, 401);
    assert.ok(await CustomerDocumentModel.exists({ _id: doc }));
  });
});
