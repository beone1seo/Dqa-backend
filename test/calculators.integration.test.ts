/**
 * "الآلة الحاسبة" (DQA_Dynamic_Client_System_v13.xlsx): the public calculators and advisor, and
 * "إدارة الآلة الحاسبة", against a throwaway in-memory MongoDB (the real database is never touched).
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
  MONGO_URI: replSet.getUri('dqa-calculators-test'),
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
const models = await import('../src/modules/calculators/calculator.model.js');
const { applyFormulaSource, ensureInitialCalculators, fixStoredSpelling } = await import('../src/modules/calculators/calculator-seed.js');
const { fixSpelling, seedTool } = await import('../src/modules/calculators/initial-calculators.js');
const { WORKBOOK_ADVISORS, WORKBOOK_TEXTS } = await import('../src/modules/calculators/workbook-data.js');

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await Promise.all([
    UserModel.init(),
    models.CalculatorSettingsModel.init(),
    models.CalculatorPageModel.init(),
    models.CalculatorToolModel.init(),
    models.CalculatorOutcomeModel.init(),
    models.CalculatorFeeChangeModel.init(),
  ]);
  await ensureInitialCalculators();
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

/** The calculator is for signed-in users only: its API is called with the customer's session. */
const asUser = (path: string, options: Parameters<typeof call>[1] = {}) => call(path, { as: customer.session, ...options });
const calc = (key: string, body: unknown) => asUser(`/api/calculators/tools/${key}/calculate`, { body });

let admin: Awaited<ReturnType<typeof account>>;
let customer: Awaited<ReturnType<typeof account>>;

describe('calculators', () => {
  before(async () => {
    admin = await account('calc-admin@example.com');
    await UserModel.updateOne({ _id: admin.userId }, { $set: { role: 'admin' } });
    customer = await account('calc-customer@example.com');
  });

  describe('calculator pages (signed-in users only)', () => {
    it('answers guests and invalid sessions with 401 on every calculator endpoint', async () => {
      const endpoints: [string, { method?: string; body?: unknown }][] = [
        ['/api/calculators', {}],
        ['/api/calculators/pages/tax', {}],
        ['/api/calculators/pages/advisor', {}],
        ['/api/calculators/pages/references', {}],
        ['/api/calculators/tools/vat/calculate', { body: { amount: 1000, option: 'general' } }],
        ['/api/calculators/tools/advisor-audits/calculate', { body: { answers: { q1: 'o1', q2: 'o1' } } }],
      ];
      for (const [path, options] of endpoints) {
        for (const client of ['web', 'mobile'] as const) {
          const guest = await call(path, { ...options, client });
          assert.equal(guest.status, 401, `${client} guest ${path}`);
          assert.equal(guest.json!.code, 'AUTH_REQUIRED');
          assert.ok(!guest.text.includes('الحاسبات الضريبية') && !guest.text.includes('"result"'), 'no calculator data for guests');
        }
        assert.equal((await call(path, { ...options, as: { token: 'not-a-valid-token' } })).status, 401, `invalid token ${path}`);
        assert.equal((await asUser(path, options)).status, 200, `signed in ${path}`);
      }
      // The admin management API keeps its own rule: customers are refused.
      assert.equal((await call('/api/admin/calculators', { as: customer.session })).status, 403);
    });

    it('lists the three pages and serves each with its tools', async () => {
      const index = await asUser('/api/calculators', { client: 'web' });
      assert.equal(index.status, 200, index.text);
      assert.equal(index.json!.data.settings.title, 'الآلة الحاسبة');
      assert.deepEqual(index.json!.data.pages.map((page: any) => page.key), ['tax', 'advisor', 'references']);

      const tax = await asUser('/api/calculators/pages/tax');
      assert.deepEqual(tax.json!.data.tools.map((tool: any) => tool.key), ['simplified-tax', 'withholding-tax', 'vat']);
      const advisor = await asUser('/api/calculators/pages/advisor');
      assert.deepEqual(advisor.json!.data.tools.map((tool: any) => tool.kind), ['advisor', 'advisor', 'advisor', 'advisor', 'advisor'], 'five advisors, the retired quick check is not served');
      const references = await asUser('/api/calculators/pages/references');
      const comparison = references.json!.data.tools.find((tool: any) => tool.key === 'entity-comparison');
      assert.equal(comparison.config.columns.length, 4);
      assert.equal(comparison.config.rows.length, 6);
      const calendar = references.json!.data.tools.find((tool: any) => tool.key === 'tax-calendar');
      assert.equal(calendar.config.entries.length, 9);
    });

    it('never sends advisor outcomes or internal rates with the page', async () => {
      const advisor = await asUser('/api/calculators/pages/advisor');
      assert.ok(!advisor.text.includes(WORKBOOK_TEXTS[WORKBOOK_ADVISORS[0]!.outcomes[0]!.table[0]]!), 'no workbook output in the page data');
      const tax = await asUser('/api/calculators/pages/tax');
      const withholding = tax.json!.data.tools.find((tool: any) => tool.key === 'withholding-tax');
      assert.equal(withholding.config.options[0].rate, undefined);
    });
  });

  describe('tax calculators (workbook formulas)', () => {
    it('simplified tax: flat rate per band, boundaries in the lower band, message above 20 million', async () => {
      const cases: [number, string, number | null][] = [
        [0, '0%', 0],
        [500_000, '0.40%', 2_000],
        [500_001, '0.50%', 2_500.01],
        [2_000_000, '0.50%', 10_000],
        [3_000_000, '0.75%', 22_500],
        [10_000_000, '1.00%', 100_000],
        [20_000_000, '1.50%', 300_000],
        [20_000_001, 'فحص دفتري (أكثر من 20 مليون)', null],
      ];
      for (const [amount, rateLabel, tax] of cases) {
        const result = await calc('simplified-tax', { amount });
        assert.equal(result.status, 200, result.text);
        assert.equal(result.json!.data.result.rateLabel, rateLabel, String(amount));
        assert.equal(result.json!.data.result.tax, tax, String(amount));
      }
      const above = await calc('simplified-tax', { amount: '25,000,000' });
      assert.equal(above.json!.data.result.message, 'يلزم اعتماد ميزانية من محاسب قانوني');
      assert.equal((await calc('simplified-tax', { amount: -1 })).status, 422);
      assert.equal((await calc('simplified-tax', {})).status, 422);
    });

    it('withholding (Form 41): sheet order of checks and the 300 threshold', async () => {
      const run = async (amount: number, option: string) => (await calc('withholding-tax', { amount, option })).json!.data.result;
      const professional = await run(10_000, 'professional');
      assert.equal(professional.rate, 0.05);
      assert.equal(professional.withheld, 500);
      assert.equal(professional.net, 9_500);
      assert.equal((await run(200, 'professional')).rate, 0.05, '5% whatever the amount');
      assert.equal((await run(300, 'supplies')).rate, 0, 'up to 300 nothing is withheld');
      assert.equal((await run(301, 'supplies')).rate, 0.01);
      assert.equal((await run(301, 'services')).rate, 0.03);
      assert.equal((await run(50_000, 'exempt')).rate, 0);
      const unknown = await calc('withholding-tax', { amount: 1000, option: 'other' });
      assert.equal(unknown.status, 422, 'an option outside the list is refused');
    });

    it('VAT: rate of the category, tax and total', async () => {
      const result = (await calc('vat', { amount: 10_000, option: 'general' })).json!.data.result;
      assert.deepEqual([result.rate, result.vat, result.total], [0.14, 1_400, 11_400]);
      const zero = (await calc('vat', { amount: 10_000, option: 'zero' })).json!.data.result;
      assert.deepEqual([zero.rate, zero.vat, zero.total], [0, 0, 10_000]);
    });
  });

  describe('advisors: the visible formulas are the only source', () => {
    it('shows the formula outputs of every workbook combination, never the hidden table', async () => {
      for (const advisor of WORKBOOK_ADVISORS) {
        for (const outcome of advisor.outcomes) {
          const result = await calc(advisor.key, { answers: outcome.answers });
          assert.equal(result.status, 200, result.text);
          const data = result.json!.data.result;
          assert.equal(data.pending, false, `${advisor.key} ${JSON.stringify(outcome.answers)} is not pending`);
          ['recommendation', 'fee', 'documents'].forEach((field, index) => {
            assert.equal(data[field].status, 'approved');
            assert.equal(data[field].text, fixSpelling(WORKBOOK_TEXTS[outcome.formula[index]!]!), `${advisor.key} ${field} = formula output`);
          });
        }
      }
    });

    it('writes "مقاولات" correctly (the workbook spells it "مقاوالت") and corrects a database seeded before', async () => {
      const WRONG = 'مقاوالت';
      const RIGHT = 'مقاولات';
      assert.ok(WORKBOOK_TEXTS.some((text) => text.includes(WRONG)), 'the workbook extraction keeps the original spelling');
      const stored = async () => JSON.stringify([await models.CalculatorToolModel.find({}).lean(), await models.CalculatorOutcomeModel.find({}).lean()]);
      assert.ok(!(await stored()).includes(WRONG), 'nothing is seeded with the misspelling');
      assert.equal(seedTool('withholding-tax')!.config.options[0].label, `توريدات و${RIGHT} (1%)`);

      // A database seeded before the correction: misspelled labels, drafts and advisor outputs.
      let field: 'recommendation' | 'fee' | 'documents' = 'recommendation';
      let outcome = null;
      for (const name of ['recommendation', 'documents', 'fee'] as const) {
        outcome = await models.CalculatorOutcomeModel.findOne({ [`${name}.formula`]: { $regex: RIGHT }, [`${name}.approved`]: { $regex: RIGHT } }).lean();
        if (outcome) {
          field = name;
          break;
        }
      }
      assert.ok(outcome, 'an advisor output mentions مقاولات');
      const misspell = (text: string) => text.replaceAll(RIGHT, WRONG);
      const tools = models.CalculatorToolModel.collection;
      const vat = (await tools.findOne({ key: 'vat' }))!;
      const options = vat.config.options.map((option: { label: string }) => ({ ...option, label: misspell(option.label) }));
      await tools.updateOne({ key: 'vat' }, { $set: { 'config.options': options, draft: { options } } });
      await models.CalculatorOutcomeModel.collection.updateOne(
        { _id: outcome!._id },
        { $set: { [`${field}.formula`]: misspell(outcome![field].formula!), [`${field}.approved`]: misspell(outcome![field].approved!) } },
      );
      assert.ok((await stored()).includes(WRONG));

      assert.equal(await fixStoredSpelling(), 2);
      assert.ok(!(await stored()).includes(WRONG), 'every stored text is corrected');
      const after = (await tools.findOne({ key: 'vat' }))!;
      assert.deepEqual(after.config.options, vat.config.options, 'labels corrected; ids and rates unchanged');
      assert.deepEqual(after.draft, { options: vat.config.options });
      const fixed = (await models.CalculatorOutcomeModel.findById(outcome!._id).lean())!;
      assert.deepEqual(fixed, outcome, 'the advisor output is exactly as seeded again');
      assert.equal(await fixStoredSpelling(), 0, 'nothing left to change on the next start');
      await tools.updateOne({ key: 'vat' }, { $set: { draft: vat.draft ?? null } });
    });

    it('refuses incomplete or unknown answers', async () => {
      assert.equal((await calc('advisor-audits', { answers: { q1: 'o1' } })).status, 422);
      assert.equal((await calc('advisor-audits', { answers: { q1: 'o1', q2: 'o9' } })).status, 422);
    });
  });

  describe('إدارة الآلة الحاسبة', () => {
    it('is for admins only', async () => {
      assert.equal((await call('/api/admin/calculators')).status, 401);
      assert.equal((await call('/api/admin/calculators', { as: customer.session })).status, 403);
      const result = await call('/api/admin/calculators', { as: admin.session });
      assert.equal(result.status, 200);
      const setup = result.json!.data.pages.find((page: any) => page.key === 'advisor').tools.find((tool: any) => tool.key === 'advisor-setup');
      assert.equal(setup.outcomes.combinations, 96);
      assert.equal(setup.outcomes.pendingOutputs, 0, 'all outputs come from the formulas');
      assert.equal(setup.outcomes.feeOverrides, 0);
      assert.ok(setup.reviewNotes.length > 0);
      assert.ok(setup.sourceFormulas.fee.startsWith('=IF('));
    });

    it('no longer lists or serves the retired quick health check question (kept in the database)', async () => {
      const tools = (await call('/api/admin/calculators', { as: admin.session })).json!.data.pages.flatMap((page: any) => page.tools);
      assert.ok(tools.length > 0);
      assert.ok(!tools.some((tool: any) => tool.kind === 'situation' || tool.key === 'situation'), 'not in the Dashboard list');
      assert.equal(await models.CalculatorToolModel.countDocuments({ kind: 'situation' }), 1, 'stored data kept');
      for (const [url, body] of [
        ['/api/admin/calculators/tools/situation', { isVisible: true }],
        ['/api/admin/calculators/tools/situation/content', { config: {} }],
      ] as const) {
        assert.equal((await call(url, { method: url.endsWith('content') ? 'PUT' : 'PATCH', body, as: admin.session })).status, 404, url);
      }
      assert.equal((await calc('situation', { option: 'o1' })).status, 404);
      const advisorKeys = tools.filter((tool: any) => tool.kind === 'advisor').map((tool: any) => tool.key);
      const reorder = await call('/api/admin/calculators/pages/advisor/tools/reorder', { method: 'PUT', body: { orderedKeys: advisorKeys }, as: admin.session });
      assert.equal(reorder.status, 200, reorder.text);
    });

    it('never approves the hidden table or replaces a formula output with a text', async () => {
      const list = await call('/api/admin/calculators/tools/advisor-audits/outcomes?status=pending', { as: admin.session });
      assert.equal(list.status, 200, list.text);
      assert.equal(list.json!.data.total, 0, 'nothing pending');
      const outcome = (await call('/api/admin/calculators/tools/advisor-audits/outcomes?limit=1', { as: admin.session })).json!.data.items[0];
      const url = `/api/admin/calculators/tools/advisor-audits/outcomes/${outcome.id}`;
      assert.equal(outcome.fields.recommendation.source, 'formula');
      assert.equal(outcome.fee.original, outcome.fields.fee.formula);
      assert.equal(outcome.fee.override, null);
      for (const body of [
        { field: 'recommendation', source: 'table' },
        { field: 'recommendation', source: 'pending' },
        { field: 'fee', source: 'formula' },
        { field: 'recommendation', source: 'custom' },
      ]) {
        assert.equal((await call(url, { method: 'PATCH', body, as: admin.session })).status, 422, JSON.stringify(body));
      }
      const custom = await call(url, { method: 'PATCH', body: { field: 'documents', source: 'custom', text: 'نص آخر' }, as: admin.session });
      assert.equal(custom.status, 422, 'a combination with a formula output keeps it');
      const bulkTable = await call('/api/admin/calculators/tools/advisor-audits/outcomes/approve-all', { body: { field: 'all', source: 'table', confirm: true }, as: admin.session });
      assert.equal(bulkTable.status, 422);
    });

    it('edits a fee with an explicit save, keeps the formula fee, audits every change and restores it', async () => {
      const admin_ = { as: admin.session };
      const outcome = (await call('/api/admin/calculators/tools/advisor-statements/outcomes?limit=1', admin_)).json!.data.items[0];
      const answers = Object.fromEntries(outcome.answers.map((answer: any) => [answer.questionId, answer.optionId]));
      const feeUrl = `/api/admin/calculators/tools/advisor-statements/outcomes/${outcome.id}/fee`;
      const formulaFee = outcome.fee.original;
      const before = (await calc('advisor-statements', { answers })).json!.data.result;

      assert.equal((await call(feeUrl, { method: 'PUT', body: { fee: '  ' }, ...admin_ })).status, 422);
      assert.equal((await call(feeUrl, { method: 'PUT', body: { fee: '9,999 جنيه' }, as: customer.session })).status, 403);

      const saved = await call(feeUrl, { method: 'PUT', body: { fee: '9,999 جنيه' }, ...admin_ });
      assert.equal(saved.status, 200, saved.text);
      assert.equal(saved.json!.data.outcome.fee.override, '9,999 جنيه');
      assert.equal(saved.json!.data.outcome.fee.original, formulaFee, 'the formula fee is kept');
      assert.ok(saved.json!.data.outcome.fee.overrideBy);
      let shown = (await calc('advisor-statements', { answers })).json!.data.result;
      assert.equal(shown.fee.text, '9,999 جنيه');
      assert.equal(shown.fee.status, 'approved');
      assert.equal(shown.recommendation.text, before.recommendation.text, 'recommendation unchanged');
      assert.equal(shown.documents.text, before.documents.text, 'documents unchanged');
      const doc = (await models.CalculatorOutcomeModel.findById(outcome.id).lean()) as any;
      assert.equal(doc.fee.formula, formulaFee);
      assert.equal(doc.fee.approved, formulaFee);

      const edited = (await call('/api/admin/calculators/tools/advisor-statements/outcomes?status=edited', admin_)).json!.data;
      assert.equal(edited.total, 1);
      assert.equal(edited.summary.feeOverrides, 1);

      await call(feeUrl, { method: 'PUT', body: { fee: '11,000 جنيه' }, ...admin_ });
      const restored = await call(feeUrl, { method: 'DELETE', ...admin_ });
      assert.equal(restored.status, 200, restored.text);
      assert.equal(restored.json!.data.outcome.fee.override, null);
      shown = (await calc('advisor-statements', { answers })).json!.data.result;
      assert.equal(shown.fee.text, formulaFee);

      const history = await call(`/api/admin/calculators/tools/advisor-statements/fee-changes?outcome=${outcome.id}`, admin_);
      assert.equal(history.status, 200, history.text);
      const items = history.json!.data.items;
      assert.deepEqual(items.map((item: any) => item.action), ['restore', 'edit', 'edit']);
      assert.deepEqual(items.map((item: any) => [item.oldValue, item.newValue]), [
        ['11,000 جنيه', formulaFee],
        ['9,999 جنيه', '11,000 جنيه'],
        [formulaFee, '9,999 جنيه'],
      ]);
      assert.ok(items.every((item: any) => item.adminId === String(admin.userId) && item.at && item.formulaValue === formulaFee));
      assert.ok(items[0].answers.includes(':'));

      // Saving the formula fee itself changes nothing; restoring an unedited fee neither.
      assert.equal((await call(feeUrl, { method: 'PUT', body: { fee: formulaFee }, ...admin_ })).json!.data.changed, false);
      assert.equal((await call(feeUrl, { method: 'DELETE', ...admin_ })).json!.data.changed, false);
      assert.equal(await models.CalculatorFeeChangeModel.countDocuments({ outcome: outcome.id }), 3);
    });

    it('applies the formula decision once to a database seeded before it: 388 outputs, overrides kept', async () => {
      const FIELDS = ['recommendation', 'fee', 'documents'] as const;
      const advisorKeys = WORKBOOK_ADVISORS.map((advisor) => advisor.key);
      assert.equal(advisorKeys.length, 5);

      // 1. State of the earlier version: an output was approved only when both workbook sources agreed.
      const docs = (await models.CalculatorOutcomeModel.find({ tool: { $in: advisorKeys } }).lean()) as any[];
      assert.equal(docs.length, 160, '96 + 20 + 12 + 12 + 20 workbook combinations');
      await models.CalculatorOutcomeModel.bulkWrite(
        docs.map((doc) => ({
          updateOne: {
            filter: { _id: doc._id },
            update: {
              $set: Object.fromEntries(
                FIELDS.flatMap((field) => {
                  const agreed = doc[field].formula !== '' && doc[field].formula === doc[field].table;
                  return [
                    [`${field}.approved`, agreed ? doc[field].formula : null],
                    [`${field}.source`, agreed ? 'agreed' : null],
                  ];
                }),
              ),
            },
          },
        })),
      );
      const pendingBefore = async () =>
        (
          await Promise.all(FIELDS.map((field) => models.CalculatorOutcomeModel.countDocuments({ tool: { $in: advisorKeys }, [`${field}.approved`]: null })))
        ).reduce((sum, count) => sum + count, 0);
      assert.equal(await pendingBefore(), 388, 'the 388 pending outputs of the earlier version');

      // 2. One pending output an admin had approved from the hidden table (still one of the 388).
      const tableChoice = (await models.CalculatorOutcomeModel.findOne({ tool: 'advisor-setup', 'documents.approved': null }).lean()) as any;
      await models.CalculatorOutcomeModel.updateOne({ _id: tableChoice._id }, { $set: { 'documents.approved': tableChoice.documents.table, 'documents.source': 'table' } });

      // 3. A fee override on a pending fee: the migration approves the formula fee but keeps the override.
      const overridden = (await models.CalculatorOutcomeModel.findOne({ tool: 'advisor-insurance', 'fee.approved': null }).lean()) as any;
      const overrideAt = new Date('2026-12-01T10:00:00Z');
      await models.CalculatorOutcomeModel.updateOne(
        { _id: overridden._id },
        { $set: { 'fee.override': '7,777 جنيه', 'fee.overrideAt': overrideAt, 'fee.overrideBy': new mongoose.Types.ObjectId(admin.userId) } },
      );

      // 4. Outputs the decision must not touch: a combination added in the Dashboard (no formula
      // output, written text) and an outcome outside the five advisors.
      const added = await models.CalculatorOutcomeModel.collection.insertOne({
        tool: 'advisor-audits',
        key: 'q1=added|q2=added',
        answers: { q1: 'added', q2: 'added' },
        tableRow: 0,
        recommendation: { formula: '', table: '', approved: 'نص مكتوب', source: 'custom', approvedAt: null, approvedBy: null },
        fee: { formula: '', table: '', approved: null, source: null, approvedAt: null, approvedBy: null },
        documents: { formula: '', table: '', approved: null, source: null, approvedAt: null, approvedBy: null },
      });
      const outside = await models.CalculatorOutcomeModel.collection.insertOne({
        tool: 'not-an-advisor',
        key: 'q1=o1',
        answers: { q1: 'o1' },
        tableRow: 0,
        recommendation: { formula: 'x', table: 'y', approved: null, source: null, approvedAt: null, approvedBy: null },
        fee: { formula: 'x', table: 'y', approved: null, source: null, approvedAt: null, approvedBy: null },
        documents: { formula: 'x', table: 'y', approved: null, source: null, approvedAt: null, approvedBy: null },
      });

      try {
        await models.CalculatorSettingsModel.updateOne({ key: 'calculator' }, { $set: { formulaSourceAppliedAt: null } });
        assert.equal(await applyFormulaSource(), 388, 'exactly the 388 pending outputs are resolved');

        const after_ = (await models.CalculatorOutcomeModel.find({ tool: { $in: advisorKeys }, tableRow: { $gt: 0 } }).lean()) as any[];
        const before = new Map(docs.map((doc) => [String(doc._id), doc]));
        for (const doc of after_) {
          const original = before.get(String(doc._id));
          for (const field of FIELDS) {
            assert.equal(doc[field].approved, doc[field].formula, `${doc.tool} ${doc.key} ${field} shows the formula output`);
            assert.ok(doc[field].formula.length > 0);
            assert.equal(doc[field].formula, original[field].formula, 'formula output unchanged');
            assert.equal(doc[field].table, original[field].table, 'hidden table kept as a reference');
            assert.ok(['formula', 'agreed'].includes(doc[field].source));
          }
        }
        // The 92 outputs already approved as "agreed" (480 - 388) show the formula output and are left as they were.
        const agreedAfter = (
          await Promise.all(FIELDS.map((field) => models.CalculatorOutcomeModel.countDocuments({ tool: { $in: advisorKeys }, [`${field}.source`]: 'agreed' })))
        ).reduce((sum, count) => sum + count, 0);
        assert.equal(agreedAfter, 480 - 388);
        // Outputs that were pending (or from the table) now carry source "formula" and a date.
        const resolvedTable = (await models.CalculatorOutcomeModel.findById(tableChoice._id).lean()) as any;
        assert.equal(resolvedTable.documents.source, 'formula');
        assert.ok(resolvedTable.documents.approvedAt instanceof Date);

        const keptOverride = (await models.CalculatorOutcomeModel.findById(overridden._id).lean()) as any;
        assert.equal(keptOverride.fee.approved, keptOverride.fee.formula);
        assert.equal(keptOverride.fee.override, '7,777 جنيه', 'the admin fee is never overwritten');
        assert.equal(keptOverride.fee.overrideAt.toISOString(), overrideAt.toISOString());
        assert.equal(String(keptOverride.fee.overrideBy), String(admin.userId));
        const shown = (await calc('advisor-insurance', { answers: overridden.answers })).json!.data.result;
        assert.equal(shown.fee.text, '7,777 جنيه');
        assert.equal(shown.pending, false);

        const untouchedAdded = (await models.CalculatorOutcomeModel.collection.findOne({ _id: added.insertedId })) as any;
        assert.equal(untouchedAdded.recommendation.approved, 'نص مكتوب');
        assert.equal(untouchedAdded.recommendation.source, 'custom');
        assert.equal(untouchedAdded.fee.approved, null);
        const untouchedOutside = (await models.CalculatorOutcomeModel.collection.findOne({ _id: outside.insertedId })) as any;
        assert.ok(FIELDS.every((field) => untouchedOutside[field].approved === null), 'only the five advisors are migrated');

        assert.equal(await applyFormulaSource(), 0, 'applied only once');
      } finally {
        // Test-only database records (not files): later tests count the advisor combinations.
        await models.CalculatorOutcomeModel.collection.deleteMany({ _id: { $in: [added.insertedId, outside.insertedId] } });
        await models.CalculatorOutcomeModel.updateOne({ _id: overridden._id }, { $set: { 'fee.override': null, 'fee.overrideAt': null, 'fee.overrideBy': null } });
      }
    });

    it('bulk-applies the formula outputs only after confirmation', async () => {
      assert.equal((await call('/api/admin/calculators/tools/advisor-statements/outcomes/approve-all', { body: { field: 'fee', source: 'formula' }, as: admin.session })).status, 422);
      const bulk = await call('/api/admin/calculators/tools/advisor-statements/outcomes/approve-all', { body: { field: 'all', source: 'formula', confirm: true }, as: admin.session });
      assert.equal(bulk.status, 200, bulk.text);
      assert.equal(bulk.json!.data.approved, 0, 'everything already comes from the formulas');
      const docs = await models.CalculatorOutcomeModel.find({ tool: 'advisor-statements' }).lean();
      assert.ok(docs.every((doc: any) => doc.fee.approved === doc.fee.formula && doc.recommendation.approved === doc.recommendation.formula));
    });

    it('edits tax rules as a draft that only applies once published, and restores the workbook values', async () => {
      const admin_ = { as: admin.session };
      const draft = await call('/api/admin/calculators/tools/vat/draft', {
        method: 'PUT',
        body: { config: { options: [{ id: 'general', label: 'السعر العام (15%)', rate: 0.15 }, { label: 'جديد (1%)', rate: 0.01 }] } },
        ...admin_,
      });
      assert.equal(draft.status, 200, draft.text);
      assert.ok(draft.json!.data.tool.draft.options[1].id, 'new options get an id');
      assert.equal((await calc('vat', { amount: 100, option: 'general' })).json!.data.result.rate, 0.14, 'the draft is not used');

      assert.equal((await call('/api/admin/calculators/tools/vat/publish', { body: {}, ...admin_ })).status, 422);
      assert.equal((await call('/api/admin/calculators/tools/vat/publish', { body: { confirm: true }, ...admin_ })).status, 200);
      assert.equal((await calc('vat', { amount: 100, option: 'general' })).json!.data.result.rate, 0.15);

      const invalid = await call('/api/admin/calculators/tools/simplified-tax/draft', {
        method: 'PUT',
        body: { config: { bands: [{ upTo: 10, rate: 0.01, rateLabel: '1%' }, { upTo: 5, rate: 0.02, rateLabel: '2%' }], zeroRateLabel: '0%', aboveRateLabel: 'x', aboveMessage: 'y' } },
        ...admin_,
      });
      assert.equal(invalid.status, 422, 'bands must ascend');
      assert.equal((await call('/api/admin/calculators/tools/vat/draft', { method: 'PUT', body: { config: { options: [{ label: 'x', rate: 2 }] } }, ...admin_ })).status, 422);

      const restored = await call('/api/admin/calculators/tools/vat/restore', { body: { confirm: true }, ...admin_ });
      assert.equal(restored.status, 200, restored.text);
      assert.equal(restored.json!.data.tool.draft.options[0].rate, 0.14, 'the workbook rules come back as a draft');
      await call('/api/admin/calculators/tools/vat/publish', { body: { confirm: true }, ...admin_ });
      assert.equal((await calc('vat', { amount: 100, option: 'general' })).json!.data.result.rate, 0.14);
    });

    it('hides and disables tools and pages for visitors', async () => {
      const admin_ = { as: admin.session };
      await call('/api/admin/calculators/tools/vat', { method: 'PATCH', body: { isEnabled: false }, ...admin_ });
      const disabled = await calc('vat', { amount: 100, option: 'general' });
      assert.equal(disabled.status, 409);
      assert.equal(disabled.json!.code, 'CALCULATOR_DISABLED');
      const page = (await asUser('/api/calculators/pages/tax')).json!.data.tools.find((tool: any) => tool.key === 'vat');
      assert.equal(page.isEnabled, false);
      assert.equal(page.config, null);

      await call('/api/admin/calculators/tools/vat', { method: 'PATCH', body: { isEnabled: true, isVisible: false }, ...admin_ });
      assert.equal((await calc('vat', { amount: 100, option: 'general' })).status, 404);
      await call('/api/admin/calculators/tools/vat', { method: 'PATCH', body: { isVisible: true, texts: { amountLabel: 'المبلغ' } }, ...admin_ });
      const texts = (await asUser('/api/calculators/pages/tax')).json!.data.tools.find((tool: any) => tool.key === 'vat').texts;
      assert.equal(texts.amountLabel, 'المبلغ');
      assert.equal((await call('/api/admin/calculators/tools/vat', { method: 'PATCH', body: { texts: { unknown: 'x' } }, ...admin_ })).status, 422);

      await call('/api/admin/calculators/pages/references', { method: 'PATCH', body: { isVisible: false }, ...admin_ });
      assert.equal((await asUser('/api/calculators/pages/references')).status, 404);
      assert.deepEqual((await asUser('/api/calculators')).json!.data.pages.map((p: any) => p.key), ['tax', 'advisor']);
      await call('/api/admin/calculators/pages/references', { method: 'PATCH', body: { isVisible: true }, ...admin_ });

      const reorder = await call('/api/admin/calculators/pages/reorder', { method: 'PUT', body: { orderedKeys: ['references', 'tax', 'advisor'] }, ...admin_ });
      assert.equal(reorder.status, 200, reorder.text);
      assert.deepEqual((await asUser('/api/calculators')).json!.data.pages.map((p: any) => p.key), ['references', 'tax', 'advisor']);
    });

    it('changes advisor options and keeps the combinations in step', async () => {
      const admin_ = { as: admin.session };
      const tool = (await call('/api/admin/calculators', admin_)).json!.data.pages.find((page: any) => page.key === 'advisor').tools.find((t: any) => t.key === 'advisor-audits');
      const questions = structuredClone(tool.config.questions);
      questions[1].options.push({ label: 'حالة جديدة' });
      const preview = await call('/api/admin/calculators/tools/advisor-audits/questions', { method: 'PUT', body: { questions, dryRun: true }, ...admin_ });
      assert.equal(preview.status, 200, preview.text);
      assert.deepEqual(preview.json!.data.impact, { combinations: 16, kept: 12, added: 4, removed: 0 });
      assert.equal(await models.CalculatorOutcomeModel.countDocuments({ tool: 'advisor-audits' }), 12, 'a preview changes nothing');

      const saved = await call('/api/admin/calculators/tools/advisor-audits/questions', { method: 'PUT', body: { questions }, ...admin_ });
      assert.equal(saved.status, 200, saved.text);
      assert.equal(await models.CalculatorOutcomeModel.countDocuments({ tool: 'advisor-audits' }), 16);
      const newOption = saved.json!.data.tool.config.questions[1].options[3];
      const shown = (await calc('advisor-audits', { answers: { q1: 'o1', q2: newOption.id } })).json!.data.result;
      assert.equal(shown.recommendation.status, 'pending', 'a new combination has no value until an admin writes one');

      // A new combination has no formula output: the admin writes its texts and fee.
      const added = (await call('/api/admin/calculators/tools/advisor-audits/outcomes?status=pending', admin_)).json!.data.items.find((item: any) => item.answers[1].optionId === newOption.id);
      const write = await call(`/api/admin/calculators/tools/advisor-audits/outcomes/${added.id}`, { method: 'PATCH', body: { field: 'recommendation', source: 'custom', text: 'توصية مكتوبة' }, ...admin_ });
      assert.equal(write.status, 200, write.text);
      await call(`/api/admin/calculators/tools/advisor-audits/outcomes/${added.id}/fee`, { method: 'PUT', body: { fee: '1,000 جنيه' }, ...admin_ });
      const written = (await calc('advisor-audits', { answers: Object.fromEntries(added.answers.map((a: any) => [a.questionId, a.optionId])) })).json!.data.result;
      assert.equal(written.recommendation.text, 'توصية مكتوبة');
      assert.equal(written.fee.text, '1,000 جنيه');

      const restored = await call('/api/admin/calculators/tools/advisor-audits/restore', { body: { confirm: true }, ...admin_ });
      assert.equal(restored.status, 200, restored.text);
      assert.equal(await models.CalculatorOutcomeModel.countDocuments({ tool: 'advisor-audits' }), 12);
      assert.equal(restored.json!.data.tool.outcomes.pendingOutputs, 0, 'restored from the formulas');
      const dropped = (await call('/api/admin/calculators/tools/advisor-audits/fee-changes', admin_)).json!.data.items[0];
      assert.equal(dropped.action, 'restore_tool');
      assert.equal(dropped.oldValue, '1,000 جنيه');
    });

    it('saves reference tables with matching columns only', async () => {
      const admin_ = { as: admin.session };
      const bad = await call('/api/admin/calculators/tools/entity-comparison/content', { method: 'PUT', body: { config: { columns: ['أ', 'ب'], rows: [{ criterion: 'س', values: ['1'] }] } }, ...admin_ });
      assert.equal(bad.status, 422);
      const good = await call('/api/admin/calculators/tools/tax-calendar/content', {
        method: 'PUT',
        body: { config: { entries: [{ obligation: 'التزام', deadline: 'قبل 15', details: '' }] } },
        ...admin_,
      });
      assert.equal(good.status, 200, good.text);
      const calendar = (await asUser('/api/calculators/pages/references')).json!.data.tools.find((tool: any) => tool.key === 'tax-calendar');
      assert.equal(calendar.config.entries.length, 1);
      await call('/api/admin/calculators/tools/tax-calendar/restore', { body: { confirm: true }, ...admin_ });
      const back = (await asUser('/api/calculators/pages/references')).json!.data.tools.find((tool: any) => tool.key === 'tax-calendar');
      assert.equal(back.config.entries.length, 9);
    });
  });
});
