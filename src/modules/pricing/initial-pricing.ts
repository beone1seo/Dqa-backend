import type { PricingLayout, PricingTone } from './pricing.model.js';

/**
 * The original price list (design references dqa_web_pricing_desktop_responsive.html and
 * dqa_pricing.html). Inserted into the database once, on the first start of a database without a
 * price list (pricing-seed.ts); from then on it is managed only in the Dashboard ("إدارة الأسعار").
 * The clients never read this file.
 */

type SeedItem = { title: string; amount: number; period?: string; badge?: string };
type SeedSection = {
  title: string;
  shortTitle: string;
  icon: string;
  tone: PricingTone;
  layout: PricingLayout;
  expanded: boolean;
  items: SeedItem[];
};

export const SEED_PRICING_SETTINGS = {
  badge: 'أسعار استرشادية قابلة للتعديل',
  tagline: 'الأسعار الموضحة هي الحد الأدنى لأتعاب المكتب للملفات البسيطة.',
  heading: 'أسعار خدمات مكتب دقة للحلول المالية والمراجعة',
  intro:
    'تُعد الأسعار التالية الحد الأدنى الاسترشادي لأتعاب المكتب، وتُحدد الأتعاب النهائية بدقة بناءً على حجم الأعمال، وعدد المستندات، وطبيعة النشاط، علمًا بأن الأسعار لا تشمل الرسوم الحكومية أو الضرائب.',
  note: 'ملاحظة: الرسوم الحكومية والمصروفات الرسمية المطلوبة منفصلة تماماً عن الأتعاب المهنية للمكتب.',
  currency: 'جنيه مصري',
  ctaTitle: 'مش لاقي الخدمة اللي بتدور عليها؟',
  ctaText: 'تواصل مع فريق دقة لتحديد الخدمة والتكلفة المناسبة لحالتك.',
  ctaLabel: 'اطلب عرض سعر',
};

const MONTHLY = 'شهريًا';
const YEARLY = 'سنويًا';

export const SEED_PRICING_SECTIONS: SeedSection[] = [
  {
    title: 'تأسيس الشركات والتعديلات القانونية',
    shortTitle: 'تأسيس الشركات',
    icon: 'corporate_fare',
    tone: 'orange',
    layout: 'list',
    expanded: true,
    items: [
      { title: 'تأسيس منشأة فردية أو نشاط مهني', amount: 4000 },
      { title: 'تأسيس شركة شخص واحد (ذ.م.م)', amount: 7000 },
      { title: 'تأسيس شركة ذات مسؤولية محدودة (ذ.م.م)', amount: 8500 },
      { title: 'تأسيس شركة مساهمة مصرية (ش.م.م)', amount: 15000 },
      { title: 'تأسيس أنشطة خاضعة للاستعلام الأمني والموافقات', amount: 12000 },
      { title: 'تعديل عقد شركة (إضافة نشاط / تغيير مقر / مديرين)', amount: 5500 },
      { title: 'زيادة رأس مال الشركة وإعداد تقرير المحاسب القانوني', amount: 10000 },
      { title: 'استخراج سجل مستوردين أو سجل مصدرين', amount: 8500 },
      { title: 'استخراج السجل الصناعي ورخصة التشغيل (التنمية الصناعية)', amount: 15000 },
      { title: 'استخراج التوقيع الإلكتروني والتسجيل بالفاتورة الإلكترونية', amount: 2500 },
    ],
  },
  {
    title: 'الالتزامات الشهرية (باقات الإدارة المحاسبية المستمرة)',
    shortTitle: 'الباقات الشهرية',
    icon: 'calculate',
    tone: 'navy',
    layout: 'cards',
    expanded: true,
    items: [
      { title: 'باقة رواد الأعمال (نشاط مبسط – بدون قيمة مضافة)', amount: 2500, period: MONTHLY },
      { title: 'الباقة الفضية (أقل من 50 فاتورة + قيمة مضافة + مرتبات)', amount: 4500, period: MONTHLY },
      { title: 'الباقة الذهبية (من 50 إلى 300 فاتورة + زيارات + تقارير مالية)', amount: 8500, period: MONTHLY, badge: 'الأكثر طلبًا' },
      { title: 'باقة الإشراف المالي والمراجعة المستمرة (CFO) – أكثر من 300 فاتورة', amount: 15000, period: MONTHLY },
    ],
  },
  {
    title: 'إعداد الإقرارات الضريبية المستقلة',
    shortTitle: 'الإقرارات الضريبية',
    icon: 'receipt_long',
    tone: 'orange',
    layout: 'list',
    expanded: false,
    items: [
      { title: 'إقرار ضريبة القيمة المضافة الشهري (صفري أو حركة بسيطة)', amount: 750, period: MONTHLY },
      { title: 'إدارة منظومة المرتبات الإلكترونية ورفع البيان الشهري', amount: 1250, period: MONTHLY },
      { title: 'إقرار الخصم والتحصيل (نموذج 41) أو المرتبات (نموذج 4) – ربع سنوي', amount: 1250, period: 'ربع سنوي' },
      { title: 'إقرار ضريبة الدخل السنوي (منشأة فردية / نشاط مهني)', amount: 2500, period: YEARLY },
      { title: 'إقرار ضريبة الدخل السنوي (شركة أموال – ذ.م.م / مساهمة)', amount: 6000, period: YEARLY },
    ],
  },
  {
    title: 'مراجعة وإعداد الميزانيات والقوائم المالية',
    shortTitle: 'الميزانيات',
    icon: 'account_balance',
    tone: 'navy',
    layout: 'list',
    expanded: false,
    items: [
      { title: 'اعتماد ميزانية عمومية وقوائم مالية لغرض الضرائب (شركة صغيرة)', amount: 7500 },
      { title: 'إعداد ميزانية معتمدة للبنوك أو المناقصات أو اتحاد المقاولين', amount: 12000 },
      { title: 'تجميع مستندات وبناء القوائم المالية من الصفر (بدون دفاتر)', amount: 18000 },
      { title: 'تقرير محاسب قانوني خاص (تقييم حصص / فض شراكة / تصفية)', amount: 10000 },
    ],
  },
  {
    title: 'الفحص الضريبي وحل المنازعات',
    shortTitle: 'الفحص الضريبي',
    icon: 'fact_check',
    tone: 'orange',
    layout: 'list',
    expanded: false,
    items: [
      { title: 'إعداد وتقديم مذكرة طعن على نموذج (19) أو (15)', amount: 4500 },
      { title: 'فحص كسب عمل أو ضريبة دمغة أو نموذج 41 (للسنة الواحدة)', amount: 5000 },
      { title: 'فحص ضريبي تقديري / ملف صغير (دخل أو قيمة مضافة)', amount: 6000 },
      { title: 'حضور جلسات اللجنة الداخلية وإنهاء المنازعة', amount: 7500 },
      { title: 'التمثيل أمام لجان الطعن الضريبي وإعداد المذكرات القانونية', amount: 12000 },
      { title: 'فحص دفتري متكامل لشركة (للسنة المالية الواحدة)', amount: 18000 },
    ],
  },
  {
    title: 'التأمينات الاجتماعية ومكتب العمل',
    shortTitle: 'التأمينات ومكتب العمل',
    icon: 'verified_user',
    tone: 'navy',
    layout: 'list',
    expanded: false,
    items: [
      { title: 'إدارة ملف تأميني قائم (استمارات 1 و6 ومتابعة شهرية)', amount: 1000, period: MONTHLY },
      { title: 'إعداد وتقديم استمارة 2 السنوية وتحديث الأجور في يناير', amount: 2000, period: YEARLY },
      { title: 'فتح ملف تأميني جديد (منشأة + صاحب عمل + عاملين)', amount: 3000 },
      { title: 'صياغة واعتماد لائحة تنظيم العمل والجزاءات من مكتب العمل', amount: 3500 },
      { title: 'فتح ملف عملية مقاولات واستخراج شهادة إنهاء العملية', amount: 4500 },
      { title: 'تسوية مديونيات تأمينية أو حضور لجنة فحص المنازعات', amount: 5000 },
    ],
  },
];
