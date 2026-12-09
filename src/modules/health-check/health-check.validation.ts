import { z } from 'zod';
import { iconName, objectId } from '../catalog/services.validation.js';
import { EMERGENCY_ACTIONS } from './health-check.model.js';

const text = (max: number) =>
  z
    .string({ error: 'قيمة غير صالحة' })
    .transform((value) => value.normalize('NFC').trim())
    .refine((value) => value.length <= max, `يجب ألا يزيد النص عن ${max} حرفاً`);

const requiredText = (max: number, message: string) => text(max).refine((value) => value.length > 0, message);

/** Destination of one answer option. */
const optionAction = z.discriminatedUnion(
  'type',
  [
    z.strictObject({ type: z.literal('service'), serviceId: objectId }),
    z.strictObject({ type: z.literal('question'), questionId: objectId }),
    z.strictObject({ type: z.literal('emergency') }),
    z.strictObject({ type: z.literal('none') }),
  ],
  { error: 'اختر وجهة صحيحة لهذه الإجابة' },
);

const optionSchema = z.strictObject({
  /** Existing option id (kept so references and analytics stay stable); absent for a new option. */
  id: objectId.optional(),
  label: requiredText(200, 'نص الإجابة مطلوب'),
  description: text(400).optional(),
  icon: iconName.optional(),
  action: optionAction,
});

const questionFields = {
  text: requiredText(300, 'نص السؤال مطلوب'),
  hint: text(400).optional(),
  stepLabel: text(60).optional(),
  stepCaption: text(120).optional(),
  isActive: z.boolean({ error: 'قيمة غير صالحة' }).optional(),
  options: z.array(optionSchema).max(20, 'الحد الأقصى 20 إجابة للسؤال الواحد'),
};

export const createQuestionSchema = z.strictObject(questionFields);
export const updateQuestionSchema = z
  .strictObject({
    ...questionFields,
    text: requiredText(300, 'نص السؤال مطلوب').optional(),
    options: questionFields.options.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'لا توجد بيانات لتحديثها');

export const reorderQuestionsSchema = z.strictObject({
  orderedIds: z.array(objectId).min(1, 'قائمة الترتيب فارغة').max(500),
});

export const deleteQuestionQuerySchema = z.strictObject({
  force: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
});

/** Phone numbers for "call" / WhatsApp: digits with an optional leading +, spaces and dashes removed. */
const PHONE_PATTERN = /^\+?\d{6,15}$/;

const emergencyAction = z
  .strictObject({
    type: z.enum(EMERGENCY_ACTIONS, { error: 'اختر إجراء الزر' }),
    value: z.string().max(500).optional().transform((value) => (value ?? '').trim()),
    serviceId: objectId.nullable().optional(),
  })
  .superRefine((action, ctx) => {
    if (action.type === 'phone' || action.type === 'whatsapp') {
      const digits = action.value.replace(/[\s-]/g, '');
      if (!PHONE_PATTERN.test(digits)) ctx.addIssue({ code: 'custom', path: ['value'], message: 'أدخل رقم هاتف صحيح (أرقام فقط مع + اختيارياً)' });
    }
    if (action.type === 'url' && !/^https:\/\/[^\s"'<>]+$/.test(action.value)) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'الرابط يجب أن يبدأ بـ https://' });
    }
    if (action.type === 'service' && !action.serviceId) {
      ctx.addIssue({ code: 'custom', path: ['serviceId'], message: 'اختر الخدمة التي يفتحها الزر' });
    }
  })
  .transform((action) => ({
    type: action.type,
    value: action.type === 'phone' || action.type === 'whatsapp' ? action.value.replace(/[\s-]/g, '') : action.type === 'url' ? action.value : '',
    serviceId: action.type === 'service' ? (action.serviceId ?? null) : null,
  }));

export const updateSettingsSchema = z
  .strictObject({
    title: text(120).optional(),
    badge: text(60).optional(),
    heroTitle: text(160).optional(),
    heroText: text(400).optional(),
    startQuestionId: objectId.nullable().optional(),
    emergency: z
      .strictObject({
        stepLabel: text(60).optional(),
        stepCaption: text(120).optional(),
        eyebrow: text(160).optional(),
        text: text(500).optional(),
        buttonText: text(120).optional(),
        action: emergencyAction.optional(),
      })
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'لا توجد بيانات لتحديثها');

export type CreateQuestionInput = z.infer<typeof createQuestionSchema>;
export type UpdateQuestionInput = z.infer<typeof updateQuestionSchema>;
export type ReorderQuestionsInput = z.infer<typeof reorderQuestionsSchema>;
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
export type OptionInput = z.infer<typeof optionSchema>;
