import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { ServiceModel } from '../catalog/service.model.js';
import { existingServiceIds, getPublicSlugPaths } from '../catalog/services.service.js';
import {
  getSettingsDoc,
  HealthCheckQuestionModel,
  HealthCheckSettingsModel,
  type EmergencyActionType,
  type OptionActionType,
  type OptionLean,
  type QuestionLean,
  type SettingsLean,
} from './health-check.model.js';
import type { CreateQuestionInput, OptionInput, ReorderQuestionsInput, UpdateQuestionInput, UpdateSettingsInput } from './health-check.validation.js';

// ---------------------------------------------------------------------------
// Public flow (website + mobile app)
// ---------------------------------------------------------------------------

export type PublicOptionAction =
  | { type: 'service'; path: string[] }
  | { type: 'question'; questionId: string }
  | { type: 'emergency' };

export type PublicEmergencyAction =
  | { type: 'contact' }
  | { type: 'phone'; value: string }
  | { type: 'whatsapp'; value: string }
  | { type: 'url'; value: string }
  | { type: 'service'; path: string[] };

export interface PublicHealthCheck {
  /** false when no active question has a usable answer (the apps show an empty state). */
  available: boolean;
  title: string;
  badge: string;
  heroTitle: string;
  heroText: string;
  startQuestionId: string | null;
  questions: {
    id: string;
    text: string;
    hint: string;
    stepLabel: string;
    stepCaption: string;
    options: { id: string; label: string; description: string; icon: string; action: PublicOptionAction }[];
  }[];
  emergency: {
    stepLabel: string;
    stepCaption: string;
    eyebrow: string;
    text: string;
    buttonText: string;
    action: PublicEmergencyAction;
  };
}

const sortQuestions = (questions: QuestionLean[]) => questions.sort((a, b) => a.order - b.order || a.createdAt.getTime() - b.createdAt.getTime());
const sortOptions = (options: OptionLean[]) => [...options].sort((a, b) => a.order - b.order);

/**
 * The flow as the apps run it. Every destination is resolved server-side: services become the
 * slug path the app routes use, and anything that cannot be opened (inactive or deleted service,
 * inactive question, unconfigured option) is left out, so the apps never show a dead answer.
 */
export async function getPublicHealthCheck(): Promise<PublicHealthCheck> {
  const [settingsDoc, questions, slugPaths] = await Promise.all([
    getSettingsDoc(),
    HealthCheckQuestionModel.find({ isActive: true }).lean() as unknown as Promise<QuestionLean[]>,
    getPublicSlugPaths(),
  ]);
  const settings = settingsDoc.toObject() as unknown as SettingsLean;
  const activeIds = new Set(questions.map((q) => q._id.toString()));

  const resolveOption = (option: OptionLean, ownId: string): PublicOptionAction | null => {
    const action = option.action;
    switch (action?.type) {
      case 'service': {
        const path = action.service ? slugPaths.get(action.service.toString()) : undefined;
        return path ? { type: 'service', path } : null;
      }
      case 'question': {
        const target = action.question?.toString();
        return target && target !== ownId && activeIds.has(target) ? { type: 'question', questionId: target } : null;
      }
      case 'emergency':
        return { type: 'emergency' };
      default:
        return null;
    }
  };

  const publicQuestions = sortQuestions(questions).map((question) => {
    const id = question._id.toString();
    return {
      id,
      text: question.text,
      hint: question.hint ?? '',
      stepLabel: question.stepLabel ?? '',
      stepCaption: question.stepCaption ?? '',
      options: sortOptions(question.options ?? []).flatMap((option) => {
        const action = resolveOption(option, id);
        return action ? [{ id: option._id.toString(), label: option.label, description: option.description ?? '', icon: option.icon, action }] : [];
      }),
    };
  });

  const usable = publicQuestions.filter((q) => q.options.length > 0);
  const configuredStart = settings.startQuestion?.toString();
  const startQuestionId = usable.some((q) => q.id === configuredStart) ? configuredStart! : (usable[0]?.id ?? null);

  const e = settings.emergency ?? ({} as SettingsLean['emergency']);
  const emergencyAction = ((): PublicEmergencyAction => {
    const action = e.action;
    switch (action?.type) {
      case 'phone':
      case 'whatsapp':
      case 'url':
        return action.value ? { type: action.type, value: action.value } : { type: 'contact' };
      case 'service': {
        const path = action.service ? slugPaths.get(action.service.toString()) : undefined;
        return path ? { type: 'service', path } : { type: 'contact' };
      }
      default:
        return { type: 'contact' };
    }
  })();

  return {
    available: startQuestionId !== null,
    title: settings.title ?? '',
    badge: settings.badge ?? '',
    heroTitle: settings.heroTitle ?? '',
    heroText: settings.heroText ?? '',
    startQuestionId,
    questions: usable,
    emergency: {
      stepLabel: e.stepLabel ?? '',
      stepCaption: e.stepCaption ?? '',
      eyebrow: e.eyebrow ?? '',
      text: e.text ?? '',
      buttonText: e.buttonText ?? '',
      action: emergencyAction,
    },
  };
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export interface AdminOption {
  id: string;
  label: string;
  description: string;
  icon: string;
  order: number;
  action: { type: OptionActionType; serviceId: string | null; questionId: string | null };
}

export interface AdminQuestion {
  id: string;
  text: string;
  hint: string;
  stepLabel: string;
  stepCaption: string;
  order: number;
  isActive: boolean;
  options: AdminOption[];
  createdAt: string;
  updatedAt: string;
}

export interface AdminSettings {
  title: string;
  badge: string;
  heroTitle: string;
  heroText: string;
  startQuestionId: string | null;
  emergency: {
    stepLabel: string;
    stepCaption: string;
    eyebrow: string;
    text: string;
    buttonText: string;
    action: { type: EmergencyActionType; value: string; serviceId: string | null };
  };
  updatedAt: string | null;
}

export interface HealthCheckWarning {
  kind:
    | 'no_questions'
    | 'no_start'
    | 'option_unconfigured'
    | 'option_target_inactive'
    | 'question_unreachable'
    | 'question_without_options'
    | 'emergency_incomplete';
  message: string;
  questionId?: string;
  optionId?: string;
}

function toAdminQuestion(question: QuestionLean): AdminQuestion {
  return {
    id: question._id.toString(),
    text: question.text,
    hint: question.hint ?? '',
    stepLabel: question.stepLabel ?? '',
    stepCaption: question.stepCaption ?? '',
    order: question.order,
    isActive: question.isActive,
    options: sortOptions(question.options ?? []).map((option) => ({
      id: option._id.toString(),
      label: option.label,
      description: option.description ?? '',
      icon: option.icon,
      order: option.order,
      action: {
        type: option.action?.type ?? 'none',
        serviceId: option.action?.type === 'service' && option.action.service ? option.action.service.toString() : null,
        questionId: option.action?.type === 'question' && option.action.question ? option.action.question.toString() : null,
      },
    })),
    createdAt: question.createdAt.toISOString(),
    updatedAt: question.updatedAt.toISOString(),
  };
}

function toAdminSettings(settings: SettingsLean): AdminSettings {
  const e = settings.emergency ?? ({} as SettingsLean['emergency']);
  return {
    title: settings.title ?? '',
    badge: settings.badge ?? '',
    heroTitle: settings.heroTitle ?? '',
    heroText: settings.heroText ?? '',
    startQuestionId: settings.startQuestion ? settings.startQuestion.toString() : null,
    emergency: {
      stepLabel: e.stepLabel ?? '',
      stepCaption: e.stepCaption ?? '',
      eyebrow: e.eyebrow ?? '',
      text: e.text ?? '',
      buttonText: e.buttonText ?? '',
      action: {
        type: e.action?.type ?? 'contact',
        value: e.action?.value ?? '',
        serviceId: e.action?.type === 'service' && e.action.service ? e.action.service.toString() : null,
      },
    },
    updatedAt: settings.updatedAt ? settings.updatedAt.toISOString() : null,
  };
}

/** Configuration problems the dashboard highlights (the apps already skip these safely). */
async function computeWarnings(settings: AdminSettings, questions: AdminQuestion[]): Promise<HealthCheckWarning[]> {
  const warnings: HealthCheckWarning[] = [];
  const active = questions.filter((q) => q.isActive);
  if (active.length === 0) {
    warnings.push({ kind: 'no_questions', message: 'لا توجد أسئلة مفعّلة، لن يظهر الفحص السريع في الموقع والتطبيق.' });
    return warnings;
  }

  const services = await ServiceModel.find({}, { isActive: 1, ancestors: 1 }).lean();
  const serviceActive = new Map(services.map((s) => [s._id.toString(), s.isActive]));
  // A service is visible only if it and all its ancestors are active.
  const visible = new Set(
    services
      .filter((s) => s.isActive && (s.ancestors ?? []).every((a) => serviceActive.get(a.toString()) === true))
      .map((s) => s._id.toString()),
  );
  const activeIds = new Set(active.map((q) => q.id));
  let usesEmergency = false;

  for (const question of active) {
    if (question.options.length === 0) {
      warnings.push({ kind: 'question_without_options', message: `السؤال «${question.text}» ليس له إجابات.`, questionId: question.id });
    }
    for (const option of question.options) {
      const { type, serviceId, questionId } = option.action;
      if (type === 'emergency') usesEmergency = true;
      if (type === 'none') {
        warnings.push({ kind: 'option_unconfigured', message: `الإجابة «${option.label}» بدون وجهة ولن تظهر للمستخدمين.`, questionId: question.id, optionId: option.id });
      } else if (type === 'service' && (!serviceId || !visible.has(serviceId))) {
        warnings.push({ kind: 'option_target_inactive', message: `الإجابة «${option.label}» تفتح خدمة غير مفعّلة أو محذوفة.`, questionId: question.id, optionId: option.id });
      } else if (type === 'question' && (!questionId || !activeIds.has(questionId) || questionId === question.id)) {
        warnings.push({ kind: 'option_target_inactive', message: `الإجابة «${option.label}» تنتقل إلى سؤال غير مفعّل أو غير صالح.`, questionId: question.id, optionId: option.id });
      }
    }
  }

  const start = settings.startQuestionId && activeIds.has(settings.startQuestionId) ? settings.startQuestionId : active[0]?.id;
  if (settings.startQuestionId && !activeIds.has(settings.startQuestionId)) {
    warnings.push({ kind: 'no_start', message: 'سؤال البداية المحدد غير مفعّل، سيبدأ الفحص بأول سؤال مفعّل.' });
  }

  // Reachability from the start question.
  const byId = new Map(active.map((q) => [q.id, q]));
  const reached = new Set<string>();
  const queue = start ? [start] : [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (reached.has(id)) continue;
    reached.add(id);
    for (const option of byId.get(id)?.options ?? []) {
      if (option.action.type === 'question' && option.action.questionId && activeIds.has(option.action.questionId)) queue.push(option.action.questionId);
    }
  }
  for (const question of active) {
    if (!reached.has(question.id)) {
      warnings.push({ kind: 'question_unreachable', message: `لا توجد إجابة تؤدي إلى السؤال «${question.text}».`, questionId: question.id });
    }
  }

  if (usesEmergency && (!settings.emergency.buttonText || !settings.emergency.text)) {
    warnings.push({ kind: 'emergency_incomplete', message: 'بعض الإجابات تعرض شاشة الطوارئ، لكن نص الشاشة أو نص الزر غير مكتمل.' });
  }
  return warnings;
}

export async function getAdminHealthCheck(): Promise<{ settings: AdminSettings; questions: AdminQuestion[]; warnings: HealthCheckWarning[] }> {
  const [settingsDoc, questions] = await Promise.all([getSettingsDoc(), HealthCheckQuestionModel.find({}).lean() as unknown as Promise<QuestionLean[]>]);
  const settings = toAdminSettings(settingsDoc.toObject() as unknown as SettingsLean);
  const adminQuestions = sortQuestions(questions).map(toAdminQuestion);
  return { settings, questions: adminQuestions, warnings: await computeWarnings(settings, adminQuestions) };
}

const questionNotFound = () => ApiError.notFound('السؤال غير موجود', { code: 'QUESTION_NOT_FOUND' });

/** Checks every option destination exists and converts the options to their stored form. */
async function buildOptions(options: readonly OptionInput[], ownId: string | null) {
  const serviceIds = options.flatMap((o) => (o.action.type === 'service' ? [o.action.serviceId] : []));
  const questionIds = options.flatMap((o) => (o.action.type === 'question' ? [o.action.questionId] : []));
  const [services, questions] = await Promise.all([
    existingServiceIds(serviceIds),
    questionIds.length
      ? HealthCheckQuestionModel.find({ _id: { $in: questionIds.map((id) => new Types.ObjectId(id)) } }, { _id: 1 }).lean()
      : Promise.resolve([]),
  ]);
  const questionSet = new Set(questions.map((q) => q._id.toString()));

  const errors: Record<string, string> = {};
  options.forEach((option, index) => {
    const a = option.action;
    if (a.type === 'service' && !services.has(a.serviceId)) errors[`options.${index}.action.serviceId`] = 'الخدمة المختارة غير موجودة';
    if (a.type === 'question') {
      if (a.questionId === ownId) errors[`options.${index}.action.questionId`] = 'لا يمكن أن تنتقل الإجابة إلى نفس السؤال';
      else if (!questionSet.has(a.questionId)) errors[`options.${index}.action.questionId`] = 'السؤال المختار غير موجود';
    }
  });
  if (Object.keys(errors).length > 0) throw ApiError.validation(errors);

  return options.map((option, index) => ({
    ...(option.id && { _id: new Types.ObjectId(option.id) }),
    label: option.label,
    description: option.description ?? '',
    ...(option.icon && { icon: option.icon }),
    order: index,
    action: {
      type: option.action.type,
      service: option.action.type === 'service' ? new Types.ObjectId(option.action.serviceId) : null,
      question: option.action.type === 'question' ? new Types.ObjectId(option.action.questionId) : null,
    },
  }));
}

export async function createQuestion(input: CreateQuestionInput): Promise<AdminQuestion> {
  const last = await HealthCheckQuestionModel.findOne({}, { order: 1 }).sort({ order: -1 }).lean();
  const options = await buildOptions(input.options, null);
  const created = await HealthCheckQuestionModel.create({
    text: input.text,
    hint: input.hint ?? '',
    stepLabel: input.stepLabel ?? '',
    stepCaption: input.stepCaption ?? '',
    isActive: input.isActive ?? true,
    order: last ? last.order + 1 : 0,
    options,
  });
  return toAdminQuestion(created.toObject() as unknown as QuestionLean);
}

export async function updateQuestion(id: string, input: UpdateQuestionInput): Promise<AdminQuestion> {
  const existing = await HealthCheckQuestionModel.findById(id);
  if (!existing) throw questionNotFound();
  const { options, ...fields } = input;
  const update: Record<string, unknown> = { ...fields };
  if (options) update.options = await buildOptions(options, id);
  const saved = await HealthCheckQuestionModel.findByIdAndUpdate(id, { $set: update }, { new: true, runValidators: true }).lean();
  if (!saved) throw questionNotFound();
  return toAdminQuestion(saved as unknown as QuestionLean);
}

export async function reorderQuestions(input: ReorderQuestionsInput): Promise<void> {
  const all = await HealthCheckQuestionModel.find({}, { _id: 1 }).lean();
  const ids = new Set(all.map((q) => q._id.toString()));
  const unique = new Set(input.orderedIds);
  if (unique.size !== input.orderedIds.length || unique.size !== ids.size || input.orderedIds.some((id) => !ids.has(id))) {
    throw ApiError.validation({ orderedIds: 'قائمة الترتيب لا تطابق الأسئلة الحالية، حدّث الصفحة وحاول مرة أخرى' });
  }
  await HealthCheckQuestionModel.bulkWrite(
    input.orderedIds.map((id, index) => ({ updateOne: { filter: { _id: new Types.ObjectId(id) }, update: { $set: { order: index } } } })),
  );
}

export interface QuestionDeletionImpact {
  references: { questionId: string; questionText: string; optionId: string; optionLabel: string }[];
  isStartQuestion: boolean;
}

export async function getQuestionDeletionImpact(id: string): Promise<QuestionDeletionImpact> {
  const objectId = new Types.ObjectId(id);
  const [question, referencing, settings] = await Promise.all([
    HealthCheckQuestionModel.exists({ _id: objectId }),
    HealthCheckQuestionModel.find({ 'options.action.question': objectId }, { text: 1, options: 1 }).lean(),
    HealthCheckSettingsModel.findOne({ key: 'default' }, { startQuestion: 1 }).lean(),
  ]);
  if (!question) throw questionNotFound();
  const references: QuestionDeletionImpact['references'] = [];
  for (const q of referencing) {
    for (const option of q.options as unknown as OptionLean[]) {
      if (option.action?.type === 'question' && option.action.question?.toString() === id) {
        references.push({ questionId: q._id.toString(), questionText: q.text, optionId: option._id.toString(), optionLabel: option.label });
      }
    }
  }
  return { references, isStartQuestion: settings?.startQuestion?.toString() === id };
}

/**
 * Deletes a question. Without `force`, a question other answers lead to (or the start question)
 * is refused with 409 QUESTION_IN_USE and the impact. With `force`, those answers are reset to
 * "not configured" and the start question falls back to the first active question.
 */
export async function deleteQuestion(id: string, force: boolean): Promise<{ detachedOptions: number }> {
  const impact = await getQuestionDeletionImpact(id);
  if (!force && (impact.references.length > 0 || impact.isStartQuestion)) {
    throw ApiError.conflict('هذا السؤال مرتبط بإجابات أخرى أو هو سؤال البداية', { code: 'QUESTION_IN_USE', details: impact });
  }
  const objectId = new Types.ObjectId(id);
  await HealthCheckQuestionModel.updateMany(
    { 'options.action.question': objectId },
    { $set: { 'options.$[opt].action': { type: 'none', service: null, question: null } } },
    { arrayFilters: [{ 'opt.action.question': objectId }] },
  );
  await HealthCheckSettingsModel.updateOne({ key: 'default', startQuestion: objectId }, { $set: { startQuestion: null } });
  await HealthCheckQuestionModel.deleteOne({ _id: objectId });
  return { detachedOptions: impact.references.length };
}

export async function updateSettings(input: UpdateSettingsInput): Promise<AdminSettings> {
  await getSettingsDoc();
  const set: Record<string, unknown> = {};
  for (const key of ['title', 'badge', 'heroTitle', 'heroText'] as const) {
    if (input[key] !== undefined) set[key] = input[key];
  }
  if (input.startQuestionId !== undefined) {
    if (input.startQuestionId && !(await HealthCheckQuestionModel.exists({ _id: input.startQuestionId }))) {
      throw ApiError.validation({ startQuestionId: 'السؤال المختار غير موجود' });
    }
    set.startQuestion = input.startQuestionId ? new Types.ObjectId(input.startQuestionId) : null;
  }
  if (input.emergency) {
    const { action, ...copy } = input.emergency;
    for (const [key, value] of Object.entries(copy)) if (value !== undefined) set[`emergency.${key}`] = value;
    if (action) {
      if (action.serviceId && (await existingServiceIds([action.serviceId])).size === 0) {
        throw ApiError.validation({ 'emergency.action.serviceId': 'الخدمة المختارة غير موجودة' });
      }
      set['emergency.action'] = { type: action.type, value: action.value, service: action.serviceId ? new Types.ObjectId(action.serviceId) : null };
    }
  }
  const saved = await HealthCheckSettingsModel.findOneAndUpdate({ key: 'default' }, { $set: set }, { new: true, runValidators: true }).lean();
  return toAdminSettings(saved as unknown as SettingsLean);
}
