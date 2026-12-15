import type { SimplifiedTaxConfig, VatConfig, WithholdingConfig } from './calculator.validation.js';


export const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export function computeSimplifiedTax(config: SimplifiedTaxConfig, amount: number) {
  if (amount <= 0) return { amount, status: 'zero' as const, band: null, rate: 0, rateLabel: config.zeroRateLabel, tax: 0, message: null };
  const index = config.bands.findIndex((band) => amount <= band.upTo);
  if (index === -1) {
    return { amount, status: 'above' as const, band: null, rate: null, rateLabel: config.aboveRateLabel, tax: null, message: config.aboveMessage };
  }
  const band = config.bands[index] as SimplifiedTaxConfig['bands'][number];
  return { amount, status: 'band' as const, band: index, rate: band.rate, rateLabel: band.rateLabel, tax: round2(amount * band.rate), message: null };
}

export function computeWithholdingTax(config: WithholdingConfig, amount: number, optionId: string) {
  const option = config.options.find((entry) => entry.id === optionId);
  if (!option) return null;
  const belowThreshold = option.appliesThreshold && amount <= config.threshold;
  const rate = belowThreshold ? 0 : option.rate;
  const withheld = amount * rate;
  return {
    amount,
    option: { id: option.id as string, label: option.label },
    rate,
    belowThreshold,
    withheld: round2(withheld),
    net: round2(amount - withheld),
  };
}

/** حاسبة الضرائب المبسطة!B14:B16 (VAT): rate of the chosen category, tax and total. */
export function computeVat(config: VatConfig, amount: number, optionId: string) {
  const option = config.options.find((entry) => entry.id === optionId);
  if (!option) return null;
  const vat = amount * option.rate;
  return { amount, option: { id: option.id as string, label: option.label }, rate: option.rate, vat: round2(vat), total: round2(amount + vat) };
}

/** Combination key of an advisor's answers: "<questionId>=<optionId>" sorted by question id. */
export function combinationKey(answers: Record<string, string>): string {
  return Object.keys(answers)
    .sort()
    .map((questionId) => `${questionId}=${answers[questionId]}`)
    .join('|');
}

/** Every combination of answers (one option per question), in question / option order. */
export function allCombinations(questions: { id: string; options: { id: string }[] }[]): Record<string, string>[] {
  return questions.reduce<Record<string, string>[]>(
    (combinations, question) => combinations.flatMap((answers) => question.options.map((option) => ({ ...answers, [question.id]: option.id }))),
    [{}],
  );
}
