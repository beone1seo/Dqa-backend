import { SERVICE_ICONS } from '../catalog/service-icons.js';

/** Icons an answer may use: the catalogue icons plus the ones of the questionnaire designs (both clients draw them). */
export const FLOW_ICONS = [
  ...SERVICE_ICONS,
  'medical_services',
  'shopping_bag',
  'apartment',
  'storefront',
  'domain',
  'bolt',
  'location_city',
  'home_work',
  'policy',
  'add_business',
  'group_add',
  'flight_takeoff',
  'usb',
  'public',
  'pause_circle',
  'cancel',
  'real_estate_agent',
  'sell',
  'computer',
  'campaign',
  'swap_horiz',
  'percent',
  'quiz',
  'restaurant',
] as const;
export const DEFAULT_OPTION_ICON = 'check_circle';

/**
 * Look of one message box (shown right after an answer, or above the questions):
 *  result = the main outcome (navy), info = neutral facts, warning = important notice,
 *  legal = legal information, duration = expected time, help = what DQA does for the customer.
 */
export const BLOCK_TONES = ['result', 'info', 'warning', 'legal', 'duration', 'help'] as const;
export type BlockTone = (typeof BLOCK_TONES)[number];

/**
 * What an answer leads to, after its instant message:
 *  question = another question, finish = the final step (booking button),
 *  service = the page of another service (its own questionnaire).
 */
export const FLOW_ACTIONS = ['question', 'finish', 'service'] as const;
export type FlowActionType = (typeof FLOW_ACTIONS)[number];

export const FLOW_LIMITS = {
  questionsPerService: 60,
  optionsPerQuestion: 20,
  blocks: 8,
  blockItems: 25,
  blockTitle: 500,
  blockText: 2500,
  blockItem: 1200,
  /** Answers of one submission (a path never visits a question twice). */
  answers: 60,
} as const;

/** Texts used while the admin left the field empty. */
export const FLOW_DEFAULTS = {
  resultTitle: 'النتيجة المناسبة لشركتك',
  resultText: 'يمكنك الآن حجز استشارة مع مكتب دقة لاستكمال الإجراءات وتجهيز المستندات المطلوبة.',
  actionLabel: 'احجز مع مكتب دقة',
  popupTitle: 'تحب فريق مكتب دقة يتواصل معاك إزاي؟',
} as const;

/** What a pricing rule leads to: a price list item, or explicitly no price. */
export const PRICING_RESULT_TYPES = ['price', 'none'] as const;
export type PricingResultType = (typeof PRICING_RESULT_TYPES)[number];

/** Bounds of a flow's "السعر الاسترشادي" rules. */
export const PRICING_LIMITS = { rules: 50, conditionsPerRule: 10, optionsPerCondition: 20 } as const;
