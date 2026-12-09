import { model, Schema, Types, type InferSchemaType } from 'mongoose';
import { DEFAULT_SERVICE_ICON, SERVICE_ICONS } from '../catalog/service-icons.js';

/**
 * Quick Health Check, managed from the Admin Dashboard.
 *
 *  HealthCheckSettings (one document, key "default"): screen copy, the first question and the
 *  emergency screen (content, button text, button action).
 *
 *  HealthCheckQuestion: a question with its answer options. Each option has a destination:
 *    - service:   open a service or sub-service at any depth (`service` = its id);
 *    - question:  continue with another question (conditional flow; `question` = its id);
 *    - emergency: show the emergency screen;
 *    - none:      not configured yet (also what an option becomes when its target is deleted).
 *  Options whose destination is `none`, inactive or missing are never sent to the apps.
 */

export const OPTION_ACTIONS = ['service', 'question', 'emergency', 'none'] as const;
export type OptionActionType = (typeof OPTION_ACTIONS)[number];

/** What the emergency button does. */
export const EMERGENCY_ACTIONS = ['contact', 'phone', 'whatsapp', 'url', 'service'] as const;
export type EmergencyActionType = (typeof EMERGENCY_ACTIONS)[number];

const optionSchema = new Schema(
  {
    label: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 400, default: '' },
    icon: { type: String, enum: SERVICE_ICONS, default: DEFAULT_SERVICE_ICON },
    order: { type: Number, required: true, default: 0, min: 0 },
    action: {
      type: new Schema(
        {
          type: { type: String, enum: OPTION_ACTIONS, required: true, default: 'none' },
          service: { type: Schema.Types.ObjectId, ref: 'Service', default: null },
          question: { type: Schema.Types.ObjectId, ref: 'HealthCheckQuestion', default: null },
        },
        { _id: false, strict: 'throw' },
      ),
      required: true,
      default: () => ({ type: 'none' }),
    },
  },
  { _id: true, strict: 'throw' },
);

const questionSchema = new Schema(
  {
    text: { type: String, required: true, trim: true, maxlength: 300 },
    hint: { type: String, trim: true, maxlength: 400, default: '' },
    /** Progress line above the question ("الخطوة 1" / "تحديد وضع شركتك"). Empty = numbered automatically. */
    stepLabel: { type: String, trim: true, maxlength: 60, default: '' },
    stepCaption: { type: String, trim: true, maxlength: 120, default: '' },
    order: { type: Number, required: true, default: 0, min: 0 },
    isActive: { type: Boolean, required: true, default: true },
    options: { type: [optionSchema], default: [] },
  },
  { timestamps: true, strict: 'throw', versionKey: false },
);

questionSchema.index({ order: 1 }, { name: 'by_order' });
questionSchema.index({ 'options.action.service': 1 }, { name: 'by_option_service', sparse: true });
questionSchema.index({ 'options.action.question': 1 }, { name: 'by_option_question', sparse: true });

const settingsSchema = new Schema(
  {
    key: { type: String, required: true, default: 'default' },
    title: { type: String, trim: true, maxlength: 120, default: '' },
    badge: { type: String, trim: true, maxlength: 60, default: '' },
    heroTitle: { type: String, trim: true, maxlength: 160, default: '' },
    heroText: { type: String, trim: true, maxlength: 400, default: '' },
    /** First question of the flow. Unset: the active question with the lowest order. */
    startQuestion: { type: Schema.Types.ObjectId, ref: 'HealthCheckQuestion', default: null },
    emergency: {
      type: new Schema(
        {
          stepLabel: { type: String, trim: true, maxlength: 60, default: '' },
          stepCaption: { type: String, trim: true, maxlength: 120, default: '' },
          eyebrow: { type: String, trim: true, maxlength: 160, default: '' },
          text: { type: String, trim: true, maxlength: 500, default: '' },
          buttonText: { type: String, trim: true, maxlength: 120, default: '' },
          action: {
            type: new Schema(
              {
                type: { type: String, enum: EMERGENCY_ACTIONS, required: true, default: 'contact' },
                /** Phone number (phone / whatsapp) or https URL (url). */
                value: { type: String, trim: true, maxlength: 500, default: '' },
                service: { type: Schema.Types.ObjectId, ref: 'Service', default: null },
              },
              { _id: false, strict: 'throw' },
            ),
            required: true,
            default: () => ({ type: 'contact' }),
          },
        },
        { _id: false, strict: 'throw' },
      ),
      required: true,
      default: () => ({}),
    },
  },
  { timestamps: true, strict: 'throw', versionKey: false },
);

settingsSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });

export type HealthCheckQuestion = InferSchemaType<typeof questionSchema>;
export type HealthCheckSettings = InferSchemaType<typeof settingsSchema>;
export const HealthCheckQuestionModel = model('HealthCheckQuestion', questionSchema);
export const HealthCheckSettingsModel = model('HealthCheckSettings', settingsSchema);

export interface OptionLean {
  _id: Types.ObjectId;
  label: string;
  description: string;
  icon: string;
  order: number;
  action: { type: OptionActionType; service?: Types.ObjectId | null; question?: Types.ObjectId | null };
}

export interface QuestionLean {
  _id: Types.ObjectId;
  text: string;
  hint: string;
  stepLabel: string;
  stepCaption: string;
  order: number;
  isActive: boolean;
  options: OptionLean[];
  createdAt: Date;
  updatedAt: Date;
}

export interface SettingsLean {
  title: string;
  badge: string;
  heroTitle: string;
  heroText: string;
  startQuestion?: Types.ObjectId | null;
  emergency: {
    stepLabel: string;
    stepCaption: string;
    eyebrow: string;
    text: string;
    buttonText: string;
    action: { type: EmergencyActionType; value: string; service?: Types.ObjectId | null };
  };
  updatedAt?: Date;
}

/** The single settings document (created with defaults on first use). */
export async function getSettingsDoc() {
  return HealthCheckSettingsModel.findOneAndUpdate(
    { key: 'default' },
    { $setOnInsert: { key: 'default' } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}
