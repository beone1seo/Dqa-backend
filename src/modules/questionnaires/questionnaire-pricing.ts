import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { listPriceOptions, resolveIndicativePrice, type IndicativePrice } from '../pricing/indicative-price.js';
import type { FlowPricingLean, FlowQuestionLean, PricingResultLean } from './questionnaire.model.js';
import type { PricingInput } from './questionnaire.validation.js';

/**
 * "السعر الاسترشادي" of a questionnaire's final step, chosen on the server from the customer's
 * answers. Independent of the recommendation, the documents and the booking: it never changes
 * them, and they never change it.
 *
 * Priority (deterministic):
 *  1. The rules in their stored order (the Dashboard's order, top first). Inactive rules are
 *     skipped. A rule matches when every condition holds: the customer answered the condition's
 *     question with one of its answers. A condition on a question the path did not visit (or that
 *     was removed) never holds.
 *  2. The first matching rule decides. Its result is a price list item or, explicitly, no price.
 *  3. When no rule matches, the fallback decides (a price, or no price). No fallback = no price.
 *  4. A decided price whose item is no longer available (hidden, deleted, zero) shows nothing: it
 *     never falls through to another rule or to the fallback, which could be a different price.
 *
 * Only the price (amount, currency, period, label, note) leaves the server; rule and item ids do
 * not.
 */

export type PriceDecision = { source: 'rule'; ruleIndex: number; result: PricingResultLean } | { source: 'fallback'; result: PricingResultLean } | { source: 'none' };

/** The decision for a validated path of answers (question id -> chosen option id). */
export function decidePrice(pricing: FlowPricingLean | null | undefined, answered: ReadonlyMap<string, string>): PriceDecision {
  if (!pricing) return { source: 'none' };
  const rules = pricing.rules ?? [];
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index];
    if (!rule || !rule.isActive || !rule.conditions?.length) continue;
    const matches = rule.conditions.every((condition) => {
      const chosen = answered.get(condition.question.toString());
      return chosen !== undefined && condition.options.some((option) => option.toString() === chosen);
    });
    if (matches) return { source: 'rule', ruleIndex: index, result: rule.result };
  }
  return pricing.fallback ? { source: 'fallback', result: pricing.fallback } : { source: 'none' };
}

/** The price a customer sees for these answers (null: none). */
export async function priceForAnswers(pricing: FlowPricingLean | null | undefined, answered: ReadonlyMap<string, string>): Promise<IndicativePrice | null> {
  const decision = decidePrice(pricing, answered);
  if (decision.source === 'none' || decision.result.type !== 'price') return null;
  return resolveIndicativePrice(decision.result.item ?? null);
}

/** True when some answers can lead to a price (the clients ask for it only then). */
export function pricingConfigured(pricing: FlowPricingLean | null | undefined): boolean {
  if (!pricing) return false;
  return Boolean((pricing.rules ?? []).some((rule) => rule.isActive && rule.result?.type === 'price') || pricing.fallback?.type === 'price');
}

// ---------------------------------------------------------------- Dashboard

const resultView = (result: PricingResultLean | null | undefined) => (result ? { type: result.type, itemId: result.item ? result.item.toString() : null } : null);

export interface PricingWarning {
  kind: 'condition_question_missing' | 'condition_option_missing' | 'condition_inactive' | 'price_unavailable' | 'price_missing';
  message: string;
  ruleId?: string;
}

/** The stored rules as the editor shows them, with what would make one show nothing. */
export async function adminPricingView(pricing: FlowPricingLean | null | undefined, questions: readonly FlowQuestionLean[]) {
  const options = await listPriceOptions();
  const items = new Map(options.map((option) => [option.id, option]));
  const byQuestion = new Map(questions.map((question) => [question._id.toString(), question]));
  const warnings: PricingWarning[] = [];

  const checkResult = (result: PricingResultLean | null | undefined, label: string, ruleId?: string) => {
    if (result?.type !== 'price') return;
    const item = result.item ? items.get(result.item.toString()) : undefined;
    if (!item) warnings.push({ kind: 'price_missing', message: `${label}: السعر المرتبط حُذف من قائمة الأسعار، فلن يظهر أي سعر.`, ...(ruleId && { ruleId }) });
    else if (!item.available) warnings.push({ kind: 'price_unavailable', message: `${label}: السعر "${item.label}" مخفي أو قيمته صفر، فلن يظهر للعميل.`, ...(ruleId && { ruleId }) });
  };

  const rules = (pricing?.rules ?? []).map((rule, index) => {
    const id = rule._id.toString();
    const label = rule.name ? `القاعدة "${rule.name}"` : `القاعدة رقم ${index + 1}`;
    for (const condition of rule.conditions ?? []) {
      const question = byQuestion.get(condition.question.toString());
      if (!question) {
        warnings.push({ kind: 'condition_question_missing', message: `${label}: أحد الشروط يشير إلى سؤال محذوف، فلن تنطبق القاعدة.`, ruleId: id });
        continue;
      }
      const known = new Map(question.options.map((option) => [option._id.toString(), option]));
      const chosen = condition.options.map((option) => known.get(option.toString()));
      if (chosen.some((option) => !option)) warnings.push({ kind: 'condition_option_missing', message: `${label}: إجابة في الشروط حُذفت من السؤال "${question.text}".`, ruleId: id });
      if (!question.isActive || (chosen.length && chosen.every((option) => option && !option.isActive))) {
        warnings.push({ kind: 'condition_inactive', message: `${label}: شرط على سؤال أو إجابات غير مفعلة، فلن تنطبق القاعدة حالياً.`, ruleId: id });
      }
    }
    if (rule.isActive) checkResult(rule.result, label, id);
    return {
      id,
      name: rule.name ?? '',
      isActive: rule.isActive,
      conditions: (rule.conditions ?? []).map((condition) => ({ questionId: condition.question.toString(), optionIds: condition.options.map(String) })),
      result: resultView(rule.result),
    };
  });
  checkResult(pricing?.fallback, 'السعر الافتراضي');
  return { rules, fallback: resultView(pricing?.fallback), warnings };
}

/**
 * Checks a configuration against the service's questions and the price list and returns it in its
 * stored form. Conditions must name this service's questions and their answers; prices must name
 * existing items of the price list (a hidden one is allowed and reported as a warning).
 */
export async function storedPricing(input: PricingInput, questions: readonly FlowQuestionLean[]): Promise<FlowPricingLean> {
  const errors: Record<string, string> = {};
  const byQuestion = new Map(questions.map((question) => [question._id.toString(), question]));
  const itemIds = new Set((await listPriceOptions()).map((option) => option.id));

  const result = (value: PricingInput['fallback'], path: string): PricingResultLean | null => {
    if (!value) return null;
    if (value.type === 'none') return { type: 'none', item: null };
    if (!value.itemId || !itemIds.has(value.itemId)) {
      errors[`${path}.itemId`] = 'السعر المختار غير موجود في قائمة الأسعار';
      return null;
    }
    return { type: 'price', item: new Types.ObjectId(value.itemId) };
  };

  const seenIds = new Set<string>();
  const rules = input.rules.map((rule, index) => {
    const path = `rules.${index}`;
    const conditionQuestions = new Set<string>();
    const conditions = rule.conditions.map((condition, conditionIndex) => {
      const question = byQuestion.get(condition.questionId);
      if (!question) {
        errors[`${path}.conditions.${conditionIndex}.questionId`] = 'السؤال غير موجود في هذه الخدمة';
      } else {
        if (conditionQuestions.has(condition.questionId)) errors[`${path}.conditions.${conditionIndex}.questionId`] = 'هذا السؤال مستخدم في شرط آخر من نفس القاعدة';
        const known = new Set(question.options.map((option) => option._id.toString()));
        if (condition.optionIds.some((id) => !known.has(id))) errors[`${path}.conditions.${conditionIndex}.optionIds`] = 'إجابة غير موجودة في هذا السؤال';
      }
      conditionQuestions.add(condition.questionId);
      return { question: new Types.ObjectId(condition.questionId), options: [...new Set(condition.optionIds)].map((id) => new Types.ObjectId(id)) };
    });
    // A kept id must be unique; otherwise a new one is assigned.
    const keep = rule.id && !seenIds.has(rule.id) ? rule.id : undefined;
    if (keep) seenIds.add(keep);
    return {
      _id: keep ? new Types.ObjectId(keep) : new Types.ObjectId(),
      name: rule.name ?? '',
      isActive: rule.isActive,
      conditions,
      result: result(rule.result, `${path}.result`) ?? { type: 'none' as const, item: null },
    };
  });
  const fallback = result(input.fallback, 'fallback');
  if (Object.keys(errors).length) throw ApiError.validation(errors, 'تحقق من قواعد السعر الاسترشادي');
  return { rules, fallback };
}
