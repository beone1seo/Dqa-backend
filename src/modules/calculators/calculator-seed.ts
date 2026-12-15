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
