/**
 * Contact system integration tests ("تواصل معانا"): contact details and social links, the contact
 * form (guests and customers), conversations and replies, isolation between customers, and the
 * admin / customer notifications with their deep links. Throwaway in-memory MongoDB; the real
 * backend/.env and database are never read; emails go to a temporary dev outbox.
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
  MONGO_URI: replSet.getUri('dqa-contact-test'),
  WEB_URL: 'https://dqaaccounting.com',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdefghijklmnop',
  OTP_HASH_SECRET: 'test-otp-secret-0123456789abcdefghijklmnopqrstu',
  SMTP_HOST: '',
  EMAIL_DEV_OUTBOX_DIR: outbox,
  DOCUMENTS_DIR: join(outbox, 'documents'),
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


const { NotificationModel } = await import('../src/modules/notifications/notification.model.js');
const { ServiceModel } = await import('../src/modules/catalog/service.model.js');
const { ReviewRequestModel } = await import('../src/modules/reviews/review-request.model.js');
const { ContactMessageModel } = await import('../src/modules/contact/contact.model.js');

type Account = Awaited<ReturnType<typeof account>>;
let keys = 0;
const form = (extra: Record<string, unknown> = {}) => ({
  clientKey: `contact-key-${++keys}`,
  name: 'سارة أحمد محمود',
  phone: '01098765432',
  message: 'محتاجة أعرف تفاصيل تأسيس شركة جديدة',
  ...extra,
});

/** Notifications are created after the response: wait for the expected one. */
async function notificationOf(userId: string, type: string, count = 1) {
  const deadline = Date.now() + 4000;
  for (;;) {
    const found = await NotificationModel.find({ user: userId, type }).sort({ _id: -1 }).lean();
    if (found.length >= count) return found[0] as any;
    if (Date.now() > deadline) throw new Error(`no ${type} notification #${count}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

describe('contact system', () => {
  let admin: Account;
  let admin2: Account;
  let alice: Account;
  let bob: Account;
  let serviceId = '';

  before(async () => {
    admin = await account('admin-contact@example.com', '01012340011');
    admin2 = await account('admin2-contact@example.com', '01012340012');
    alice = await account('alice-contact@example.com', '01012340013');
    bob = await account('bob-contact@example.com', '01012340014');
    await UserModel.updateMany({ _id: { $in: [admin.userId, admin2.userId] } }, { $set: { role: 'admin' } });
    const service = await ServiceModel.create({ title: 'إدارة ملف التأمينات', slug: 'social-insurance', isActive: true, order: 0 } as any);
    serviceId = service._id.toString();
  });

  describe('contact details', () => {
    const settings = {
      expectedRevision: 0,
      emails: [{ label: '', value: 'Info@Example.com', isVisible: true }],
      phones: [
        { label: 'الخط الساخن', value: '١٦١٢٣', isVisible: true },
        { label: 'داخلي', value: '02 2345 6789', isVisible: false },
      ],
      whatsapp: [{ label: '', value: '01012345678', isVisible: true }],
      address: { text: 'القاهرة', mapUrl: 'https://maps.example.com/x', isVisible: true },
      socialLinks: [
        { label: 'فيسبوك', icon: 'facebook', url: 'https://facebook.com/dqa', isVisible: true },
        { label: 'تيك توك', icon: 'tiktok', url: 'https://tiktok.com/@dqa', isVisible: false },
      ],
    };

    it('is empty until an admin fills it', async () => {
      const { status, json } = await call('/api/contact');
      assert.equal(status, 200);
      assert.deepEqual(json.data.phones, []);
      assert.deepEqual(json.data.socialLinks, []);
      assert.equal(json.data.address, null);
      assert.equal(json.data.topics.some((topic: { value: string }) => topic.value === 'consultation'), true);
    });

    it('only admins read or change the settings', async () => {
      assert.equal((await call('/api/admin/contact/settings')).status, 401);
      assert.equal((await call('/api/admin/contact/settings', { as: alice.session })).status, 403);
      assert.equal((await call('/api/admin/contact/settings', { method: 'PUT', as: alice.session, body: settings })).status, 403);
    });

    it('saves them, shows only visible entries, and refuses an outdated save', async () => {
      const saved = await call('/api/admin/contact/settings', { method: 'PUT', as: admin.session, body: settings });
      assert.equal(saved.status, 200, JSON.stringify(saved.json));
      assert.equal(saved.json.data.settings.revision, 1);
      assert.equal(saved.json.data.settings.phones.length, 2);

      const { json } = await call('/api/contact');
      assert.deepEqual(json.data.phones.map((p: any) => [p.value, p.href]), [['16123', 'tel:16123']]);
      assert.equal(json.data.whatsapp[0].href, 'https://wa.me/201012345678');
      assert.equal(json.data.emails[0].href, 'mailto:info@example.com');
      assert.deepEqual(json.data.socialLinks.map((s: any) => s.icon), ['facebook']);
      assert.equal(json.data.address.text, 'القاهرة');

      const stale = await call('/api/admin/contact/settings', { method: 'PUT', as: admin2.session, body: settings });
      assert.equal(stale.status, 409);
      assert.equal(stale.json.code, 'CONTACT_SETTINGS_CHANGED');
    });

    it('rejects unsafe links, unknown icons and invalid numbers', async () => {
      const put = (patch: object) => call('/api/admin/contact/settings', { method: 'PUT', as: admin.session, body: { ...settings, expectedRevision: 1, ...patch } });
      const link = settings.socialLinks[0]!;
      assert.equal((await put({ socialLinks: [{ ...link, url: 'javascript:alert(1)' }] })).status, 422);
      assert.equal((await put({ socialLinks: [{ ...link, icon: 'skull' }] })).status, 422);
      assert.equal((await put({ whatsapp: [{ label: '', value: '16123', isVisible: true }] })).status, 422);
      assert.equal((await put({ emails: [{ label: '', value: 'nope', isVisible: true }] })).status, 422);
    });
  });

  describe('contact form', () => {
    it('accepts a guest, stores the message once and notifies every admin with a deep link', async () => {
      const body = form({ topic: 'consultation', email: 'Guest@Example.com' });
      const first = await call('/api/contact/messages', { body });
      assert.equal(first.status, 201, JSON.stringify(first.json));
      assert.match(first.json.data.message.number, /^MSG-\d{4}-\d{5}$/);
      assert.equal(first.json.data.message.id, undefined);
      const again = await call('/api/contact/messages', { body });
      assert.equal(again.status, 200);
      assert.equal(again.json.data.message.number, first.json.data.message.number);

      const list = await call('/api/admin/contact/messages?search=' + first.json.data.message.number, { as: admin.session });
      assert.equal(list.json.data.total, 1);
      const id = list.json.data.items[0].id;
      for (const user of [admin, admin2]) {
        const notification = await notificationOf(user.userId, 'contact_message_submitted');
        assert.equal(notification.destination.screen, 'admin-contact-message');
        assert.equal(notification.destination.params.id, id);
        assert.deepEqual(notification.platforms, ['web']);
        assert.match(notification.body, /سارة أحمد محمود/);
        assert.match(notification.body, /بتاريخ/);
        assert.match(notification.body, /حجز استشارة/);
      }
      assert.equal(await NotificationModel.countDocuments({ user: { $in: [alice.userId, bob.userId] }, category: 'contact' }), 0);
    });

    it("the app Home call-back form is for signed-in customers only; the contact form stays open to guests", async () => {
      const carol = await account('carol-contact@example.com', '01012340019');
      const before = await NotificationModel.countDocuments({ user: admin.userId, type: 'contact_message_submitted' });
      const since = new Date();
      const callback = form({ message: 'طلب تواصل — نوع الاستفسار: تأسيس شركة' });
      const guest = await call('/api/contact/callback-requests', { body: callback });
      assert.equal(guest.status, 401);
      assert.equal(guest.json.code, 'AUTH_REQUIRED');

      const sent = await call('/api/contact/callback-requests', { body: callback, as: carol.session });
      assert.equal(sent.status, 201, JSON.stringify(sent.json));
      assert.ok(sent.json.data.message.id, 'saved as one of her conversations');
      assert.equal((await call('/api/contact/callback-requests', { body: callback, as: carol.session })).status, 200, 'sent once per clientKey');
      const own = (await call('/api/contact/messages', { as: carol.session })).json.data.items;
      assert.ok(own.some((item: any) => item.id === sent.json.data.message.id));
      assert.equal((await call('/api/contact/callback-requests', { body: form({ name: '1', phone: '5', message: 'x' }), as: carol.session })).status, 422);

      // Installed app builds post the Home form to /messages: a guest is refused there too.
      for (const message of ['طلب تواصل من الصفحة الرئيسية للتطبيق', 'طلب تواصل — نوع الاستفسار: فحص ضريبي']) {
        const old = await call('/api/contact/messages', { body: form({ message }) });
        assert.equal(old.status, 401, message);
        assert.equal(old.json.code, 'AUTH_REQUIRED');
        assert.equal((await call('/api/contact/messages', { body: form({ message }), as: carol.session })).status, 201, 'signed in: accepted');
      }
      // Anything else a guest writes in the contact form is still accepted.
      const other = await call('/api/contact/messages', { body: form({ message: 'عايز طلب تواصل بخصوص تأسيس شركة' }) });
      assert.equal(other.status, 201);

      // Leave the other tests' counters as they were: the 4 messages saved here (call-back, two
      // signed-in /messages, one guest) and the admin notifications they create after answering.
      await notificationOf(admin.userId, 'contact_message_submitted', before + 4);
      await notificationOf(admin2.userId, 'contact_message_submitted', before + 4);
      await NotificationModel.deleteMany({ type: 'contact_message_submitted', createdAt: { $gte: since } });
      await ContactMessageModel.deleteMany({ $or: [{ owner: carol.userId }, { number: other.json.data.message.number }] });
    });

    it('validates the fields and never accepts an owner or a status', async () => {
      const bad = await call('/api/contact/messages', { body: form({ name: '123', phone: '555', message: 'x' }) });
      assert.equal(bad.status, 422);
      assert.deepEqual(Object.keys(bad.json.errors ?? {}).sort(), ['message', 'name', 'phone']);
      assert.equal((await call('/api/contact/messages', { body: form({ owner: alice.userId }) })).status, 400);
      assert.equal((await call('/api/contact/messages', { body: form({ status: 'replied' }) })).status, 400);
      assert.equal((await call('/api/contact/messages', { body: form({ topic: 'service' }) })).status, 422);
      assert.equal((await call('/api/contact/messages', { body: form({ serviceId: 'a'.repeat(24) }) })).status, 422);
    });
  });

  describe('conversation', () => {
    let id = '';
    const replyTo = (body: unknown, as = admin.session) => call(`/api/admin/contact/messages/${id}/replies`, { as, body });

    it('a service request carries the service', async () => {
      const sent = await call('/api/contact/messages', { as: alice.session, body: form({ serviceId }) });
      assert.equal(sent.status, 201, JSON.stringify(sent.json));
      id = sent.json.data.message.id;
      const own = await call(`/api/contact/messages/${id}`, { as: alice.session });
      assert.equal(own.json.data.message.service.title, 'إدارة ملف التأمينات');
      assert.equal(own.json.data.message.status, 'new');
      const notification = await notificationOf(admin.userId, 'contact_message_submitted', 2);
      assert.equal(notification.title, 'طلب خدمة جديد');
      assert.match(notification.body, /إدارة ملف التأمينات/);
      assert.equal(notification.destination.params.id, id);
    });

    it('is private to its owner and the admins', async () => {
      assert.equal((await call(`/api/contact/messages/${id}`)).status, 401);
      assert.equal((await call(`/api/contact/messages/${id}`, { as: bob.session })).status, 404);
      assert.equal((await call(`/api/contact/messages/${id}/replies`, { as: bob.session, body: { body: 'رسالة' } })).status, 404);
      assert.equal((await call('/api/contact/messages', { as: bob.session })).json.data.total, 0);
      assert.equal((await call(`/api/admin/contact/messages/${id}`, { as: bob.session })).status, 403);
      assert.equal((await replyTo({ body: 'رد مزيف' }, bob.session)).status, 403);
    });

    it('an admin reply is stored and opens the conversation by default', async () => {
      const replied = await replyTo({ body: 'أهلاً بك، سنتواصل معك اليوم.' });
      assert.equal(replied.status, 201, JSON.stringify(replied.json));
      assert.equal(replied.json.data.message.status, 'replied');
      assert.equal(replied.json.data.message.replyChannel, 'in_app');
      const notification = await notificationOf(alice.userId, 'contact_reply');
      assert.equal(notification.destination.screen, 'contact-message');
      assert.equal(notification.destination.params.id, id);
      const own = await call(`/api/contact/messages/${id}`, { as: alice.session });
      assert.equal(own.json.data.message.messages.length, 2);
      assert.equal(own.json.data.message.messages[1].author, 'team');
      assert.equal(JSON.stringify(own.json).includes(admin.userId), false);
    });

    it('a customer reply reopens it and notifies the admins with the exact conversation', async () => {
      const answer = await call(`/api/contact/messages/${id}/replies`, { as: alice.session, body: { body: 'شكراً، في انتظاركم' } });
      assert.equal(answer.status, 201);
      assert.equal(answer.json.data.message.status, 'in_progress');
      const notification = await notificationOf(admin2.userId, 'contact_customer_replied');
      assert.equal(notification.destination.screen, 'admin-contact-message');
      assert.equal(notification.destination.params.id, id);
    });

    it('a reply can lead to a chosen page', async () => {
      await replyTo({ body: 'ارفع المستندات من فضلك', destination: { screen: 'documents-upload' } });
      assert.equal((await notificationOf(alice.userId, 'contact_reply', 2)).destination.screen, 'documents-upload');
      const service = await replyTo({ body: 'تفاصيل الخدمة', destination: { screen: 'service', serviceId } });
      assert.match(service.json.data.message.messages.at(-1).destination.label, /إدارة ملف التأمينات/);
      const notification = await notificationOf(alice.userId, 'contact_reply', 3);
      assert.deepEqual(notification.destination, { screen: 'service', params: { serviceId, path: 'social-insurance' } });
    });

    it("links only the customer's own review request on the website and in the app", async () => {
      const request = (owner: string, number: string) =>
        ReviewRequestModel.collection.insertOne({
          number, owner: new mongoose.Types.ObjectId(owner), clientKey: number, status: 'submitted', documents: [],
          profile: { fullName: 'عميل' }, createdAt: new Date(),
        } as any);
      const mine = await request(alice.userId, 'DQA-2026-90001');
      const other = await request(bob.userId, 'DQA-2026-90002');
      const refused = await replyTo({ body: 'تابع طلبك', destination: { screen: 'review-request', requestId: other.insertedId.toString() } });
      assert.equal(refused.status, 422);
      const ok = await replyTo({ body: 'تابع طلبك', destination: { screen: 'review-request', requestId: mine.insertedId.toString() } });
      assert.equal(ok.status, 201, JSON.stringify(ok.json));
      const notification = await notificationOf(alice.userId, 'contact_reply', 4);
      assert.equal(notification.destination.screen, 'review-request');
      assert.equal(notification.destination.params.id, mine.insertedId.toString());
    });

    it('filters, counts, changes status and deletes', async () => {
      const list = await call('/api/admin/contact/messages?status=replied', { as: admin.session });
      assert.equal(list.json.data.total, 1);
      assert.equal(list.json.data.counters.byStatus.new, 1);
      const changed = await call(`/api/admin/contact/messages/${id}/status`, { method: 'PATCH', as: admin.session, body: { status: 'in_progress' } });
      assert.equal(changed.json.data.message.status, 'in_progress');
      assert.equal((await call(`/api/admin/contact/messages/${id}`, { method: 'DELETE', as: admin.session })).status, 200);
      assert.equal((await call(`/api/contact/messages/${id}`, { as: alice.session })).status, 404);
    });

    it('a reply to a guest is emailed, and cannot carry a destination', async () => {
      const list = await call('/api/admin/contact/messages', { as: admin.session });
      const guest = list.json.data.items.find((item: any) => !item.customer.registered);
      const url = `/api/admin/contact/messages/${guest.id}/replies`;
      assert.equal((await call(url, { as: admin.session, body: { body: 'أهلاً', destination: { screen: 'documents-upload' } } })).status, 422);
      const replied = await call(url, { as: admin.session, body: { body: 'ميعادك <بكرة>' } });
      assert.equal(replied.json.data.message.messages.at(-1).emailDelivery, 'sent');
      const file = (await readdir(outbox)).find((name) => name.includes('contact_reply'))!;
      const mail = JSON.parse(await readFile(join(outbox, file), 'utf8')) as { to: string; html: string };
      assert.equal(mail.to, 'guest@example.com');
      assert.equal(mail.html.includes('ميعادك &lt;بكرة&gt;'), true);
    });
  });

  it('a document upload notifies the admins once per batch and leads to its customer', async () => {
    const upload = async () => {
      const body = new FormData();
      body.append('name', 'السجل التجاري');
      body.append('category', 'legal');
      body.append('file', new Blob([Buffer.from('%PDF-1.4\n%test\n%%EOF')], { type: 'application/pdf' }), 'record.pdf');
      const response = await fetch(`${baseUrl}/api/documents`, { method: 'POST', headers: { 'X-DQA-Client': 'mobile', Authorization: `Bearer ${alice.session.token}` }, body });
      const json = (await response.json()) as any;
      assert.equal(response.status, 201, JSON.stringify(json));
      return json.data.document.id as string;
    };
    const documentId = await upload();
    const notification = await notificationOf(admin.userId, 'documents_uploaded');
    assert.equal(notification.destination.screen, 'admin-documents');
    assert.equal(notification.destination.params.id, documentId);
    assert.match(notification.body, /محمد أحمد علي/);
    const customer = await call(`/api/admin/documents/${documentId}/customer`, { as: admin.session });
    assert.equal(customer.json.data.customer.email, 'alice-contact@example.com');
    assert.equal((await call(`/api/admin/documents/${documentId}/customer`, { as: alice.session })).status, 403);

    await upload();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(await NotificationModel.countDocuments({ user: admin.userId, type: 'documents_uploaded' }), 1);
    // Once it was read, the next upload is announced again.
    await NotificationModel.updateMany({ user: admin.userId }, { $set: { readAt: new Date() } });
    await upload();
    await notificationOf(admin.userId, 'documents_uploaded', 2);
  });
});
