import { createLogger, serializeError } from '../../utils/logger.js';
import { CalculatorPageModel, type CalculatorPageKey } from '../calculators/calculator.model.js';
import { SEED_PAGES } from '../calculators/initial-calculators.js';
import { SitePageModel } from './site-page.model.js';
import { SITE_PAGE_KEYS, SITE_PAGE_LIMITS, type SitePageKey } from './site-pages.constants.js';
import { sitePageContentSchema, type SitePageContentInput } from './site-pages.validation.js';

const log = createLogger('site-pages-seed');

const hero = (value: Partial<NonNullable<SitePageContentInput['hero']>> & { title: string }) => ({
  badge: '',
  subtitle: '',
  description: '',
  buttons: [],
  ...value,
});

const CONSULTATION_BUTTON = { id: 'calccontact', label: 'تواصل مع مكتب دقة', target: 'consultation', style: 'primary', icon: 'support_agent' } as const;

/**
 * The texts the website showed before these pages were managed (copied once into the database;
 * the website no longer has them). The calculator pages take their current title and description
 * from "إدارة الآلة الحاسبة" when it already has them.
 */
function initialContent(calculatorPages: Map<string, { title: string; description: string }>): Record<SitePageKey, SitePageContentInput> {
  const calculator = (key: CalculatorPageKey) => {
    const stored = calculatorPages.get(key);
    const seed = SEED_PAGES.find((item) => item.key === key);
    const title = (stored?.title || seed?.title || '').slice(0, SITE_PAGE_LIMITS.heroTitle);
    const text = stored?.description ?? seed?.description ?? '';
    // A longer description than the subtitle allows becomes the header's description paragraph.
    return text.length <= SITE_PAGE_LIMITS.heroSubtitle ? { title, subtitle: text } : { title, description: text.slice(0, SITE_PAGE_LIMITS.heroDescription) };
  };
  return {
    home: {
      hero: hero({
        badge: 'مكتب محاسبة ومراجعة واستشارات مالية وقانونية',
        title: 'حلول مالية ومحاسبية تثق فيها',
        subtitle: 'مع دقة، احصل على خدمات محاسبية وضريبية وقانونية متكاملة تساعدك على إدارة أعمالك، وتنظيم التزاماتك، واتخاذ قراراتك بثقة.',
        buttons: [
          { id: 'homeprimary', label: 'استكشف خدماتنا', target: 'home-services', style: 'primary' },
          { id: 'homecheck', label: 'ابدأ الفحص السريع', target: 'health-check', style: 'secondary', icon: 'fact_check' },
        ],
      }),
      sections: [],
    },
    services: {
      hero: hero({
        title: 'خدمات دقة المتكاملة',
        subtitle: 'اختر الخدمة الرئيسية لعرض كافة الخدمات الفرعية المرتبطة بها والبدء في إجراءاتك مباشرة مع فريق دقة.',
        buttons: [{ id: 'svccheck', label: 'مش متأكد؟ ابدأ الفحص السريع', target: 'health-check', style: 'secondary', icon: 'fact_check' }],
      }),
      sections: [],
    },
    'health-check': { hero: null, sections: [] },
    pricing: { hero: null, sections: [] },
    articles: {
      hero: hero({ title: 'المقالات', subtitle: 'شروحات ونصائح من فريق دقة في المحاسبة والضرائب وإدارة الأعمال.' }),
      sections: [],
    },
    contact: {
      hero: hero({
        badge: 'تواصل مع مكتب دقة',
        title: 'تواصل معانا',
        subtitle: 'فريق دقة جاهز يجاوب على استفساراتك ويساعدك تختار الخدمة المناسبة.',
      }),
      sections: [],
    },
    'calculator-tax': { hero: hero({ ...calculator('tax'), buttons: [CONSULTATION_BUTTON] }), sections: [] },
    'financial-advisor': { hero: hero({ ...calculator('advisor'), buttons: [CONSULTATION_BUTTON] }), sections: [] },
    'financial-references': { hero: hero({ ...calculator('references'), buttons: [CONSULTATION_BUTTON] }), sections: [] },
  };
}

/** Inserts each missing page once (published); existing pages are never changed. */
export async function ensureSitePages(): Promise<string[]> {
  const calculatorDocs = await CalculatorPageModel.find({}, { key: 1, title: 1, description: 1 }).lean();
  const calculatorPages = new Map(calculatorDocs.map((doc) => [doc.key, { title: doc.title, description: doc.description ?? '' }]));
  const contents = initialContent(calculatorPages);
  const created: string[] = [];
  for (const key of SITE_PAGE_KEYS) {
    const result = sitePageContentSchema.safeParse(contents[key]);
    if (!result.success) {
      log.error('Invalid initial content of a website page (not inserted)', { page: key, issues: result.error.issues.slice(0, 5) });
      continue;
    }
    const parsed = result.data;
    const content = { hero: parsed.hero ? JSON.parse(JSON.stringify(parsed.hero)) : null, sections: parsed.sections };
    const now = new Date();
    const write = await SitePageModel.updateOne(
      { key },
      {
        $setOnInsert: {
          key,
          draft: content,
          draftRevision: 1,
          published: content,
          publishedRevision: 1,
          publishedAt: now,
          hasUnpublishedChanges: false,
        },
      },
      { upsert: true },
    );
    if (write.upsertedCount) created.push(key);
  }
  return created;
}

/** Startup hook: a failure is logged, never fatal (the pages answer 404 until it succeeds). */
export async function ensureSitePagesOnStartup(): Promise<void> {
  try {
    const created = await ensureSitePages();
    if (created.length) log.info('Created the managed website pages', { pages: created });
  } catch (error) {
    log.error('Could not create the managed website pages', { error: serializeError(error) });
  }
}
