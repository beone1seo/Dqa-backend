import { model, Schema, type InferSchemaType, type Types } from 'mongoose';

/**
 * "الآلة الحاسبة": the calculator system built from DQA_Dynamic_Client_System_v13.xlsx, shown on the
 * website (/calculator) and in the mobile app, managed in the Admin Dashboard ("إدارة الآلة الحاسبة").
 * Nothing of it is bundled in the clients; every result is computed here (calculator.engine.ts).
 *
 *  - calculator_settings: texts of the main page (one document, key "calculator").
 *  - calculator_pages:    the three pages (tax calculators, financial advisor, references).
 *  - calculator_tools:    one document per calculator / advisor / reference table. `texts` are labels
 *                         (saved directly); `config` holds the published rules or content. Tax rules
 *                         are edited as a `draft` and only used once an admin publishes it.
 *  - calculator_outcomes: one document per combination of answers of an advisor, with the value of
 *                         each output (recommendation, fee, documents) in the workbook's visible
 *                         formulas (the ONLY authoritative source, business decision of 2026-12-14),
 *                         the hidden table's value kept as a historical reference only, and the value
 *                         shown to visitors (`approved`, = the formula output). The fee may also carry
 *                         an admin `override`, shown instead of the formula fee.
 *  - calculator_fee_changes: audit trail of every fee override change (admin, old / new value, time).
 */

export const CALCULATOR_PAGE_KEYS = ['tax', 'advisor', 'references'] as const;
export type CalculatorPageKey = (typeof CALCULATOR_PAGE_KEYS)[number];

export const CALCULATOR_KINDS = ['simplified_tax', 'withholding_tax', 'vat', 'situation', 'advisor', 'entity_comparison', 'tax_calendar'] as const;
export type CalculatorKind = (typeof CALCULATOR_KINDS)[number];

/** Kinds whose rules are edited as a draft and published separately (tax rates and thresholds). */
export const RULE_KINDS: readonly CalculatorKind[] = ['simplified_tax', 'withholding_tax', 'vat'];
/** Kinds whose content is saved directly (reference tables, the situation question). */
export const CONTENT_KINDS: readonly CalculatorKind[] = ['situation', 'entity_comparison', 'tax_calendar'];
/**
 * Kinds no longer offered anywhere: not listed in the Dashboard, not served to the website or the
 * app, not editable or usable by key. Their stored documents are kept (nothing is deleted), so a kind
 * can come back by removing it here. "situation" is the workbook's quick health check question
 * ("الفحص الصحي السريع لشركتك ... سؤال الوضع الحالي"), retired 2026-12-15; the Home quick health
 * check (/api/health-check) is a different feature and is not affected.
 */
export const RETIRED_KINDS: readonly CalculatorKind[] = ['situation'];
/** Query condition: a tool of a kind still in use. */
export const ACTIVE_TOOL = Object.freeze({ kind: { $nin: [...RETIRED_KINDS] } });

export const OUTCOME_FIELDS = ['recommendation', 'fee', 'documents'] as const;
export type OutcomeField = (typeof OUTCOME_FIELDS)[number];

/**
 * Where an approved value comes from. "formula" (the visible formulas) is the authoritative source;
 * "custom" is only for a combination added in the Dashboard, which has no formula output. "agreed"
 * and "table" are values of earlier versions (before the formula decision), kept readable.
 */
export const APPROVAL_SOURCES = ['agreed', 'formula', 'table', 'custom'] as const;
export type ApprovalSource = (typeof APPROVAL_SOURCES)[number];

const settingsSchema = new Schema(
  {
    key: { type: String, required: true },
    title: { type: String, trim: true, maxlength: 120, default: '' },
    intro: { type: String, trim: true, maxlength: 600, default: '' },
    disclaimer: { type: String, trim: true, maxlength: 600, default: '' },
    /** Shown instead of an advisor output that has no approved value yet. */
    pendingMessage: { type: String, trim: true, maxlength: 400, default: '' },
    /** Set once the workbook content was inserted: never inserted again after that. */
    initializedAt: { type: Date, default: null },
    /**
     * Set once every advisor output was approved from the visible formulas (decision of 2026-12-14:
     * formulas are the only authoritative source). Applied once per database at startup.
     */
    formulaSourceAppliedAt: { type: Date, default: null },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'calculator_settings' },
);
settingsSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });

export type CalculatorSettings = InferSchemaType<typeof settingsSchema> & { _id: Types.ObjectId };
export const CalculatorSettingsModel = model('CalculatorSettings', settingsSchema);
export const CALCULATOR_SETTINGS_KEY = 'calculator';

const pageSchema = new Schema(
  {
    key: { type: String, required: true, enum: CALCULATOR_PAGE_KEYS },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 400, default: '' },
    icon: { type: String, required: true, default: 'calculate' },
    order: { type: Number, default: 0 },
    isVisible: { type: Boolean, default: true },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'calculator_pages' },
);
pageSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });

export type CalculatorPage = InferSchemaType<typeof pageSchema> & { _id: Types.ObjectId; updatedAt: Date };
export const CalculatorPageModel = model('CalculatorPage', pageSchema);

const toolSchema = new Schema(
  {
    key: { type: String, required: true, trim: true, maxlength: 60 },
    page: { type: String, required: true, enum: CALCULATOR_PAGE_KEYS },
    kind: { type: String, required: true, enum: CALCULATOR_KINDS },
    order: { type: Number, default: 0 },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 600, default: '' },
    icon: { type: String, required: true, default: 'calculate' },
    /** Hidden tools are not sent to visitors at all. */
    isVisible: { type: Boolean, default: true },
    /** Disabled tools are listed as unavailable and refuse calculations. */
    isEnabled: { type: Boolean, default: true },
    /** Labels of the inputs / outputs (shape per kind, validated by calculator.validation.ts). */
    texts: { type: Schema.Types.Mixed, default: {} },
    /** Published rules or content (shape per kind). */
    config: { type: Schema.Types.Mixed, default: {} },
    /** Rule kinds: unpublished changes (null = none). Never used for calculations. */
    draft: { type: Schema.Types.Mixed, default: null },
    draftUpdatedAt: { type: Date, default: null },
    draftUpdatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    publishedAt: { type: Date, default: null },
    publishedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, strict: 'throw', versionKey: false, minimize: false, collection: 'calculator_tools' },
);
toolSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });
toolSchema.index({ page: 1, order: 1 }, { name: 'by_page_order' });

export type CalculatorTool = InferSchemaType<typeof toolSchema> & { _id: Types.ObjectId; updatedAt: Date };
export const CalculatorToolModel = model('CalculatorTool', toolSchema);

const outcomeFieldSchema = new Schema(
  {
    /** Output of the sheet's visible IF formulas ('' = none, e.g. a combination added later). */
    formula: { type: String, default: '' },
    /** Output of the hidden lookup table ('' = none). */
    table: { type: String, default: '' },
    /** The value shown to visitors; null = pending admin approval (never shown). */
    approved: { type: String, default: null },
    source: { type: String, enum: [...APPROVAL_SOURCES, null], default: null },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { _id: false },
);

/** The fee: as any output, plus the admin override shown instead of the formula fee. */
const feeFieldSchema = outcomeFieldSchema.clone();
feeFieldSchema.add({
  /** Fee edited in the Dashboard; null = the formula fee is shown. Never changes `formula`. */
  override: { type: String, default: null },
  overrideAt: { type: Date, default: null },
  overrideBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
});

const outcomeSchema = new Schema(
  {
    tool: { type: String, required: true },
    /** Combination key: "<questionId>=<optionId>" pairs sorted by question id, joined by "|". */
    key: { type: String, required: true },
    answers: { type: Schema.Types.Mixed, required: true },
    /** Row of the hidden table the `table` values come from (0 = none). */
    tableRow: { type: Number, default: 0 },
    recommendation: { type: outcomeFieldSchema, default: () => ({}) },
    fee: { type: feeFieldSchema, default: () => ({}) },
    documents: { type: outcomeFieldSchema, default: () => ({}) },
  },
  { timestamps: true, strict: 'throw', versionKey: false, minimize: false, collection: 'calculator_outcomes' },
);
outcomeSchema.index({ tool: 1, key: 1 }, { unique: true, name: 'uniq_tool_key' });

export type OutcomeFieldValue = { formula: string; table: string; approved: string | null; source: ApprovalSource | null; approvedAt: Date | null; approvedBy: Types.ObjectId | null };
export type CalculatorOutcome = {
  _id: Types.ObjectId;
  tool: string;
  key: string;
  answers: Record<string, string>;
  tableRow: number;
  updatedAt: Date;
} & Record<'recommendation' | 'documents', OutcomeFieldValue> & { fee: FeeFieldValue };
export type FeeFieldValue = OutcomeFieldValue & { override?: string | null; overrideAt?: Date | null; overrideBy?: Types.ObjectId | null };
export const CalculatorOutcomeModel = model('CalculatorOutcome', outcomeSchema);

export const FEE_CHANGE_ACTIONS = ['edit', 'restore', 'restore_tool', 'combination_removed'] as const;
export type FeeChangeAction = (typeof FEE_CHANGE_ACTIONS)[number];

/**
 * Audit trail of the advisor fees: one entry per change of an override. edit: an admin saved a fee;
 * restore: back to the formula fee; restore_tool / combination_removed: the override was dropped by
 * "restore the workbook values" or by removing an answer option. Values are the fee visitors saw
 * before and after the change.
 */
const feeChangeSchema = new Schema(
  {
    tool: { type: String, required: true },
    outcome: { type: Schema.Types.ObjectId, required: true },
    outcomeKey: { type: String, required: true },
    /** Readable answers at the time ("السؤال: الإجابة" joined by " | "). */
    answersText: { type: String, default: '' },
    action: { type: String, enum: FEE_CHANGE_ACTIONS, required: true },
    formulaValue: { type: String, default: '' },
    oldValue: { type: String, default: null },
    newValue: { type: String, default: null },
    admin: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, strict: 'throw', versionKey: false, collection: 'calculator_fee_changes' },
);
feeChangeSchema.index({ tool: 1, createdAt: -1 }, { name: 'by_tool_date' });
feeChangeSchema.index({ outcome: 1, createdAt: -1 }, { name: 'by_outcome_date' });

export type CalculatorFeeChange = InferSchemaType<typeof feeChangeSchema> & { _id: Types.ObjectId; createdAt: Date };
export const CalculatorFeeChangeModel = model('CalculatorFeeChange', feeChangeSchema);
