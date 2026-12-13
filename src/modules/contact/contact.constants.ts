/**
 * "تواصل معانا": shared lists of the contact module (contact details, social links, customer
 * messages). The clients receive the labels they show from the API.
 */

export const CONTACT_STATUSES = ['new', 'in_progress', 'replied'] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];
export const CONTACT_STATUS_LABELS: Record<ContactStatus, string> = {
  new: 'جديدة',
  in_progress: 'قيد المتابعة',
  replied: 'تم الرد',
};

/** What the customer asks for. `service` always carries the requested service. */
export const CONTACT_TOPICS = ['general', 'consultation', 'appointment', 'quote', 'service'] as const;
export type ContactTopic = (typeof CONTACT_TOPICS)[number];
export const CONTACT_TOPIC_LABELS: Record<ContactTopic, string> = {
  general: 'استفسار عام',
  consultation: 'حجز استشارة',
  appointment: 'حجز موعد لزيارة المكتب',
  quote: 'عرض سعر مخصص',
  service: 'طلب خدمة',
};

/** Icons a social link can use. Both clients draw exactly these. */
export const SOCIAL_ICONS = ['facebook', 'instagram', 'linkedin', 'tiktok', 'whatsapp', 'youtube', 'x', 'telegram', 'website'] as const;
export type SocialIcon = (typeof SOCIAL_ICONS)[number];

/**
 * Where an admin reply can send the customer.
 *  - documents-upload:  add a document ("مستنداتي")
 *  - service:           a service page                           (serviceId)
 *  - contact:           the contact form, optionally for a service (serviceId?)
 *  - complete-profile:  the establishment details form
 *  - health-check:      the quick health check
 *  - review-form:       the new review request form (app)         (serviceId?)
 *  - review-request:    one of this customer's review requests (app) (id)
 */
export const REPLY_DESTINATIONS = ['documents-upload', 'service', 'contact', 'complete-profile', 'health-check', 'review-form', 'review-request'] as const;
export type ReplyDestination = (typeof REPLY_DESTINATIONS)[number];
export const REPLY_DESTINATION_LABELS: Record<ReplyDestination, string> = {
  'documents-upload': 'رفع المستندات',
  service: 'صفحة الخدمة',
  contact: 'نموذج طلب خدمة',
  'complete-profile': 'استكمال بيانات المنشأة',
  'health-check': 'الفحص السريع',
  'review-form': 'نموذج طلب مراجعة المستندات',
  'review-request': 'طلب المراجعة',
};
/** Screens that only the mobile app has: the website opens the conversation instead. */
export const APP_ONLY_DESTINATIONS: ReadonlySet<ReplyDestination> = new Set<ReplyDestination>(['review-form', 'review-request']);

export const CONTACT_LIMITS = {
  channelsPerType: 10,
  socialLinks: 20,
  message: 3000,
  /** Messages kept in one conversation. */
  conversationMessages: 300,
} as const;
