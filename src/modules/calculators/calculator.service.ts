import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import type { ZodType } from 'zod';
import { ApiError } from '../../utils/ApiError.js';
import { UserModel } from '../users/user.model.js';
import { allCombinations, combinationKey, computeSimplifiedTax, computeVat, computeWithholdingTax } from './calculator.engine.js';
import {
  CALCULATOR_SETTINGS_KEY,
  CalculatorFeeChangeModel,
  CalculatorOutcomeModel,
  CalculatorPageModel,
  CalculatorSettingsModel,
  CalculatorToolModel,
  ACTIVE_TOOL,
  CONTENT_KINDS,
  OUTCOME_FIELDS,
  RULE_KINDS,
  type CalculatorKind,
  type CalculatorOutcome,
  type CalculatorPage,
  type CalculatorPageKey,
  type CalculatorSettings,
  type CalculatorTool,
  type FeeChangeAction,
  type OutcomeField,
} from './calculator.model.js';
import { workbookOutcomeDocs } from './calculator-seed.js';
import {
  CONTENT_CONFIG_SCHEMAS,
  RULE_CONFIG_SCHEMAS,
  TEXT_FIELDS,
  textsSchemaFor,
  type AdvisorConfig,
  type AdvisorQuestion,
  type AdvisorQuestionsInput,
  type ApproveOutcomeInput,
  type BulkApproveInput,
  type CalculateInput,
  type FeeChangesQuery,
  type FeeOverrideInput,
  type OutcomesQuery,
  type SimplifiedTaxConfig,
  type UpdatePageInput,
  type UpdateSettingsInput,
  type UpdateToolInput,
  type VatConfig,
  type WithholdingConfig,
} from './calculator.validation.js';
import { SEED_SETTINGS, seedTool } from './initial-calculators.js';
import { WORKBOOK_FILE } from './workbook-data.js';

/** An advisor may not grow beyond this many combinations of answers (each needs approved outputs). */
export const MAX_COMBINATIONS = 600;

const SETTINGS_FIELDS = ['title', 'intro', 'disclaimer', 'pendingMessage'] as const;
type SettingsView = Record<(typeof SETTINGS_FIELDS)[number], string>;

const settingsView = (doc: Partial<CalculatorSettings> | null): SettingsView =>
  Object.fromEntries(SETTINGS_FIELDS.map((field) => [field, (doc?.[field] as string | undefined) || (SEED_SETTINGS[field] ?? '')])) as SettingsView;

const getSettings = async () => settingsView((await CalculatorSettingsModel.findOne({ key: CALCULATOR_SETTINGS_KEY }).lean()) as CalculatorSettings | null);
const sortedPages = async () => (await CalculatorPageModel.find().sort({ order: 1, createdAt: 1 }).lean()) as unknown as CalculatorPage[];
const sortedTools = async (filter: Record<string, unknown> = {}) =>
  (await CalculatorToolModel.find({ ...filter, ...ACTIVE_TOOL }).sort({ order: 1, createdAt: 1 }).lean()) as unknown as CalculatorTool[];
/** One tool by key, retired kinds excluded (they answer "not found" everywhere). */
const byKey = (key: string) => ({ key, ...ACTIVE_TOOL });

const isRuleKind = (kind: string) => RULE_KINDS.includes(kind as CalculatorKind);
const isContentKind = (kind: string) => CONTENT_KINDS.includes(kind as CalculatorKind);

const newId = (prefix: string) => `${prefix}${randomBytes(4).toString('hex')}`;

/** Labels of a tool: stored values, missing ones empty. */
const textsView = (tool: CalculatorTool) =>
  Object.fromEntries(Object.keys(TEXT_FIELDS[tool.kind as CalculatorKind]).map((key) => [key, String((tool.texts as Record<string, unknown>)?.[key] ?? '')]));

/** Validation errors of a nested object, reported under its request field. */
function validateNested<T>(schema: ZodType<T>, value: unknown, prefix: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const errors: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const field = [prefix, ...issue.path.map(String)].join('.');
    errors[field] ??= issue.message;
  }
  throw ApiError.validation(errors);
}

/** Gives every entry of a list a stable id (kept when sent, generated for new entries). */
const withIds = <T extends { id?: string | undefined }>(items: T[], prefix: string): (T & { id: string })[] => items.map((item) => ({ ...item, id: item.id || newId(prefix) }));

function withConfigIds(kind: CalculatorKind, config: Record<string, unknown>): Record<string, unknown> {
  type Entry = { id?: string | undefined };
  if (kind === 'withholding_tax' || kind === 'vat' || kind === 'situation') return { ...config, options: withIds(config.options as Entry[], 'o') };
  if (kind === 'entity_comparison') return { ...config, rows: withIds(config.rows as Entry[], 'r') };
  if (kind === 'tax_calendar') return { ...config, entries: withIds(config.entries as Entry[], 'e') };
  return config;
}

/* =================================================================== public */

/** What visitors may see of a tool's configuration (no internal fields; advisor outcomes never). */
function publicConfig(tool: CalculatorTool) {
  const config = (tool.config ?? {}) as Record<string, unknown>;
  switch (tool.kind) {
    case 'simplified_tax': {
      const rules = config as unknown as SimplifiedTaxConfig;
      return { bands: rules.bands.map(({ upTo, rateLabel }) => ({ upTo, rateLabel })), zeroRateLabel: rules.zeroRateLabel, aboveRateLabel: rules.aboveRateLabel };
    }
    case 'withholding_tax': {
      const rules = config as unknown as WithholdingConfig;
      return { threshold: rules.threshold, options: rules.options.map(({ id, label }) => ({ id, label })) };
    }
    case 'vat':
      return { options: (config as unknown as VatConfig).options.map(({ id, label }) => ({ id, label })) };
    default:
      return config;
  }
}

const publicTool = (tool: CalculatorTool) => ({
  key: tool.key,
  kind: tool.kind,
  title: tool.title,
  description: tool.description ?? '',
  icon: tool.icon,
  isEnabled: tool.isEnabled !== false,
  texts: textsView(tool),
  // A disabled tool is listed as unavailable, without its rules or questions.
  config: tool.isEnabled !== false ? publicConfig(tool) : null,
});

const publicPage = (page: CalculatorPage) => ({ key: page.key, title: page.title, description: page.description ?? '', icon: page.icon });

/**
 * GET /api/calculators: the main page ("الآلة الحاسبة") with its visible pages, in the Dashboard
 * order. A page without any visible tool is left out.
 */
export async function getPublicIndex() {
  const [settings, pages, tools] = await Promise.all([getSettings(), sortedPages(), sortedTools({ isVisible: true })]);
  return {
    settings,
    pages: pages
      .filter((page) => page.isVisible !== false)
      .map((page) => {
        const pageTools = tools.filter((tool) => tool.page === page.key);
        return { ...publicPage(page), tools: pageTools.map((tool) => ({ key: tool.key, kind: tool.kind, title: tool.title, icon: tool.icon })) };
      })
      .filter((page) => page.tools.length > 0),
  };
}

const pageNotFound = () => ApiError.notFound('الصفحة غير موجودة', { code: 'CALCULATOR_PAGE_NOT_FOUND' });
const toolNotFound = () => ApiError.notFound('الحاسبة غير موجودة', { code: 'CALCULATOR_NOT_FOUND' });

/** GET /api/calculators/pages/:key: one visible page with its visible tools. */
export async function getPublicPage(key: CalculatorPageKey) {
  const page = (await CalculatorPageModel.findOne({ key }).lean()) as CalculatorPage | null;
  if (!page || page.isVisible === false) throw pageNotFound();
  const [settings, tools] = await Promise.all([getSettings(), sortedTools({ page: key, isVisible: true })]);
  if (tools.length === 0) throw pageNotFound();
  return { settings, page: publicPage(page), tools: tools.map(publicTool) };
}

/** A tool visitors may use: visible, on a visible page. */
async function usableTool(key: string) {
  const tool = (await CalculatorToolModel.findOne(byKey(key)).lean()) as CalculatorTool | null;
  if (!tool || tool.isVisible === false) throw toolNotFound();
  const page = await CalculatorPageModel.findOne({ key: tool.page }, { isVisible: 1 }).lean();
  if (!page || page.isVisible === false) throw toolNotFound();
  if (tool.isEnabled === false) throw ApiError.conflict('هذه الحاسبة غير متاحة حالياً', { code: 'CALCULATOR_DISABLED' });
  return tool;
}

const requireAmount = (input: CalculateInput) => {
  if (input.amount === undefined) throw ApiError.validation({ amount: 'أدخل المبلغ بالأرقام' });
  return input.amount;
};
const unknownOption = () => ApiError.validation({ option: 'اختر خياراً من القائمة' });

/**
 * POST /api/calculators/tools/:key/calculate. Tax calculators: { amount, option? } -> the result of
 * the published rules. Advisors: { answers: { questionId: optionId } } -> recommendation, fee and
 * documents; an output without an approved value comes back as pending with the pending message,
 * never with an unapproved workbook value.
 */
export async function calculate(key: string, input: CalculateInput) {
  const tool = await usableTool(key);
  const config = tool.config as Record<string, unknown>;
  switch (tool.kind) {
    case 'simplified_tax':
      return { kind: tool.kind, result: computeSimplifiedTax(config as unknown as SimplifiedTaxConfig, requireAmount(input)) };
    case 'withholding_tax': {
      const amount = requireAmount(input);
      if (!input.option) throw unknownOption();
      const result = computeWithholdingTax(config as unknown as WithholdingConfig, amount, input.option);
      if (!result) throw unknownOption();
      return { kind: tool.kind, result };
    }
    case 'vat': {
      const amount = requireAmount(input);
      if (!input.option) throw unknownOption();
      const result = computeVat(config as unknown as VatConfig, amount, input.option);
      if (!result) throw unknownOption();
      return { kind: tool.kind, result };
    }
    case 'advisor':
      return { kind: tool.kind, result: await adviseFor(tool, input.answers ?? {}) };
    default:
      throw ApiError.badRequest('لا يوجد حساب لهذا العنصر', { code: 'CALCULATOR_NOT_CALCULABLE' });
  }
}

async function adviseFor(tool: CalculatorTool, answers: Record<string, string>) {
  const { questions } = tool.config as unknown as AdvisorConfig;
  const errors: Record<string, string> = {};
  for (const question of questions) {
    if (!question.options.some((option) => option.id === answers[question.id])) errors[`answers.${question.id}`] = 'اختر إجابة من القائمة';
  }
  const extra = Object.keys(answers).filter((id) => !questions.some((question) => question.id === id));
  if (extra.length) errors.answers = 'إجابات لأسئلة غير موجودة';
  if (Object.keys(errors).length) throw ApiError.validation(errors);

  const outcome = (await CalculatorOutcomeModel.findOne({ tool: tool.key, key: combinationKey(answers) }).lean()) as unknown as CalculatorOutcome | null;
  const settings = await getSettings();
  const texts = textsView(tool);
  const LABELS: Record<OutcomeField, string> = { recommendation: texts.recommendationLabel ?? '', fee: texts.feeLabel ?? '', documents: texts.documentsLabel ?? '' };
  const fields = Object.fromEntries(
    OUTCOME_FIELDS.map((field) => {
      // The fee edited in the Dashboard replaces the formula fee; recommendation / documents never change.
      const override = field === 'fee' ? outcome?.fee?.override : null;
      const approved = typeof override === 'string' && override ? override : outcome?.[field]?.approved;
      return [
        field,
        typeof approved === 'string'
          ? { label: LABELS[field], status: 'approved' as const, text: approved }
          : { label: LABELS[field], status: 'pending' as const, text: settings.pendingMessage },
      ];
    }),
  ) as Record<OutcomeField, { label: string; status: 'approved' | 'pending'; text: string }>;
  return {
    answers: questions.map((question) => ({
      question: question.label,
      option: question.options.find((option) => option.id === answers[question.id])?.label ?? '',
    })),
    ...fields,
    pending: OUTCOME_FIELDS.some((field) => fields[field].status === 'pending'),
  };
}

/* =================================================================== Dashboard */

/** conflicts: outputs whose hidden-table value differs from the formula (historical information only). */
type OutcomeSummary = { combinations: number; pendingCombinations: number; pendingOutputs: number; conflicts: number; feeOverrides: number };
const emptySummary = (): OutcomeSummary => ({ combinations: 0, pendingCombinations: 0, pendingOutputs: 0, conflicts: 0, feeOverrides: 0 });
const hasOverride = (doc: CalculatorOutcome) => typeof doc.fee?.override === 'string' && doc.fee.override !== '';
const isShown = (doc: CalculatorOutcome, field: OutcomeField) => typeof doc[field]?.approved === 'string' || (field === 'fee' && hasOverride(doc));

async function outcomeSummaries(): Promise<Map<string, OutcomeSummary>> {
  const docs = (await CalculatorOutcomeModel.find(
    {},
    { tool: 1, 'recommendation.approved': 1, 'recommendation.formula': 1, 'recommendation.table': 1, 'fee.approved': 1, 'fee.formula': 1, 'fee.table': 1, 'fee.override': 1, 'documents.approved': 1, 'documents.formula': 1, 'documents.table': 1 },
  ).lean()) as unknown as CalculatorOutcome[];
  const summaries = new Map<string, OutcomeSummary>();
  for (const doc of docs) {
    const summary = summaries.get(doc.tool) ?? emptySummary();
    summary.combinations += 1;
    if (hasOverride(doc)) summary.feeOverrides += 1;
    const pending = OUTCOME_FIELDS.filter((field) => !isShown(doc, field));
    summary.pendingOutputs += pending.length;
    if (pending.length) summary.pendingCombinations += 1;
    summary.conflicts += OUTCOME_FIELDS.filter((field) => doc[field] && doc[field].formula !== doc[field].table).length;
    summaries.set(doc.tool, summary);
  }
  return summaries;
}

function adminTool(tool: CalculatorTool, summary?: OutcomeSummary) {
  const seed = seedTool(tool.key);
  return {
    ...publicTool(tool),
    page: tool.page,
    order: tool.order ?? 0,
    isVisible: tool.isVisible !== false,
    config: tool.config ?? {},
    draft: tool.draft ?? null,
    draftUpdatedAt: tool.draftUpdatedAt?.toISOString?.() ?? null,
    publishedAt: tool.publishedAt?.toISOString?.() ?? null,
    updatedAt: tool.updatedAt?.toISOString?.() ?? null,
    editMode: isRuleKind(tool.kind) ? 'draft' : isContentKind(tool.kind) ? 'content' : 'advisor',
    canRestore: Boolean(seed),
    sourceFormulas: seed?.sourceFormulas ?? {},
    reviewNotes: seed?.reviewNotes ?? [],
    outcomes: tool.kind === 'advisor' ? (summary ?? emptySummary()) : undefined,
  };
}

const adminPage = (page: CalculatorPage) => ({ ...publicPage(page), order: page.order ?? 0, isVisible: page.isVisible !== false, updatedAt: page.updatedAt?.toISOString?.() ?? null });

/** GET /api/admin/calculators: everything, hidden pages / tools, drafts and approval counts included. */
export async function getAdminCalculators() {
  const [settings, pages, tools, summaries] = await Promise.all([getSettings(), sortedPages(), sortedTools(), outcomeSummaries()]);
  return {
    settings,
    pages: pages.map((page) => ({ ...adminPage(page), tools: tools.filter((tool) => tool.page === page.key).map((tool) => adminTool(tool, summaries.get(tool.key))) })),
    workbook: WORKBOOK_FILE,
    limits: { combinations: MAX_COMBINATIONS },
  };
}

async function findTool(key: string) {
  const tool = await CalculatorToolModel.findOne(byKey(key));
  if (!tool) throw toolNotFound();
  return tool;
}

async function adminToolResponse(key: string) {
  const tool = (await CalculatorToolModel.findOne(byKey(key)).lean()) as CalculatorTool | null;
  if (!tool) throw toolNotFound();
  const summary = tool.kind === 'advisor' ? (await outcomeSummaries()).get(key) : undefined;
  return { tool: adminTool(tool, summary) };
}

export async function updateSettings(input: UpdateSettingsInput) {
  const doc = await CalculatorSettingsModel.findOneAndUpdate(
    { key: CALCULATOR_SETTINGS_KEY },
    { $set: input, $setOnInsert: { key: CALCULATOR_SETTINGS_KEY } },
    { upsert: true, new: true, lean: true },
  );
  return { settings: settingsView(doc as CalculatorSettings) };
}

export async function updatePage(key: CalculatorPageKey, input: UpdatePageInput) {
  const page = await CalculatorPageModel.findOne({ key });
  if (!page) throw pageNotFound();
  page.set(input);
  await page.save();
  return { page: adminPage(page.toObject() as unknown as CalculatorPage) };
}

const sameSet = (a: string[], b: string[]) => new Set(a).size === a.length && a.length === b.length && a.every((key) => b.includes(key));

export async function reorderPages(orderedKeys: string[]) {
  const pages = await CalculatorPageModel.find({}, { key: 1 }).lean();
  if (!sameSet(orderedKeys, pages.map((page) => page.key))) {
    throw ApiError.validation({ orderedKeys: 'قائمة الترتيب لا تطابق الصفحات الحالية، حدّث الصفحة وحاول مرة أخرى' });
  }
  await CalculatorPageModel.bulkWrite(
    orderedKeys.map((key, order) => ({ updateOne: { filter: { key: key as CalculatorPageKey }, update: { $set: { order } } } })),
  );
  return getAdminCalculators();
}

export async function reorderTools(pageKey: CalculatorPageKey, orderedKeys: string[]) {
  // Retired tools keep their stored order and are not part of the list the Dashboard sends.
  const tools = await CalculatorToolModel.find({ page: pageKey, ...ACTIVE_TOOL }, { key: 1 }).lean();
  if (!sameSet(orderedKeys, tools.map((tool) => tool.key))) {
    throw ApiError.validation({ orderedKeys: 'قائمة الترتيب لا تطابق حاسبات الصفحة، حدّث الصفحة وحاول مرة أخرى' });
  }
  await CalculatorToolModel.bulkWrite(orderedKeys.map((key, order) => ({ updateOne: { filter: { key }, update: { $set: { order } } } })));
  return getAdminCalculators();
}

/** Title, description, icon, visibility, availability and labels (labels are saved directly). */
export async function updateTool(key: string, input: UpdateToolInput) {
  const tool = await findTool(key);
  const { texts, ...fields } = input;
  tool.set(fields);
  if (texts) {
    const parsed = validateNested(textsSchemaFor(tool.kind as CalculatorKind), texts, 'texts');
    tool.set('texts', { ...((tool.texts as Record<string, string>) ?? {}), ...parsed });
  }
  await tool.save();
  return adminToolResponse(key);
}

const notRuleTool = () => ApiError.badRequest('هذه الحاسبة لا تحتوي على قواعد ضريبية', { code: 'CALCULATOR_NOT_RULES' });

/** Tax rules (bands, rates, threshold, options): saved as a draft, not used until published. */
export async function saveDraft(key: string, config: Record<string, unknown>, adminId: string) {
  const tool = await findTool(key);
  if (!isRuleKind(tool.kind)) throw notRuleTool();
  const schema = RULE_CONFIG_SCHEMAS[tool.kind as keyof typeof RULE_CONFIG_SCHEMAS] as ZodType<Record<string, unknown>>;
  const parsed = withConfigIds(tool.kind as CalculatorKind, validateNested(schema, config, 'config'));
  tool.set({ draft: parsed, draftUpdatedAt: new Date(), draftUpdatedBy: new Types.ObjectId(adminId) });
  tool.markModified('draft');
  await tool.save();
  return adminToolResponse(key);
}

export async function discardDraft(key: string) {
  const tool = await findTool(key);
  if (!isRuleKind(tool.kind)) throw notRuleTool();
  tool.set({ draft: null, draftUpdatedAt: null, draftUpdatedBy: null });
  await tool.save();
  return adminToolResponse(key);
}

/** Publishing makes the draft the rules every calculation uses (website and app). */
export async function publishDraft(key: string, adminId: string) {
  const tool = await findTool(key);
  if (!isRuleKind(tool.kind)) throw notRuleTool();
  if (!tool.draft) throw ApiError.conflict('لا توجد مسودة لنشرها', { code: 'CALCULATOR_NO_DRAFT' });
  // Validated again: the draft was stored by an earlier version or edited elsewhere.
  const schema = RULE_CONFIG_SCHEMAS[tool.kind as keyof typeof RULE_CONFIG_SCHEMAS] as ZodType<Record<string, unknown>>;
  const config = withConfigIds(tool.kind as CalculatorKind, validateNested(schema, tool.draft, 'draft'));
  tool.set({ config, draft: null, draftUpdatedAt: null, draftUpdatedBy: null, publishedAt: new Date(), publishedBy: new Types.ObjectId(adminId) });
  tool.markModified('config');
  await tool.save();
  return adminToolResponse(key);
}

/** Reference tables and the situation question: saved and shown directly. */
export async function saveContent(key: string, config: Record<string, unknown>) {
  const tool = await findTool(key);
  if (!isContentKind(tool.kind)) throw ApiError.badRequest('هذا العنصر لا يحتوي على محتوى قابل للتعديل هنا', { code: 'CALCULATOR_NOT_CONTENT' });
  const schema = CONTENT_CONFIG_SCHEMAS[tool.kind as keyof typeof CONTENT_CONFIG_SCHEMAS] as ZodType<Record<string, unknown>>;
  tool.set('config', withConfigIds(tool.kind as CalculatorKind, validateNested(schema, config, 'config')));
  tool.markModified('config');
  await tool.save();
  return adminToolResponse(key);
}

const notAdvisor = () => ApiError.badRequest('هذا العنصر ليس مستشاراً', { code: 'CALCULATOR_NOT_ADVISOR' });

const emptyOutcome = (toolKey: string, answers: Record<string, string>) => {
  const field = { formula: '', table: '', approved: null, source: null, approvedAt: null, approvedBy: null };
  return { tool: toolKey, key: combinationKey(answers), answers, tableRow: 0, recommendation: { ...field }, fee: { ...field }, documents: { ...field } };
};

/**
 * Questions and answer options of an advisor. The combinations follow: unchanged ones keep their
 * values and approvals, new ones start empty and pending (an admin writes their outputs), removed
 * ones are deleted. `dryRun` only reports these counts.
 */
export async function saveQuestions(key: string, input: AdvisorQuestionsInput, adminId: string) {
  const tool = await findTool(key);
  if (tool.kind !== 'advisor') throw notAdvisor();
  const questions: AdvisorQuestion[] = input.questions.map((question) => ({
    id: question.id || newId('q'),
    label: question.label,
    options: withIds(question.options, 'o').map(({ id, label }) => ({ id, label })),
  }));
  const combinations = allCombinations(questions);
  if (combinations.length > MAX_COMBINATIONS) {
    throw ApiError.validation({ questions: `عدد التركيبات (${combinations.length}) يتجاوز الحد الأقصى ${MAX_COMBINATIONS}` });
  }
  const nextKeys = new Map(combinations.map((answers) => [combinationKey(answers), answers]));
  const existing = await CalculatorOutcomeModel.find({ tool: key }, { key: 1 }).lean();
  const existingKeys = new Set(existing.map((doc) => doc.key));
  const removed = [...existingKeys].filter((k) => !nextKeys.has(k));
  const added = [...nextKeys.keys()].filter((k) => !existingKeys.has(k));
  const impact = { combinations: combinations.length, kept: combinations.length - added.length, added: added.length, removed: removed.length };
  if (input.dryRun) return { impact };

  if (removed.length) {
    await auditDroppedOverrides(key, { key: { $in: removed } }, 'combination_removed', adminId);
    await CalculatorOutcomeModel.deleteMany({ tool: key, key: { $in: removed } });
  }
  if (added.length) await CalculatorOutcomeModel.insertMany(added.map((k) => emptyOutcome(key, nextKeys.get(k) as Record<string, string>)));
  tool.set('config', { questions });
  tool.markModified('config');
  await tool.save();
  return { impact, ...(await adminToolResponse(key)) };
}

/** "السؤال: الإجابة | ..." of a combination (stored in the fee audit trail). */
const answersText = (answers: Record<string, string> | undefined, questions: AdvisorQuestion[]) =>
  questions.map((question) => `${question.label}: ${question.options.find((option) => option.id === answers?.[question.id])?.label ?? ''}`).join(' | ');

type AdminNames = Map<string, string>;
async function adminNames(ids: (Types.ObjectId | null | undefined)[]): Promise<AdminNames> {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const users = await UserModel.find({ _id: { $in: unique } }, { firstName: 1, secondName: 1 }).lean();
  return new Map(users.map((user) => [String(user._id), [user.firstName, user.secondName].filter(Boolean).join(' ')]));
}

function feeView(doc: CalculatorOutcome, names: AdminNames) {
  const fee = doc.fee;
  const override = hasOverride(doc) ? (fee.override as string) : null;
  return {
    /** The formula fee (original workbook value) and the admin edit, if any. */
    original: fee?.approved ?? (fee?.formula || null),
    override,
    overrideAt: override && fee.overrideAt ? new Date(fee.overrideAt).toISOString() : null,
    overrideBy: override && fee.overrideBy ? (names.get(String(fee.overrideBy)) ?? '') : null,
    /** What visitors see. */
    shown: override ?? fee?.approved ?? null,
  };
}

function outcomeView(doc: CalculatorOutcome, questions: AdvisorQuestion[], names: AdminNames = new Map()) {
  return {
    id: doc._id.toString(),
    key: doc.key,
    tableRow: doc.tableRow ?? 0,
    answers: questions.map((question) => ({
      questionId: question.id,
      question: question.label,
      optionId: doc.answers?.[question.id] ?? '',
      option: question.options.find((option) => option.id === doc.answers?.[question.id])?.label ?? '',
    })),
    fields: Object.fromEntries(
      OUTCOME_FIELDS.map((field) => {
        const value = doc[field] ?? { formula: '', table: '', approved: null, source: null, approvedAt: null };
        return [
          field,
          {
            formula: value.formula ?? '',
            table: value.table ?? '',
            approved: typeof value.approved === 'string' ? value.approved : null,
            source: value.source ?? null,
            approvedAt: value.approvedAt ? new Date(value.approvedAt).toISOString() : null,
            status: isShown(doc, field) ? 'approved' : 'pending',
            /** The hidden table differs (historical reference, never shown). */
            conflict: (value.formula ?? '') !== (value.table ?? ''),
          },
        ];
      }),
    ),
    fee: feeView(doc, names),
  };
}

/** Combinations of an advisor in question / option order, with both sources and the approvals. */
export async function listOutcomes(key: string, query: OutcomesQuery) {
  const tool = (await CalculatorToolModel.findOne(byKey(key)).lean()) as CalculatorTool | null;
  if (!tool) throw toolNotFound();
  if (tool.kind !== 'advisor') throw notAdvisor();
  const { questions } = tool.config as unknown as AdvisorConfig;
  const position = new Map(allCombinations(questions).map((answers, index) => [combinationKey(answers), index]));
  const docs = ((await CalculatorOutcomeModel.find({ tool: key }).lean()) as unknown as CalculatorOutcome[]).sort(
    (a, b) => (position.get(a.key) ?? Number.MAX_SAFE_INTEGER) - (position.get(b.key) ?? Number.MAX_SAFE_INTEGER),
  );
  const isPending = (doc: CalculatorOutcome) => OUTCOME_FIELDS.some((field) => !isShown(doc, field));
  const status = query.status ?? 'all';
  const filtered =
    status === 'all' ? docs : docs.filter((doc) => (status === 'edited' ? hasOverride(doc) : status === 'pending' ? isPending(doc) : !isPending(doc)));
  const limit = query.limit ?? 20;
  const pages = Math.max(1, Math.ceil(filtered.length / limit));
  const page = Math.min(query.page ?? 1, pages);
  const items = filtered.slice((page - 1) * limit, page * limit);
  const names = await adminNames(items.map((doc) => doc.fee?.overrideBy));
  return {
    items: items.map((doc) => outcomeView(doc, questions, names)),
    page,
    pages,
    total: filtered.length,
    summary: (await outcomeSummaries()).get(key) ?? emptySummary(),
  };
}

/**
 * Approves the recommendation or documents of one combination with the visible formulas' output.
 * A written text is accepted only when the combination has no formula output (added in the
 * Dashboard): the formulas are the only authoritative source and the hidden table is never used.
 */
export async function approveOutcome(key: string, id: string, input: ApproveOutcomeInput, adminId: string) {
  const tool = (await CalculatorToolModel.findOne(byKey(key)).lean()) as CalculatorTool | null;
  if (!tool) throw toolNotFound();
  if (tool.kind !== 'advisor') throw notAdvisor();
  const doc = await CalculatorOutcomeModel.findOne({ _id: id, tool: key });
  if (!doc) throw ApiError.notFound('التركيبة غير موجودة', { code: 'CALCULATOR_OUTCOME_NOT_FOUND' });
  const current = ((doc.get(input.field) as { toObject?: () => object } | null)?.toObject?.() ?? doc.get(input.field) ?? {}) as { formula?: string; table?: string };
  const formula = current.formula ?? '';
  let approved: string;
  if (input.source === 'formula') {
    if (!formula) throw ApiError.validation({ source: 'لا توجد قيمة من المعادلات لهذه التركيبة' });
    approved = formula;
  } else {
    if (formula) throw ApiError.validation({ source: 'المعادلات الظاهرة هي المصدر المعتمد لهذه التركيبة، ولا يمكن استبدالها بنص آخر' });
    approved = input.text ?? '';
  }
  doc.set(input.field, { ...current, approved, source: input.source, approvedAt: new Date(), approvedBy: new Types.ObjectId(adminId) });
  await doc.save();
  return { outcome: await adminOutcomeView(doc.toObject() as unknown as CalculatorOutcome, (tool.config as unknown as AdvisorConfig).questions) };
}

async function adminOutcomeView(doc: CalculatorOutcome, questions: AdvisorQuestion[]) {
  return outcomeView(doc, questions, await adminNames([doc.fee?.overrideBy]));
}

async function advisorOutcome(key: string, id: string) {
  const tool = (await CalculatorToolModel.findOne(byKey(key)).lean()) as CalculatorTool | null;
  if (!tool) throw toolNotFound();
  if (tool.kind !== 'advisor') throw notAdvisor();
  const doc = await CalculatorOutcomeModel.findOne({ _id: id, tool: key });
  if (!doc) throw ApiError.notFound('التركيبة غير موجودة', { code: 'CALCULATOR_OUTCOME_NOT_FOUND' });
  return { tool, doc, questions: (tool.config as unknown as AdvisorConfig).questions };
}

type FeeChange = { outcome: CalculatorOutcome; questions: AdvisorQuestion[]; action: FeeChangeAction; newValue: string | null; adminId: string };

/** One audit entry: the fee visitors saw before and after the change. */
function feeChangeDoc({ outcome, questions, action, newValue, adminId }: FeeChange) {
  const original = outcome.fee?.approved ?? null;
  const oldValue = hasOverride(outcome) ? (outcome.fee.override as string) : original;
  return {
    tool: outcome.tool,
    outcome: outcome._id,
    outcomeKey: outcome.key,
    answersText: answersText(outcome.answers, questions),
    action,
    formulaValue: outcome.fee?.formula ?? '',
    oldValue,
    newValue: newValue ?? original,
    admin: new Types.ObjectId(adminId),
  };
}

/**
 * Saves a fee edited in the Dashboard: shown to visitors instead of the formula fee, which is kept
 * unchanged (restoreFee goes back to it). The recommendation and documents are not affected. Saving
 * the formula fee itself is the same as restoring it. Every change is written to the audit trail.
 */
export async function setFeeOverride(key: string, id: string, input: FeeOverrideInput, adminId: string) {
  const { doc, questions } = await advisorOutcome(key, id);
  const outcome = doc.toObject() as unknown as CalculatorOutcome;
  const original = outcome.fee?.approved ?? null;
  const next = input.fee === original ? null : input.fee;
  const current = hasOverride(outcome) ? (outcome.fee.override as string) : null;
  if (next === current) return { outcome: await adminOutcomeView(outcome, questions), changed: false };
  await CalculatorFeeChangeModel.create(feeChangeDoc({ outcome, questions, action: next === null ? 'restore' : 'edit', newValue: next, adminId }));
  doc.set('fee.override', next);
  doc.set('fee.overrideAt', next === null ? null : new Date());
  doc.set('fee.overrideBy', next === null ? null : new Types.ObjectId(adminId));
  await doc.save();
  return { outcome: await adminOutcomeView(doc.toObject() as unknown as CalculatorOutcome, questions), changed: true };
}

/** Back to the formula fee of the workbook (the override is removed, the change audited). */
export async function restoreFee(key: string, id: string, adminId: string) {
  const { doc, questions } = await advisorOutcome(key, id);
  const outcome = doc.toObject() as unknown as CalculatorOutcome;
  if (!hasOverride(outcome)) return { outcome: await adminOutcomeView(outcome, questions), changed: false };
  await CalculatorFeeChangeModel.create(feeChangeDoc({ outcome, questions, action: 'restore', newValue: null, adminId }));
  doc.set('fee.override', null);
  doc.set('fee.overrideAt', null);
  doc.set('fee.overrideBy', null);
  await doc.save();
  return { outcome: await adminOutcomeView(doc.toObject() as unknown as CalculatorOutcome, questions), changed: true };
}

/** Audit entries of the fee overrides being dropped (restore of the tool, removed combinations). */
async function auditDroppedOverrides(key: string, filter: Record<string, unknown>, action: FeeChangeAction, adminId: string) {
  const tool = (await CalculatorToolModel.findOne(byKey(key), { config: 1 }).lean()) as CalculatorTool | null;
  const questions = ((tool?.config as unknown as AdvisorConfig | undefined)?.questions ?? []) as AdvisorQuestion[];
  const docs = (await CalculatorOutcomeModel.find({ tool: key, ...filter, 'fee.override': { $nin: [null, ''] } }).lean()) as unknown as CalculatorOutcome[];
  if (docs.length) await CalculatorFeeChangeModel.insertMany(docs.map((outcome) => feeChangeDoc({ outcome, questions, action, newValue: null, adminId })));
}

/** The fee audit trail of an advisor (newest first), optionally of one combination. */
export async function listFeeChanges(key: string, query: FeeChangesQuery) {
  const tool = (await CalculatorToolModel.findOne(byKey(key), { kind: 1 }).lean()) as CalculatorTool | null;
  if (!tool) throw toolNotFound();
  if (tool.kind !== 'advisor') throw notAdvisor();
  const filter = { tool: key, ...(query.outcome ? { outcome: new Types.ObjectId(query.outcome) } : {}) };
  const limit = query.limit ?? 20;
  const total = await CalculatorFeeChangeModel.countDocuments(filter);
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(query.page ?? 1, pages);
  const docs = await CalculatorFeeChangeModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean();
  const names = await adminNames(docs.map((doc) => doc.admin));
  return {
    items: docs.map((doc) => ({
      id: String(doc._id),
      outcomeId: String(doc.outcome),
      answers: doc.answersText,
      action: doc.action,
      formulaValue: doc.formulaValue,
      oldValue: doc.oldValue ?? null,
      newValue: doc.newValue ?? null,
      adminId: String(doc.admin),
      admin: names.get(String(doc.admin)) ?? '',
      at: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
    })),
    page,
    pages,
    total,
  };
}

/**
 * Approves every still-pending output of an advisor (one field or all three) with one workbook
 * source. Outputs already approved, and outputs that source has no value for, are left as they are.
 */
export async function bulkApprove(key: string, input: BulkApproveInput, adminId: string) {
  const tool = (await CalculatorToolModel.findOne(byKey(key), { kind: 1 }).lean()) as CalculatorTool | null;
  if (!tool) throw toolNotFound();
  if (tool.kind !== 'advisor') throw notAdvisor();
  const fields: OutcomeField[] = input.field === 'all' ? [...OUTCOME_FIELDS] : [input.field];
  const approvedBy = new Types.ObjectId(adminId);
  let approved = 0;
  for (const field of fields) {
    // Raw update with a pipeline: copies the chosen source's value into `approved`.
    const result = await CalculatorOutcomeModel.collection.updateMany(
      { tool: key, [`${field}.approved`]: null, [`${field}.${input.source}`]: { $nin: ['', null] } },
      [
        {
          $set: {
            [`${field}.approved`]: `$${field}.${input.source}`,
            [`${field}.source`]: input.source,
            [`${field}.approvedAt`]: '$$NOW',
            [`${field}.approvedBy`]: approvedBy,
          },
        },
      ],
    );
    approved += result.modifiedCount;
  }
  return { approved, summary: (await outcomeSummaries()).get(key) ?? null };
}

/**
 * Back to the workbook's original values. Tax rules come back as a draft (published separately);
 * labels, reference tables and the situation question are restored directly; an advisor gets its
 * workbook questions and combinations again (formula outputs), fee overrides dropped and audited.
 */
export async function restoreTool(key: string, adminId: string) {
  const seed = seedTool(key);
  if (!seed) throw ApiError.notFound('لا توجد قيم أصلية لهذا العنصر', { code: 'CALCULATOR_NO_ORIGINAL' });
  const tool = await findTool(key);
  // Overrides dropped by the restore are audited first (answers read with the current questions).
  if (tool.kind === 'advisor') await auditDroppedOverrides(key, {}, 'restore_tool', adminId);
  tool.set({ title: seed.title, description: seed.description, icon: seed.icon, texts: { ...seed.texts } });
  tool.markModified('texts');
  if (isRuleKind(tool.kind)) {
    tool.set({ draft: structuredClone(seed.config), draftUpdatedAt: new Date(), draftUpdatedBy: new Types.ObjectId(adminId) });
    tool.markModified('draft');
  } else {
    tool.set('config', structuredClone(seed.config));
    tool.markModified('config');
  }
  await tool.save();
  if (tool.kind === 'advisor') {
    await CalculatorOutcomeModel.deleteMany({ tool: key });
    await CalculatorOutcomeModel.insertMany(workbookOutcomeDocs(key));
  }
  return adminToolResponse(key);
}

