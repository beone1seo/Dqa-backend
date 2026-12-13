import { model, Schema, Types } from 'mongoose';
import { createLogger, serializeError } from '../../../utils/logger.js';
import { ServiceModel } from '../../catalog/service.model.js';
import { DEFAULT_SERVICE_ICON, isServiceIcon } from '../../catalog/service-icons.js';
import { PricingSectionModel } from '../../pricing/pricing.model.js';
import { ServiceFlowModel, ServiceQuestionModel } from '../questionnaire.model.js';
import { ACCOUNTING_FLOWS } from './accounting-flows.js';
import type { SeedFlow, SeedSubService } from './flow-builder.js';
import { FORMATION_FLOWS, FORMATION_SUB_SERVICES } from './formation-flows.js';
import { INSURANCE_FLOWS } from './insurance-flows.js';
import { NEW_PRICING_SECTIONS } from './new-pricing.js';
import { TAX_INSPECTION_FLOWS, TAX_INSPECTION_SUB_SERVICES } from './tax-inspection-flows.js';

/**
 * One-time import of the reference content (the PDF and the text / price updates): the new
 * sub-services, the questionnaire of every sub-service and the four new price sections.
 *
 * Safe to run on a live database, any number of times:
 *  - every item has its own marker in `content_imports`, written once it was handled; a question,
 *    service or price an admin later edits or deletes is never restored or overwritten;
 *  - a service that already has a questionnaire, and a sub-service or price section that already
 *    exists, are left as they are;
 *  - existing services, questions, prices and customers are never modified.
 */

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

async function importSubService({ parent: parentSlug, service }: SeedSubService) {
  const parent = await ServiceModel.findOne({ slug: parentSlug }, { ancestors: 1 }).lean();
  if (!parent) return 'missing' as const;
  if (await ServiceModel.exists({ $or: [{ slug: service.slug }, { parent: parent._id, title: service.title }] })) return 'kept' as const;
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
  const service = await ServiceModel.findOne({ slug: flow.service }, { _id: 1 }).lean();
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
  const outcome: FlowSeedOutcome = { services: [], flows: [], questions: 0, prices: [], missing: [] };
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
    if (outcome.missing.length) log.warn('Questionnaires without a matching service', { slugs: outcome.missing.join(', ') });
  } catch (error) {
    log.error('Reference content import failed', { error: serializeError(error) });
  }
}
