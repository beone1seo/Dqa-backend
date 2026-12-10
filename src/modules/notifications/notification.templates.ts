import type { NotificationDestination } from './notification-destinations.js';
import type { NotificationCategory, NotificationType, ReviewNotificationType } from './notification.model.js';

/** Account events with built-in text (admin campaigns carry their own title and body). */
export type AccountNotificationType = Exclude<NotificationType, 'campaign'>;

export interface NotificationContent {
  category: NotificationCategory;
  title: string;
  body: string;
  destination: NotificationDestination;
  /** Destination parameters (ids only). */
  params?: Record<string, string>;
  /** Inboxes it is shown in (default: website and app). */
  platforms?: ('web' | 'mobile')[];
}

/** Review request notifications: the request reference and who it is for. */
export interface ReviewTemplateContext {
  id: string;
  number: string;
  /** customer: the request owner; admin: the DQA team (website Admin Dashboard). */
  audience: 'customer' | 'admin';
  offerVersion?: number;
  fileKind?: string;
}

export interface TemplateContext {
  /** Platform the event came from (login, password change). */
  platform?: 'web' | 'mobile';
  /** When the event happened. */
  at: Date;
  review?: ReviewTemplateContext;
}

const PLATFORM_LABEL = { web: 'الموقع الإلكتروني', mobile: 'تطبيق الجوال' } as const;

/** Egypt local time, e.g. "٨ ديسمبر ٢٠٢٦، ٣:٤٥ م". */
const formatTime = (date: Date) =>
  new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' }).format(date);

/**
 * User-facing text of each notification type (Arabic). Only safe information: no password, OTP,
 * reset token, IP address or device identifier is ever included.
 */
export function notificationContent(type: AccountNotificationType, ctx: TemplateContext): NotificationContent {
  switch (type) {
    case 'account_created':
      return {
        category: 'account',
        title: 'تم إنشاء حسابك بنجاح',
        body: 'أهلاً بيك في دقة! حسابك جاهز دلوقتي، تقدر تستكشف خدماتنا وتتابع طلباتك بسهولة.',
        destination: 'home',
      };
    case 'password_reset':
      return {
        category: 'security',
        title: 'تمت إعادة تعيين كلمة المرور',
        body: `تمت إعادة تعيين كلمة مرور حسابك بتاريخ ${formatTime(ctx.at)} وتم تسجيل الخروج من جميع الأجهزة. إذا لم تقم بذلك، تواصل معنا فوراً.`,
        destination: 'notifications',
      };
    case 'password_changed':
      return {
        category: 'security',
        title: 'تم تغيير كلمة المرور',
        body: `تم تغيير كلمة مرور حسابك${ctx.platform ? ` من ${PLATFORM_LABEL[ctx.platform]}` : ''} بتاريخ ${formatTime(ctx.at)}، وتم تسجيل الخروج من الأجهزة الأخرى. إذا لم تقم بذلك، تواصل معنا فوراً.`,
        destination: 'notifications',
      };
    case 'new_login':
      return {
        category: 'security',
        title: 'تسجيل دخول جديد',
        body: `تم تسجيل الدخول إلى حسابك${ctx.platform ? ` من ${PLATFORM_LABEL[ctx.platform]}` : ''} بتاريخ ${formatTime(ctx.at)}. إذا لم تكن أنت، غيّر كلمة المرور فوراً.`,
        destination: 'notifications',
      };
    default:
      return reviewContent(type, ctx);
  }
}

/**
 * Review request notifications. Only the request number and generic wording: never message
 * contents, prices, file names or other customer data (push text can show on a lock screen).
 */
function reviewContent(type: ReviewNotificationType, ctx: TemplateContext): NotificationContent {
  const review = ctx.review;
  if (!review) throw new Error('Review notification without review context');
  const ref = `رقم ${review.number}`;
  const customer = (title: string, body: string): NotificationContent => ({
    category: 'review',
    title,
    body,
    destination: 'review-request',
    params: { id: review.id },
  });
  const admin = (title: string, body: string): NotificationContent => ({
    category: 'review',
    title,
    body,
    destination: 'admin-review-request',
    params: { id: review.id },
    platforms: ['web'],
  });

  if (review.audience === 'admin') {
    switch (type) {
      case 'review_request_submitted':
        return admin('طلب مراجعة جديد', `وصل طلب مراجعة مستندات جديد ${ref}.`);
      case 'review_request_customer_replied':
        return admin('رد جديد من العميل', `أرسل العميل رداً أو مستندات إضافية على الطلب ${ref}.`);
      case 'review_request_offer_accepted':
        return admin('العميل وافق على عرض السعر', `وافق العميل على عرض السعر${review.offerVersion ? ` (الإصدار ${review.offerVersion})` : ''} للطلب ${ref}.`);
      case 'review_request_offer_rejected':
        return admin('العميل رفض عرض السعر', `رفض العميل عرض السعر${review.offerVersion ? ` (الإصدار ${review.offerVersion})` : ''} للطلب ${ref}.`);
      default:
        throw new Error(`No admin text for ${type}`);
    }
  }

  switch (type) {
    case 'review_request_submitted':
      return customer('تم استلام طلب المراجعة', `تم استلام طلب مراجعة مستنداتك ${ref}، وسيقوم فريق دقة بمراجعته وإبلاغك بالنتيجة.`);
    case 'review_request_under_review':
      return customer('بدأت مراجعة مستنداتك', `بدأ فريق دقة مراجعة مستنداتك (الطلب ${ref}).`);
    case 'review_request_info_required':
      return customer('مطلوب مستندات أو معلومات إضافية', `نحتاج إلى مستندات أو معلومات إضافية لاستكمال مراجعة طلبك ${ref}.`);
    case 'review_request_reviewed':
      return customer('انتهت مراجعة مستنداتك', `انتهت مراجعة طلبك ${ref}، يمكنك الاطلاع على نتيجة المراجعة.`);
    case 'review_request_offer_sent':
      return customer(
        'عرض سعر لطلبك',
        `تم إرسال عرض السعر الخاص بطلبك ${ref}${review.offerVersion && review.offerVersion > 1 ? ` (الإصدار ${review.offerVersion})` : ''}، يمكنك الاطلاع عليه والرد.`,
      );
    case 'review_request_message':
      return customer('رسالة جديدة من فريق دقة', `لديك رسالة جديدة من فريق دقة بخصوص طلبك ${ref}.`);
    case 'review_request_completed':
      return customer('تم الانتهاء من طلبك', `تم الانتهاء من طلبك ${ref}. شكراً لثقتك في دقة.`);
    case 'review_request_deliverable_added':
      if (review.fileKind === 'review_report') return customer('تقرير المراجعة متاح', `تم إتاحة تقرير المراجعة الخاص بطلبك ${ref}.`);
      if (review.fileKind === 'final_deliverable') return customer('تم تسليم ملفات طلبك', `تم تسليم ملفات طلبك ${ref}، يمكنك عرضها وتحميلها من التطبيق.`);
      return customer('ملف جديد في طلبك', `أضاف فريق دقة ملفاً جديداً إلى طلبك ${ref}.`);
    default:
      throw new Error(`No customer text for ${type}`);
  }
}
