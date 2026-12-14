import { model, Schema, type InferSchemaType, type Types } from 'mongoose';
import { createLogger, serializeError } from '../../utils/logger.js';
import { SEO_LIMITS, TWITTER_CARDS, type TwitterCard } from './seo.model.js';

/**
 * Original default SEO of the website's built-in pages, kept apart from the admins' custom values
 * (seo_pages) so "عودة للوضع الافتراضي" can always bring them back, after any number of edits.
 *
 * The list below is the seed: each entry is copied once into the `seo_defaults` collection
 * ($setOnInsert, never overwritten), and that stored copy is what the website and the Dashboard use.
 * Content pages (من نحن, the legal documents, custom pages) take their address from the page's slug;
 * pages without a predefined entry (custom content pages) get system-generated defaults from their
 * name and content (content.service listContentPagesForSeo).
 */

export const SITE_NAME = 'دقة للحلول المالية والمراجعة';
export const SITE_DESCRIPTION =
  'مكتب دقة للمحاسبة والمراجعة والاستشارات المالية والضريبية والقانونية: تأسيس الشركات، الإقرارات الضريبية، القوائم المالية ومتابعة الالتزامات.';

export const SEO_GROUPS = ['main', 'services', 'legal', 'pages', 'account', 'custom'] as const;
export type SeoGroup = (typeof SEO_GROUPS)[number];

/** Every SEO value a page can have; '' = not set (falls back further). */
export interface SeoValues {
  metaTitle: string;
  metaDescription: string;
  keywords: string;
  canonicalUrl: string;
  robotsIndex: boolean;
  robotsFollow: boolean;
  ogTitle: string;
  ogDescription: string;
  ogImageUrl: string;
  twitterCard: TwitterCard;
  twitterTitle: string;
  twitterDescription: string;
  twitterImageUrl: string;
}

export const EMPTY_SEO_VALUES: SeoValues = Object.freeze({
  metaTitle: '',
  metaDescription: '',
  keywords: '',
  canonicalUrl: '',
  robotsIndex: true,
  robotsFollow: true,
  ogTitle: '',
  ogDescription: '',
  ogImageUrl: '',
  twitterCard: 'summary_large_image',
  twitterTitle: '',
  twitterDescription: '',
  twitterImageUrl: '',
}) as SeoValues;

interface BuiltInSeoPage {
  key: string;
  /** Route pattern; content pages ("contentPage") use their current slug instead. */
  path: string;
  group: SeoGroup;
  label: string;
  note?: string;
  contentPage?: boolean;
  defaults: Partial<SeoValues>;
}

/** The website's built-in pages (formerly the website's seo-pages.js) with their original defaults. */
export const BUILT_IN_SEO_PAGES: readonly BuiltInSeoPage[] = [
  { key: 'home', path: '/', group: 'main', label: 'الرئيسية', defaults: { metaTitle: SITE_NAME, metaDescription: SITE_DESCRIPTION } },
  { key: 'about', path: '/about', group: 'main', label: 'من نحن', contentPage: true, defaults: { metaTitle: 'من نحن', metaDescription: SITE_DESCRIPTION } },
  {
    key: 'services',
    path: '/services',
    group: 'services',
    label: 'جميع الخدمات',
    defaults: { metaTitle: 'جميع الخدمات', metaDescription: 'تعرّف على كل خدمات دقة المحاسبية والضريبية والقانونية واختر الخدمة المناسبة لشركتك.' },
  },
  {
    key: 'service-detail',
    path: '/services/*',
    group: 'services',
    label: 'صفحات الخدمات والخدمات الفرعية',
    note: 'تنطبق على كل صفحات الخدمات. عنوان ووصف كل خدمة يأتيان من إدارة الخدمات، وهذه القيم تُستخدم لما لا تحدده الخدمة.',
    defaults: { metaTitle: 'خدماتنا', metaDescription: SITE_DESCRIPTION },
  },
  {
    key: 'health-check',
    path: '/health-check',
    group: 'services',
    label: 'الفحص السريع',
    defaults: { metaTitle: 'الفحص السريع', metaDescription: 'جاوب على أسئلة بسيطة وسيرشح لك نظام دقة الخدمة والإجراء المناسب لشركتك.' },
  },
  {
    key: 'pricing',
    path: '/pricing',
    group: 'main',
    label: 'أسعارنا',
    defaults: {
      metaTitle: 'أسعارنا',
      metaDescription: 'الأسعار الاسترشادية لخدمات مكتب دقة: تأسيس الشركات، الباقات الشهرية، الإقرارات الضريبية، الميزانيات، الفحص الضريبي والتأمينات.',
    },
  },
  {
    key: 'articles',
    path: '/articles',
    group: 'main',
    label: 'المقالات',
    note: 'صفحة قائمة المقالات. لكل مقال إعدادات SEO خاصة به في قسم المقالات.',
    defaults: {
      metaTitle: 'المقالات',
      metaDescription: 'مقالات دقة للحلول المالية والمراجعة: شروحات ونصائح في المحاسبة والضرائب والتأمينات وتأسيس الشركات.',
    },
  },
  {
    key: 'calculator',
    path: '/calculator',
    group: 'main',
    label: 'الآلة الحاسبة',
    defaults: {
      metaTitle: 'الآلة الحاسبة',
      metaDescription: 'الحاسبات الضريبية والمستشار المالي والمراجع المالية والضريبية من مكتب دقة للحلول المالية والمراجعة.',
    },
  },
  {
    key: 'calculator-pages',
    path: '/calculator/*',
    group: 'main',
    label: 'صفحات الآلة الحاسبة',
    note: 'تنطبق على صفحات الحاسبات الضريبية والمستشار المالي والمراجع.',
    defaults: { metaTitle: 'الآلة الحاسبة', metaDescription: 'الحاسبات الضريبية والمستشار المالي والمراجع المالية والضريبية من مكتب دقة.' },
  },
  {
    key: 'contact',
    path: '/contact',
    group: 'main',
    label: 'تواصل معانا',
    defaults: {
      metaTitle: 'تواصل معانا',
      metaDescription: 'تواصل مع مكتب دقة للمحاسبة والمراجعة: اتصل بنا، راسلنا على واتساب أو البريد الإلكتروني، أو ابعتلنا استفسارك واحجز استشارتك.',
    },
  },
  {
    key: 'terms',
    path: '/terms',
    group: 'legal',
    label: 'الشروط والأحكام',
    contentPage: true,
    defaults: { metaTitle: 'الشروط والأحكام', metaDescription: 'شروط وأحكام استخدام موقع وتطبيق دقة.' },
  },
  {
    key: 'privacy',
    path: '/privacy',
    group: 'legal',
    label: 'سياسة الخصوصية',
    contentPage: true,
    defaults: { metaTitle: 'سياسة الخصوصية', metaDescription: 'كيف تجمع دقة بياناتك وتستخدمها وتحميها.' },
  },
  { key: 'login', path: '/login', group: 'account', label: 'تسجيل الدخول', defaults: { metaTitle: 'تسجيل الدخول', metaDescription: SITE_DESCRIPTION, robotsIndex: false } },
  { key: 'register', path: '/register', group: 'account', label: 'إنشاء حساب', defaults: { metaTitle: 'إنشاء حساب', metaDescription: SITE_DESCRIPTION, robotsIndex: false } },
  {
    key: 'forgot-password',
    path: '/forgot-password',
    group: 'account',
    label: 'نسيت كلمة المرور',
    defaults: { metaTitle: 'نسيت كلمة المرور', metaDescription: SITE_DESCRIPTION, robotsIndex: false, robotsFollow: false },
  },
  {
    key: 'notifications',
    path: '/notifications',
    group: 'account',
    label: 'الإشعارات',
    defaults: { metaTitle: 'الإشعارات', metaDescription: SITE_DESCRIPTION, robotsIndex: false, robotsFollow: false },
  },
];

const valuesSchema = new Schema(
  {
    metaTitle: { type: String, default: '', maxlength: SEO_LIMITS.metaTitle },
    metaDescription: { type: String, default: '', maxlength: SEO_LIMITS.metaDescription },
    keywords: { type: String, default: '', maxlength: SEO_LIMITS.keywords },
    canonicalUrl: { type: String, default: '', maxlength: SEO_LIMITS.url },
    robotsIndex: { type: Boolean, default: true },
    robotsFollow: { type: Boolean, default: true },
    ogTitle: { type: String, default: '', maxlength: SEO_LIMITS.ogTitle },
    ogDescription: { type: String, default: '', maxlength: SEO_LIMITS.ogDescription },
    ogImageUrl: { type: String, default: '', maxlength: SEO_LIMITS.url },
    twitterCard: { type: String, enum: TWITTER_CARDS, default: 'summary_large_image' },
    twitterTitle: { type: String, default: '', maxlength: SEO_LIMITS.twitterTitle },
    twitterDescription: { type: String, default: '', maxlength: SEO_LIMITS.twitterDescription },
    twitterImageUrl: { type: String, default: '', maxlength: SEO_LIMITS.url },
  },
  { _id: false, strict: 'throw' },
);

/** Stored original defaults of a built-in page (written once, read-only afterwards). */
const seoDefaultSchema = new Schema(
  {
    key: { type: String, required: true, maxlength: 60 },
    path: { type: String, required: true, maxlength: SEO_LIMITS.path },
    group: { type: String, enum: SEO_GROUPS, required: true },
    label: { type: String, default: '', maxlength: SEO_LIMITS.label },
    note: { type: String, default: '', maxlength: 400 },
    contentPage: { type: Boolean, default: false },
    defaults: { type: valuesSchema, required: true },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'seo_defaults' },
);
seoDefaultSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });

export type SeoDefault = InferSchemaType<typeof seoDefaultSchema> & { _id: Types.ObjectId };
export const SeoDefaultModel = model('SeoDefault', seoDefaultSchema);

/** Copies each built-in page's defaults once. Existing entries are never changed. */
export async function ensureSeoDefaults(): Promise<string[]> {
  const created: string[] = [];
  for (const page of BUILT_IN_SEO_PAGES) {
    const result = await SeoDefaultModel.updateOne(
      { key: page.key },
      {
        $setOnInsert: {
          key: page.key,
          path: page.path,
          group: page.group,
          label: page.label,
          note: page.note ?? '',
          contentPage: page.contentPage === true,
          defaults: { ...EMPTY_SEO_VALUES, ...page.defaults },
        },
      },
      { upsert: true },
    );
    if (result.upsertedCount) created.push(page.key);
  }
  return created;
}

const log = createLogger('seo-defaults');

/** Startup hook: a failure is logged, never fatal (the website then uses generated defaults). */
export async function ensureSeoDefaultsOnStartup(): Promise<void> {
  try {
    const created = await ensureSeoDefaults();
    if (created.length) log.info('Stored the original SEO defaults', { pages: created });
  } catch (error) {
    log.error('Could not store the SEO defaults', { error: serializeError(error) });
  }
}
