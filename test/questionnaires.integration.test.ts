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
  MONGO_URI: replSet.getUri('dqa-flows-test'),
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

const PROFILE = { fullName: 'محمد أحمد علي', companyRole: 'owner', phone: '01012345678', governorate: 'القاهرة' };
const MAP = 'https://maps.app.goo.gl/AbCdEf123';
const tomorrow = new Date(Date.now() + 48 * 3600 * 1000).toISOString().slice(0, 10);

const { importReferenceContent, SEED_FLOWS, SEED_SUB_SERVICES } = await import('../src/modules/questionnaires/seed/flows-seed.js');
const { ensureInitialCatalog } = await import('../src/modules/catalog/catalog-seed.js');
const { ensureInitialPricing } = await import('../src/modules/pricing/pricing-seed.js');
const { PricingSectionModel } = await import('../src/modules/pricing/pricing.model.js');
const { ServiceQuestionModel, ServiceFlowModel } = await import('../src/modules/questionnaires/questionnaire.model.js');

type Account = Awaited<ReturnType<typeof account>>;

async function notificationsOf(userId: string, type: string, count: number) {
  const deadline = Date.now() + 4000;
  for (;;) {
    const rows = await NotificationModel.find({ user: userId, type }).sort({ _id: 1 }).lean();
    if (rows.length >= count || Date.now() > deadline) return rows as any[];
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

describe('service questionnaires', () => {
  let alice: Account;
  let bob: Account;
  let admin: Account;
  const idOf = async (slug: string) => (await ServiceModel.findOne({ slug }).lean())!._id.toString();
  const flowOf = async (slug: string) => (await call(`/api/services/${await idOf(slug)}/questionnaire`, { as: alice.session })).json!.data;
  /** Answers `labels` in order, following the paths the API returns. */
  const answer = (flow: any, labels: string[]) => {
    let current = flow.startQuestionId;
    return labels.map((label) => {
      const question = flow.questions.find((item: any) => item.id === current);
      const option = question.options.find((item: any) => item.label.startsWith(label));
      assert.ok(option, `${label} in ${question?.text}`);
      current = option.action.questionId;
      return { questionId: question.id, optionId: option.id };
    });
  };

  before(async () => {
    alice = await account('alice-flow@example.com');
    bob = await account('bob-flow@example.com');
    admin = await account('admin-flow@example.com');
    await UserModel.updateOne({ _id: admin.userId }, { $set: { role: 'admin' } });
    await ensureInitialCatalog();
    await ensureInitialPricing();
  });

  describe('reference content', () => {
    it('is imported once, with every path complete', async () => {
      const prices = await PricingSectionModel.countDocuments({});
      const services = await ServiceModel.countDocuments({});
      const first = await importReferenceContent();
      assert.equal(first.services.length, SEED_SUB_SERVICES.length);
      assert.equal(first.flows.length, SEED_FLOWS.length);
      assert.deepEqual(first.missing, []);
      assert.equal(await PricingSectionModel.countDocuments({}), prices + 4);
      assert.equal(await ServiceModel.countDocuments({}), services + 5);

      const list = await call('/api/admin/questionnaires', { as: admin.session });
      for (const service of list.json!.data.services.filter((item: any) => item.flow)) {
        const detail = await call(`/api/admin/questionnaires/${service.id}`, { as: admin.session });
        assert.deepEqual(detail.json!.data.warnings, [], service.title);
      }
      // Every sub-service without children is covered.
      const parents = new Set(list.json!.data.services.map((item: any) => item.parentId));
      const uncovered = list.json!.data.services.filter((item: any) => item.depth > 0 && !parents.has(item.id) && !item.flow);
      assert.deepEqual(uncovered.map((item: any) => item.title), []);
    });

    it('company formation has the suspension / liquidation path, once, as its fourth path', async () => {
      const parent = await ServiceModel.findOne({ slug: 'company-formation' }).lean();
      const children = await ServiceModel.find({ parent: parent!._id }).sort({ order: 1 }).lean();
      assert.deepEqual(
        children.map((child) => child.slug),
        ['new-company', 'amend-company', 'licenses-registers', 'suspend-or-liquidate'],
      );
      const fourth = children[3]!;
      assert.equal(fourth.title, 'إيقاف النشاط مؤقتاً أو تصفية الشركة نهائياً');
      assert.equal(fourth.bookingAction, 'احجز إجراءات التصفية أو إيقاف النشاط مع مكتب دقة');
      assert.equal(await ServiceModel.countDocuments({ title: fourth.title }), 1, 'no duplicate path');

      const flow = await flowOf('suspend-or-liquidate');
      assert.equal(flow.available, true);
      assert.equal(flow.questions.length, 1, 'one main question');
      const [question] = flow.questions;
      assert.equal(question.text, 'ما هو الإجراء المطلوب لإغلاق أو إيقاف شركتك؟');
      assert.deepEqual(
        question.options.map((option: any) => option.label),
        [
          'إيقاف النشاط مؤقتاً (تجميد الملف الضريبي والتأميني)',
          'غلق وشطب منشأة فردية أو نشاط مهني نهائياً',
          'تصفية شركة أموال (ذ.م.م / شخص واحد / مساهمة) أو شركة أشخاص',
        ],
      );
      const texts = question.options.map((option: any) => JSON.stringify(option.blocks));
      assert.match(texts[0], /خلال 30 يوماً من تاريخ التوقف الفعلي \(بحد أقصى سنة قابلة للتجديد\)/);
      assert.match(texts[1], /استمارة 6 لصاحب العمل والعاملين/);
      assert.match(texts[2], /تمر التصفية بمرحلتين قانونيتين/);
      assert.match(texts[2], /وضع الشركة تحت التصفية: عقد جمعية عامة غير عادية لتعيين مصفٍ قانوني/);
      assert.match(texts[2], /إنهاء التصفية والشطب: إعداد المركز المالي النهائي للتصفية من المحاسب القانوني/);
      // Every answer ends the questionnaire with its result (then the one booking action of the path).
      assert.ok(question.options.every((option: any) => option.action.type === 'finish'));
    });

    it('imports a path under a parent whose slug an admin changed (production: company-information)', async () => {
      const parentId = await idOf('company-formation');
      const renamed = await call(`/api/admin/services/${parentId}`, { method: 'PATCH', body: { slug: 'company-information', confirmSlugChange: true }, as: admin.session });
      assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
      // As in production: the path was never imported (its parent was not found under the old slug).
      const old = await ServiceModel.findOne({ slug: 'suspend-or-liquidate' }).lean();
      await ServiceQuestionModel.deleteMany({ service: old!._id });
      await ServiceFlowModel.deleteMany({ service: old!._id });
      await ServiceModel.deleteOne({ _id: old!._id });
      await ServiceModel.db.collection('content_imports').deleteMany({ _id: { $in: ['service:suspend-or-liquidate', 'flow:suspend-or-liquidate'] } as any });
      const before = await ServiceModel.countDocuments({});

      const outcome = await importReferenceContent();
      assert.deepEqual(outcome.services, ['إيقاف النشاط مؤقتاً أو تصفية الشركة نهائياً']);
      assert.deepEqual(outcome.flows, ['suspend-or-liquidate']);
      assert.deepEqual(outcome.missing, []);
      assert.equal(await ServiceModel.countDocuments({}), before + 1, 'only the missing path is added');

      const parent = (await ServiceModel.findById(parentId).lean())!;
      assert.equal(parent.slug, 'company-information', "the admin's slug is kept");
      const tree = (await call('/api/services')).json!.data.services;
      const node = tree.find((service: any) => service.id === parentId);
      assert.deepEqual(
        node.children.map((child: any) => [child.slug, child.hasQuestionnaire]),
        [['new-company', true], ['amend-company', true], ['licenses-registers', false], ['suspend-or-liquidate', true]],
      );
      const flow = await flowOf('suspend-or-liquidate');
      assert.equal(flow.available, true);
      assert.equal(flow.questions[0].options.length, 3);

      // Next start: nothing more, never a second copy.
      const again = await importReferenceContent();
      assert.deepEqual([again.services, again.flows], [[], []]);
      assert.equal(await ServiceModel.countDocuments({ title: 'إيقاف النشاط مؤقتاً أو تصفية الشركة نهائياً' }), 1);
      assert.equal((await call(`/api/admin/services/${parentId}`, { method: 'PATCH', body: { slug: 'company-formation', confirmSlugChange: true }, as: admin.session })).status, 200);
    });

    it('withholding tax: professional fees and commissions are two answers, also in a database imported before', async () => {
      const FEES = 'الأتعاب المهنية (محامي / محاسب / استشاري)';
      const FEES_TEXT = 'تخصم 5% من صافي الفاتورة (قبل ضريبة القيمة المضافة) لأي مبلغ يزيد عن 100 جنيه (لو الفاتورة 100 جنيه أو أقل لا يوجد خصم)';
      const COMM = 'عمولات أو سمسرة';
      const COMM_TEXT = 'تخصم 5% من صافي الفاتورة (قبل ضريبة القيمة المضافة) لأي مبلغ يزيد عن 300 جنيه (لو الفاتورة 300 جنيه أو أقل لا يوجد خصم)';
      const service = await idOf('withholding-tax');
      const labels = async () => {
        const question = (await ServiceQuestionModel.findOne({ service, 'options.label': FEES }).lean())!;
        return [...question.options].sort((a, b) => a.order - b.order);
      };
      const imported = await labels();
      assert.deepEqual(imported.map((option) => option.label), ['شراء سلع أو توريدات أو مقاولات', 'خدمات عامة أو نقل أو صيانة', FEES, COMM]);

      // As in production: the single combined answer, with a price rule on it.
      const question = (await ServiceQuestionModel.findOne({ service, 'options.label': FEES }).lean())!;
      const fees = imported[2]!;
      const old = imported.slice(0, 2).concat([{ ...fees, label: 'أتعاب مهنية (محامي / محاسب / استشاري) أو عمولات', blocks: [{ tone: 'result', title: '', text: 'تخصم 5% من صافي الفاتورة أياً كانت قيمة الفاتورة (حتى لو أقل من 300 جنيه).', items: [] }] as any }]);
      await ServiceQuestionModel.updateOne({ _id: question._id }, { $set: { options: old } });
      const rule = { name: 'أتعاب', isActive: true, conditions: [{ question: question._id, options: [fees._id] }], result: { type: 'none', item: null } };
      await ServiceFlowModel.updateOne({ service }, { $set: { pricing: { rules: [rule], fallback: null } } });
      await ServiceModel.db.collection('content_imports').deleteMany({ _id: 'split:withholding-fees-commissions' } as any);

      const outcome = await importReferenceContent();
      assert.deepEqual(outcome.notices, ['withholding-fees-commissions']);
      const after = await labels();
      assert.deepEqual(after.map((option) => [option.label, option.blocks.map((block) => block.text)]), [
        ['شراء سلع أو توريدات أو مقاولات', [imported[0]!.blocks[0]!.text]],
        ['خدمات عامة أو نقل أو صيانة', [imported[1]!.blocks[0]!.text]],
        [FEES, [FEES_TEXT]],
        [COMM, [COMM_TEXT]],
      ]);
      assert.equal(after[2]!._id.toString(), fees._id.toString(), 'the original answer keeps its id');
      assert.equal(after[3]!.action.type, 'question');
      assert.equal(after[3]!.action.question!.toString(), fees.action.question!.toString(), 'same next question');
      const flow = (await ServiceFlowModel.findOne({ service }).lean())!;
      assert.deepEqual(flow.pricing!.rules[0]!.conditions[0]!.options.map(String), [fees._id.toString(), after[3]!._id.toString()]);

      // The public questionnaire, and never twice.
      const shown = await flowOf('withholding-tax');
      assert.deepEqual(shown.questions[0].options.map((option: any) => option.label).slice(2), [FEES, COMM]);
      assert.deepEqual((await importReferenceContent()).notices, []);
      assert.equal((await labels()).length, 4);
      await ServiceFlowModel.updateOne({ service }, { $unset: { pricing: 1 } });
    });

    it('never restores or overwrites what an admin changed', async () => {
      const flow = await flowOf('vat');
      await ServiceQuestionModel.deleteOne({ _id: flow.questions[0].id });
      await PricingSectionModel.deleteOne({ title: 'خدمات الثروة العقارية' });
      const questions = await ServiceQuestionModel.countDocuments({});
      const again = await importReferenceContent();
      assert.deepEqual([again.services, again.flows, again.prices], [[], [], []]);
      assert.equal(await ServiceQuestionModel.countDocuments({}), questions);
      assert.equal(await PricingSectionModel.countDocuments({ title: 'خدمات الثروة العقارية' }), 0);
    });

    it('adds the social insurance notices once to a questionnaire imported before them', async () => {
      const service = await idOf('manage-insurance-file');
      const imports = mongoose.connection.collection<{ _id: string }>('content_imports');
      const marker = { _id: 'notice:insurance-january-limits' };
      const read = async () => {
        const question = (await ServiceQuestionModel.findOne({ service }).lean()) as any;
        return { question, option: question.options.find((item: any) => item.label.includes('استمارة (2)')) };
      };
      const isNotice = (block: any) => block.tone === 'legal';

      // A new import has both, right after the box with the January limits and rates.
      const fresh = await read();
      assert.deepEqual(fresh.option.blocks.map((block: any) => block.tone), ['warning', 'result', 'legal', 'legal', 'help']);
      // The office's exact wording, with nothing added.
      const exact = [
        'عند ذكر الحد الأدنى والأقصى لأجر الاشتراك التأميني في شهر يناير، أضف تنويهاً صريحاً بأن القانون يلزم بزيادة الحدين الأدنى والأقصى بنسبة 15% سنوياً في أول يناير من كل عام وفقاً لقانون التأمينات 148 لسنة 2019 (بما يشمل زيادة يناير 2026 ويناير 2027 القادمة).',
        'ومراعاة تطبيق الزيادة الدورية لنسبة الاشتراكات التأمينية بواقع 1% كل 7 سنوات وفقاً للمادة (19) من القانون (تُقسم مناصفة بواقع 0.5% على صاحب العمل و0.5% على العامل، وتبدأ أول زيادة في 1 يناير 2027).',
      ];
      const asBoxes = (texts: string[]) => texts.map((text) => ({ tone: 'legal', title: '', text, items: [] }));
      assert.deepEqual(fresh.option.blocks.slice(2, 4), asBoxes(exact));
      assert.match(fresh.option.blocks[1].items[0], /الحد الأدنى لأجر الاشتراك 3,200/);

      // The live state before this change, with a text the admin edited.
      const edited = 'نص عدله المشرف';
      const strip = async () => {
        const { question, option } = await read();
        await ServiceQuestionModel.updateOne({ _id: question._id, 'options._id': option._id }, { $set: { 'options.$.blocks': option.blocks.filter((block: any) => !isNotice(block)) } });
      };
      await strip();
      await ServiceQuestionModel.updateOne({ _id: fresh.question._id, 'options._id': fresh.option._id }, { $set: { 'options.$.blocks.0.text': edited } });
      const before = await read();
      await imports.deleteOne(marker);

      const outcome = await importReferenceContent();
      assert.deepEqual([outcome.notices, outcome.unplaced, outcome.flows], [['insurance-january-limits'], [], []]);
      const after = await read();
      assert.equal(after.option.blocks[0].text, edited);
      assert.deepEqual(after.option.blocks.slice(2, 4), fresh.option.blocks.slice(2, 4));
      // Nothing else of the question changed.
      const rest = ({ updatedAt, ...question }: any) => ({ ...question, options: question.options.map((item: any) => ({ ...item, blocks: item.blocks.filter((block: any) => !isNotice(block)) })) });
      assert.deepEqual(rest(after.question), rest(before.question));

      // The Dashboard shows them, and customers get the same boxes.
      const detail = (await call(`/api/admin/questionnaires/${service}`, { as: admin.session })).json!.data;
      const shown = detail.questions[0].options.find((item: any) => item.label.includes('استمارة (2)'));
      assert.equal(shown.blocks.filter(isNotice).length, 2);
      const customer = (await flowOf('manage-insurance-file')).questions[0].options.find((item: any) => item.label.includes('استمارة (2)'));
      assert.deepEqual(customer.blocks, shown.blocks);
      assert.deepEqual(customer.blocks.slice(2, 4), asBoxes(exact));

      // Edited from the Dashboard (the editor sends the question's answers): saved and shown to customers.
      const payload = (texts: string[]) => ({
        // `price` is the read-only view of `priceItemId` (the editor never sends it back).
        options: detail.questions[0].options.map(({ action, price: _price, ...item }: any) => ({
          ...item,
          blocks: item.id === shown.id ? [...item.blocks.slice(0, 2), ...asBoxes(texts), ...item.blocks.slice(4)] : item.blocks,
          action: { type: action.type, ...(action.questionId && { questionId: action.questionId }), ...(action.serviceId && { serviceId: action.serviceId }) },
        })),
      });
      const save = (texts: string[]) => call(`/api/admin/questionnaires/${service}/questions/${detail.questions[0].id}`, { method: 'PATCH', as: admin.session, body: payload(texts) });
      const saved = await save(['تنويه معدل', exact[1]!]);
      assert.equal(saved.status, 200, JSON.stringify(saved.json));
      const reread = (await flowOf('manage-insurance-file')).questions[0].options.find((item: any) => item.id === shown.id);
      assert.deepEqual(reread.blocks.slice(2, 4), asBoxes(['تنويه معدل', exact[1]!]));
      assert.deepEqual((await importReferenceContent()).notices, [], 'an edited notice is never added again');

      // Deleted by the admin: never restored.
      await strip();
      assert.deepEqual((await importReferenceContent()).notices, []);
      assert.equal((await read()).option.blocks.filter(isNotice).length, 0);

      // The text it belongs to is gone: reported, nothing is changed.
      await imports.deleteOne(marker);
      const { question, option } = await read();
      await ServiceQuestionModel.updateOne({ _id: question._id, 'options._id': option._id }, { $set: { 'options.$.blocks': [] } });
      assert.deepEqual((await importReferenceContent()).unplaced, ['insurance-january-limits']);
      assert.deepEqual((await read()).option.blocks, []);
      await ServiceQuestionModel.updateOne({ _id: question._id, 'options._id': option._id }, { $set: { 'options.$.blocks': fresh.option.blocks } });
    });

    it('marks the services that have questions in the public tree', async () => {
      const tree = (await call('/api/services')).json!.data;
      const formation = tree.services.find((node: any) => node.slug === 'company-formation');
      assert.equal(formation.hasQuestionnaire, false);
      assert.equal(formation.children.find((node: any) => node.slug === 'new-company').hasQuestionnaire, true);
      const flow = await flowOf('needs-card');
      assert.equal(flow.available, true);
      assert.equal(flow.questions.length, 0);
      assert.equal(flow.intro.length, 1);
      assert.equal((await flowOf('real-estate-tax')).actionLabel, 'احجز جلسة فحص أو تصالح ضريبي عقاري مع مكتب دقة');
      assert.equal((await flowOf('income-tax')).actionLabel, 'احجز جلسة فحص عاجلة مع مكتب دقة');
    });

    it('serves the questions to signed-in users only', async () => {
      const guest = await call(`/api/services/${await idOf('vat')}/questionnaire`);
      assert.equal(guest.status, 401);
      assert.equal(guest.json!.code, 'AUTH_REQUIRED');
      // The catalogue itself stays public.
      assert.equal((await call('/api/services')).status, 200);
    });
  });

  describe('submission', () => {
    let requestId = '';
    const path = ['نشاط تجاري', 'أنا بمفردي', 'أقل تكلفة', 'لدي مقر', 'جميع الشركاء'];
    const submit = (as: Session, body: object) => call('/api/review-requests/questionnaire', { as, body });

    it('creates a real request with the answers, once', async () => {
      const flow = await flowOf('new-company');
      const body = { clientKey: 'flow-key-0001', serviceId: flow.service.id, answers: answer(flow, path), contactPreference: 'call', profile: PROFILE, description: 'أريد البدء قريباً' };
      assert.equal((await submit(null, body)).status, 401);
      const created = await submit(alice.session, body);
      assert.equal(created.status, 201, JSON.stringify(created.json));
      assert.equal((await submit(alice.session, body)).status, 200);
      assert.equal(await ReviewRequestModel.countDocuments({ owner: alice.userId }), 1);
      requestId = created.json!.data.request.id;

      const detail = (await call(`/api/review-requests/${requestId}`, { as: alice.session })).json!.data;
      assert.equal(detail.request.source, 'questionnaire');
      assert.equal(detail.request.service.title, 'تأسيس شركة جديدة من الصفر');
      assert.ok(path.every((label, index) => detail.answers[index].answer.startsWith(label)) && detail.answers.length === path.length);
      assert.ok(detail.answers[2].blocks[0].title.includes('منشأة فردية'));
      assert.equal((await call(`/api/review-requests/${requestId}`, { as: bob.session })).status, 404);

      const [mine] = await notificationsOf(alice.userId, 'review_request_submitted', 1);
      assert.match(mine.body, /تأسيس شركة جديدة من الصفر.*مكالمة تليفونية/);
      assert.equal(mine.destination.screen, 'review-request');
      const [team] = await notificationsOf(admin.userId, 'review_request_submitted', 1);
      assert.equal(team.title, 'طلب خدمة جديد');
      assert.equal(team.destination.screen, 'admin-review-request');
      assert.equal(team.destination.params.id, requestId);
    });

    it('refuses incomplete, invented and foreign answers', async () => {
      const flow = await flowOf('new-company');
      const base = { serviceId: flow.service.id, contactPreference: 'call', profile: PROFILE };
      const answers = answer(flow, path);
      const codes = await Promise.all([
        submit(alice.session, { ...base, clientKey: 'flow-key-bad1', answers: answers.slice(0, 3) }),
        submit(alice.session, { ...base, clientKey: 'flow-key-bad2', answers: [answers[1], answers[0]] }),
        submit(alice.session, { ...base, clientKey: 'flow-key-bad3', answers: [{ questionId: answers[0]!.questionId, optionId: answers[1]!.optionId }] }),
        submit(alice.session, { ...base, clientKey: 'flow-key-bad4', answers: [...answers, answers[0]] }),
      ]);
      assert.deepEqual(codes.map((item) => item.json?.code), ['QUESTIONNAIRE_INCOMPLETE', 'QUESTIONNAIRE_CHANGED', 'QUESTIONNAIRE_CHANGED', 'QUESTIONNAIRE_CHANGED']);
    });

    it('lets the team ask for documents and give an appointment, and tells the customer', async () => {
      const status = (body: object) => call(`/api/admin/review-requests/${requestId}/status`, { as: admin.session, body });
      const asked = await status({ status: 'info_required', message: 'من فضلك ارفع عقد المقر', destination: { screen: 'documents-upload' } });
      assert.equal(asked.status, 200, JSON.stringify(asked.json));
      const [info] = await notificationsOf(alice.userId, 'review_request_info_required', 1);
      assert.deepEqual({ ...info.destination.params }, { id: requestId, focus: 'documents' });
      assert.equal(info.destination.screen, 'review-request');

      const send = (body: object) => call(`/api/admin/review-requests/${requestId}/messages`, { as: admin.session, body });
      assert.equal((await send({ body: '' })).status, 422);
      const appointment = { date: tomorrow, time: '15:30', location: 'مكتب دقة، مدينة نصر', mapUrl: MAP };
      assert.equal((await send({ appointment: { ...appointment, mapUrl: 'https://evil.example/maps' } })).status, 422);
      assert.equal((await send({ appointment: { ...appointment, date: '2020-01-01' } })).status, 422);
      const sent = await send({ appointment });
      assert.equal(sent.status, 200, JSON.stringify(sent.json));
      const [message] = await notificationsOf(alice.userId, 'review_request_message', 1);
      assert.match(message.body, /مدينة نصر/);
      assert.equal(message.link.url, MAP);
      const inbox = (await call('/api/notifications?limit=5', { as: alice.session })).json!.data;
      assert.ok(inbox.items.some((item: any) => item.link?.url === MAP));

      const detail = (await call(`/api/review-requests/${requestId}`, { as: alice.session })).json!.data;
      assert.equal(detail.request.status, 'info_required');
      assert.equal(detail.request.appointment.mapUrl, MAP);
      assert.equal(detail.messages[0].destination.label, 'رفع المستندات');
      assert.equal(detail.messages[1].appointment.location, 'مكتب دقة، مدينة نصر');

      const profile = await send({ body: 'من فضلك أكمل بياناتك', destination: { screen: 'complete-profile' } });
      assert.equal(profile.status, 200);
      const rows = await notificationsOf(alice.userId, 'review_request_message', 2);
      assert.equal(rows[1].destination.screen, 'complete-profile');
    });

    it('lists service requests and contact messages together, per customer', async () => {
      const contact = await call('/api/contact/messages', {
        as: alice.session,
        body: { clientKey: 'contact-key-01', name: 'محمد أحمد', phone: '01012345678', topic: 'appointment', message: 'أريد زيارة المكتب' },
      });
      assert.equal(contact.status, 201, JSON.stringify(contact.json));
      const contactId = contact.json!.data.message.id;
      const reply = await call(`/api/admin/contact/messages/${contactId}/replies`, {
        as: admin.session,
        body: { appointment: { date: tomorrow, time: '10:00', location: 'المكتب' }, destination: { screen: 'review-request', requestId } },
      });
      assert.equal(reply.status, 201, JSON.stringify(reply.json));
      const [notification] = await notificationsOf(alice.userId, 'contact_reply', 1);
      assert.equal(notification.title, 'تم تحديد موعدك مع مكتب دقة');
      assert.equal(notification.destination.screen, 'review-request');

      const list = (await call('/api/my-requests', { as: alice.session })).json!.data;
      assert.deepEqual(list.items.map((item: any) => item.kind), ['contact', 'request']);
      assert.equal(list.items[0].appointment.location, 'المكتب');
      assert.equal(list.items[1].awaitingCustomer, true);
      assert.deepEqual(list.counts, { all: 2, service: 1, documents: 0, contact: 1 });
      const service = (await call('/api/my-requests?type=service', { as: alice.session })).json!.data;
      assert.deepEqual(service.items.map((item: any) => item.id), [requestId]);
      assert.equal((await call('/api/my-requests?type=contact&limit=1', { as: alice.session })).json!.data.items.length, 1);
      assert.equal((await call('/api/my-requests', { as: bob.session })).json!.data.total, 0);
      assert.equal((await call('/api/my-requests')).status, 401);
    });

    it('prefills the popup from the last request', async () => {
      const defaults = (await call('/api/review-requests/profile-defaults', { as: alice.session })).json!.data;
      assert.equal(defaults.profile.governorate, 'القاهرة');
      await UserModel.updateOne({ _id: bob.userId }, { $set: { 'profile.companyRole': 'finance', 'profile.headquarters': 'الجيزة' } });
      const fresh = (await call('/api/review-requests/profile-defaults', { as: bob.session })).json!.data;
      assert.deepEqual([fresh.profile.companyRole, fresh.profile.governorate], ['finance', 'الجيزة']);
    });
  });

  describe('Dashboard', () => {
    let serviceId = '';
    const api = (path: string, options: object = {}) => call(`/api/admin/questionnaires/${serviceId}${path}`, { as: admin.session, ...options });

    it('is for admins only', async () => {
      serviceId = await idOf('company-formation');
      assert.equal((await call('/api/admin/questionnaires')).status, 401);
      assert.equal((await call('/api/admin/questionnaires', { as: alice.session })).status, 403);
      assert.equal((await call(`/api/admin/questionnaires/${serviceId}/questions`, { as: alice.session, body: { text: 'سؤال' } })).status, 403);
    });

    it('builds a conditional questionnaire for any service', async () => {
      const finish = { type: 'finish' };
      const second = await api('/questions', { body: { text: 'السؤال الثاني', options: [{ label: 'تم', action: finish }] } });
      assert.equal(second.status, 201, JSON.stringify(second.json));
      const secondId = second.json!.data.questionId;
      const first = await api('/questions', {
        body: {
          text: 'السؤال الأول',
          stage: 'البداية',
          options: [
            { label: 'أكمل', icon: 'bolt', blocks: [{ tone: 'warning', title: 'تنبيه', text: 'رسالة فورية' }], action: { type: 'question', questionId: secondId } },
            { label: 'إنهاء', action: finish },
            { label: 'خدمة أخرى', action: { type: 'service', serviceId: await idOf('vat') } },
          ],
        },
      });
      const firstId = first.json!.data.questionId;
      assert.equal((await api('/questions/reorder', { method: 'PUT', body: { orderedIds: [firstId, secondId] } })).status, 200);
      const saved = await api('/settings', { method: 'PUT', body: { actionLabel: 'اطلب الآن', contactMethods: ['whatsapp'], startQuestionId: firstId } });
      assert.equal(saved.status, 200, JSON.stringify(saved.json));
      assert.deepEqual(saved.json!.data.warnings, []);

      const flow = await flowOf('company-formation');
      assert.equal(flow.actionLabel, 'اطلب الآن');
      assert.deepEqual(flow.popup.contactMethods, [{ value: 'whatsapp', label: 'رسالة واتساب' }]);
      assert.equal(flow.startQuestionId, firstId);
      assert.equal(flow.questions[0].options[2].action.path.join('/'), 'tax-inspection/vat');

      // Deactivated destination: the answer ends the flow instead of leading nowhere.
      await api(`/questions/${secondId}`, { method: 'PATCH', body: { isActive: false } });
      assert.equal((await flowOf('company-formation')).questions[0].options[0].action.type, 'finish');
      assert.ok((await api('')).json!.data.warnings.some((item: any) => item.kind === 'option_target_missing'));
      await api(`/questions/${secondId}`, { method: 'PATCH', body: { isActive: true } });

      // Editing answers keeps their ids.
      const question = (await api('')).json!.data.questions[0];
      const options = question.options.map(({ id, label, action, icon }: any) => ({
        id,
        label,
        icon,
        action: action.type === 'question' ? { type: 'question', questionId: action.questionId } : action.type === 'service' ? { type: 'service', serviceId: action.serviceId } : finish,
      }));
      const edited = await api(`/questions/${firstId}`, { method: 'PATCH', body: { options: options.slice(0, 2).reverse() } });
      assert.equal(edited.status, 200, JSON.stringify(edited.json));
      assert.deepEqual(edited.json!.data.questions[0].options.map((item: any) => item.id), [options[1].id, options[0].id]);

      const used = await api(`/questions/${secondId}`, { method: 'DELETE' });
      assert.equal(used.status, 409);
      assert.equal(used.json!.code, 'QUESTION_IN_USE');
      assert.equal((await api(`/questions/${secondId}?force=true`, { method: 'DELETE' })).status, 200);
      assert.equal((await flowOf('company-formation')).questions[0].options[1].action.type, 'finish');
    });

    it('validates destinations and texts', async () => {
      const other = (await flowOf('income-tax')).questions[0].id;
      const bad = await api('/questions', { body: { text: 'سؤال', options: [{ label: 'أ', action: { type: 'question', questionId: other } }] } });
      assert.equal(bad.status, 422);
      assert.ok(bad.json!.errors!['options.0.action.questionId']);
      assert.equal((await api('/questions', { body: { text: ' ', options: [] } })).status, 422);
      assert.equal((await api('/settings', { method: 'PUT', body: { contactMethods: [] } })).status, 422);
    });

    it('hides an inactive questionnaire and cleans up after a deleted service', async () => {
      await api('/settings', { method: 'PUT', body: { isActive: false } });
      assert.equal((await flowOf('company-formation')).available, false);
      const target = await idOf('suspend-or-liquidate');
      assert.equal((await call(`/api/admin/services/${target}?force=true`, { method: 'DELETE', as: admin.session })).status, 200);
      assert.equal(await ServiceFlowModel.countDocuments({ service: target }), 0);
      assert.equal(await ServiceQuestionModel.countDocuments({ service: target }), 0);
    });
  });
});
