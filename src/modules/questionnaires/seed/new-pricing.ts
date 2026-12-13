import type { PricingLayout, PricingTone } from '../../pricing/pricing.model.js';

/** The four price tables of the reference images, added once to "أسعارنا" (then managed in the Dashboard). */
interface NewPricingSection {
  title: string;
  shortTitle: string;
  icon: string;
  tone: PricingTone;
  layout: PricingLayout;
  expanded: boolean;
  items: { title: string; amount: number }[];
}

export const NEW_PRICING_SECTIONS: NewPricingSection[] = [
  {
    title: 'خدمات الثروة العقارية',
    shortTitle: 'الثروة العقارية',
    icon: 'home',
    tone: 'orange',
    layout: 'list',
    expanded: false,
    items: [
      { title: 'فتح ملف ضريبي لنشاط الثروة العقارية واستخراج البطاقة الضريبية', amount: 2500 },
      { title: 'إعداد وتقديم إقرار ضريبة الثروة العقارية السنوي (قبل 31 مارس)', amount: 2000 },
      { title: 'إعداد مذكرة طعن على نموذج (19) ثروة عقارية وإثبات فترات الخلو وحضور اللجنة', amount: 4500 },
    ],
  },
  {
    title: 'خدمات التصفية، التعاملات الخارجية، والتسعير التحويلي',
    shortTitle: 'التصفية والتسعير التحويلي',
    icon: 'hub',
    tone: 'navy',
    layout: 'list',
    expanded: false,
    items: [
      { title: 'إخطار التوقف المؤقت أو شطب منشأة فردية واستخراج شهادة براءة الذمة', amount: 3500 },
      { title: 'إجراءات تصفية شركة أموال أو أشخاص (وضع تحت التصفية + المركز المالي + المحو النهائي)', amount: 12000 },
      { title: 'فتح التزام وتقديم نموذج (111) تكليف عكسي أو مراجعة ضريبة الاستقطاع من المنبع (20%)', amount: 2500 },
      { title: 'مراجعة عقود الخدمات الأجنبية وتطبيق اتفاقيات تجنب الازدواج الضريبي', amount: 4000 },
      { title: 'إعداد ملفات التسعير التحويلي (الملف المحلي والملف الرئيسي) للشركات والمجموعات', amount: 25000 },
    ],
  },
  {
    title: 'خدمات ضريبة التصرفات العقارية',
    shortTitle: 'التصرفات العقارية',
    icon: 'request_quote',
    tone: 'orange',
    layout: 'list',
    expanded: false,
    items: [
      { title: 'تقديم إخطار التصرفات العقارية (نموذج 16 مكرر) واستخراج إيصال السداد (2.5%)', amount: 2000 },
      { title: 'إعداد مذكرة طعن على تقدير قيمة التصرف العقاري وحضور اللجنة الداخلية', amount: 4500 },
      { title: 'التمثيل أمام لجان الطعن وإنهاء منازعات التصرفات العقارية أو إثبات عدم الاحتراف', amount: 7500 },
    ],
  },
  {
    title: 'خدمات الضريبة العقارية (وفقاً للقانون 3 لسنة 2026)',
    shortTitle: 'الضريبة العقارية',
    icon: 'account_balance',
    tone: 'navy',
    layout: 'list',
    expanded: false,
    items: [
      { title: 'تقديم إقرار الضريبة العقارية (للاستفادة من خصم 10% أو 25% والإعفاء من الأثر الرجعي)', amount: 2000 },
      { title: 'تقديم إقرار مجمّع لعدة عقارات في مأموريات مختلفة أو استخراج شهادة براءة ذمة', amount: 2500 },
      { title: 'إعداد مذكرة طعن على تقدير القيمة الإيجارية (نموذج 3) وحضور لجنة الطعن العقاري', amount: 4500 },
      { title: 'تقديم طلب تصالح وتصفية مديونيات (للاستفادة من سداد 70% وإسقاط مقابل التأخير)', amount: 5000 },
      { title: 'حصر وتقييم أصول مصنع أو منشأة سياحية/فندقية وتقديم الإقرار العقاري', amount: 10000 },
    ],
  },
];
