import { z } from 'zod';
import { objectId } from '../catalog/services.validation.js';
import { CONTACT_PREFERENCES } from '../reviews/review.constants.js';
import { BLOCK_TONES, FLOW_ICONS, FLOW_LIMITS } from './questionnaire.constants.js';

const text = (max: number) =>
  z
    .string({ error: 'قيمة غير صالحة' })
    .transform((value) => value.normalize('NFC').trim())
    .refine((value) => value.length <= max, `يجب ألا يزيد النص عن ${max} حرفاً`);
const requiredText = (max: number, message: string) => text(max).refine((value) => value.length > 0, message);

const block = z
  .strictObject({
    tone: z.enum(BLOCK_TONES, { error: 'اختر نوع الرسالة' }),
    title: text(FLOW_LIMITS.blockTitle).optional(),
    text: text(FLOW_LIMITS.blockText).optional(),
    items: z.array(requiredText(FLOW_LIMITS.blockItem, 'النقطة فارغة')).max(FLOW_LIMITS.blockItems, `الحد الأقصى ${FLOW_LIMITS.blockItems} نقطة`).optional(),
  })
  .refine((value) => Boolean(value.title || value.text || value.items?.length), { message: 'اكتب نص الرسالة', path: ['text'] });
const blocks = z.array(block).max(FLOW_LIMITS.blocks, `الحد الأقصى ${FLOW_LIMITS.blocks} رسائل`);

const action = z.discriminatedUnion(
  'type',
  [
    z.strictObject({ type: z.literal('question'), questionId: objectId }),
    z.strictObject({ type: z.literal('finish') }),
    z.strictObject({ type: z.literal('service'), serviceId: objectId }),
  ],
  { error: 'اختر ما يحدث بعد هذه الإجابة' },
);

const option = z.strictObject({
  /** Existing answer id, so stored requests keep pointing at it; absent for a new answer. */
  id: objectId.optional(),
  label: requiredText(400, 'نص الإجابة مطلوب'),
  description: text(600).optional(),
  icon: z.enum(FLOW_ICONS, { error: 'أيقونة غير صالحة' }).optional(),
  isActive: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
  blocks: blocks.optional(),
  action,
});

const options = z.array(option).max(FLOW_LIMITS.optionsPerQuestion, `الحد الأقصى ${FLOW_LIMITS.optionsPerQuestion} إجابة للسؤال الواحد`);
const questionText = requiredText(400, 'نص السؤال مطلوب');
const questionExtras = {
  hint: text(600).optional(),
  stage: text(80).optional(),
  isActive: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
};

export const questionSchema = z.strictObject({ text: questionText, ...questionExtras, options: options.default([]) });
export const questionUpdateSchema = z
  .strictObject({ text: questionText.optional(), ...questionExtras, options: options.optional() })
  .refine((value) => Object.keys(value).length > 0, 'لا توجد بيانات لتحديثها');

export const settingsSchema = z
  .strictObject({
    isActive: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
    intro: blocks.optional(),
    startQuestionId: objectId.nullable().optional(),
    resultTitle: text(160).optional(),
    resultText: text(600).optional(),
    actionLabel: text(160).optional(),
    popupTitle: text(200).optional(),
    contactMethods: z
      .array(z.enum(CONTACT_PREFERENCES, { error: 'طريقة تواصل غير صالحة' }))
      .min(1, 'اختر طريقة تواصل واحدة على الأقل')
      .refine((items) => new Set(items).size === items.length, 'طريقة تواصل مكررة')
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'لا توجد بيانات لتحديثها');

export const reorderSchema = z.strictObject({ orderedIds: z.array(objectId).min(1, 'قائمة الترتيب فارغة').max(FLOW_LIMITS.questionsPerService) });
export const flowParamsSchema = z.strictObject({ serviceId: objectId });
export const flowQuestionParamsSchema = z.strictObject({ serviceId: objectId, questionId: objectId });
export const deleteFlowQuestionSchema = z.strictObject({ force: z.enum(['true', 'false']).optional().transform((value) => value === 'true') });

/** One answer of a submission: ids only, the texts come from the database. */
const answer = z.strictObject({ questionId: objectId, optionId: objectId });
export const answersSchema = z.array(answer, { error: 'الإجابات غير صالحة' }).max(FLOW_LIMITS.answers, 'عدد الإجابات غير صالح');

export type BlockInput = z.infer<typeof block>;
export type FlowOptionInput = z.infer<typeof option>;
export type QuestionInput = z.infer<typeof questionSchema>;
export type QuestionUpdateInput = z.infer<typeof questionUpdateSchema>;
export type SettingsInput = z.infer<typeof settingsSchema>;
export type AnswerInput = z.infer<typeof answer>;
