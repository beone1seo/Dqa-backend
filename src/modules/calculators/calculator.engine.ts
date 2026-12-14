import type { SimplifiedTaxConfig, VatConfig, WithholdingConfig } from './calculator.validation.js';

/**
 * The workbook's calculations (DQA_Dynamic_Client_System_v13.xlsx), in one place: the website and
 * the mobile app only send inputs and show these results, so both always agree. The rules
 * themselves (bands, rates, threshold) come from the published configuration in the database.
 *
 * Amounts are rounded to 2 decimals (piasters) only to remove floating-point noise; the workbook
 * keeps the full precision and leaves rounding to the cell format.
 */

export const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/**
 * ابدأ_هنا!D14 / D15. One rate applies to the whole turnover (not progressive slices); a boundary
 * belongs to the lower band (exactly 20,000,000 is taxed at 1.5% in the original bands):
 *   amount <= 0               -> zero rate label, tax 0
 *   amount <= band.upTo       -> first such band: its label, amount * rate
 *   above the last band       -> the "above" label and message, no tax amount
 */
export function computeSimplifiedTax(config: SimplifiedTaxConfig, amount: number) {
  if (amount <= 0) return { amount, status: 'zero' as const, band: null, rate: 0, rateLabel: config.zeroRateLabel, tax: 0, message: null };
  const index = config.bands.findIndex((band) => amount <= band.upTo);
  if (index === -1) {
    return { amount, status: 'above' as const, band: null, rate: null, rateLabel: config.aboveRateLabel, tax: null, message: config.aboveMessage };
  }
  const band = config.bands[index] as SimplifiedTaxConfig['bands'][number];
  return { amount, status: 'band' as const, band: index, rate: band.rate, rateLabel: band.rateLabel, tax: round2(amount * band.rate), message: null };
}

/**
 * حاسبة الضرائب المبسطة!B7:B9 (Form 41). The sheet's order of checks:
 *   exempt -> 0; professional fees / commissions -> 5% whatever the amount; otherwise an amount up
 *   to 300 -> 0; supplies -> 1%; services -> 3%.
 * Expressed per option: `appliesThreshold` options (supplies, services) give 0 up to the threshold;
 * the others (exempt, professional fees) always use their rate. An unknown option is refused
 * before this point (the sheet would silently fall back to 3%).
 */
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
