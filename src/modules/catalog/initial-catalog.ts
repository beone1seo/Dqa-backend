/**
 * One-time initial content for the database: the service catalogue and quick health check that
 * the apps used to ship hard-coded (source: "المطلوب لعمل تطبيق موبايل محاسبي.pdf" and the approved
 * designs 12, 13, 14, 16, 17). Imported automatically at server start (catalog-seed.ts) into an
 * EMPTY catalogue, once; after that, the Admin Dashboard is the only source of truth. Neither the
 * public API nor the website / app read this file.
 */

export interface SeedService {
  slug: string;
  title: string;
  listTitle?: string;
  category?: string;
  description: string;
  icon: string;
  subServicesHeading?: string;
  intro?: string;
  bookingAction?: string;
  keywords?: string;
  showOnHome?: boolean;
  children?: SeedService[];
}

const INTRO = 'اختر الخدمة الفرعية المناسبة لوضع شركتك وسنوجّهك عبر الأسئلة اللازمة للوصول للتوصية الدقيقة.';

export const SEED_SERVICES: SeedService[] = [
  {
    slug: 'company-formation',
    category: 'خدمات قانونية',
    title: 'تأسيس الشركات والتعديلات القانونية',
    description: 'نساعدك في تأسيس شركتك واستكمال الإجراءات والتعديلات القانونية اللازمة.',
    icon: 'corporate_fare',
    subServicesHeading: 'الخدمات الفرعية لتأسيس الشركات:',
    intro: INTRO,
    bookingAction: 'احجز مع مكتب دقة',
    keywords: 'تأسيس شركة سجل تجاري تعديل قانوني بطاقة ضريبية مقر',
    showOnHome: true,
    children: [
      { slug: 'new-company', title: 'تأسيس شركة جديدة من الصفر', description: 'تحديد الكيان القانوني الأنسب، شروط المقر، والاستعلام الأمني خطوة بخطوة.', icon: 'rocket_launch' },
      {
        slug: 'amend-company',
        title: 'تعديل شركة قائمة',
        listTitle: 'تعديل عقد شركة قائمة / إضافة نشاط / زيادة رأس مال / تغيير مديرين',
        description: 'إضافة نشاط، دخول أو خروج شريك، زيادة رأس المال، أو تغيير المقر والمديرين.',
        icon: 'edit_document',
      },
      {
        slug: 'licenses-registers',
        title: 'استخراج تراخيص وسجلات خاصة بعد التأسيس',
        description: 'سجل المستوردين والمصدرين، بطاقة الاحتياجات، السجل الصناعي، سجل 14، والـ E-Token.',
        icon: 'verified',
        children: [
          { slug: 'importers-register', title: 'سجل المستوردين', description: 'للاستيراد بغرض الاتجار (قانون 7 لسنة 2017).', icon: 'local_shipping' },
          { slug: 'needs-card', title: 'بطاقة الاحتياجات', description: 'للمصانع والمنشآت التي تستورد مستلزمات إنتاجها فقط.', icon: 'factory' },
          { slug: 'exporters-register', title: 'سجل المصدرين', description: 'القيد في سجل المصدرين للمنشآت الفردية والشركات.', icon: 'trending_up' },
          { slug: 'industrial-register', title: 'السجل الصناعي ورخصة التشغيل', description: 'من هيئة التنمية الصناعية، للمنشآت الفردية والشركات.', icon: 'engineering' },
          { slug: 'agents-register', title: 'سجل الوكلاء والوسطاء التجاريين (سجل س ١٤)', description: 'قيد الوكلاء والوسطاء التجاريين للمنشآت الفردية والشركات.', icon: 'handshake' },
          { slug: 'e-signature', title: 'التوقيع الإلكتروني (E-Token) والفاتورة الإلكترونية', description: 'إصدار الختم الإلكتروني وتفعيل الحساب على بوابة الضرائب.', icon: 'draw' },
        ],
      },
    ],
  },
  {
    slug: 'tax-inspection',
    category: 'خدمات ضريبية',
    title: 'الفحص الضريبي',
    description: 'نراجع موقف شركتك الضريبي ونساعدك على الاستعداد للفحص والتعامل مع الالتزامات.',
    icon: 'fact_check',
    subServicesHeading: 'الخدمات الفرعية للفحص الضريبي:',
    intro: INTRO,
    bookingAction: 'احجز جلسة فحص عاجلة مع مكتب دقة',
    keywords: 'ضريبة ضرائب فحص دخل قيمة مضافة مرتبات كسب عمل دمغة خصم تحصيل نموذج 41 19 15',
    showOnHome: true,
    children: [
      {
        slug: 'income-tax',
        title: 'فحص ضريبة الدخل',
        listTitle: 'فحص ضريبة الدخل (أرباح تجارية وصناعية / مهن حرة)',
        description: 'أرباح تجارية وصناعية ومهن حرة: الشركات، المنشآت الفردية، والتجارة الإلكترونية.',
        icon: 'request_quote',
      },
      { slug: 'vat', title: 'فحص ضريبة القيمة المضافة (VAT)', description: 'السلع والخدمات الخاضعة، ضريبة الجدول، والإعلانات الممولة على المنصات الأجنبية.', icon: 'receipt_long' },
      { slug: 'payroll-tax', title: 'فحص ضريبة المرتبات (كسب العمل)', description: 'الرواتب والحوافز والمكافآت والعمولات ومكافآت أعضاء مجلس الإدارة.', icon: 'payments' },
      { slug: 'stamp-tax', title: 'فحص ضريبة الدمغة', description: 'التسهيلات والقروض البنكية، صرفيات الجهات الحكومية، وثائق التأمين، والعقود.', icon: 'approval' },
      { slug: 'withholding-tax', title: 'فحص الخصم والتحصيل تحت حساب الضريبة (نموذج ٤١)', description: 'تعاملات الشراء والمقاولات والخدمات، أتعاب المهن الحرة، والعمولات والسمسرة.', icon: 'price_check' },
    ],
  },
  {
    slug: 'financial-statements',
    category: 'خدمات محاسبية',
    title: 'إعداد ومراجعة الميزانيات',
    description: 'إعداد ومراجعة القوائم المالية لمساعدتك على فهم الوضع المالي لشركتك.',
    icon: 'account_balance',
    subServicesHeading: 'الخدمات الفرعية لإعداد ومراجعة الميزانيات:',
    intro: INTRO,
    bookingAction: 'اطلب إعداد ومراجعة ميزانيتك الآن مع مكتب دقة',
    keywords: 'ميزانية قوائم مالية مراجعة محاسبة قرض بنك مناقصات مقاولين شركاء أرباح رأس مال',
    showOnHome: true,
    children: [
      { slug: 'tax-statements', title: 'ميزانية بغرض تقديمها للضرائب', description: 'تقديمها لمصلحة الضرائب مع الإقرار الضريبي السنوي.', icon: 'account_balance' },
      { slug: 'bank-financing', title: 'ميزانية بغرض الحصول على تمويل أو قرض بنكي', description: 'تقديمها للبنك للحصول على قرض أو تسهيل ائتماني أو فتح اعتمادات.', icon: 'savings' },
      { slug: 'tenders-contractors', title: 'ميزانية لدخول مناقصات أو اتحاد المقاولين', description: 'دخول مناقصات حكومية أو خاصة، أو تصنيف اتحاد المقاولين.', icon: 'construction' },
      { slug: 'partners-valuation', title: 'تقييم للشركاء / زيادة رأس مال / توزيع أرباح', description: 'تقييم الشركة للشركاء، توزيع الأرباح، زيادة رأس المال، أو فض الشراكة.', icon: 'groups' },
    ],
  },
  {
    slug: 'tax-returns',
    category: 'خدمات ضريبية',
    title: 'الإقرارات الضريبية',
    description: 'إعداد ومراجعة الإقرارات الضريبية ومساعدتك في تقديمها وفق المتطلبات.',
    icon: 'receipt_long',
    subServicesHeading: 'الخدمات الفرعية للإقرارات الضريبية:',
    intro: INTRO,
    bookingAction: 'اطلب إعداد وتقديم إقرارك الضريبي الآن مع مكتب دقة',
    keywords: 'إقرار ضريبي قيمة مضافة دخل مرتبات كسب عمل خصم تحصيل نموذج 41 SAP E-Tax',
    showOnHome: true,
    children: [
      { slug: 'vat-return', title: 'إقرار ضريبة القيمة المضافة (الشهري)', description: 'مطابقة الفواتير الإلكترونية ورفع الإقرار على منظومة SAP أو E-Tax.', icon: 'receipt_long' },
      { slug: 'income-tax-return', title: 'إقرار ضريبة الدخل (السنوي)', description: 'للمنشآت الفردية والمهن الحرة وشركات الأموال وشركات الأشخاص.', icon: 'request_quote' },
      {
        slug: 'payroll-return',
        title: 'ضريبة المرتبات وكسب العمل',
        listTitle: 'ضريبة المرتبات وكسب العمل (ومنظومة توحيد أسس ومعايير الأجور والمرتبات)',
        description: 'منظومة توحيد أسس ومعايير الأجور والمرتبات، السداد الشهري، والإقرارات الربع سنوية والسنوية.',
        icon: 'payments',
      },
      { slug: 'withholding-return', title: 'إقرار الخصم والتحصيل تحت حساب الضريبة (نموذج ٤١)', description: 'الإقرار الربع سنوي للخصم من الموردين ومقدمي الخدمات.', icon: 'price_check' },
    ],
  },
  {
    slug: 'monthly-obligations',
    category: 'خدمات محاسبية',
    title: 'الالتزامات الشهرية والإدارة المحاسبية',
    description: 'متابعة العمليات والالتزامات المحاسبية الشهرية وتنظيم الحسابات.',
    icon: 'calculate',
    subServicesHeading: 'الخدمات الفرعية للالتزامات الشهرية:',
    intro: INTRO,
    bookingAction: 'احصل على عرض سعر لباقة الالتزامات الشهرية من مكتب دقة',
    keywords: 'التزامات شهرية إدارة محاسبية باقة دفاتر فواتير محاسب تجارة إلكترونية مطاعم',
    showOnHome: true,
    children: [
      { slug: 'trade-industry', title: 'نشاط تجاري أو صناعي أو استيراد وتصدير', description: 'باقات الإدارة الشهرية حسب متوسط عدد فواتير البيع والشراء.', icon: 'inventory_2' },
      { slug: 'services-contracting', title: 'نشاط خدمي / استشاري / مقاولات / برمجيات', description: 'تعاملات مع شركات القطاع الخاص (B2B) أو مستخلصات مع جهات حكومية.', icon: 'business_center' },
      {
        slug: 'ecommerce-retail',
        title: 'تجارة إلكترونية / مطاعم وكافيهات / بيع بالتجزئة (B2C)',
        description: 'بيع بالتجزئة للمستهلك النهائي: نقاط البيع (POS) والمتجر الإلكتروني ومنظومة الإيصال الإلكتروني.',
        icon: 'point_of_sale',
      },
    ],
  },
  {
    slug: 'social-insurance',
    category: 'خدمات التأمينات',
    title: 'التأمينات الاجتماعية ومكتب العمل',
    description: 'مساعدتك في متابعة ملفات التأمينات الاجتماعية وإجراءات مكتب العمل.',
    icon: 'health_and_safety',
    subServicesHeading: 'الخدمات الفرعية للتأمينات ومكتب العمل:',
    intro: INTRO,
    bookingAction: 'اطلب إدارة ملف التأمينات ومكتب العمل الآن مع مكتب دقة',
    keywords: 'تأمينات اجتماعية مكتب العمل ملف تأميني عاملين مقاولات لائحة جزاءات',
    showOnHome: true,
    children: [
      { slug: 'new-insurance-file', title: 'تأسيس وفتح ملف تأميني جديد', description: 'منشأة + صاحب عمل + عاملين.', icon: 'person_add' },
      { slug: 'manage-insurance-file', title: 'إدارة ملف تأميني قائم', description: 'تعيين موظفين، استقالات، إقرارات سنوية، وتفعيل الخدمات الإلكترونية.', icon: 'manage_accounts' },
      { slug: 'insurance-issues', title: 'حل مشكلات التأمينات', description: 'مديونيات، فوائد تأخير، تفتيش تأميني، أو منازعات.', icon: 'report' },
      { slug: 'contracting-insurance', title: 'تأمينات المقاولات والتوريدات والعمالة غير المنتظمة', description: 'للمقاولين: نسب الأجور الخاضعة للتأمين حسب طبيعة أعمال المقاولة.', icon: 'engineering' },
      { slug: 'labor-office', title: 'إجراءات مكتب العمل', description: 'لائحة الجزاءات، عقود العمل، وتفتيش العمل.', icon: 'gavel' },
    ],
  },
];

export const SEED_HEALTH_CHECK = {
  settings: {
    title: 'الفحص الصحي السريع',
    badge: '30 ثانية فقط',
    heroTitle: 'خلينا نطمن على شركتك',
    heroText: 'جاوب على كام سؤال بسيط علشان نحدد وضع شركتك ونوجّهك للخدمة المناسبة.',
    emergency: {
      stepLabel: 'حالة عاجلة',
      stepCaption: 'تواصل فوري مع فريق دقة',
      eyebrow: 'استجابة سريعة بدون أسئلة إضافية',
      text: 'فريق دقة جاهز يساعدك في فهم الإخطار وتحديد الخطوة المناسبة.',
      buttonText: 'خلّي فريق دقة يكلمني فوراً',
      action: { type: 'contact' as const, value: '' },
    },
  },
  question: {
    text: 'إيه وضعك الحالي؟',
    hint: 'اختار الوصف الأقرب لحالة شركتك علشان نقدر نوجّهك للحل المناسب.',
    stepLabel: 'الخطوة 1',
    stepCaption: 'تحديد وضع شركتك',
    options: [
      { label: 'لسه ببدأ فكرة مشروع ومحتار أأسس إزاي', description: 'محتاج أعرف أبدأ شركتي بشكل قانوني وسليم.', icon: 'rocket_launch', serviceSlug: 'company-formation' },
      { label: 'عندي شركة شغالة بس قلقان من الغرامات والفحص', description: 'عايز أطمن على الالتزامات الشهرية والموقف الضريبي لشركتي.', icon: 'corporate_fare', serviceSlug: 'monthly-obligations' },
      { label: 'جالي إخطار من الضرائب أو التأمينات ومش عارف أتصرف', description: 'محتاج مساعدة سريعة من فريق دقة للتعامل مع الإخطار.', icon: 'notification_important', serviceSlug: null },
    ],
  },
};
