import { createLogger, serializeError } from '../../utils/logger.js';
import { combinationKey } from './calculator.engine.js';
import {
  CALCULATOR_SETTINGS_KEY,
  CalculatorOutcomeModel,
  CalculatorPageModel,
  CalculatorSettingsModel,
  CalculatorToolModel,
  OUTCOME_FIELDS,
  type OutcomeField,
} from './calculator.model.js';
import { fixSpelling, hasMisspelling, SEED_PAGES, SEED_SETTINGS, SEED_TOOLS, seedOutcomes } from './initial-calculators.js';

const log = createLogger('calculator-seed');

/**
 * Outcome documents of an advisor from the workbook. The visible formulas are the only authoritative
 * source (business decision of 2026-12-14): every output is approved with the formula output. The
 * hidden table's value is stored in `table` as a historical reference and is never shown.
 */
export function workbookOutcomeDocs(toolKey: string) {
  return seedOutcomes(toolKey).map((outcome) => {
    const fields = Object.fromEntries(
      outcome.values.map(({ field, formula, table }) => {
        const hasFormula = formula !== '';
        return [field, { formula, table, approved: hasFormula ? formula : null, source: hasFormula ? 'formula' : null, approvedAt: null, approvedBy: null }];
      }),
    ) as Record<OutcomeField, unknown>;
    return { tool: toolKey, key: combinationKey(outcome.answers), answers: outcome.answers, tableRow: outcome.tableRow, ...fields };
  });
}

/**
 * Inserts the workbook's calculators once per database (flag `initializedAt` on the settings
 * document). Existing pages / tools are never overwritten; a missing one is inserted. After the
 * flag is set nothing is inserted again (restoring is an explicit Dashboard action).
 */
export async function ensureInitialCalculators(): Promise<void> {
  const settings = await CalculatorSettingsModel.findOne({ key: CALCULATOR_SETTINGS_KEY }).lean();
  if (settings?.initializedAt) return;

  const [pages, tools] = await Promise.all([CalculatorPageModel.find({}, { key: 1 }).lean(), CalculatorToolModel.find({}, { key: 1 }).lean()]);
  const pageKeys = new Set(pages.map((page) => page.key));
  const toolKeys = new Set(tools.map((tool) => tool.key));

  const newPages = SEED_PAGES.map((page, order) => ({ ...page, order, isVisible: true })).filter((page) => !pageKeys.has(page.key));
  if (newPages.length) await CalculatorPageModel.insertMany(newPages);

  const orderInPage = new Map<string, number>();
  const newTools = SEED_TOOLS.map((tool) => {
    const order = orderInPage.get(tool.page) ?? 0;
    orderInPage.set(tool.page, order + 1);
    const { sourceFormulas: _formulas, reviewNotes: _notes, ...fields } = tool;
    return { ...fields, order, isVisible: true, isEnabled: true, draft: null, publishedAt: new Date() };
  }).filter((tool) => !toolKeys.has(tool.key));
  if (newTools.length) await CalculatorToolModel.insertMany(newTools);

  let outcomes = 0;
  for (const tool of newTools.filter((entry) => entry.kind === 'advisor')) {
    const docs = workbookOutcomeDocs(tool.key);
    await CalculatorOutcomeModel.deleteMany({ tool: tool.key });
    await CalculatorOutcomeModel.insertMany(docs);
    outcomes += docs.length;
  }

  // Page texts: only fields still missing are filled (an admin's texts are never overwritten).
  await CalculatorSettingsModel.updateOne(
    { key: CALCULATOR_SETTINGS_KEY },
    { $setOnInsert: { key: CALCULATOR_SETTINGS_KEY, ...SEED_SETTINGS, formulaSourceAppliedAt: new Date() }, $set: { initializedAt: new Date() } },
    { upsert: true },
  );
  log.info('Calculators initialized', { pages: newPages.length, tools: newTools.length, outcomes });
}

/** The five advisors of the workbook: the only tools the formula decision applies to. */
export const WORKBOOK_ADVISOR_KEYS: readonly string[] = SEED_TOOLS.filter((tool) => tool.kind === 'advisor').map((tool) => tool.key);

/**
 * Filter and update of one output of the formula decision. Aggregation expressions must reference
 * fields with a "$" prefix ("$fee.formula"): without it they are plain strings, which is why they
 * are built here and covered by the migration test.
 *  - only the five workbook advisors, only outputs with a formula output (a combination added in
 *    the Dashboard has none and keeps its written text);
 *  - only outputs not already showing the formula output: an output approved as "agreed" (both
 *    sources identical, approved by the earlier version) already shows exactly the formula output
 *    and is left as it is; a pending output, or one approved from the hidden table or a written
 *    text, is replaced;
 *  - only `approved`, `source`, `approvedAt`, `approvedBy` are set: `formula`, `table` (historical
 *    reference) and the fee override fields (`override`, `overrideAt`, `overrideBy`) are never written.
 */
export function formulaSourceUpdate(field: OutcomeField) {
  const approved = `${field}.approved`;
  const formula = `${field}.formula`;
  const source = `${field}.source`;
  const filter = {
    tool: { $in: [...WORKBOOK_ADVISOR_KEYS] },
    [formula]: { $type: 'string', $ne: '' },
    $or: [{ $expr: { $ne: [`$${approved}`, `$${formula}`] } }, { [source]: { $nin: ['formula', 'agreed'] } }],
  };
  const update = [{ $set: { [approved]: `$${formula}`, [source]: 'formula', [`${field}.approvedAt`]: '$$NOW', [`${field}.approvedBy`]: null } }];
  return { filter, update };
}

/**
 * One-time application of the formula decision to a database seeded before it (flag
 * `formulaSourceAppliedAt`): every output of the five workbook advisors gets its formula output as
 * the approved value, source "formula", whatever was approved before (the hidden table is no longer
 * a source). Outputs without a formula output (combinations added in the Dashboard) and fee
 * overrides are untouched. Returns the number of outputs whose shown value changed or that stopped
 * being pending (388 on a database seeded with the earlier "agreed sources only" rule).
 */
export async function applyFormulaSource(): Promise<number> {
  const settings = await CalculatorSettingsModel.findOne({ key: CALCULATOR_SETTINGS_KEY }, { formulaSourceAppliedAt: 1 }).lean();
  if (!settings || settings.formulaSourceAppliedAt) return 0;
  let resolved = 0;
  for (const field of OUTCOME_FIELDS) {
    const { filter, update } = formulaSourceUpdate(field);
    const result = await CalculatorOutcomeModel.collection.updateMany(filter, update);
    resolved += result.modifiedCount;
  }
  await CalculatorSettingsModel.updateOne({ key: CALCULATOR_SETTINGS_KEY }, { $set: { formulaSourceAppliedAt: new Date() } });
  log.info('Advisor outputs approved from the visible formulas', { outputs: resolved });
  return resolved;
}

/** A stored value with the workbook's spelling corrected in every text (ids and dates kept as they are). */
function correctedValue(value: unknown): unknown {
  if (typeof value === 'string') return fixSpelling(value);
  if (Array.isArray(value)) return value.map(correctedValue);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, correctedValue(entry)]));
  }
  return value;
}

const hasMisspelledText = (value: unknown): boolean =>
  typeof value === 'string' ? hasMisspelling(value) : Array.isArray(value) ? value.some(hasMisspelledText) : value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype ? Object.values(value).some(hasMisspelledText) : false;

/**
 * Corrects the workbook's misspellings ("مقاوالت" -> "مقاولات") in the calculators already stored:
 * titles, labels, options, drafts and advisor outputs. Only the misspelled words change; everything
 * else (ids, rates, answers, fee overrides, dates, an admin's own wording) is left as it is, and
 * customers' requests are not touched. Safe on every start: a corrected database has nothing left
 * to change. Returns the number of documents corrected.
 */
export async function fixStoredSpelling(): Promise<number> {
  let fixed = 0;
  for (const collection of [CalculatorToolModel.collection, CalculatorOutcomeModel.collection]) {
    for await (const doc of collection.find({})) {
      const changes: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(doc)) {
        if (key !== '_id' && hasMisspelledText(value)) changes[key] = correctedValue(value);
      }
      if (!Object.keys(changes).length) continue;
      // Only while the document is as it was read: an admin's save at the same moment wins.
      const { modifiedCount } = await collection.updateOne({ _id: doc._id, updatedAt: doc.updatedAt }, { $set: changes });
      fixed += modifiedCount;
    }
  }
  if (fixed) log.info('Calculator spelling corrected', { documents: fixed });
  return fixed;
}

/** Startup wrapper: a failure is logged and never stops the API. */
export async function ensureInitialCalculatorsOnStartup(): Promise<void> {
  try {
    await ensureInitialCalculators();
    await applyFormulaSource();
    await fixStoredSpelling();
  } catch (error) {
    log.error('Could not initialize the calculators', { error: serializeError(error) });
  }
}
