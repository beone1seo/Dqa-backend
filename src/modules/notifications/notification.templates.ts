import type { NotificationDestination } from './notification-destinations.js';
import type { ContactNotificationType, NotificationCategory, NotificationType, ReviewNotificationType } from './notification.model.js';

/** Account events with built-in text (admin campaigns carry their own title and body). */
export type AccountNotificationType = Exclude<NotificationType, 'campaign'>;

export interface StoredDestination {
  screen: NotificationDestination;
  params: Record<string, string>;
}

export interface NotificationContent {
  category: NotificationCategory;
  title: string;
  body: string;
  destination: NotificationDestination;
  /** Destination parameters (ids only). */
  params?: Record<string, string>;
  /** Destination in the mobile app, when it differs (a screen only the app has). */
  appDestination?: StoredDestination;
  /** Inboxes it is shown in (default: website and app). */
  platforms?: ('web' | 'mobile')[];
}

/** Review request notifications: the request reference and who it is for. */
export interface ReviewTemplateContext {
  id: string;
  number: string;
  /** customer: the request owner; admin: the DQA team (website Admin Dashboard). */
  audience: 'customer' | 'admin';
  /** Admin notifications name the customer. */
  customerName?: string;
  offerVersion?: number;
  fileKind?: string;
}

/** Contact form notifications: the conversation, what was asked for and who it is for. */
export interface ContactTemplateContext {
  id: string;
  number: string;
  audience: 'customer' | 'admin';
  customerName: string;
  /** The requested service, or the subject of the message. */
  subject: string;
  isServiceRequest: boolean;
  /** Customer replies: page chosen by the admin instead of the conversation (everywhere / app only). */
  destination?: StoredDestination;
  appDestination?: StoredDestination;
}

/** Document uploads: the first document of the batch and its customer. */
export interface DocumentTemplateContext {
  id: string;
  customerName: string;
}

export interface TemplateContext {
  /** Platform the event came from (login, password change). */
  platform?: 'web' | 'mobile';
  /** When the event happened. */
  at: Date;
  review?: ReviewTemplateContext;
  contact?: ContactTemplateContext;
  document?: DocumentTemplateContext;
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
    case 'contact_message_submitted':
    case 'contact_customer_replied':
    case 'contact_reply':
      return contactContent(type, ctx);
    case 'documents_uploaded': {
      if (!ctx.document) throw new Error('Document notification without document context');
      return {
        category: 'document',
        title: 'مستندات جديدة من عميل',
        body: `رفع العميل ${ctx.document.customerName} مستندات جديدة بتاريخ ${formatTime(ctx.at)}.`,
        destination: 'admin-documents',
        params: { id: ctx.document.id },
        platforms: ['web'],
      };
    }
    default:
      return reviewContent(type, ctx);
  }
}

/**
 * Contact form notifications. Admins see who wrote, about what and when; the customer only the
 * message number. The text of the messages is never included (push text can show on a lock screen).
 */
function contactContent(type: ContactNotificationType, ctx: TemplateContext): NotificationContent {
  const contact = ctx.contact;
  if (!contact) throw new Error('Contact notification without contact context');
  const when = formatTime(ctx.at);
  const admin = (title: string, body: string): NotificationContent => ({
    category: 'contact',
    title,
    body,
    destination: 'admin-contact-message',
    params: { id: contact.id },
    platforms: ['web'],
  });
  switch (type) {
    case 'contact_message_submitted':
      return contact.isServiceRequest
        ? admin('طلب خدمة جديد', `طلب العميل ${contact.customerName} خدمة «${contact.subject}» (رقم ${contact.number}) بتاريخ ${when}.`)
        : admin('رسالة تواصل جديدة', `أرسل ${contact.customerName} رسالة جديدة بخصوص «${contact.subject}» (رقم ${contact.number}) بتاريخ ${when}.`);
    case 'contact_customer_replied':
      return admin('رد جديد من عميل', `أرسل العميل ${contact.customerName} رسالة جديدة في المحادثة رقم ${contact.number} بتاريخ ${when}.`);
    case 'contact_reply':
      return {
        category: 'contact',
        title: 'رد جديد من فريق دقة',
        body: `رد فريق دقة على رسالتك رقم ${contact.number}. اضغط لعرض الرد.`,
        destination: contact.destination?.screen ?? 'contact-message',
        params: contact.destination?.params ?? { id: contact.id },
        ...(contact.appDestination && { appDestination: contact.appDestination }),
      };
  }
}

/**
 * Review request notifications. The customer only sees the request number and generic wording:
 * never message contents, prices or file names (push text can show on a lock screen). Admins also
 * see the customer's name and the date.
 */
function reviewContent(type: ReviewNotificationType, ctx: TemplateContext): NotificationContent {
  const review = ctx.review;
  if (!review) throw new Error('Review notification without review context');
  const ref = `رقم ${review.number}`;
  const name = review.customerName ? ` ${review.customerName}` : '';
  const when = `بتاريخ ${formatTime(ctx.at)}`;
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
        return admin('طلب مراجعة جديد', `أرسل العميل${name} طلب مراجعة مستندات جديداً ${ref} ${when}.`);
      case 'review_request_customer_replied':
        return admin('رد جديد من العميل', `أرسل العميل${name} رداً أو مستندات إضافية على الطلب ${ref} ${when}.`);
      case 'review_request_offer_accepted':
        return admin('العميل وافق على عرض السعر', `وافق العميل${name} على عرض السعر${review.offerVersion ? ` (الإصدار ${review.offerVersion})` : ''} للطلب ${ref} ${when}.`);
      case 'review_request_offer_rejected':
        return admin('العميل رفض عرض السعر', `رفض العميل${name} عرض السعر${review.offerVersion ? ` (الإصدار ${review.offerVersion})` : ''} للطلب ${ref} ${when}.`);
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
