import { model, Schema, type Types } from 'mongoose';
import { CONTACT_PREFERENCES, type ContactPreference } from '../reviews/review.constants.js';
import { BLOCK_TONES, DEFAULT_OPTION_ICON, FLOW_ACTIONS, FLOW_ICONS, FLOW_LIMITS, type BlockTone, type FlowActionType } from './questionnaire.constants.js';

/**
 * Questionnaires of the services ("أسئلة الخدمات"), managed in the Admin Dashboard.
 *
 *  service_flows:     at most one per service or sub-service (unique `service`): the boxes shown
 *                     above the questions, the first question, the result page, the final button
 *                     and the booking popup.
 *  service_questions: the questions of a service with their answers embedded. Each answer carries
 *                     its instant message (`blocks`) and where it leads (`action`).
 *
 * Nothing of it is bundled in the clients: the website and the app render GET
 * /api/services/:id/questionnaire.
 */

const blockSchema = new Schema(
  {
    tone: { type: String, enum: BLOCK_TONES, required: true, default: 'result' },
    title: { type: String, trim: true, maxlength: FLOW_LIMITS.blockTitle, default: '' },
    text: { type: String, trim: true, maxlength: FLOW_LIMITS.blockText, default: '' },
    items: { type: [{ type: String, trim: true, maxlength: FLOW_LIMITS.blockItem }], default: [] },
  },
  { _id: false, strict: 'throw' },
);

const optionSchema = new Schema(
  {
    label: { type: String, required: true, trim: true, maxlength: 400 },
    description: { type: String, trim: true, maxlength: 600, default: '' },
    icon: { type: String, enum: FLOW_ICONS, default: DEFAULT_OPTION_ICON },
    order: { type: Number, required: true, default: 0, min: 0 },
    isActive: { type: Boolean, required: true, default: true },
    /** Instant message shown as soon as the customer picks this answer (empty = none). */
    blocks: { type: [blockSchema], default: [] },
    action: {
      type: new Schema(
        {
          type: { type: String, enum: FLOW_ACTIONS, required: true, default: 'finish' },
          question: { type: Schema.Types.ObjectId, ref: 'ServiceQuestion', default: null },
          service: { type: Schema.Types.ObjectId, ref: 'Service', default: null },
        },
        { _id: false, strict: 'throw' },
      ),
      required: true,
      default: () => ({ type: 'finish' }),
    },
  },
  { _id: true, strict: 'throw' },
);

const questionSchema = new Schema(
  {
    service: { type: Schema.Types.ObjectId, ref: 'Service', required: true, immutable: true },
    text: { type: String, required: true, trim: true, maxlength: 400 },
    hint: { type: String, trim: true, maxlength: 600, default: '' },
    /** Short name of the step in the progress line ("طبيعة النشاط"). */
    stage: { type: String, trim: true, maxlength: 80, default: '' },
    order: { type: Number, required: true, default: 0, min: 0 },
    isActive: { type: Boolean, required: true, default: true },
    options: { type: [optionSchema], default: [] },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'service_questions' },
);
questionSchema.index({ service: 1, order: 1 }, { name: 'by_service_order' });
questionSchema.index({ 'options.action.service': 1 }, { name: 'by_option_service', sparse: true });

const flowSchema = new Schema(
  {
    service: { type: Schema.Types.ObjectId, ref: 'Service', required: true, immutable: true },
    isActive: { type: Boolean, required: true, default: true },
    /** Boxes shown above the questions ("الحاجات الخاضعة للضريبة"), or the whole content of a flow without questions. */
    intro: { type: [blockSchema], default: [] },
    /** First question. Unset or inactive: the active question with the lowest order. */
    startQuestion: { type: Schema.Types.ObjectId, ref: 'ServiceQuestion', default: null },
    resultTitle: { type: String, trim: true, maxlength: 160, default: '' },
    resultText: { type: String, trim: true, maxlength: 600, default: '' },
    /** Text of the final button ('' = the service's own call to action). */
    actionLabel: { type: String, trim: true, maxlength: 160, default: '' },
    popupTitle: { type: String, trim: true, maxlength: 200, default: '' },
    /** Contact methods offered in the booking popup (in this order). */
    contactMethods: { type: [{ type: String, enum: CONTACT_PREFERENCES }], default: () => ['call', 'whatsapp', 'office'] },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'service_flows' },
);
flowSchema.index({ service: 1 }, { unique: true, name: 'uniq_service' });

export const ServiceQuestionModel = model('ServiceQuestion', questionSchema);
export const ServiceFlowModel = model('ServiceFlow', flowSchema);

export interface FlowBlock {
  tone: BlockTone;
  title: string;
  text: string;
  items: string[];
}
export interface FlowOptionLean {
  _id: Types.ObjectId;
  label: string;
  description: string;
  icon: string;
  order: number;
  isActive: boolean;
  blocks: FlowBlock[];
  action: { type: FlowActionType; question?: Types.ObjectId | null; service?: Types.ObjectId | null };
}
export interface FlowQuestionLean {
  _id: Types.ObjectId;
  service: Types.ObjectId;
  text: string;
  hint: string;
  stage: string;
  order: number;
  isActive: boolean;
  options: FlowOptionLean[];
  createdAt: Date;
  updatedAt: Date;
}
export interface ServiceFlowLean {
  _id: Types.ObjectId;
  service: Types.ObjectId;
  isActive: boolean;
  intro: FlowBlock[];
  startQuestion?: Types.ObjectId | null;
  resultTitle: string;
  resultText: string;
  actionLabel: string;
  popupTitle: string;
  contactMethods: ContactPreference[];
  updatedAt: Date;
}

/**
 * Services whose page offers a questionnaire: an active flow with at least one usable question, or
 * information boxes to show before booking.
 */
export async function servicesWithQuestionnaire(): Promise<Set<string>> {
  const [flows, questions] = await Promise.all([
    ServiceFlowModel.find({ isActive: true }, { service: 1, 'intro.tone': 1 }).lean() as unknown as Promise<Pick<ServiceFlowLean, 'service' | 'intro'>[]>,
    ServiceQuestionModel.distinct('service', { isActive: true, options: { $elemMatch: { isActive: true } } }) as unknown as Promise<Types.ObjectId[]>,
  ]);
  const asked = new Set(questions.map(String));
  return new Set(flows.filter((flow) => asked.has(flow.service.toString()) || flow.intro?.length).map((flow) => flow.service.toString()));
}

/** Removes the questionnaires of deleted services; answers of others that led to them now end their flow. */
export async function removeQuestionnairesOf(serviceIds: Types.ObjectId[]): Promise<void> {
  await Promise.all([ServiceFlowModel.deleteMany({ service: { $in: serviceIds } }), ServiceQuestionModel.deleteMany({ service: { $in: serviceIds } })]);
  await ServiceQuestionModel.updateMany(
    { 'options.action.service': { $in: serviceIds } },
    { $set: { 'options.$[opt].action': { type: 'finish', question: null, service: null } } },
    { arrayFilters: [{ 'opt.action.service': { $in: serviceIds } }] },
  );
}
