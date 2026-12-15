import type { CalculatorKind, CalculatorPageKey } from './calculator.model.js';
import { WORKBOOK_ADVISORS, WORKBOOK_CALENDAR, WORKBOOK_COMPARISON, WORKBOOK_START, WORKBOOK_TAX_SHEET, WORKBOOK_TEXTS } from './workbook-data.js';

/**
 * The calculators as they are in DQA_Dynamic_Client_System_v13.xlsx: inserted once into a database
 * without calculators (calculator-seed.ts), and used by the Dashboard's "استعادة قيم الملف الأصلي".
 * The clients never read this file.
 *
 * Labels lose only their numbering ("1. ") and final colon; every rule value is the workbook's:
 *  - simplified tax bands: the IF chain of ابدأ_هنا!D14 / D15 (see `sourceFormulas`);
 *  - Form 41 / VAT options: the dropdown lists of حاسبة الضرائب المبسطة!B6 / B13 and the rates of
 *    B7 / B14;
 *  - advisors: questions, options and both sources of every output (workbook-data.ts, generated).
 *
 * The workbook writes "مقاولات" as "مقاوالت"; every text taken from it is corrected (`fixSpelling`),
 * so neither a new database nor a restore brings the misspelling back. Only the Excel formulas kept
 * as a reference (`sourceFormulas`) stay exactly as in the file.
 */

/** Spelling corrections of the workbook's texts: [as written in the file, correct]. */
const SPELLING_FIXES: readonly (readonly [string, string])[] = [['مقاوالت', 'مقاولات']];

export const fixSpelling = (text: string) => SPELLING_FIXES.reduce((value, [wrong, right]) => value.replaceAll(wrong, right), text);

/** True when a text still has one of the workbook's misspellings. */
export const hasMisspelling = (text: string) => SPELLING_FIXES.some(([wrong]) => text.includes(wrong));

const clean = (label: string) => label.replace(/^\s*(\d+\.|ثانياً:|أولاً:)\s*/, '').replace(/\s*:\s*$/, '').trim();

export const SEED_SETTINGS = {
  title: 'الآلة الحاسبة',
  intro: WORKBOOK_START.subtitle,
  disclaimer: 'النتائج والأتعاب استرشادية، وتُحدد الأتعاب النهائية بعد مراجعة فريق دقة لحالتك.',
  pendingMessage: 'هذه النتيجة قيد المراجعة والاعتماد من مكتب دقة. تواصل معنا لمعرفة التفاصيل الخاصة بحالتك.',
};

export type SeedPage = { key: CalculatorPageKey; title: string; description: string; icon: string };

export const SEED_PAGES: SeedPage[] = [
  { key: 'tax', title: 'الحاسبات الضريبية', description: 'الضريبة المبسطة، ضريبة الخصم والتحصيل (نموذج 41)، وضريبة القيمة المضافة.', icon: 'calculate' },
  { key: 'advisor', title: 'المستشار المالي', description: WORKBOOK_START.subtitle, icon: 'support_agent' },
  { key: 'references', title: 'المراجع المالية والضريبية', description: 'مقارنة الكيانات القانونية والتقويم الضريبي والتأميني.', icon: 'description' },
];

export type SeedTool = {
  key: string;
  page: CalculatorPageKey;
  kind: CalculatorKind;
  title: string;
  description: string;
  icon: string;
  texts: Record<string, string>;
  config: Record<string, unknown>;
  /** The workbook formulas the tool reproduces (shown to admins for reference). */
  sourceFormulas: Record<string, string>;
  /** Issues found in the workbook that need a business decision (shown to admins). */
  reviewNotes: string[];
};

const { withholding, vat } = WORKBOOK_TAX_SHEET;

const TAX_TOOLS: SeedTool[] = [
  {
    key: 'simplified-tax',
    page: 'tax',
    kind: 'simplified_tax',
    title: clean(WORKBOOK_START.simplifiedTitle),
    description: '',
    icon: 'calculate',
    texts: {
      inputLabel: clean(WORKBOOK_START.simplifiedInputLabel),
      rateLabel: clean(WORKBOOK_START.simplifiedRateLabel),
      taxLabel: clean(WORKBOOK_START.simplifiedTaxLabel),
    },
    config: {
      bands: [
        { upTo: 500_000, rate: 0.004, rateLabel: '0.40%' },
        { upTo: 2_000_000, rate: 0.005, rateLabel: '0.50%' },
        { upTo: 3_000_000, rate: 0.0075, rateLabel: '0.75%' },
        { upTo: 10_000_000, rate: 0.01, rateLabel: '1.00%' },
        { upTo: 20_000_000, rate: 0.015, rateLabel: '1.50%' },
      ],
      zeroRateLabel: '0%',
      aboveRateLabel: 'فحص دفتري (أكثر من 20 مليون)',
      aboveMessage: 'يلزم اعتماد ميزانية من محاسب قانوني',
    },
    sourceFormulas: { 'ابدأ_هنا!D14': WORKBOOK_START.simplifiedRateFormula, 'ابدأ_هنا!D15': WORKBOOK_START.simplifiedTaxFormula },
    reviewNotes: [
      'النسبة تُطبق على كامل رقم الأعمال (وليست شرائح تصاعدية)، وكل حد يتبع الشريحة الأدنى (20,000,000 بالضبط = 1.50%). يلزم تأكيد أن هذا هو المقصود.',
      'فوق آخر شريحة لا تُحسب ضريبة وتظهر رسالة فقط، كما في الملف.',
      'المبالغ السالبة مرفوضة في التحقق من المدخلات (الملف يعيد 0% و0).',
    ],
  },
  {
    key: 'withholding-tax',
    page: 'tax',
    kind: 'withholding_tax',
    title: clean(withholding.title),
    description: '',
    icon: 'receipt_long',
    texts: {
      amountLabel: clean(withholding.amountLabel),
      typeLabel: clean(withholding.typeLabel),
      rateLabel: clean(withholding.rateLabel),
      withheldLabel: clean(withholding.withheldLabel),
      netLabel: clean(withholding.netLabel),
    },
    config: {
      threshold: 300,
      options: [
        { id: 'supplies', label: 'توريدات ومقاولات (1%)', rate: 0.01, appliesThreshold: true },
        { id: 'services', label: 'خدمات (3%)', rate: 0.03, appliesThreshold: true },
        { id: 'professional', label: 'مهن حرة وعمولات (5%)', rate: 0.05, appliesThreshold: false },
        { id: 'exempt', label: 'معفى (قانون 6 لسنة 2025)', rate: 0, appliesThreshold: false },
      ],
    },
    sourceFormulas: { B7: withholding.rateFormula, B8: withholding.withheldFormula, B9: withholding.netFormula },
    reviewNotes: [
      'نص سؤال نوع التعامل في الملف ("اكتب: توريدات / خدمات / مهن حرة") لا يطابق خيارات القائمة.',
      'في الملف تعطي أي قيمة غير موجودة في القائمة نسبة 3%؛ هنا تُرفض القيم غير الموجودة في القائمة.',
      'حد 300 جنيه لا يُطبق على المهن الحرة والعمولات (5% أياً كانت القيمة) ولا على المعفى، كما في الملف.',
      'كلمة "مقاولات" مكتوبة في الملف "مقاوالت"، وصُححت هنا.',
    ],
  },
  {
    key: 'vat',
    page: 'tax',
    kind: 'vat',
    title: clean(vat.title),
    description: '',
    icon: 'price_check',
    texts: {
      amountLabel: clean(vat.amountLabel),
      categoryLabel: clean(vat.categoryLabel),
      rateLabel: clean(vat.rateLabel),
      vatLabel: clean(vat.vatLabel),
      totalLabel: clean(vat.totalLabel),
    },
    config: {
      options: [
        { id: 'general', label: 'السعر العام والمقاولات والتشييد (14%)', rate: 0.14 },
        { id: 'table', label: 'خدمات مهنية واستشارية - جدول (10%)', rate: 0.1 },
        { id: 'machinery', label: 'آلات ومعدات إنتاجية (5%)', rate: 0.05 },
        { id: 'zero', label: 'تصدير للخارج / معفى قانوناً (0%)', rate: 0 },
      ],
    },
    sourceFormulas: { B14: vat.rateFormula, B15: vat.vatFormula, B16: vat.totalFormula },
    reviewNotes: [
      'نص سؤال الفئة في الملف ("اكتب: عام / جدول") لا يطابق خيارات القائمة.',
      'في الملف تعطي أي قيمة غير موجودة في القائمة نسبة 0%؛ هنا تُرفض القيم غير الموجودة في القائمة.',
    ],
  },
];

const SITUATION_TOOL: SeedTool = {
  key: 'situation',
  page: 'advisor',
  kind: 'situation',
  title: clean(WORKBOOK_START.situationHeading),
  description: '',
  icon: 'fact_check',
  texts: { heading: clean(WORKBOOK_START.situationHeading), questionLabel: clean(WORKBOOK_START.situationLabel) },
  config: {
    // ابدأ_هنا!B9: the emergency text for one answer, the default text for the others.
    options: WORKBOOK_START.situationOptions.map((label, index) => {
      const emergency = label === WORKBOOK_START.emergencyOption;
      return { id: `o${index + 1}`, label, alert: emergency, message: WORKBOOK_START.situationMessages[index] };
    }),
  },
  sourceFormulas: { 'ابدأ_هنا!B9': WORKBOOK_START.situationFormula },
  reviewNotes: [
    'سؤال "الكيان القانوني لشركتك" في صفحة البداية (D8) لا تستخدمه أي معادلة، فلم يُضف.',
    'سؤال "القسم / الخدمة المطلوبة" (D7) يقابله اختيار المستشار في الصفحة.',
    'نص الرسالة الافتراضية يذكر "الزر الأخضر" كما في الملف؛ يمكن تعديله.',
  ],
};

/** Workbook issues per advisor (from the analysis of the formulas against the hidden table). */
/** Business decision of 2026-12-14, shown first in every advisor's review notes. */
const FORMULA_DECISION_NOTE =
  'قرار معتمد: المعادلات الظاهرة في الملف هي المصدر الوحيد للتوصيات والأتعاب والمستندات، وكل النتائج معتمدة منها. الجدول المخفي محفوظ كمرجع تاريخي فقط ولا يُعرض. الأتعاب قابلة للتعديل من «النتائج والأتعاب» مع إمكانية استعادة أتعاب المعادلة.';

/** Differences between the visible formulas and the hidden table, found when the workbook was reviewed. */
const ADVISOR_NOTES: Record<string, string[]> = {
  'advisor-setup': [
    'نص التوصية في المعادلات يختلف عن الجدول المخفي في كل التركيبات (96)، وتختلف الأتعاب في عدد منها.',
    'نشاط خاص / شريك أجنبي: المعادلة تعطي 12,000 جنيه لكل الكيانات (أقل من أتعاب تأسيس شركة المساهمة 15,000)، والجدول يحتفظ بأتعاب الكيان.',
    'نشاط مهني حر: المعادلة تعطي أتعاب الكيان المختار، والجدول يعطي 4,000 جنيه.',
    'سجل المستوردين لشقة سكنية أو نشاط مهني: المعادلة تمنعه ("يلزم تعديل المقر أولاً") والجدول لا يمنعه (8,500 جنيه).',
    'تعديل الشركات: المعادلة (فردي 2,500 / شخص واحد 5,000 / مساهمة 7,500 و12,000) تختلف عن الجدول (4,000 / 5,500 و10,000 / 5,500 و10,000).',
    'توصية التأسيس في المعادلة لا تختلف باختلاف الكيان.',
  ],
  'advisor-obligations': [
    'نص التوصية في المعادلات يختلف عن الجدول المخفي في كل التركيبات.',
    'باقات الإدارة المحاسبية مع "حركة صفرية": المصدران يعطيان باقة الإشراف المالي CFO بـ 15,000 جنيه شهرياً؛ يحتاج تأكيداً.',
    'حجم الفواتير لا يؤثر إلا في الباقات وإقرار القيمة المضافة.',
  ],
  'advisor-statements': [
    'نص التوصية في المعادلات يختلف عن الجدول المخفي في كل التركيبات.',
    'الجدول المخفي (الصف 117) يعطي لـ "تقديم الميزانية لمصلحة الضرائب" مع "ميزان مراجعة جاهز" نص تقرير المحاسب القانوني الخاص و10,000 جنيه، والمعادلة 7,500 جنيه؛ يبدو خطأ إدخال في الجدول.',
  ],
  'advisor-audits': [
    'المعادلات لا تستخدم سؤال "نوع الفحص الضريبي" إطلاقاً؛ الجدول يذكر نوع الفحص في النص.',
    'حالة الطوارئ: المعادلة تذكر 12,000 جنيه للجنة الطعن، والجدول لا يذكرها.',
    'المستندات في المعادلة متطابقة لحالتي الإخطار (أقل وأكثر من 30 يوماً).',
  ],
  'advisor-insurance': [
    'نص التوصية في المعادلات يختلف عن الجدول المخفي في كل التركيبات.',
    'عند 10 عاملين فأكثر تظهر توصية لائحة تنظيم العمل لكل الخدمات (بما فيها تسوية المديونيات).',
    '"مكتب العمل ولائحة الجزاءات" مع أقل من 10 عاملين: المعادلة تعطي نص إدارة الملف التأميني العام، والجدول له نص خاص.',
    'تأمينات المقاولات: المعادلة 4,500 جنيه والجدول 5,000 جنيه.',
    'معادلة الأتعاب تحتوي شرطاً لقيمة غير موجودة في القائمة ("10 إلى 29 عاملاً") ولا أثر له.',
  ],
};

const ADVISOR_TOOLS: SeedTool[] = WORKBOOK_ADVISORS.map((advisor) => ({
  key: advisor.key,
  page: 'advisor',
  kind: 'advisor',
  title: fixSpelling(advisor.title),
  description: fixSpelling(advisor.description),
  icon: advisor.icon,
  texts: {
    recommendationLabel: fixSpelling(advisor.outputLabels.recommendation),
    feeLabel: fixSpelling(advisor.outputLabels.fee),
    documentsLabel: fixSpelling(advisor.outputLabels.documents),
  },
  config: {
    questions: advisor.questions.map((q) => ({ id: q.id, label: fixSpelling(q.label), options: q.options.map((o) => ({ ...o, label: fixSpelling(o.label) })) })),
  },
  sourceFormulas: advisor.sourceFormulas,
  reviewNotes: [FORMULA_DECISION_NOTE, ...(ADVISOR_NOTES[advisor.key] ?? []).map((note) => `مرجع تاريخي: ${note}`)],
}));

const REFERENCE_TOOLS: SeedTool[] = [
  {
    key: 'entity-comparison',
    page: 'references',
    kind: 'entity_comparison',
    title: WORKBOOK_COMPARISON.title,
    description: WORKBOOK_COMPARISON.subtitle,
    icon: 'corporate_fare',
    texts: { criterionHeader: WORKBOOK_COMPARISON.criterionHeader },
    config: {
      columns: [...WORKBOOK_COMPARISON.columns],
      rows: WORKBOOK_COMPARISON.rows.map((row, index) => ({ id: `r${index + 1}`, criterion: row.criterion, values: [...row.values] })),
    },
    sourceFormulas: {},
    reviewNotes: ['محتوى ثابت في الملف (بدون معادلات). صف الأتعاب يطابق أتعاب التأسيس في معادلة قسم التأسيس.'],
  },
  {
    key: 'tax-calendar',
    page: 'references',
    kind: 'tax_calendar',
    title: WORKBOOK_CALENDAR.title,
    description: WORKBOOK_CALENDAR.subtitle,
    icon: 'schedule',
    texts: {
      obligationHeader: WORKBOOK_CALENDAR.headers.obligation,
      deadlineHeader: WORKBOOK_CALENDAR.headers.deadline,
      detailsHeader: WORKBOOK_CALENDAR.headers.details,
    },
    config: { entries: WORKBOOK_CALENDAR.entries.map((entry, index) => ({ id: `e${index + 1}`, ...entry })) },
    sourceFormulas: {},
    reviewNotes: ['محتوى ثابت في الملف (بدون معادلات).'],
  },
];

/** Display order inside each page = order in this list. */
export const SEED_TOOLS: SeedTool[] = [...TAX_TOOLS, SITUATION_TOOL, ...ADVISOR_TOOLS, ...REFERENCE_TOOLS];

export const seedTool = (key: string) => SEED_TOOLS.find((tool) => tool.key === key);

/** The workbook's two sources for every combination of an advisor's answers. */
export function seedOutcomes(toolKey: string) {
  const advisor = WORKBOOK_ADVISORS.find((entry) => entry.key === toolKey);
  if (!advisor) return [];
  return advisor.outcomes.map((outcome) => ({
    answers: { ...outcome.answers },
    tableRow: outcome.tableRow,
    values: (['recommendation', 'fee', 'documents'] as const).map((field, index) => ({
      field,
      formula: fixSpelling(WORKBOOK_TEXTS[outcome.formula[index] ?? -1] ?? ''),
      table: fixSpelling(WORKBOOK_TEXTS[outcome.table[index] ?? -1] ?? ''),
    })),
  }));
}
