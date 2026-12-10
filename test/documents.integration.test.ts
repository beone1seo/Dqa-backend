/**
 * Customer documents integration tests, against a throwaway in-memory MongoDB replica set and a
 * temporary private documents folder. The real backend/.env, database and storage are never read or
 * touched; emails go to a temporary dev outbox.
 *
 * Covers strict customer isolation (another customer's document id behaves like a missing one for
 * read, file, rename and delete), ownership that cannot be set or changed by the client, content-based
 * file type checks, counts, file clean-up on delete, and admin-only access to the admin endpoints.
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
  MONGO_URI: replSet.getUri('dqa-documents-test'),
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

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await Promise.all([UserModel.init(), CustomerDocumentModel.init()]);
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

const upload = (as: Session, name = 'البطاقة الضريبية', file = { bytes: PDF, name: 'البطاقة.pdf', type: 'application/pdf' }) =>
  call('/api/documents', { as, form: uploadForm({ name, category: 'tax' }, file) });

describe('customer documents', () => {
  let alice: { session: Session; userId: string };
  let bob: { session: Session; userId: string };
  let aliceDocId = '';

  before(async () => {
    alice = await account('alice-docs@example.com');
    bob = await account('bob-docs@example.com');
  });

  it('guests cannot use the documents API', async () => {
    assert.equal((await call('/api/documents')).status, 401);
    assert.equal((await call('/api/documents', { form: uploadForm({ name: 'x', category: 'tax' }, { bytes: PDF, name: 'a.pdf', type: 'application/pdf' }) })).status, 401);
  });

  it('uploads a PDF owned by the signed-in account, stored privately', async () => {
    const res = await upload(alice.session);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const doc = res.json!.data.document;
    aliceDocId = doc.id;
    assert.equal(doc.fileType, 'PDF');
    assert.equal(doc.originalName, 'البطاقة.pdf');
    assert.equal(doc.size, PDF.length);
    assert.equal('owner' in doc || 'storageKey' in doc || 'sha256' in doc, false, 'no internal fields in responses');

    const stored = await CustomerDocumentModel.findById(aliceDocId).select('+storageKey').lean();
    assert.equal(stored!.owner.toString(), alice.userId);
    assert.ok(stored!.storageKey.startsWith(`${alice.userId}/`));
    assert.ok((await stat(join(documentsDir, stored!.storageKey))).isFile());
    assert.equal((await readdir(uploadsDir)).length, 0, 'nothing written to the public uploads folder');
    assert.equal((await call(`/uploads/${stored!.storageKey}`)).status, 404, 'not reachable through /uploads');
  });

  it('another customer cannot see, download, rename or delete it (same answer as a missing id)', async () => {
    const missing = '0123456789abcdef01234567';
    for (const id of [aliceDocId, missing]) {
      for (const [method, path, body] of [
        ['GET', `/api/documents/${id}`, undefined],
        ['GET', `/api/documents/${id}/file`, undefined],
        ['PATCH', `/api/documents/${id}`, { name: 'مسروق' }],
        ['DELETE', `/api/documents/${id}`, undefined],
      ] as const) {
        const res = await call(path, { method, body, as: bob.session });
        assert.equal(res.status, 404, `${method} ${path}`);
        assert.equal(res.json!.code, 'DOCUMENT_NOT_FOUND');
      }
    }
    const list = await call('/api/documents', { as: bob.session });
    assert.equal(list.json!.data.total, 0);
    assert.equal((await call('/api/documents/summary', { as: bob.session })).json!.data.total, 0);
    const still = await CustomerDocumentModel.findById(aliceDocId).lean();
    assert.equal(still!.name, 'البطاقة الضريبية');
  });

  it('the owner reads the file and the counts', async () => {
    const file = await call(`/api/documents/${aliceDocId}/file?disposition=inline`, { as: alice.session });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'application/pdf');
    assert.match(file.headers.get('cache-control') ?? '', /no-store/);
    assert.ok(file.bytes.equals(PDF));

    const summary = await call('/api/documents/summary', { as: alice.session });
    assert.equal(summary.json!.data.total, 1);
    assert.equal(summary.json!.data.byCategory.tax, 1);
  });

  it('searches by name as plain text (owner scoped) and reports the bytes used', async () => {
    const summary = await call('/api/documents/summary', { as: alice.session });
    assert.equal(summary.json!.data.totalBytes, PDF.length);
    const found = await call(`/api/documents?search=${encodeURIComponent('الضريبية')}`, { as: alice.session });
    assert.equal(found.json!.data.total, 1);
    // Regular-expression characters are matched literally, not interpreted.
    assert.equal((await call('/api/documents?search=.*', { as: alice.session })).json!.data.total, 0);
    assert.equal((await call(`/api/documents?search=${encodeURIComponent('الضريبية')}`, { as: bob.session })).json!.data.total, 0);
  });

  it('the website client (X-DQA-Client: web) cannot delete another customer document either', async () => {
    const res = await fetch(`${baseUrl}/api/documents/${aliceDocId}`, { method: 'DELETE', headers: { 'X-DQA-Client': 'web', Authorization: `Bearer ${bob.session!.token}` } });
    assert.equal(res.status, 404);
    assert.ok(await CustomerDocumentModel.exists({ _id: aliceDocId }));
  });

  it('the owner cannot be set on upload or changed on update', async () => {
    const withOwner = await call('/api/documents', {
      as: alice.session,
      form: uploadForm({ name: 'مستند', category: 'tax', owner: bob.userId }, { bytes: PDF, name: 'a.pdf', type: 'application/pdf' }),
    });
    assert.ok([400, 422].includes(withOwner.status), `upload with owner: ${withOwner.status}`);

    const patch = await call(`/api/documents/${aliceDocId}`, { method: 'PATCH', body: { name: 'اسم جديد', owner: bob.userId }, as: alice.session });
    assert.equal(patch.status, 400);
    const renamed = await call(`/api/documents/${aliceDocId}`, { method: 'PATCH', body: { name: 'اسم جديد' }, as: alice.session });
    assert.equal(renamed.status, 200);
    const stored = await CustomerDocumentModel.findById(aliceDocId).lean();
    assert.equal(stored!.owner.toString(), alice.userId);
    assert.equal(stored!.name, 'اسم جديد');
  });

  it('checks the real file type and the size limit', async () => {
    const fake = await upload(alice.session, 'ملف مزيف', { bytes: Buffer.from('<html><script>alert(1)</script>'), name: 'x.pdf', type: 'application/pdf' });
    assert.equal(fake.status, 422);
    const mismatch = await upload(alice.session, 'صورة', { bytes: PNG, name: 'photo.pdf', type: 'application/pdf' });
    assert.equal(mismatch.status, 422);
    const png = await upload(alice.session, 'صورة', { bytes: PNG, name: 'photo.png', type: 'image/png' });
    assert.equal(png.status, 201);
    const big = await upload(alice.session, 'كبير', { bytes: Buffer.concat([PDF, Buffer.alloc(1024 * 1024 + 1)]), name: 'big.pdf', type: 'application/pdf' });
    assert.equal(big.status, 413);
    assert.equal(await CustomerDocumentModel.countDocuments({ owner: alice.userId }), 2);
  });

  it('deleting removes the record and the file', async () => {
    const stored = await CustomerDocumentModel.findById(aliceDocId).select('+storageKey').lean();
    const res = await call(`/api/documents/${aliceDocId}`, { method: 'DELETE', as: alice.session });
    assert.equal(res.status, 200);
    assert.equal(await CustomerDocumentModel.exists({ _id: aliceDocId }), null);
    await assert.rejects(stat(join(documentsDir, stored!.storageKey)));
  });

  it('admin endpoints: 403 for customers; admins see every customer with database counts', async () => {
    for (const path of ['/api/admin/documents/summary', '/api/admin/documents/customers', `/api/admin/documents/${aliceDocId}/file`]) {
      assert.equal((await call(path, { as: alice.session })).status, 403, path);
    }
    const admin = await account('admin-docs@example.com');
    await UserModel.updateOne({ _id: admin.userId }, { $set: { role: 'admin' } });

    const summary = await call('/api/admin/documents/summary', { as: admin.session });
    assert.equal(summary.status, 200);
    assert.equal(summary.json!.data.totalCustomers, 2);
    assert.equal(summary.json!.data.totalDocuments, 1);

    const customers = await call('/api/admin/documents/customers?sort=documents', { as: admin.session });
    assert.equal(customers.json!.data.items[0].email, 'alice-docs@example.com');
    assert.equal(customers.json!.data.items[0].documentsCount, 1);

    const docs = await call('/api/admin/documents/customers/documents?email=alice-docs@example.com', { as: admin.session });
    assert.equal(docs.json!.data.items.length, 1);
    assert.equal(docs.json!.data.items[0].owner.email, 'alice-docs@example.com');
    const file = await call(`/api/admin/documents/${docs.json!.data.items[0].id}/file`, { as: admin.session });
    assert.equal(file.status, 200);
    assert.ok(file.bytes.equals(PNG));
  });
});
