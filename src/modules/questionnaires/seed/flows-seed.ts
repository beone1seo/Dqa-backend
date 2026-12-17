import { model, Schema, Types } from 'mongoose';
import { createHash } from 'node:crypto';
import { createLogger, serializeError } from '../../../utils/logger.js';
import { ServiceModel } from '../../catalog/service.model.js';
import { DEFAULT_SERVICE_ICON, isServiceIcon } from '../../catalog/service-icons.js';
import { PricingSectionModel } from '../../pricing/pricing.model.js';
import { SlugRedirectModel } from '../../slugs/slug-redirect.model.js';
import { ServiceFlowModel, ServiceQuestionModel, type FlowBlock, type FlowQuestionLean } from '../questionnaire.model.js';
import { ACCOUNTING_FLOWS } from './accounting-flows.js';
import { FLOW_LIMITS } from '../questionnaire.constants.js';
import type { SeedFlow, SeedNotice, SeedOptionSplit, SeedQuestionInsert, SeedSubService } from './flow-builder.js';
import { FORMATION_FEE_NOTICES, FORMATION_FLOWS, FORMATION_SUB_SERVICES } from './formation-flows.js';
import { INSURANCE_FLOWS, INSURANCE_NOTICES } from './insurance-flows.js';
import { NEW_PRICING_SECTIONS } from './new-pricing.js';
import { TAX_INSPECTION_FLOWS, TAX_INSPECTION_OPTION_SPLITS, TAX_INSPECTION_QUESTION_INSERTS, TAX_INSPECTION_SUB_SERVICES } from './tax-inspection-flows.js';


const log = createLogger('questionnaire-seed');

export const SEED_SUB_SERVICES: SeedSubService[] = [...FORMATION_SUB_SERVICES, ...TAX_INSPECTION_SUB_SERVICES];
export const SEED_FLOWS: SeedFlow[] = [...FORMATION_FLOWS, ...TAX_INSPECTION_FLOWS, ...ACCOUNTING_FLOWS, ...INSURANCE_FLOWS];

const importSchema = new Schema({ _id: { type: String, required: true }, outcome: { type: String, required: true }, at: { type: Date, required: true } }, { versionKey: false, collection: 'content_imports' });
const ContentImportModel = model('ContentImport', importSchema);

export interface FlowSeedOutcome {
  services: string[];
  flows: string[];
  questions: number;
  prices: string[];
  /** Notices and answer changes applied to questionnaires that were imported before them. */
  notices: string[];
  /** Notices / answer changes whose text was not found (an admin reworded or removed it). */
  unplaced: string[];
  /** Flows whose service no longer exists under its original address (nothing imported for them). */
  missing: string[];
}

/** Runs `action` unless this item was handled before. Returns null for a handled one. */
async function once(key: string, action: () => Promise<'imported' | 'kept' | 'missing'>) {
  if (await ContentImportModel.exists({ _id: key })) return null;
  const outcome = await action();
  // A missing parent / service may come back (restored slug): it is tried again next time.
  if (outcome !== 'missing') await ContentImportModel.updateOne({ _id: key }, { $setOnInsert: { outcome, at: new Date() } }, { upsert: true });
  return outcome;
}

export async function seedService(slug: string) {
  const current = await ServiceModel.findOne({ slug }, { _id: 1, ancestors: 1 }).lean();
  if (current) return current;
  const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const redirects = await SlugRedirectModel.find({ kind: 'service', fromPath: { $regex: `/${escaped}$` } }, { target: 1 }).lean();
  const targets = [...new Set(redirects.map((redirect) => redirect.target.toString()))];
  if (targets.length !== 1) return null;
  return ServiceModel.findById(targets[0], { _id: 1, ancestors: 1 }).lean();
}

async function importSubService({ parent: parentSlug, service }: SeedSubService) {
  const parent = await seedService(parentSlug);
  if (!parent) return 'missing' as const;
  // Already there (also renamed, or added by an admin under the same title): never a second copy.
  if ((await seedService(service.slug)) || (await ServiceModel.exists({ parent: parent._id, title: service.title }))) return 'kept' as const;
  const last = await ServiceModel.findOne({ parent: parent._id }, { order: 1 }).sort({ order: -1 }).lean();
  await ServiceModel.create({
    ...service,
    icon: isServiceIcon(service.icon) ? service.icon : DEFAULT_SERVICE_ICON,
    parent: parent._id,
    ancestors: [...(parent.ancestors ?? []), parent._id],
    order: last ? last.order + 1 : 0,
    isActive: true,
  });
  return 'imported' as const;
}

async function importFlow(flow: SeedFlow): Promise<'imported' | 'kept' | 'missing'> {
  const service = await seedService(flow.service);
  if (!service) return 'missing';
  if ((await ServiceFlowModel.exists({ service: service._id })) || (await ServiceQuestionModel.exists({ service: service._id }))) return 'kept';

  const ids = new Map(flow.questions.map((question) => [question.key, new Types.ObjectId()]));
  const target = (key: string) => {
    const id = ids.get(key);
    if (!id) throw new Error(`${flow.service}: unknown question "${key}"`);
    return id;
  };
  const questions = flow.questions.map((question, order) => ({
    _id: target(question.key),
    service: service._id,
    text: question.text,
    hint: question.hint ?? '',
    stage: question.stage,
    order,
    isActive: true,
    options: question.options.map((option, index) => ({
      label: option.label,
      icon: option.icon,
      order: index,
      isActive: true,
      blocks: option.blocks ?? [],
      action: option.next ? { type: 'question' as const, question: target(option.next), service: null } : { type: 'finish' as const, question: null, service: null },
    })),
  }));
  if (questions.length) await ServiceQuestionModel.insertMany(questions);
  // Last: the questionnaire only becomes visible once all its questions exist.
  await ServiceFlowModel.create({ service: service._id, isActive: true, intro: flow.intro ?? [], startQuestion: questions[0]?._id ?? null });
  return 'imported';
}

const blockText = (block: FlowBlock) => [block.title, block.text, ...(block.items ?? [])].join('\n');

async function importNotice(notice: SeedNotice): Promise<'imported' | 'kept' | 'missing'> {
  const service = await seedService(notice.service);
  if (!service) return 'missing';
  // The boxes above the questions (the whole content of a page without questions) first, then the answers' messages.
  const flow = (await ServiceFlowModel.findOne({ service: service._id }, { intro: 1, updatedAt: 1 }).lean()) as { _id: Types.ObjectId; intro?: FlowBlock[]; updatedAt: Date } | null;
  const intro = flow?.intro ?? [];
  const introIndex = intro.findIndex((block) => blockText(block).includes(notice.after));
  if (flow && introIndex >= 0) {
    const added = notice.blocks.filter((block) => !intro.some((existing) => existing.text === block.text));
    if (!added.length) return 'kept';
    if (intro.length + added.length > FLOW_LIMITS.blocks) return 'missing';
    // Only while the introduction is still as it was read: an admin's edit at the same moment is never mixed up.
    const { modifiedCount } = await ServiceFlowModel.updateOne({ _id: flow._id, updatedAt: flow.updatedAt }, { $push: { intro: { $each: added, $position: introIndex + 1 } } });
    return modifiedCount ? 'imported' : 'missing';
  }
  const questions = (await ServiceQuestionModel.find({ service: service._id }).lean()) as unknown as FlowQuestionLean[];
  for (const question of questions) {
    for (const option of question.options) {
      const blocks = option.blocks ?? [];
      const index = blocks.findIndex((block) => blockText(block).includes(notice.after));
      if (index < 0) continue;
      const added = notice.blocks.filter((block) => !blocks.some((existing) => existing.text === block.text));
      if (!added.length) return 'kept';
      if (blocks.length + added.length > FLOW_LIMITS.blocks) return 'missing';
      // Only while the answer is still as it was read: an admin's edit at the same moment is never mixed up.
      const { modifiedCount } = await ServiceQuestionModel.updateOne(
        { _id: question._id, updatedAt: question.updatedAt, 'options._id': option._id },
        { $push: { 'options.$.blocks': { $each: added, $position: index + 1 } } },
      );
      return modifiedCount ? 'imported' : 'missing';
    }
  }
  return 'missing';
}

async function importOptionSplit(split: SeedOptionSplit): Promise<'imported' | 'kept' | 'missing'> {
  const service = await seedService(split.service);
  if (!service) return 'missing';
  const questions = (await ServiceQuestionModel.find({ service: service._id }).lean()) as unknown as FlowQuestionLean[];
  const [first, ...rest] = split.options;
  if (!first) return 'kept';
  for (const question of questions) {
    const sorted = [...question.options].sort((a, b) => a.order - b.order);
    const index = sorted.findIndex((option) => option.label === split.label);
    if (index < 0) continue;
    if (sorted.length + rest.length > FLOW_LIMITS.optionsPerQuestion) return 'missing';
    const original = sorted[index]!;
    const added = rest.map((option) => ({
      _id: new Types.ObjectId(),
      label: option.label,
      icon: option.icon,
      isActive: original.isActive,
      blocks: option.blocks,
      action: { ...original.action },
      order: 0,
    }));
    const options = [...sorted.slice(0, index), { ...original, label: first.label, icon: first.icon, blocks: first.blocks }, ...added, ...sorted.slice(index + 1)].map(
      (option, order) => ({ ...option, order }),
    );
    // Only while the question is still as it was read: an admin's edit at the same moment is never mixed up.
    const { modifiedCount } = await ServiceQuestionModel.updateOne({ _id: question._id, updatedAt: question.updatedAt }, { $set: { options } });
    if (!modifiedCount) return 'missing';
    if (added.length) {
      await ServiceFlowModel.collection.updateOne(
        { service: service._id, 'pricing.rules.conditions.options': original._id },
        { $addToSet: { 'pricing.rules.$[].conditions.$[condition].options': { $each: added.map((option) => option._id) } } },
        { arrayFilters: [{ 'condition.options': original._id }] },
      );
    }
    return 'imported';
  }
  // Already split (a database imported with the new answers) or reworded by an admin.
  return questions.some((question) => question.options.some((option) => option.label === first.label)) ? 'kept' : 'missing';
}

/** Fixed id of a question added by a seed entry: a retry (or a second API instance) finds it again and never makes a copy. */
const insertedQuestionId = (key: string) => new Types.ObjectId(createHash('sha256').update(`seed-question:${key}`).digest('hex').slice(0, 24));
const isDuplicateKey = (error: unknown) => (error as { code?: number } | null)?.code === 11000;

/**
 * Adds the question, then puts it in front of `before`, then moves the answers that led to `before` to it.
 * Each step is checked against what is already there, so a run stopped half way is finished by the next start
 * (the marker is only written once every link is in place).
 */
async function importQuestionInsert(insert: SeedQuestionInsert): Promise<'imported' | 'kept' | 'missing'> {
  const seedFlow = SEED_FLOWS.find((flow) => flow.service === insert.service);
  const seedQuestion = seedFlow?.questions.find((question) => question.key === insert.question);
  if (!seedFlow || !seedQuestion || !seedFlow.questions.some((question) => question.key === insert.before)) {
    throw new Error(`${insert.key}: unknown question in the "${insert.service}" seed flow`);
  }
  const service = await seedService(insert.service);
  if (!service) return 'missing';
  const id = insertedQuestionId(insert.key);
  const read = async () => (await ServiceQuestionModel.find({ service: service._id }).lean()) as unknown as FlowQuestionLean[];
  // The questions it links to, found by their text as imported.
  const byKey = (questions: FlowQuestionLean[], key: string) => {
    const text = seedFlow.questions.find((question) => question.key === key)?.text;
    return questions.find((question) => !question._id.equals(id) && question.text === text);
  };

  let questions = await read();
  let added = questions.find((question) => question._id.equals(id));
  if (!added) {
    // Already there without this entry (a database imported with it, or an admin who added it): left as it is.
    if (questions.some((question) => question.text === seedQuestion.text || question.stage === seedQuestion.stage)) return 'kept';
    const before = byKey(questions, insert.before);
    // `before` reworded by an admin: nothing is written, the Dashboard is the place to add it.
    if (!before || questions.length + 1 > FLOW_LIMITS.questionsPerService) return 'missing';
    const options: FlowQuestionLean['options'] = [];
    for (const [order, option] of seedQuestion.options.entries()) {
      const next = option.next ? byKey(questions, option.next) : null;
      if (option.next && !next) return 'missing';
      options.push({
        _id: new Types.ObjectId(),
        label: option.label,
        description: '',
        icon: option.icon,
        order,
        isActive: true,
        blocks: option.blocks ?? [],
        action: next ? { type: 'question', question: next._id, service: null } : { type: 'finish', question: null, service: null },
      });
    }
    try {
      await ServiceQuestionModel.create({ _id: id, service: service._id, text: seedQuestion.text, hint: seedQuestion.hint ?? '', stage: seedQuestion.stage, order: before.order, isActive: true, options });
    } catch (error) {
      // Created at the same moment by another instance: carried on from what it wrote.
      if (!isDuplicateKey(error)) throw error;
    }
    questions = await read();
    added = questions.find((question) => question._id.equals(id));
    if (!added) return 'missing';
  }

  // From here on the question exists (just now, or left by a run that stopped): only the missing links are made.
  // `before` by its text, or, if an admin reworded it meanwhile, the question the added one's answers lead to.
  const beforeId =
    byKey(questions, insert.before)?._id ??
    added.options.find((option) => option.action.type === 'question' && option.action.question)?.action.question ??
    null;
  const before = beforeId ? questions.find((question) => question._id.equals(beforeId)) : undefined;
  if (!before) return 'missing';

  // In front of `before` in the Dashboard's order (done once: skipped when it is already in front).
  if (added.order >= before.order) {
    await ServiceQuestionModel.updateMany({ service: service._id, _id: { $ne: id }, order: { $gte: added.order } }, { $inc: { order: 1 } });
  }
  // Only answers still leading to `before` are moved: an admin's other links stay as they are.
  await ServiceQuestionModel.updateMany(
    { service: service._id, _id: { $ne: id }, 'options.action.question': before._id },
    { $set: { 'options.$[opt].action.question': id } },
    { arrayFilters: [{ 'opt.action.type': 'question', 'opt.action.question': before._id }] },
  );
  await ServiceFlowModel.updateOne({ service: service._id, startQuestion: before._id }, { $set: { startQuestion: id } });

  // Done only when no other question still skips it: otherwise the next start tries again.
  const skipping = await ServiceQuestionModel.exists({
    service: service._id,
    _id: { $ne: id },
    options: { $elemMatch: { 'action.type': 'question', 'action.question': before._id } },
  });
  return skipping ? 'missing' : 'imported';
}

async function importPriceSection(section: (typeof NEW_PRICING_SECTIONS)[number]): Promise<'imported' | 'kept'> {
  if (await PricingSectionModel.exists({ title: section.title })) return 'kept';
  const last = await PricingSectionModel.findOne({}, { order: 1 }).sort({ order: -1 }).lean();
  await PricingSectionModel.create({
    ...section,
    order: last ? last.order + 1 : 0,
    isActive: true,
    items: section.items.map((item) => ({ period: '', badge: '', note: '', isActive: true, ...item })),
  });
  return 'imported';
}

export async function importReferenceContent(): Promise<FlowSeedOutcome> {
  const outcome: FlowSeedOutcome = { services: [], flows: [], questions: 0, prices: [], notices: [], unplaced: [], missing: [] };
  for (const item of SEED_SUB_SERVICES) {
    if ((await once(`service:${item.service.slug}`, () => importSubService(item))) === 'imported') outcome.services.push(item.service.title);
  }
  for (const flow of SEED_FLOWS) {
    const status = await once(`flow:${flow.service}`, () => importFlow(flow));
    if (status === 'imported') {
      outcome.flows.push(flow.service);
      outcome.questions += flow.questions.length;
    } else if (status === 'missing') outcome.missing.push(flow.service);
  }
  for (const notice of [...INSURANCE_NOTICES, ...FORMATION_FEE_NOTICES]) {
    const status = await once(`notice:${notice.key}`, () => importNotice(notice));
    if (status === 'imported') outcome.notices.push(notice.key);
    else if (status === 'missing') outcome.unplaced.push(notice.key);
  }
  for (const split of TAX_INSPECTION_OPTION_SPLITS) {
    const status = await once(`split:${split.key}`, () => importOptionSplit(split));
    if (status === 'imported') outcome.notices.push(split.key);
    else if (status === 'missing') outcome.unplaced.push(split.key);
  }
  for (const insert of TAX_INSPECTION_QUESTION_INSERTS) {
    const status = await once(`question:${insert.key}`, () => importQuestionInsert(insert));
    if (status === 'imported') outcome.notices.push(insert.key);
    else if (status === 'missing') outcome.unplaced.push(insert.key);
  }
  // Only next to an existing price list: a fresh database gets its original one first.
  if (await PricingSectionModel.exists({})) {
    for (const section of NEW_PRICING_SECTIONS) {
      if ((await once(`pricing:${section.shortTitle}`, () => importPriceSection(section))) === 'imported') outcome.prices.push(section.title);
    }
  }
  return outcome;
}

/** Startup wrapper: a failure is logged and never stops the API (it is retried on the next start). */
export async function importReferenceContentOnStartup(): Promise<void> {
  try {
    const outcome = await importReferenceContent();
    if (outcome.services.length || outcome.flows.length || outcome.prices.length) {
      log.info('Reference content imported', { services: outcome.services.length, flows: outcome.flows.length, questions: outcome.questions, prices: outcome.prices.length });
    }
    if (outcome.notices.length) log.info('Notices added to existing questionnaires', { notices: outcome.notices.join(', ') });
    if (outcome.unplaced.length) log.warn('Notices without their text: add them in the Dashboard', { notices: outcome.unplaced.join(', ') });
    if (outcome.missing.length) log.warn('Questionnaires without a matching service', { slugs: outcome.missing.join(', ') });
  } catch (error) {
    log.error('Reference content import failed', { error: serializeError(error) });
  }
}
