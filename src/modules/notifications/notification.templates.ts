import type { NotificationDestination } from './notification-destinations.js';
import type { NotificationCategory, NotificationType } from './notification.model.js';

/** Account events with built-in text (admin campaigns carry their own title and body). */
export type AccountNotificationType = Exclude<NotificationType, 'campaign'>;

export interface NotificationContent {
  category: NotificationCategory;
  title: string;
  body: string;
  destination: NotificationDestination;
}

export interface TemplateContext {
  /** Platform the event came from (login, password change). */
  platform?: 'web' | 'mobile';
  /** When the event happened. */
  at: Date;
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
  }
}
