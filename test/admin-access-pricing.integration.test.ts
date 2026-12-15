/**
 * "السعر الاسترشادي" (sub-services and questionnaire final step) and "إدارة المسؤولين
 * والصلاحيات" (invitations, permissions, owner protection, Logs), against a throwaway in-memory
 * MongoDB (the real database is never touched).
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
  MONGO_URI: replSet.getUri('dqa-admin-access-test'),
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
const { ServiceModel } = await import('../src/modules/catalog/service.model.js');
const { PricingSectionModel, PricingSettingsModel } = await import('../src/modules/pricing/pricing.model.js');
const { ServiceFlowModel, ServiceQuestionModel } = await import('../src/modules/questionnaires/questionnaire.model.js');
const { NotificationModel } = await import('../src/modules/notifications/notification.model.js');
const access = await import('../src/modules/admin-access/admin-access.model.js');
const { migrateExistingAdmins } = await import('../src/modules/admin-access/admin-access.js');
const { decidePrice } = await import('../src/modules/questionnaires/questionnaire-pricing.js');
const { matchPolicy } = await import('../src/modules/admin-access/admin-policy.js');
const { redact } = await import('../src/modules/admin-access/audit.service.js');

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await Promise.all([
    UserModel.init(),
    ServiceModel.init(),
    PricingSectionModel.init(),
    PricingSettingsModel.init(),
    ServiceFlowModel.init(),
    ServiceQuestionModel.init(),
    NotificationModel.init(),
    access.AdminMembershipModel.init(),
    access.AdminRoleModel.init(),
    access.AdminInvitationModel.init(),
    access.AdminAuditLogModel.init(),
  ]);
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
type Result = { status: number; json: { success: boolean; data: any; code?: string; errors?: Record<string, string> } | undefined; text: string; headers: Headers };

async function call(path: string, options: { method?: string; body?: unknown; as?: Session; client?: 'web' | 'mobile' } = {}): Promise<Result> {
  const headers: Record<string, string> = { 'X-DQA-Client': options.client ?? 'mobile' };
  if (options.as) headers.Authorization = `Bearer ${options.as.token}`;
  let body: string | undefined;
  const method = options.method ?? (options.body !== undefined ? 'POST' : 'GET');
  // The clients always send JSON on POST / PUT / PATCH (the API refuses anything else with 415).
  const payload = options.body ?? (['POST', 'PUT', 'PATCH'].includes(method) ? {} : undefined);
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(payload);
  }
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body });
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

async function account(email: string): Promise<{ session: Session; userId: string; email: string }> {
  phoneSeq += 1;
  const register = await call('/api/auth/register', {
    body: {
      firstName: 'محمد',
      secondName: 'أحمد',
      thirdName: 'علي',
      email,
      phone: `0101238${String(7000 + phoneSeq)}`,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      legalConsent: { accepted: true, termsVersion: '1.0', privacyVersion: '1.0' },
    },
  });
  assert.equal(register.status, 201, register.text);
  const verify = await call('/api/auth/verify-email', { body: { verificationToken: register.json!.data.verificationToken, otp: await latestCode(email) } });
  assert.equal(verify.status, 200, verify.text);
  return { session: await login(email), userId: verify.json!.data.user.id, email };
}

async function login(email: string): Promise<Session> {
  const result = await call('/api/auth/login', { body: { identifier: email, password: PASSWORD } });
  assert.equal(result.status, 200, result.text);
  return { token: result.json!.data.tokens.accessToken };
}

/** Waits for fire-and-forget work (notifications, audit entries written after the response). */
async function eventually<T>(read: () => Promise<T | null | undefined>, label: string): Promise<T> {
  const deadline = Date.now() + 4000;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

/** Invitation reference carried by an inbox notification (lean documents hold params as an object). */
const refOf = (notification: { destination?: { params?: unknown } | null }) => (notification.destination?.params as Record<string, string> | undefined)?.invitation ?? '';

let owner: Awaited<ReturnType<typeof account>>;
let customer: Awaited<ReturnType<typeof account>>;

/** Walks the public tree to a node by id. */
function findNode(nodes: any[], id: string): any {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findNode(node.children ?? [], id);
    if (found) return found;
  }
  return null;
}
const publicNode = async (id: string) => findNode((await call('/api/services', { as: customer.session })).json!.data.services, id);

describe('indicative prices and admin access', () => {
  let mainId = '';
  let subId = '';
  let sectionId = '';
  let itemId = '';
  let otherItemId = '';
  let hiddenItemId = '';

  before(async () => {
    owner = await account('owner@example.com');
    // An administrator from before roles existed (admin:create script): it must keep full access.
    await UserModel.updateOne({ _id: owner.userId }, { $set: { role: 'admin' } });
    customer = await account('customer@example.com');
  });

  describe('migration of existing administrators', () => {
    it('turns an administrator without membership into an owner, once', async () => {
      assert.equal(await migrateExistingAdmins(), 1);
      assert.equal(await migrateExistingAdmins(), 0);
      const me = await call('/api/admin/access/me', { as: owner.session });
      assert.equal(me.status, 200, me.text);
      assert.equal(me.json!.data.isOwner, true);
      assert.ok(me.json!.data.permissions.services.includes('delete'));
      assert.match(me.headers.get('cache-control') ?? '', /no-store/);
    });

    it('keeps customers out of the Dashboard', async () => {
      const denied = await call('/api/admin/access/me', { as: customer.session });
      assert.equal(denied.status, 403);
      assert.equal(denied.json!.code, 'ADMIN_REQUIRED');
    });
  });

  describe('sub-service indicative price', () => {
    before(async () => {
      const main = await call('/api/admin/services', { as: owner.session, body: { title: 'تأسيس الشركات', slug: 'formation-test' } });
      assert.equal(main.status, 201, main.text);
      mainId = main.json!.data.service.id;
      const sub = await call('/api/admin/services', { as: owner.session, body: { title: 'شركة ذات مسؤولية محدودة', slug: 'llc-test', parentId: mainId } });
      subId = sub.json!.data.service.id;

      const section = await call('/api/admin/pricing/sections', { as: owner.session, body: { title: 'تأسيس الشركات' } });
      assert.equal(section.status, 201, section.text);
      sectionId = section.json!.data.section.id;
      const addItem = async (body: object) => {
        const result = await call(`/api/admin/pricing/sections/${sectionId}/items`, { as: owner.session, body });
        assert.equal(result.status, 201, result.text);
        return result.json!.data.section.items.at(-1).id as string;
      };
      itemId = await addItem({ title: 'تأسيس شركة ذات مسؤولية محدودة', amount: 7500, note: 'شامل الرسوم الحكومية' });
      otherItemId = await addItem({ title: 'تأسيس شركة مساهمة', amount: 15000, period: '' });
      hiddenItemId = await addItem({ title: 'بند مخفي', amount: 900, isActive: false });
    });

    it('lists price list items for the picker, with their availability', async () => {
      const options = await call('/api/admin/pricing/options', { as: owner.session });
      assert.equal(options.status, 200, options.text);
      const byId = new Map(options.json!.data.options.map((option: any) => [option.id, option]));
      assert.equal((byId.get(itemId) as any).available, true);
      assert.equal((byId.get(hiddenItemId) as any).available, false);
    });

    it('is not shown until enabled', async () => {
      assert.equal((await publicNode(subId)).indicativePrice, undefined);
    });

    it('refuses an empty, unknown, hidden or main-service price', async () => {
      const patch = (id: string, indicativePrice: object) => call(`/api/admin/services/${id}`, { method: 'PATCH', as: owner.session, body: { indicativePrice } });
      assert.equal((await patch(subId, { enabled: true, itemId: null })).status, 422);
      assert.equal((await patch(subId, { enabled: true, itemId: '0123456789abcdef01234567' })).status, 422);
      const hidden = await patch(subId, { enabled: true, itemId: hiddenItemId });
      assert.equal(hidden.status, 422);
      assert.ok(hidden.json!.errors?.indicativePrice);
      assert.equal((await patch(mainId, { enabled: true, itemId })).status, 422);
    });

    it('shows the linked price from the price list, without internal ids', async () => {
      const saved = await call(`/api/admin/services/${subId}`, { method: 'PATCH', as: owner.session, body: { indicativePrice: { enabled: true, itemId } } });
      assert.equal(saved.status, 200, saved.text);
      assert.deepEqual(saved.json!.data.service.indicativePrice, { enabled: true, itemId });
      const node = await publicNode(subId);
      assert.deepEqual(node.indicativePrice, { amount: 7500, currency: 'جنيه مصري', period: '', label: 'تأسيس شركة ذات مسؤولية محدودة', note: 'شامل الرسوم الحكومية' });
      assert.ok(!JSON.stringify(node.indicativePrice).includes(itemId));
      // Same data for the website.
      const web = findNode((await call('/api/services', { as: customer.session, client: 'web' })).json!.data.services, subId);
      assert.deepEqual(web.indicativePrice, node.indicativePrice);
    });

    it('follows price list changes and never shows a stale, hidden or deleted price', async () => {
      const item = (body: object) => call(`/api/admin/pricing/sections/${sectionId}/items/${itemId}`, { method: 'PATCH', as: owner.session, body });
      assert.equal((await item({ amount: 8200, period: 'مرة واحدة' })).status, 200);
      assert.equal((await publicNode(subId)).indicativePrice.amount, 8200);
      assert.equal((await publicNode(subId)).indicativePrice.period, 'مرة واحدة');

      await call('/api/admin/pricing/settings', { method: 'PUT', as: owner.session, body: { currency: 'ج.م' } });
      assert.equal((await publicNode(subId)).indicativePrice.currency, 'ج.م');

      assert.equal((await item({ isActive: false })).status, 200);
      assert.equal((await publicNode(subId)).indicativePrice, undefined);
      await item({ isActive: true });
      assert.equal((await item({ amount: 0 })).status, 200);
      assert.equal((await publicNode(subId)).indicativePrice, undefined, 'a zero price is never shown');
      await item({ amount: 8200 });

      await call(`/api/admin/pricing/sections/${sectionId}`, { method: 'PATCH', as: owner.session, body: { isActive: false } });
      assert.equal((await publicNode(subId)).indicativePrice, undefined);
      await call(`/api/admin/pricing/sections/${sectionId}`, { method: 'PATCH', as: owner.session, body: { isActive: true } });
      assert.equal((await publicNode(subId)).indicativePrice.amount, 8200);
    });

    it('can be switched off at any time', async () => {
      await call(`/api/admin/services/${subId}`, { method: 'PATCH', as: owner.session, body: { indicativePrice: { enabled: false, itemId } } });
      assert.equal((await publicNode(subId)).indicativePrice, undefined);
      await call(`/api/admin/services/${subId}`, { method: 'PATCH', as: owner.session, body: { indicativePrice: { enabled: true, itemId: otherItemId } } });
      assert.equal((await publicNode(subId)).indicativePrice.amount, 15000);
    });

    it('disappears when its price list item is deleted', async () => {
      const temp = await call(`/api/admin/pricing/sections/${sectionId}/items`, { as: owner.session, body: { title: 'بند مؤقت', amount: 100 } });
      const tempId = temp.json!.data.section.items.at(-1).id;
      await call(`/api/admin/services/${subId}`, { method: 'PATCH', as: owner.session, body: { indicativePrice: { enabled: true, itemId: tempId } } });
      assert.equal((await publicNode(subId)).indicativePrice.amount, 100);
      assert.equal((await call(`/api/admin/pricing/sections/${sectionId}/items/${tempId}`, { method: 'DELETE', as: owner.session })).status, 200);
      assert.equal((await publicNode(subId)).indicativePrice, undefined);
      await call(`/api/admin/services/${subId}`, { method: 'PATCH', as: owner.session, body: { indicativePrice: { enabled: true, itemId } } });
    });
  });

  describe('questionnaire final-step indicative price', () => {
    let q1 = '';
    let q2 = '';
    let q1Small = '';
    let q1Large = '';
    let q2Yes = '';
    let q2No = '';
    const api = (path: string, options: object = {}) => call(`/api/admin/questionnaires/${subId}${path}`, { as: owner.session, ...options });
    const price = (answers: object[], as: Session = customer.session) => call(`/api/services/${subId}/questionnaire/price`, { as, body: { answers } });

    before(async () => {
      const second = await api('/questions', { body: { text: 'هل لديك مقر؟', options: [{ label: 'نعم', action: { type: 'finish' } }, { label: 'لا', action: { type: 'finish' } }] } });
      assert.equal(second.status, 201, second.text);
      q2 = second.json!.data.questionId;
      const first = await api('/questions', {
        body: {
          text: 'حجم النشاط؟',
          options: [
            { label: 'صغير', action: { type: 'question', questionId: q2 } },
            { label: 'كبير', action: { type: 'question', questionId: q2 } },
          ],
        },
      });
      q1 = first.json!.data.questionId;
      const saved = await api('/settings', { method: 'PUT', body: { startQuestionId: q1 } });
      assert.equal(saved.status, 200, saved.text);
      const byId = new Map(saved.json!.data.questions.map((question: any) => [question.id, question]));
      [q1Small, q1Large] = (byId.get(q1) as any).options.map((option: any) => option.id);
      [q2Yes, q2No] = (byId.get(q2) as any).options.map((option: any) => option.id);
    });

    const path = (size: string, office: string) => [
      { questionId: q1, optionId: size },
      { questionId: q2, optionId: office },
    ];

    it('shows no price while no rule is configured', async () => {
      const flow = await call(`/api/services/${subId}/questionnaire`, { as: customer.session });
      assert.equal(flow.json!.data.hasIndicativePrice, false);
      const result = await price(path(q1Small, q2Yes));
      assert.equal(result.status, 200, result.text);
      assert.equal(result.json!.data.price, null);
    });

    it('validates rules against the service questions and the price list', async () => {
      const bad = await api('/pricing', {
        method: 'PUT',
        body: { rules: [{ isActive: true, conditions: [{ questionId: q1, optionIds: [q2Yes] }], result: { type: 'price', itemId } }], fallback: null },
      });
      assert.equal(bad.status, 422, bad.text);
      const unknownPrice = await api('/pricing', {
        method: 'PUT',
        body: { rules: [], fallback: { type: 'price', itemId: '0123456789abcdef01234567' } },
      });
      assert.equal(unknownPrice.status, 422);
      const noPrice = await api('/pricing', { method: 'PUT', body: { rules: [{ isActive: true, conditions: [{ questionId: q1, optionIds: [q1Small] }], result: { type: 'price' } }], fallback: null } });
      assert.equal(noPrice.status, 422);
    });

    it('decides the price from the answers: first matching rule, then fallback, explicit none', async () => {
      const saved = await api('/pricing', {
        method: 'PUT',
        body: {
          rules: [
            // Priority 1: large without office -> explicitly no price.
            { name: 'كبير بدون مقر', isActive: true, conditions: [{ questionId: q1, optionIds: [q1Large] }, { questionId: q2, optionIds: [q2No] }], result: { type: 'none' } },
            // Priority 2: any large -> the joint-stock price.
            { name: 'كبير', isActive: true, conditions: [{ questionId: q1, optionIds: [q1Large] }], result: { type: 'price', itemId: otherItemId } },
            // Disabled: would match small.
            { name: 'معطلة', isActive: false, conditions: [{ questionId: q1, optionIds: [q1Small] }], result: { type: 'price', itemId: hiddenItemId } },
          ],
          fallback: { type: 'price', itemId },
        },
      });
      assert.equal(saved.status, 200, saved.text);
      assert.equal(saved.json!.data.pricing.rules.length, 3);
      assert.equal(saved.json!.data.pricing.rules[0].name, 'كبير بدون مقر');

      const flow = await call(`/api/services/${subId}/questionnaire`, { as: customer.session });
      assert.equal(flow.json!.data.hasIndicativePrice, true);
      assert.ok(!JSON.stringify(flow.json!.data).includes(itemId), 'no pricing ids in the public flow');

      assert.equal((await price(path(q1Large, q2No))).json!.data.price, null, 'explicit no price');
      const large = await price(path(q1Large, q2Yes));
      assert.equal(large.json!.data.price.amount, 15000);
      assert.match(large.headers.get('cache-control') ?? '', /no-store/);
      const small = await price(path(q1Small, q2Yes));
      assert.equal(small.json!.data.price.amount, 8200, 'fallback (the disabled rule is skipped)');
      assert.ok(!JSON.stringify(small.json!.data).includes(itemId));
    });

    it('reorders rules: the order is the priority', async () => {
      const current = (await api('')).json!.data.pricing;
      const reordered = [current.rules[1], current.rules[0], current.rules[2]];
      const saved = await api('/pricing', { method: 'PUT', body: { rules: reordered, fallback: current.fallback } });
      assert.equal(saved.status, 200, saved.text);
      assert.equal(saved.json!.data.pricing.rules[0].id, current.rules[1].id, 'rule ids are kept');
      assert.equal((await price(path(q1Large, q2No))).json!.data.price.amount, 15000);
    });

    it('shows nothing when the decided price became unavailable (no fall through)', async () => {
      await call(`/api/admin/pricing/sections/${sectionId}/items/${otherItemId}`, { method: 'PATCH', as: owner.session, body: { isActive: false } });
      assert.equal((await price(path(q1Large, q2Yes))).json!.data.price, null);
      const warnings = (await api('')).json!.data.pricing.warnings;
      assert.ok(warnings.some((warning: any) => warning.kind === 'price_unavailable'));
      await call(`/api/admin/pricing/sections/${sectionId}/items/${otherItemId}`, { method: 'PATCH', as: owner.session, body: { isActive: true } });
    });

    it('checks the answers like a submission and needs a session', async () => {
      assert.equal((await price([{ questionId: q1, optionId: q1Small }])).status, 409, 'incomplete path');
      assert.equal((await price([{ questionId: q2, optionId: q2Yes }])).status, 409, 'not the first question');
      assert.equal((await price([{ questionId: q1, optionId: q2Yes }, { questionId: q2, optionId: q2Yes }])).status, 409, 'answer of another question');
      assert.equal((await price(path(q1Small, q2Yes), null)).status, 401);
    });

    it('has a deterministic documented decision order', () => {
      const id = (n: number) => new mongoose.Types.ObjectId(n.toString(16).padStart(24, '0'));
      const pricing = {
        rules: [
          { _id: id(1), name: '', isActive: true, conditions: [{ question: id(10), options: [id(11)] }], result: { type: 'price' as const, item: id(100) } },
          { _id: id(2), name: '', isActive: true, conditions: [{ question: id(10), options: [id(11), id(12)] }], result: { type: 'price' as const, item: id(200) } },
          { _id: id(3), name: '', isActive: true, conditions: [], result: { type: 'price' as const, item: id(300) } },
        ],
        fallback: { type: 'none' as const, item: null },
      };
      const first = decidePrice(pricing, new Map([[id(10).toString(), id(11).toString()]]));
      assert.equal(first.source === 'rule' && first.ruleIndex, 0);
      const second = decidePrice(pricing, new Map([[id(10).toString(), id(12).toString()]]));
      assert.equal(second.source === 'rule' && second.ruleIndex, 1);
      const none = decidePrice(pricing, new Map([[id(10).toString(), id(13).toString()]]));
      assert.equal(none.source, 'fallback', 'a rule without conditions never matches');
      assert.equal(decidePrice(null, new Map()).source, 'none');
    });
  });

  describe('answer-level prices', () => {
    // Answers of the main service's own questionnaire, linked to "أسعارنا" items by id only.
    let questionId = '';
    let small = '';
    let large = '';
    let free = '';
    const api = (path: string, options: object = {}) => call(`/api/admin/questionnaires/${mainId}${path}`, { as: owner.session, ...options });
    const publicOptions = async () => {
      const flow = await call(`/api/services/${mainId}/questionnaire`, { as: customer.session });
      assert.equal(flow.status, 200, flow.text);
      return new Map(flow.json!.data.questions.find((question: any) => question.id === questionId).options.map((option: any) => [option.id, option])) as Map<string, any>;
    };
    const adminOptions = async () => {
      const flow = await api('');
      return new Map(flow.json!.data.questions.find((question: any) => question.id === questionId).options.map((option: any) => [option.id, option])) as Map<string, any>;
    };
    const answer = (label: string, extra: object = {}) => ({ label, action: { type: 'finish' }, ...extra });
    const save = (options: object[]) => api(`/questions/${questionId}`, { method: 'PATCH', body: { options } });

    it('refuses unknown and hidden prices (only visible "أسعارنا" items can be linked)', async () => {
      const unknown = await api('/questions', { body: { text: 'نوع الشركة؟', options: [answer('أ', { priceItemId: '0123456789abcdef01234567' })] } });
      assert.equal(unknown.status, 422, unknown.text);
      assert.ok(unknown.json!.errors?.['options.0.priceItemId']);
      const hidden = await api('/questions', { body: { text: 'نوع الشركة؟', options: [answer('أ'), answer('ب', { priceItemId: hiddenItemId })] } });
      assert.equal(hidden.status, 422, hidden.text);
      assert.ok(hidden.json!.errors?.['options.1.priceItemId']);
      assert.equal((await api('/questions', { body: { text: 'نوع الشركة؟', options: [answer('أ', { priceItemId: 7500 })] } })).status, 422, 'an amount is never accepted');
      assert.equal((await api('/questions', { body: { text: 'نوع الشركة؟', options: [answer('أ', { price: { amount: 1 } })] } })).status, 400, 'no manual price field');
    });

    it('stores a reference per answer and resolves each price from the price list', async () => {
      const created = await api('/questions', {
        body: { text: 'نوع الشركة؟', options: [answer('ذات مسؤولية محدودة', { priceItemId: itemId }), answer('مساهمة', { priceItemId: otherItemId }), answer('لا أعرف بعد')] },
      });
      assert.equal(created.status, 201, created.text);
      questionId = created.json!.data.questionId;
      const stored = await ServiceQuestionModel.findById(questionId).lean();
      [small, large, free] = stored!.options.map((option) => option._id.toString());
      assert.equal(stored!.options[0]!.priceItem?.toString(), itemId);
      assert.equal(stored!.options[2]!.priceItem, null);

      const admin = await adminOptions();
      assert.deepEqual(
        { ...admin.get(small).price },
        { itemId, label: 'تأسيس شركة ذات مسؤولية محدودة', section: 'تأسيس الشركات', amount: 8200, currency: 'ج.م', period: 'مرة واحدة', available: true, missing: false },
      );
      assert.equal(admin.get(large).priceItemId, otherItemId);
      assert.equal(admin.get(free).price, null);

      const options = await publicOptions();
      assert.deepEqual(options.get(small).price, { amount: 8200, currency: 'ج.م', period: 'مرة واحدة', label: 'تأسيس شركة ذات مسؤولية محدودة', note: 'شامل الرسوم الحكومية' });
      assert.equal(options.get(large).price.amount, 15000, 'different answers, different prices');
      assert.equal(options.get(free).price, null, 'an answer without a price shows none');
      const raw = JSON.stringify([...options.values()]);
      assert.ok(!raw.includes(itemId) && !raw.includes(otherItemId), 'no price list ids reach the customer');
      // The instant messages and the path of each answer are unchanged.
      assert.deepEqual(options.get(small).action, { type: 'finish' });
      assert.deepEqual(options.get(small).blocks, []);
    });

    it('keeps a price when an older client saves without the field, and removes it on null', async () => {
      const kept = await save([{ id: small, ...answer('ذات مسؤولية محدودة') }, { id: large, ...answer('مساهمة') }, { id: free, ...answer('لا أعرف بعد') }]);
      assert.equal(kept.status, 200, kept.text);
      assert.equal((await publicOptions()).get(small).price.amount, 8200);
      const swapped = await save([
        { id: small, ...answer('ذات مسؤولية محدودة', { priceItemId: otherItemId }) },
        { id: large, ...answer('مساهمة', { priceItemId: null }) },
        { id: free, ...answer('لا أعرف بعد', { priceItemId: itemId }) },
      ]);
      assert.equal(swapped.status, 200, swapped.text);
      const options = await publicOptions();
      assert.equal(options.get(small).price.amount, 15000);
      assert.equal(options.get(large).price, null);
      assert.equal(options.get(free).price.amount, 8200);
      await save([
        { id: small, ...answer('ذات مسؤولية محدودة', { priceItemId: itemId }) },
        { id: large, ...answer('مساهمة', { priceItemId: otherItemId }) },
        { id: free, ...answer('لا أعرف بعد', { priceItemId: null }) },
      ]);
    });

    it('follows price list changes and never shows a hidden or zero price', async () => {
      const item = (body: object) => call(`/api/admin/pricing/sections/${sectionId}/items/${otherItemId}`, { method: 'PATCH', as: owner.session, body });
      assert.equal((await item({ amount: 16000 })).status, 200);
      assert.equal((await publicOptions()).get(large).price.amount, 16000);

      await item({ isActive: false });
      assert.equal((await publicOptions()).get(large).price, null);
      assert.equal((await publicOptions()).get(small).price.amount, 8200, 'other answers keep their prices');
      const flow = (await api('')).json!.data;
      assert.ok(flow.warnings.some((warning: any) => warning.kind === 'option_price_unavailable' && warning.questionId === questionId));
      assert.equal(flow.questions.find((question: any) => question.id === questionId).options[1].price.available, false);
      // Saving the question again keeps the (unchanged) hidden link; choosing it anew is refused.
      assert.equal((await save([{ id: small, ...answer('ذات مسؤولية محدودة') }, { id: large, ...answer('مساهمة', { priceItemId: otherItemId }) }, { id: free, ...answer('لا أعرف بعد') }])).status, 200);
      const relink = await save([{ id: small, ...answer('ذات مسؤولية محدودة') }, { id: large, ...answer('مساهمة') }, { id: free, ...answer('لا أعرف بعد', { priceItemId: otherItemId }) }]);
      assert.equal(relink.status, 422);
      assert.ok(relink.json!.errors?.['options.2.priceItemId']);

      await item({ isActive: true, amount: 0 });
      assert.equal((await publicOptions()).get(large).price, null, 'a zero price is never shown');
      await item({ amount: 15000 });
      assert.equal((await publicOptions()).get(large).price.amount, 15000);
    });

    it('shows nothing once the price list item is deleted, and asks the admin to relink it', async () => {
      const temp = await call(`/api/admin/pricing/sections/${sectionId}/items`, { as: owner.session, body: { title: 'بند مؤقت للإجابة', amount: 300 } });
      const tempId = temp.json!.data.section.items.at(-1).id;
      assert.equal((await save([{ id: small, ...answer('ذات مسؤولية محدودة') }, { id: large, ...answer('مساهمة') }, { id: free, ...answer('لا أعرف بعد', { priceItemId: tempId }) }])).status, 200);
      assert.equal((await publicOptions()).get(free).price.amount, 300);
      assert.equal((await call(`/api/admin/pricing/sections/${sectionId}/items/${tempId}`, { method: 'DELETE', as: owner.session })).status, 200);
      assert.equal((await publicOptions()).get(free).price, null);
      const admin = await adminOptions();
      assert.equal(admin.get(free).price.missing, true);
      const stale = await save([{ id: small, ...answer('ذات مسؤولية محدودة') }, { id: large, ...answer('مساهمة') }, { id: free, ...answer('لا أعرف بعد') }]);
      assert.equal(stale.status, 422, 'a deleted price must be removed or replaced');
      assert.equal((await save([{ id: small, ...answer('ذات مسؤولية محدودة') }, { id: large, ...answer('مساهمة') }, { id: free, ...answer('لا أعرف بعد', { priceItemId: null }) }])).status, 200);
      // Toggling the question (no answers in the body) never touches the prices.
      assert.equal((await api(`/questions/${questionId}`, { method: 'PATCH', body: { isActive: true } })).status, 200);
      assert.equal((await publicOptions()).get(small).price.amount, 8200);
    });

    it('reads answers stored before answer prices existed as having no price', async () => {
      await ServiceQuestionModel.collection.updateOne({ _id: new mongoose.Types.ObjectId(questionId) }, { $unset: { 'options.2.priceItem': '' } });
      assert.equal((await publicOptions()).get(free).price, null);
      assert.equal((await adminOptions()).get(free).priceItemId, null);
      assert.equal((await publicOptions()).get(small).price.amount, 8200);
    });

    it('does not change the final-step price or the submission path', async () => {
      const result = await call(`/api/services/${mainId}/questionnaire/price`, { as: customer.session, body: { answers: [{ questionId, optionId: small }] } });
      assert.equal(result.status, 200, result.text);
      assert.equal(result.json!.data.price, null, 'answer prices are never summed into the final-step price');
    });

    it('keeps the answer price with the submitted request, as the customer saw it', async () => {
      const profile = { fullName: 'محمد أحمد علي', companyRole: 'owner', phone: '01012345678', governorate: 'القاهرة' };
      const submit = (clientKey: string, optionId: string) =>
        call('/api/review-requests/questionnaire', { as: customer.session, body: { clientKey, serviceId: mainId, answers: [{ questionId, optionId }], contactPreference: 'call', profile } });
      const priced = await submit('answer-price-0001', small);
      assert.equal(priced.status, 201, priced.text);
      const pricedId = priced.json!.data.request.id;
      const plain = await submit('answer-price-0002', free);
      assert.equal(plain.status, 201, plain.text);

      const expected = { amount: 8200, currency: 'ج.م', period: 'مرة واحدة', label: 'تأسيس شركة ذات مسؤولية محدودة', note: 'شامل الرسوم الحكومية' };
      const mine = (await call(`/api/review-requests/${pricedId}`, { as: customer.session })).json!.data;
      assert.deepEqual(mine.answers[0].price, expected);
      const team = await call(`/api/admin/review-requests/${pricedId}`, { as: owner.session });
      assert.equal(team.status, 200, team.text);
      assert.deepEqual(team.json!.data.answers[0].price, expected);
      assert.ok(!JSON.stringify(mine.answers).includes(itemId), 'no price list ids are stored for display');
      const none = (await call(`/api/review-requests/${plain.json!.data.request.id}`, { as: customer.session })).json!.data;
      assert.equal(none.answers[0].price, null, 'an answer without a price stores none');

      // A later price list change never rewrites what was submitted.
      const item = (body: object) => call(`/api/admin/pricing/sections/${sectionId}/items/${itemId}`, { method: 'PATCH', as: owner.session, body });
      assert.equal((await item({ amount: 9900 })).status, 200);
      assert.equal((await call(`/api/review-requests/${pricedId}`, { as: customer.session })).json!.data.answers[0].price.amount, 8200);
      await item({ amount: 8200 });
    });
  });

  describe('admin invitations and permissions', () => {
    let delegate: Awaited<ReturnType<typeof account>>;
    let other: Awaited<ReturnType<typeof account>>;
    let reference = '';
    let invitationId = '';
    let membershipId = '';

    before(async () => {
      delegate = await account('delegate@example.com');
      other = await account('other@example.com');
    });

    const invite = (body: object, as: Session = owner.session) => call('/api/admin/access/invitations', { as, body });

    it('invites only existing accounts, never itself, never twice', async () => {
      const missing = await invite({ email: 'nobody@example.com', permissions: { services: ['view'] } });
      assert.equal(missing.status, 404);
      assert.equal(missing.json!.code, 'ACCOUNT_NOT_FOUND');
      assert.equal(await UserModel.exists({ email: 'nobody@example.com' }), null, 'no account is created');
      assert.equal((await invite({ email: owner.email, permissions: { services: ['view'] } })).json!.code, 'SELF_INVITATION');
      assert.equal((await invite({ email: delegate.email })).status, 422, 'a role or permissions are required');
      assert.equal((await invite({ email: delegate.email, permissions: { nowhere: ['view'] } })).status, 400, 'unknown pages are refused (strict input)');

      const created = await invite({ email: delegate.email, permissions: { services: ['view', 'edit'], logs: ['view'] } });
      assert.equal(created.status, 201, created.text);
      invitationId = created.json!.data.invitation.id;
      assert.equal(created.json!.data.invitation.status, 'pending');
      const duplicate = await invite({ email: delegate.email, permissions: { services: ['view'] } });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.json!.code, 'INVITATION_PENDING');
    });

    it('searches registered accounts by any part of the email, on the server', async () => {
      const search = (query: unknown, as: Session = owner.session) => call('/api/admin/access/search', { as, body: { query } });
      const middle = await search('legat');
      assert.equal(middle.status, 200, middle.text);
      assert.deepEqual(
        middle.json!.data.accounts.map((item: any) => item.account.email),
        ['delegate@example.com'],
        'matches in the middle of the address, not only from the start',
      );
      const found = middle.json!.data.accounts[0];
      assert.equal(found.pendingInvitation, true, 'an account with a pending invitation is flagged');
      assert.equal(found.membership, null);
      assert.equal(found.account.verified, true);
      assert.deepEqual(Object.keys(found.account).sort(), ['email', 'id', 'name', 'verified'], 'nothing else of the account is exposed');

      const many = await search('EXAMPLE.com');
      assert.ok(many.json!.data.accounts.length >= 4, 'case-insensitive');
      const self = many.json!.data.accounts.find((item: any) => item.account.email === owner.email);
      assert.equal(self.self, true);
      assert.equal(self.membership, 'active', 'already an administrator');
      assert.equal(many.json!.data.accounts.find((item: any) => item.account.email === other.email).pendingInvitation, false);

      const none = await search('no-such-address-zz');
      assert.equal(none.status, 200);
      assert.deepEqual(none.json!.data, { accounts: [], hasMore: false });
      assert.deepEqual((await search('.*')).json!.data.accounts, [], 'the query is literal text, never a pattern');

      assert.equal((await search('a')).status, 422, 'two characters at least');
      assert.equal((await search('ab cd')).status, 422, 'no spaces');
      assert.equal((await search('')).status, 422);
      assert.equal((await search(12)).status, 422);
      assert.equal((await call('/api/admin/access/search', { as: owner.session, body: { query: 'del', extra: 1 } })).status, 400, 'strict input');
      assert.equal((await search('del', customer.session)).status, 403, 'customers cannot search accounts');
      assert.equal((await search('del', null)).status, 401);
    });

    it('delivers the invitation in the app inbox with a single-use reference stored hashed', async () => {
      const notification = await eventually(() => NotificationModel.findOne({ user: delegate.userId, type: 'admin_invitation' }).lean(), 'invitation notification');
      assert.equal(notification.destination?.screen, 'admin-invitation');
      reference = refOf(notification) ?? '';
      assert.match(reference, /^[A-Za-z0-9_-]{43}$/);
      const stored = await access.AdminInvitationModel.findById(invitationId).lean();
      assert.notEqual(stored!.tokenHash, reference);
      assert.ok(!JSON.stringify(stored).includes(reference));
    });

    it('grants nothing while pending', async () => {
      const blocked = await call('/api/admin/services', { as: delegate.session });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.json!.code, 'ADMIN_REQUIRED');
      const view = await call(`/api/admin-invitations/${reference}`, { as: delegate.session });
      assert.equal(view.status, 200, view.text);
      assert.equal(view.json!.data.invitation.status, 'pending');
      assert.ok(view.json!.data.invitation.pages.length >= 2);
    });

    it('cannot be opened or answered by another account', async () => {
      assert.equal((await call(`/api/admin-invitations/${reference}`, { as: other.session })).status, 404);
      assert.equal((await call(`/api/admin-invitations/${reference}/respond`, { as: other.session, body: { decision: 'accept' } })).status, 404);
      assert.equal((await call(`/api/admin-invitations/${reference}/respond`, { body: { decision: 'accept' } })).status, 401);
    });

    it('activates access only on explicit acceptance, and only once', async () => {
      const accepted = await call(`/api/admin-invitations/${reference}/respond`, { as: delegate.session, body: { decision: 'accept' } });
      assert.equal(accepted.status, 200, accepted.text);
      const again = await call(`/api/admin-invitations/${reference}/respond`, { as: delegate.session, body: { decision: 'reject' } });
      assert.equal(again.status, 409);
      assert.equal(again.json!.code, 'INVITATION_ACCEPTED');
      assert.equal((await UserModel.findById(delegate.userId).lean())!.role, 'admin');

      const me = await call('/api/admin/access/me', { as: delegate.session });
      assert.equal(me.json!.data.isOwner, false);
      assert.deepEqual(me.json!.data.permissions, { services: ['view', 'edit'], logs: ['view'] });
      membershipId = (await access.AdminMembershipModel.findOne({ user: delegate.userId }).lean())!._id.toString();
    });

    it('enforces page and action permissions on the server, nested routes included', async () => {
      assert.equal((await call('/api/admin/services', { as: delegate.session })).status, 200);
      assert.equal((await call(`/api/admin/services/${subId}`, { method: 'PATCH', as: delegate.session, body: { subtitle: 'وصف مختصر' } })).status, 200);
      const cases: [string, string, object?][] = [
        ['POST', '/api/admin/services', { title: 'خدمة' }],
        ['DELETE', `/api/admin/services/${subId}`],
        ['GET', '/api/admin/users'],
        ['GET', '/api/admin/pricing'],
        ['PATCH', `/api/admin/pricing/sections/${sectionId}/items/${itemId}`, { amount: 1 }],
        ['GET', '/api/admin/review-requests'],
        ['GET', '/api/admin/documents/summary'],
        ['PUT', `/api/admin/questionnaires/${subId}/pricing`, { rules: [], fallback: null }],
        ['GET', '/api/admin/calculators'],
        ['GET', '/api/admin/access/admins'],
        ['POST', '/api/admin/access/roles', { name: 'دور', permissions: { services: ['view'] } }],
        ['GET', '/api/admin/some-future-endpoint'],
      ];
      for (const [method, path, body] of cases) {
        const result = await call(path, { method, as: delegate.session, ...(body && { body }) });
        assert.equal(result.status, 403, `${method} ${path}: ${result.text}`);
        assert.equal(result.json!.code, 'ADMIN_PERMISSION_DENIED');
        assert.equal(result.json!.message ?? (result.json as any).message, 'غير مصرح لك بالوصول');
      }
      assert.equal(await PricingSectionModel.exists({ 'items.amount': 1 }), null, 'the denied change was not applied');
    });

    it('never lets an administrator change its own access', async () => {
      const self = await call(`/api/admin/access/admins/${membershipId}`, { method: 'PATCH', as: delegate.session, body: { permissions: { services: ['view', 'edit', 'delete'] } } });
      assert.equal(self.status, 403, 'needs admins:edit to begin with');
      const ownerMembership = (await access.AdminMembershipModel.findOne({ user: owner.userId }).lean())!._id.toString();
      const selfOwner = await call(`/api/admin/access/admins/${ownerMembership}`, { method: 'POST', as: owner.session });
      assert.equal(selfOwner.status, 404, 'no such route');
      const deactivateSelf = await call(`/api/admin/access/admins/${ownerMembership}/deactivate`, { method: 'POST', as: owner.session });
      assert.equal(deactivateSelf.status, 403);
      assert.equal(deactivateSelf.json!.code, 'SELF_MODIFICATION');
      const removeSelf = await call(`/api/admin/access/admins/${ownerMembership}`, { method: 'DELETE', as: owner.session });
      assert.equal(removeSelf.json!.code, 'SELF_MODIFICATION');
    });

    it('limits delegation to the delegator permissions and protects owners', async () => {
      // The owner lets the delegate manage administrators within its own permissions.
      const updated = await call(`/api/admin/access/admins/${membershipId}`, {
        method: 'PATCH',
        as: owner.session,
        body: { permissions: { services: ['view', 'edit'], logs: ['view'], admins: ['view', 'create', 'edit', 'delete'] } },
      });
      assert.equal(updated.status, 200, updated.text);

      const exceeded = await invite({ email: other.email, permissions: { pricing: ['view', 'edit'] } }, delegate.session);
      assert.equal(exceeded.status, 403);
      assert.equal(exceeded.json!.code, 'DELEGATION_EXCEEDED');

      const ownerMembership = (await access.AdminMembershipModel.findOne({ user: owner.userId }).lean())!._id.toString();
      const touchOwner = await call(`/api/admin/access/admins/${ownerMembership}/deactivate`, { method: 'POST', as: delegate.session });
      assert.equal(touchOwner.status, 403);
      assert.equal(touchOwner.json!.code, 'OWNER_PROTECTED');
      const selfEscalate = await call(`/api/admin/access/admins/${membershipId}`, { method: 'PATCH', as: delegate.session, body: { permissions: { services: ['view', 'edit', 'delete'] } } });
      assert.equal(selfEscalate.status, 403);
      assert.equal(selfEscalate.json!.code, 'SELF_MODIFICATION');

      // Within its permissions it may invite (and the invitee may reject).
      const allowed = await invite({ email: other.email, permissions: { services: ['view'] } }, delegate.session);
      assert.equal(allowed.status, 201, allowed.text);
      const notification = await eventually(() => NotificationModel.findOne({ user: other.userId, type: 'admin_invitation' }).lean(), 'second invitation');
      const ref = refOf(notification);
      const rejected = await call(`/api/admin-invitations/${ref}/respond`, { as: other.session, body: { decision: 'reject' } });
      assert.equal(rejected.status, 200);
      assert.equal((await UserModel.findById(other.userId).lean())!.role, 'user');
      assert.equal((await call('/api/admin/services', { as: other.session })).status, 403);
    });

    it('revokes and expires invitations', async () => {
      const created = await invite({ email: other.email, permissions: { services: ['view'] } });
      assert.equal(created.status, 201, created.text);
      const notification = await eventually(
        async () => (await NotificationModel.find({ user: other.userId, type: 'admin_invitation' }).sort({ createdAt: -1 }).lean()).find((n) => n.eventKey.endsWith(created.json!.data.invitation.id)),
        'third invitation',
      );
      const ref = refOf(notification);
      assert.equal((await call(`/api/admin/access/invitations/${created.json!.data.invitation.id}/revoke`, { method: 'POST', as: owner.session })).status, 200);
      const late = await call(`/api/admin-invitations/${ref}/respond`, { as: other.session, body: { decision: 'accept' } });
      assert.equal(late.json!.code, 'INVITATION_REVOKED');

      const fresh = await invite({ email: other.email, permissions: { services: ['view'] } });
      await access.AdminInvitationModel.updateOne({ _id: fresh.json!.data.invitation.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
      const freshNotification = await eventually(
        async () => (await NotificationModel.find({ user: other.userId, type: 'admin_invitation' }).lean()).find((n) => n.eventKey.endsWith(fresh.json!.data.invitation.id)),
        'fourth invitation',
      );
      const freshRef = refOf(freshNotification);
      const expired = await call(`/api/admin-invitations/${freshRef}/respond`, { as: other.session, body: { decision: 'accept' } });
      assert.equal(expired.json!.code, 'INVITATION_EXPIRED');
      assert.equal((await UserModel.findById(other.userId).lean())!.role, 'user');
    });

    it('uses roles, and refuses to delete a role in use', async () => {
      const role = await call('/api/admin/access/roles', { as: owner.session, body: { name: 'محرر الأسعار', permissions: { pricing: ['edit'] } } });
      assert.equal(role.status, 201, role.text);
      assert.deepEqual(role.json!.data.role.permissions, { pricing: ['view', 'edit'] }, 'edit implies view');
      assert.equal((await call('/api/admin/access/roles', { as: owner.session, body: { name: 'محرر الأسعار', permissions: { pricing: ['view'] } } })).status, 409);
      const roleId = role.json!.data.role.id;
      assert.equal((await call(`/api/admin/access/admins/${membershipId}`, { method: 'PATCH', as: owner.session, body: { roleId } })).status, 200);
      const me = await call('/api/admin/access/me', { as: delegate.session });
      assert.equal(me.json!.data.role, 'محرر الأسعار');
      assert.deepEqual(me.json!.data.permissions, { pricing: ['view', 'edit'] });
      assert.equal((await call('/api/admin/services', { as: delegate.session })).status, 403, 'previous permissions are gone');
      assert.equal((await call('/api/admin/pricing', { as: delegate.session })).status, 200);

      // Editing the role changes every administrator holding it.
      await call(`/api/admin/access/roles/${roleId}`, { method: 'PATCH', as: owner.session, body: { permissions: { pricing: ['view'], logs: ['view'] } } });
      assert.equal((await call(`/api/admin/pricing/sections/${sectionId}`, { method: 'PATCH', as: delegate.session, body: { expanded: true } })).status, 403);

      const inUse = await call(`/api/admin/access/roles/${roleId}`, { method: 'DELETE', as: owner.session });
      assert.equal(inUse.status, 409);
      assert.equal(inUse.json!.code, 'ROLE_IN_USE');
    });

    it('deactivates, reactivates and removes access without deleting the account', async () => {
      assert.equal((await call(`/api/admin/access/admins/${membershipId}/deactivate`, { method: 'POST', as: owner.session })).status, 200);
      assert.equal((await call('/api/admin/pricing', { as: delegate.session })).json!.code, 'ADMIN_REQUIRED');
      assert.equal((await call(`/api/admin/access/admins/${membershipId}/activate`, { method: 'POST', as: owner.session })).status, 200);
      assert.equal((await call('/api/admin/pricing', { as: delegate.session })).status, 200);
      assert.equal((await call(`/api/admin/access/admins/${membershipId}`, { method: 'DELETE', as: owner.session })).status, 200);
      const user = await UserModel.findById(delegate.userId).lean();
      assert.ok(user, 'the account still exists');
      assert.equal(user!.role, 'user');
      assert.equal((await call('/api/admin/pricing', { as: delegate.session })).json!.code, 'ADMIN_REQUIRED');
      // A removed administrator does not come back through the legacy migration.
      assert.equal(await migrateExistingAdmins(), 0);
      const list = await call('/api/admin/access/admins', { as: owner.session });
      assert.ok(!list.json!.data.admins.some((admin: any) => admin.id === membershipId));
    });

    it('protects the last active owner', async () => {
      // A second owner can act on the first one, and the first remains protected as last owner.
      const second = await account('second-owner@example.com');
      const invited = await invite({ email: second.email, permissions: { overview: ['view'] } });
      const notification = await eventually(
        async () => (await NotificationModel.find({ user: second.userId, type: 'admin_invitation' }).lean())[0],
        'owner invitation',
      );
      const ref = refOf(notification);
      assert.equal((await call(`/api/admin-invitations/${ref}/respond`, { as: second.session, body: { decision: 'accept' } })).status, 200);
      assert.ok(invited.json!.data.invitation.id);
      const secondMembership = (await access.AdminMembershipModel.findOne({ user: second.userId }).lean())!._id.toString();
      assert.equal((await call(`/api/admin/access/admins/${secondMembership}`, { method: 'PATCH', as: owner.session, body: { isOwner: true } })).status, 200);
      const ownerMembership = (await access.AdminMembershipModel.findOne({ user: owner.userId }).lean())!._id.toString();

      // The second owner deactivates the first: allowed (one active owner remains)...
      assert.equal((await call(`/api/admin/access/admins/${ownerMembership}/deactivate`, { method: 'POST', as: second.session })).status, 200);
      // ...and the system never ends without an active owner: the service refuses the last one.
      const { setAdminActive } = await import('../src/modules/admin-access/admin-access.service.js');
      const fakeOwner = { userId: owner.userId, membershipId: ownerMembership, isOwner: true, roleId: null, roleName: null, permissions: {} };
      await assert.rejects(() => setAdminActive(fakeOwner, secondMembership, false), (error: any) => error.code === 'LAST_OWNER');
      assert.equal((await call(`/api/admin/access/admins/${ownerMembership}/activate`, { method: 'POST', as: second.session })).status, 200);
      assert.equal((await call('/api/admin/access/me', { as: owner.session })).json!.data.isOwner, true);
    });
  });

  describe('Logs', () => {
    it('records administrator actions with before / after values and the request id', async () => {
      const logs = await eventually(async () => {
        const result = await call('/api/admin/logs?module=services&limit=100', { as: owner.session });
        return result.json!.data.items.some((item: any) => item.action === 'services.edit') ? result : null;
      }, 'services log');
      const entry = logs.json!.data.items.find((item: any) => item.action === 'services.edit');
      const detail = await call(`/api/admin/logs/${entry.id}`, { as: owner.session });
      assert.equal(detail.status, 200);
      assert.equal(detail.json!.data.log.result, 'success');
      assert.ok(detail.json!.data.log.requestId);
      assert.ok(detail.json!.data.log.after);
      assert.ok(logs.json!.data.filters.modules.includes('admins'));
    });

    it('captures invitations, permission changes, denials, pricing and login events', async () => {
      owner.session = await login(owner.email); // an administrator's sign-in is logged
      const expected = ['admins.invitation.create', 'admins.invitation.accept', 'admins.invitation.reject', 'admins.invitation.revoke', 'admins.permissions.change', 'admins.owner.change', 'admins.role.create', 'admins.role.edit', 'admins.deactivate', 'admins.activate', 'admins.remove', 'access.denied', 'services.edit', 'pricing.edit', 'pricing.delete', 'questionnaires.edit', 'auth.login'];
      for (const action of expected) {
        await eventually(async () => {
          const result = await call(`/api/admin/logs?action=${action}&limit=5`, { as: owner.session });
          return result.json!.data.items.some((item: any) => item.action === action) ? result : null;
        }, action);
      }
      const all = await call('/api/admin/logs?limit=100', { as: owner.session });
      assert.ok(all.json!.data.total >= 13);
      const failures = await call('/api/admin/logs?result=failure&limit=100', { as: owner.session });
      assert.ok(failures.json!.data.items.every((item: any) => item.result === 'failure'));
      const byEmail = await call('/api/admin/logs?email=delegate&limit=100', { as: owner.session });
      assert.ok(byEmail.json!.data.items.length > 0);
      assert.ok(byEmail.json!.data.items.every((item: any) => item.actorEmail.includes('delegate')));
      const today = new Date().toISOString().slice(0, 10);
      const dated = await call(`/api/admin/logs?from=${today}&to=${today}`, { as: owner.session });
      assert.equal(dated.status, 200);
      assert.equal((await call('/api/admin/logs?limit=1000', { as: owner.session })).status, 422, 'bounded page size');
    });

    it('never stores passwords, tokens or invitation references', async () => {
      const references = (await NotificationModel.find({ type: 'admin_invitation' }).lean()).map((n) => refOf(n));
      const entries = await access.AdminAuditLogModel.find({}).lean();
      const dump = JSON.stringify(entries);
      for (const ref of references) assert.ok(ref && !dump.includes(ref));
      assert.ok(!dump.includes(PASSWORD));
      assert.deepEqual(redact({ password: 'x', nested: { refreshToken: 'y', title: 'ok' } }), { password: '[REDACTED]', nested: { refreshToken: '[REDACTED]', title: 'ok' } });
    });

    it('is append-only and read only for permitted administrators', async () => {
      const first = (await call('/api/admin/logs?limit=5', { as: owner.session })).json!.data.items[0];
      assert.equal((await call(`/api/admin/logs/${first.id}`, { method: 'DELETE', as: owner.session })).status, 404);
      assert.equal((await call(`/api/admin/logs/${first.id}`, { method: 'PATCH', as: owner.session, body: { action: 'x' } })).status, 404);
      assert.ok(await access.AdminAuditLogModel.exists({ _id: first.id }));
      assert.equal((await call('/api/admin/logs', { as: customer.session })).status, 403);
    });

    it('maps every Dashboard page route to a permission (unknown routes are owner-only)', () => {
      assert.deepEqual(
        [matchPolicy('GET', '/services')?.rule.page, matchPolicy('GET', '/services')?.rule.action],
        ['services', 'view'],
      );
      assert.equal(matchPolicy('PATCH', '/review-requests/abc/files/def')?.rule.page, 'review-requests');
      assert.equal(matchPolicy('GET', '/documents/abc/file')?.rule.action, 'export');
      assert.equal(matchPolicy('POST', '/calculators/tools/vat/publish')?.rule.action, 'publish');
      assert.equal(matchPolicy('DELETE', '/logs/abc'), null);
    });
  });
});
