import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { ServiceModel, type ServiceLean } from '../catalog/service.model.js';
import { existingServiceIds, getPublicSlugPaths } from '../catalog/services.service.js';
import { CONTACT_PREFERENCE_LABELS, CONTACT_PREFERENCES, type ContactPreference } from '../reviews/review.constants.js';
import { FLOW_DEFAULTS, FLOW_LIMITS, type FlowActionType } from './questionnaire.constants.js';
import { ServiceFlowModel, ServiceQuestionModel, type FlowBlock, type FlowOptionLean, type FlowQuestionLean, type ServiceFlowLean } from './questionnaire.model.js';
import type { IndicativePrice } from '../pricing/indicative-price.js';
import { adminPricingView, priceForAnswers, pricingConfigured, storedPricing } from './questionnaire-pricing.js';
import type { AnswerInput, BlockInput, FlowOptionInput, PricingInput, QuestionInput, QuestionUpdateInput, SettingsInput } from './questionnaire.validation.js';

/**
 * Service questionnaires: the public flow, the server-side check of a customer's answers, and the
 * Dashboard editor. The clients only render what `getPublicFlow` returns; which answer leads where
 * is decided here, for the clients and for a submission alike.
 */

const oid = (value: string | Types.ObjectId) => new Types.ObjectId(value.toString());

const blockView = (block: FlowBlock): FlowBlock => ({ tone: block.tone, title: block.title ?? '', text: block.text ?? '', items: [...(block.items ?? [])] });

const sortQuestions = (questions: FlowQuestionLean[]) => [...questions].sort((a, b) => a.order - b.order || a.createdAt.getTime() - b.createdAt.getTime());
const sortOptions = (options: FlowOptionLean[]) => [...(options ?? [])].sort((a, b) => a.order - b.order);

const questionsOf = (service: Types.ObjectId, activeOnly: boolean) =>
  ServiceQuestionModel.find({ service, ...(activeOnly && { isActive: true }) }).lean() as unknown as Promise<FlowQuestionLean[]>;

// ---------------------------------------------------------------- public

export type PublicFlowAction = { type: 'question'; questionId: string } | { type: 'finish' } | { type: 'service'; serviceId: string; path: string[] };

export interface PublicFlow {
  available: boolean;
  service: { id: string; title: string; path: string[] };
  intro: FlowBlock[];
  startQuestionId: string | null;
  questions: {
    id: string;
    text: string;
    hint: string;
    stage: string;
    options: { id: string; label: string; description: string; icon: string; blocks: FlowBlock[]; action: PublicFlowAction }[];
  }[];
  result: { title: string; text: string };
  actionLabel: string;
  popup: { title: string; contactMethods: { value: ContactPreference; label: string }[] };
  /**
   * Some answers can lead to an "السعر الاسترشادي" on the final step: the client then asks
   * POST /api/services/:id/questionnaire/price with the answers (the rules stay on the server).
   */
  hasIndicativePrice: boolean;
}

const serviceNotFound = () => ApiError.notFound('الخدمة غير موجودة أو غير متاحة', { code: 'SERVICE_NOT_FOUND' });

/** The service's own call to action, or the nearest parent's. */
async function inheritedActionLabel(node: Pick<ServiceLean, 'bookingAction' | 'ancestors'>): Promise<string> {
  if (node.bookingAction) return node.bookingAction;
  const ancestors = node.ancestors ?? [];
  if (!ancestors.length) return '';
  const rows = await ServiceModel.find({ _id: { $in: ancestors } }, { bookingAction: 1 }).lean();
  const labels = new Map(rows.map((row) => [row._id.toString(), row.bookingAction ?? '']));
  return [...ancestors].reverse().map((id) => labels.get(id.toString()) ?? '').find(Boolean) ?? '';
}

/**
 * The questionnaire as the website and the app run it. Destinations are resolved here: an answer
 * whose next question was deactivated or deleted ends the flow, and an answer that opens a hidden
 * service ends it too, so a customer never reaches a dead end.
 */
export async function getPublicFlow(serviceId: string): Promise<PublicFlow> {
  const paths = await getPublicSlugPaths();
  const path = paths.get(serviceId);
  const node = path ? ((await ServiceModel.findById(oid(serviceId), { title: 1, bookingAction: 1, ancestors: 1 }).lean()) as unknown as ServiceLean | null) : null;
  if (!path || !node) throw serviceNotFound();

  const [flow, stored] = await Promise.all([
    ServiceFlowModel.findOne({ service: node._id, isActive: true }).lean() as unknown as Promise<ServiceFlowLean | null>,
    questionsOf(node._id, true),
  ]);
  // Questions without an active answer cannot be passed: they are skipped like inactive ones.
  const questions = flow ? sortQuestions(stored).filter((question) => question.options.some((option) => option.isActive)) : [];
  const ids = new Set(questions.map((question) => question._id.toString()));

  const resolve = (option: FlowOptionLean, ownId: string): PublicFlowAction => {
    const { type, question, service } = option.action ?? { type: 'finish' };
    if (type === 'question' && question && question.toString() !== ownId && ids.has(question.toString())) return { type: 'question', questionId: question.toString() };
    if (type === 'service' && service) {
      const target = paths.get(service.toString());
      if (target && service.toString() !== serviceId) return { type: 'service', serviceId: service.toString(), path: target };
    }
    return { type: 'finish' };
  };

  const start = flow?.startQuestion?.toString();
  const startQuestionId = start && ids.has(start) ? start : (questions[0]?._id.toString() ?? null);
  const methods = (flow?.contactMethods?.length ? flow.contactMethods : [...CONTACT_PREFERENCES]) as ContactPreference[];
  return {
    available: Boolean(flow && (questions.length || flow.intro?.length)),
    service: { id: serviceId, title: node.title, path },
    intro: (flow?.intro ?? []).map(blockView),
    startQuestionId,
    questions: questions.map((question) => ({
      id: question._id.toString(),
      text: question.text,
      hint: question.hint ?? '',
      stage: question.stage ?? '',
      options: sortOptions(question.options)
        .filter((option) => option.isActive)
        .map((option) => ({
          id: option._id.toString(),
          label: option.label,
          description: option.description ?? '',
          icon: option.icon,
          blocks: (option.blocks ?? []).map(blockView),
          action: resolve(option, question._id.toString()),
        })),
    })),
    result: { title: flow?.resultTitle || FLOW_DEFAULTS.resultTitle, text: flow?.resultText || FLOW_DEFAULTS.resultText },
    actionLabel: flow?.actionLabel || (await inheritedActionLabel(node)) || FLOW_DEFAULTS.actionLabel,
    popup: { title: flow?.popupTitle || FLOW_DEFAULTS.popupTitle, contactMethods: methods.map((value) => ({ value, label: CONTACT_PREFERENCE_LABELS[value] })) },
    hasIndicativePrice: pricingConfigured(flow?.pricing),
  };
}

/** One answered question, as stored with the request (texts as the customer saw them). */
export interface AnswerSnapshot {
  questionId: Types.ObjectId;
  optionId: Types.ObjectId;
  stage: string;
  question: string;
  answer: string;
  blocks: FlowBlock[];
}

/**
 * Follows the customer's answers through the current flow, from its first question to its end, and
 * returns them with their texts. Anything that does not match (a skipped question, an answer of
 * another question, an unfinished path, a flow an admin changed meanwhile) is refused: a stored
 * request always describes a complete, valid path.
 */
export async function resolveAnswers(serviceId: string, answers: AnswerInput[], contactPreference: ContactPreference): Promise<AnswerSnapshot[]> {
  const flow = await getPublicFlow(serviceId);
  if (!flow.available) throw unavailable();
  if (!flow.popup.contactMethods.some((method) => method.value === contactPreference)) {
    throw ApiError.validation({ contactPreference: 'طريقة التواصل المختارة غير متاحة لهذه الخدمة' });
  }
  return walkAnswers(flow, answers);
}

const unavailable = () => ApiError.conflict('أسئلة هذه الخدمة غير متاحة حالياً، يمكنك التواصل معنا مباشرة', { code: 'QUESTIONNAIRE_UNAVAILABLE' });

/** Follows answers through a public flow from its first question to its end (see resolveAnswers). */
function walkAnswers(flow: PublicFlow, answers: AnswerInput[]): AnswerSnapshot[] {
  const changed = () => ApiError.conflict('تم تحديث أسئلة هذه الخدمة، يرجى الإجابة عليها مرة أخرى', { code: 'QUESTIONNAIRE_CHANGED' });
  const incomplete = () => ApiError.conflict('أجب عن جميع الأسئلة قبل إرسال الطلب', { code: 'QUESTIONNAIRE_INCOMPLETE' });
  const byId = new Map(flow.questions.map((question) => [question.id, question]));
  const snapshots: AnswerSnapshot[] = [];
  const visited = new Set<string>();
  let current = flow.startQuestionId;
  for (const answer of answers) {
    const question = current ? byId.get(current) : undefined;
    if (!question || question.id !== answer.questionId) throw changed();
    const option = question.options.find((item) => item.id === answer.optionId);
    if (!option) throw changed();
    // This answer continues in another service: that service's own questionnaire is submitted instead.
    if (option.action.type === 'service') throw incomplete();
    visited.add(question.id);
    snapshots.push({ questionId: oid(question.id), optionId: oid(option.id), stage: question.stage, question: question.text, answer: option.label, blocks: option.blocks });
    // A question that was already answered ends the flow (same rule in the clients).
    current = option.action.type === 'question' && !visited.has(option.action.questionId) ? option.action.questionId : null;
  }
  if (current) throw incomplete();
  return snapshots;
}

/**
 * "السعر الاسترشادي" of the final step for the customer's answers. The answers are checked exactly
 * like a submission's (a complete, valid path of the current flow); nothing is stored and the
 * answers, the recommendation and the booking are not affected. `price` null = no price is shown.
 */
export async function indicativePriceFor(serviceId: string, answers: AnswerInput[]): Promise<{ price: IndicativePrice | null }> {
  const flow = await getPublicFlow(serviceId);
  if (!flow.available) throw unavailable();
  const path = walkAnswers(flow, answers);
  if (!flow.hasIndicativePrice) return { price: null };
  const stored = (await ServiceFlowModel.findOne({ service: oid(serviceId), isActive: true }, { pricing: 1 }).lean()) as unknown as Pick<ServiceFlowLean, 'pricing'> | null;
  const answered = new Map(path.map((answer) => [answer.questionId.toString(), answer.optionId.toString()]));
  return { price: await priceForAnswers(stored?.pricing, answered) };
}

// ---------------------------------------------------------------- admin

const optionView = (option: FlowOptionLean) => ({
  id: option._id.toString(),
  label: option.label,
  description: option.description ?? '',
  icon: option.icon,
  isActive: option.isActive,
  blocks: (option.blocks ?? []).map(blockView),
  action: {
    type: (option.action?.type ?? 'finish') as FlowActionType,
    questionId: option.action?.type === 'question' && option.action.question ? option.action.question.toString() : null,
    serviceId: option.action?.type === 'service' && option.action.service ? option.action.service.toString() : null,
  },
});

const questionView = (question: FlowQuestionLean) => ({
  id: question._id.toString(),
  text: question.text,
  hint: question.hint ?? '',
  stage: question.stage ?? '',
  isActive: question.isActive,
  options: sortOptions(question.options).map(optionView),
  updatedAt: question.updatedAt.toISOString(),
});
export type AdminFlowQuestion = ReturnType<typeof questionView>;

export interface FlowWarning {
  kind: 'inactive' | 'no_questions' | 'no_start' | 'question_without_options' | 'option_target_missing' | 'question_unreachable';
  message: string;
  questionId?: string;
}

export interface FlowListItem {
  id: string;
  title: string;
  icon: string;
  depth: number;
  parentId: string | null;
  isActive: boolean;
  flow: { isActive: boolean; questions: number; activeQuestions: number } | null;
}

/** Every service with the state of its questionnaire (the Dashboard's picker). */
export async function listFlows(): Promise<{ services: FlowListItem[] }> {
  const [services, flows, counts] = await Promise.all([
    ServiceModel.find({}, { title: 1, parent: 1, order: 1, icon: 1, isActive: 1 }).sort({ order: 1 }).lean(),
    ServiceFlowModel.find({}, { service: 1, isActive: 1 }).lean(),
    ServiceQuestionModel.aggregate<{ _id: Types.ObjectId; total: number; active: number }>([
      { $group: { _id: '$service', total: { $sum: 1 }, active: { $sum: { $cond: ['$isActive', 1, 0] } } } },
    ]),
  ]);
  const flowOf = new Map(flows.map((flow) => [flow.service.toString(), flow.isActive]));
  const countOf = new Map(counts.map((row) => [row._id.toString(), row]));
  const children = new Map<string, typeof services>();
  for (const node of services) {
    const key = node.parent?.toString() ?? '';
    children.set(key, [...(children.get(key) ?? []), node]);
  }
  const items: FlowListItem[] = [];
  const walk = (parent: string, depth: number) => {
    for (const node of children.get(parent) ?? []) {
      const id = node._id.toString();
      const count = countOf.get(id);
      const active = flowOf.get(id);
      items.push({
        id,
        title: node.title,
        icon: node.icon,
        depth,
        parentId: node.parent?.toString() ?? null,
        isActive: node.isActive,
        flow: active === undefined ? null : { isActive: active, questions: count?.total ?? 0, activeQuestions: count?.active ?? 0 },
      });
      walk(id, depth + 1);
    }
  };
  walk('', 0);
  return { services: items };
}

async function serviceOrThrow(serviceId: string) {
  const node = await ServiceModel.findById(oid(serviceId), { title: 1, isActive: 1, bookingAction: 1, ancestors: 1 }).lean();
  if (!node) throw ApiError.notFound('الخدمة غير موجودة', { code: 'SERVICE_NOT_FOUND' });
  return node as unknown as ServiceLean;
}

/** The flow document; created with defaults by the first change an admin makes. */
async function flowDocument(service: Types.ObjectId): Promise<ServiceFlowLean> {
  return (await ServiceFlowModel.findOneAndUpdate(
    { service },
    { $setOnInsert: { service } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  ).lean()) as unknown as ServiceFlowLean;
}

/** Problems an admin should see. The clients already handle each of them without a dead end. */
function warningsOf(flow: { isActive: boolean; startQuestionId: string | null; intro: FlowBlock[] }, questions: AdminFlowQuestion[], openServices: ReadonlySet<string>): FlowWarning[] {
  const warnings: FlowWarning[] = [];
  const active = questions.filter((question) => question.isActive);
  if (!flow.isActive) warnings.push({ kind: 'inactive', message: 'أسئلة هذه الخدمة غير مفعّلة ولا تظهر للعملاء.' });
  if (!active.length) {
    if (!flow.intro.length) warnings.push({ kind: 'no_questions', message: 'لا توجد أسئلة مفعّلة: ستعرض صفحة الخدمة زر التواصل فقط.' });
    return warnings;
  }
  const usable = active.filter((question) => question.options.some((option) => option.isActive));
  const ids = new Set(usable.map((question) => question.id));
  const start = flow.startQuestionId;
  if (start && !ids.has(start)) warnings.push({ kind: 'no_start', message: 'سؤال البداية المحدد غير مفعّل، ستبدأ الأسئلة بأول سؤال مفعّل.' });

  for (const question of active) {
    if (!ids.has(question.id)) warnings.push({ kind: 'question_without_options', message: `السؤال «${question.text}» ليس له إجابات مفعّلة ولن يظهر.`, questionId: question.id });
    for (const option of question.options) {
      if (!option.isActive) continue;
      const { type, questionId, serviceId } = option.action;
      if ((type === 'question' && (!questionId || !ids.has(questionId))) || (type === 'service' && (!serviceId || !openServices.has(serviceId)))) {
        warnings.push({ kind: 'option_target_missing', message: `وجهة الإجابة «${option.label}» غير مفعّلة، ستنتهي الأسئلة عندها.`, questionId: question.id });
      }
    }
  }

  const byId = new Map(usable.map((question) => [question.id, question]));
  const reached = new Set<string>();
  const queue: (string | undefined)[] = [start && ids.has(start) ? start : usable[0]?.id];
  while (queue.length) {
    const id = queue.shift();
    if (!id || reached.has(id) || !byId.has(id)) continue;
    reached.add(id);
    for (const option of byId.get(id)!.options) if (option.isActive && option.action.questionId) queue.push(option.action.questionId);
  }
  for (const question of usable) {
    if (!reached.has(question.id)) warnings.push({ kind: 'question_unreachable', message: `لا توجد إجابة تؤدي إلى السؤال «${question.text}».`, questionId: question.id });
  }
  return warnings;
}

export async function getAdminFlow(serviceId: string) {
  const node = await serviceOrThrow(serviceId);
  const [flow, stored, paths] = await Promise.all([
    ServiceFlowModel.findOne({ service: node._id }).lean() as unknown as Promise<ServiceFlowLean | null>,
    questionsOf(node._id, false),
    getPublicSlugPaths(),
  ]);
  const questions = sortQuestions(stored).map(questionView);
  const settings = {
    isActive: flow?.isActive ?? true,
    intro: (flow?.intro ?? []).map(blockView),
    startQuestionId: flow?.startQuestion?.toString() ?? null,
    resultTitle: flow?.resultTitle ?? '',
    resultText: flow?.resultText ?? '',
    actionLabel: flow?.actionLabel ?? '',
    popupTitle: flow?.popupTitle ?? '',
    contactMethods: flow?.contactMethods?.length ? flow.contactMethods : [...CONTACT_PREFERENCES],
  };
  return {
    service: { id: serviceId, title: node.title, isActive: node.isActive, path: paths.get(serviceId)?.join('/') ?? null },
    settings,
    /** What an empty text field falls back to. */
    defaults: { ...FLOW_DEFAULTS, actionLabel: (await inheritedActionLabel(node)) || FLOW_DEFAULTS.actionLabel },
    questions,
    warnings: warningsOf(settings, questions, new Set(paths.keys())),
    /** "السعر الاسترشادي" rules of the final step (questionnaire-pricing.ts). */
    pricing: await adminPricingView(flow?.pricing, stored),
  };
}

/** Replaces the flow's "السعر الاسترشادي" configuration (rules in priority order + fallback). */
export async function updatePricing(serviceId: string, input: PricingInput) {
  const node = await serviceOrThrow(serviceId);
  const pricing = await storedPricing(input, await questionsOf(node._id, false));
  await flowDocument(node._id);
  await ServiceFlowModel.updateOne({ service: node._id }, { $set: { pricing } }, { runValidators: true });
  return getAdminFlow(serviceId);
}

const questionNotFound = () => ApiError.notFound('السؤال غير موجود', { code: 'QUESTION_NOT_FOUND' });
const storedBlock = (block: BlockInput) => ({ tone: block.tone, title: block.title ?? '', text: block.text ?? '', items: block.items ?? [] });
const defined = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

export async function updateSettings(serviceId: string, input: SettingsInput) {
  const node = await serviceOrThrow(serviceId);
  const { startQuestionId, intro, ...fields } = input;
  if (startQuestionId && !(await ServiceQuestionModel.exists({ _id: oid(startQuestionId), service: node._id }))) {
    throw ApiError.validation({ startQuestionId: 'سؤال البداية غير موجود في هذه الخدمة' });
  }
  await flowDocument(node._id);
  await ServiceFlowModel.updateOne(
    { service: node._id },
    {
      $set: {
        ...defined(fields),
        ...(intro && { intro: intro.map(storedBlock) }),
        ...(startQuestionId !== undefined && { startQuestion: startQuestionId ? oid(startQuestionId) : null }),
      },
    },
    { runValidators: true },
  );
  return getAdminFlow(serviceId);
}

/** Checks every destination and turns the answers into their stored form (array order = display order). */
async function storedOptions(service: Types.ObjectId, options: readonly FlowOptionInput[], ownId: string | null) {
  const questionIds = options.flatMap((option) => (option.action.type === 'question' ? [option.action.questionId] : []));
  const serviceIds = options.flatMap((option) => (option.action.type === 'service' ? [option.action.serviceId] : []));
  const [questions, services] = await Promise.all([
    ServiceQuestionModel.find({ _id: { $in: questionIds.map(oid) }, service }, { _id: 1 }).lean(),
    existingServiceIds(serviceIds),
  ]);
  const known = new Set(questions.map((question) => question._id.toString()));
  const errors: Record<string, string> = {};
  options.forEach((option, index) => {
    const action = option.action;
    if (action.type === 'question') {
      if (action.questionId === ownId) errors[`options.${index}.action.questionId`] = 'لا يمكن أن تنتقل الإجابة إلى نفس السؤال';
      else if (!known.has(action.questionId)) errors[`options.${index}.action.questionId`] = 'السؤال المختار غير موجود في هذه الخدمة';
    }
    if (action.type === 'service') {
      if (action.serviceId === service.toString()) errors[`options.${index}.action.serviceId`] = 'اختر خدمة أخرى';
      else if (!services.has(action.serviceId)) errors[`options.${index}.action.serviceId`] = 'الخدمة المختارة غير موجودة';
    }
  });
  if (Object.keys(errors).length) throw ApiError.validation(errors);
  return options.map((option, order) => ({
    ...(option.id && { _id: oid(option.id) }),
    label: option.label,
    description: option.description ?? '',
    ...(option.icon && { icon: option.icon }),
    order,
    isActive: option.isActive ?? true,
    blocks: (option.blocks ?? []).map(storedBlock),
    action: {
      type: option.action.type,
      question: option.action.type === 'question' ? oid(option.action.questionId) : null,
      service: option.action.type === 'service' ? oid(option.action.serviceId) : null,
    },
  }));
}

export async function createQuestion(serviceId: string, input: QuestionInput) {
  const node = await serviceOrThrow(serviceId);
  const count = await ServiceQuestionModel.countDocuments({ service: node._id });
  if (count >= FLOW_LIMITS.questionsPerService) {
    throw ApiError.conflict(`الحد الأقصى ${FLOW_LIMITS.questionsPerService} سؤالاً لكل خدمة`, { code: 'QUESTION_LIMIT_REACHED' });
  }
  const options = await storedOptions(node._id, input.options, null);
  await flowDocument(node._id);
  const last = await ServiceQuestionModel.findOne({ service: node._id }, { order: 1 }).sort({ order: -1 }).lean();
  const created = await ServiceQuestionModel.create({
    service: node._id,
    text: input.text,
    hint: input.hint ?? '',
    stage: input.stage ?? '',
    isActive: input.isActive ?? true,
    order: last ? last.order + 1 : 0,
    options,
  });
  return { ...(await getAdminFlow(serviceId)), questionId: created._id.toString() };
}

export async function updateQuestion(serviceId: string, questionId: string, input: QuestionUpdateInput) {
  const scope = { _id: oid(questionId), service: oid(serviceId) };
  if (!(await ServiceQuestionModel.exists(scope))) throw questionNotFound();
  const { options, ...fields } = input;
  const set: Record<string, unknown> = defined(fields);
  if (options) set.options = await storedOptions(scope.service, options, questionId);
  const saved = await ServiceQuestionModel.findOneAndUpdate(scope, { $set: set }, { runValidators: true, projection: { _id: 1 } }).lean();
  if (!saved) throw questionNotFound();
  return getAdminFlow(serviceId);
}

export async function reorderQuestions(serviceId: string, orderedIds: string[]) {
  const service = oid(serviceId);
  const current = new Set((await ServiceQuestionModel.find({ service }, { _id: 1 }).lean()).map((question) => question._id.toString()));
  const unique = new Set(orderedIds);
  if (unique.size !== orderedIds.length || unique.size !== current.size || orderedIds.some((id) => !current.has(id))) {
    throw ApiError.validation({ orderedIds: 'قائمة الترتيب لا تطابق الأسئلة الحالية، حدّث الصفحة وحاول مرة أخرى' });
  }
  await ServiceQuestionModel.bulkWrite(orderedIds.map((id, order) => ({ updateOne: { filter: { _id: oid(id), service }, update: { $set: { order } } } })));
  return getAdminFlow(serviceId);
}

/**
 * Deletes a question. While other answers lead to it (or it is the first question) it is refused
 * with 409 QUESTION_IN_USE and those answers, unless `force`: they then end the flow instead.
 */
export async function deleteQuestion(serviceId: string, questionId: string, force: boolean) {
  const service = oid(serviceId);
  const id = oid(questionId);
  if (!(await ServiceQuestionModel.exists({ _id: id, service }))) throw questionNotFound();
  const [referencing, flow] = await Promise.all([
    ServiceQuestionModel.find({ service, 'options.action.question': id }).lean() as unknown as Promise<FlowQuestionLean[]>,
    ServiceFlowModel.findOne({ service }, { startQuestion: 1 }).lean(),
  ]);
  const references = referencing.flatMap((item) =>
    item.options.filter((option) => option.action?.question?.toString() === questionId).map((option) => ({ questionText: item.text, optionLabel: option.label })),
  );
  const isStartQuestion = flow?.startQuestion?.toString() === questionId;
  if (!force && (references.length || isStartQuestion)) {
    throw ApiError.conflict('هذا السؤال مرتبط بإجابات أخرى أو هو سؤال البداية', { code: 'QUESTION_IN_USE', details: { references, isStartQuestion } });
  }
  await ServiceQuestionModel.updateMany(
    { service, 'options.action.question': id },
    { $set: { 'options.$[opt].action': { type: 'finish', question: null, service: null } } },
    { arrayFilters: [{ 'opt.action.question': id }] },
  );
  if (isStartQuestion) await ServiceFlowModel.updateOne({ service }, { $set: { startQuestion: null } });
  await ServiceQuestionModel.deleteOne({ _id: id, service });
  return getAdminFlow(serviceId);
}
