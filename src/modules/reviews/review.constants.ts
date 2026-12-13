import { ANNUAL_TRANSACTION_VOLUMES } from '../auth/auth.rules.js';

/**
 * Review requests ("طلبات المراجعة"): a customer sends documents for review (the free preliminary
 * review of the requirements PDF, p.24, optionally tied to a service), DQA reviews them, may ask
 * for more, sends custom quotations (versioned) and delivers reports / final files.
 */

// ---------------------------------------------------------------- lifecycle

export const REVIEW_STATUSES = ['submitted', 'under_review', 'info_required', 'reviewed', 'offer_sent', 'accepted', 'rejected', 'completed'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  submitted: 'تم الاستلام',
  under_review: 'قيد المراجعة',
  info_required: 'مطلوب استكمال مستندات أو بيانات',
  reviewed: 'تمت المراجعة',
  offer_sent: 'تم إرسال عرض السعر',
  accepted: 'وافق العميل على العرض',
  rejected: 'رفض العميل العرض',
  completed: 'تم الانتهاء',
};

/**
 * Status changes an admin may make through the status endpoint, by current status. `offer_sent`
 * is reached only by sending a quotation (offers endpoint); `accepted` / `rejected` only by the
 * customer; `submitted` only by the customer's reply to an information request.
 */
export const ADMIN_STATUS_TRANSITIONS: Record<ReviewStatus, readonly ReviewStatus[]> = {
  submitted: ['under_review', 'info_required'],
  under_review: ['info_required', 'reviewed'],
  info_required: ['under_review'],
  reviewed: ['under_review', 'info_required', 'completed'],
  offer_sent: [],
  accepted: ['completed'],
  rejected: [],
  completed: [],
};

/** Statuses from which an admin may send a (new version of a) quotation. */
export const OFFER_ALLOWED_FROM: readonly ReviewStatus[] = ['under_review', 'reviewed', 'offer_sent', 'accepted', 'rejected'];

/** Statuses in which the customer may still add documents to the request. */
/**
 * Statuses in which the request's documents are being actively reviewed: while any request using a
 * document is in one of them, the owner cannot delete that document (409 DOCUMENT_LOCKED). Outside
 * them the document can be deleted again; the request keeps its name in its history.
 */
export const DOCUMENT_LOCKING_STATUSES: readonly ReviewStatus[] = ['under_review'];

export const CUSTOMER_DOCUMENTS_ALLOWED: readonly ReviewStatus[] = ['submitted', 'under_review', 'info_required'];

/** The request is closed: no more customer messages, documents or status changes. */
export const isClosed = (status: ReviewStatus) => status === 'completed';

/** Waiting for DQA (dashboard "needs action"). */
export const AWAITING_DQA: readonly ReviewStatus[] = ['submitted', 'accepted'];
/** Waiting for the customer (app "action required"). */
export const AWAITING_CUSTOMER: readonly ReviewStatus[] = ['info_required', 'offer_sent'];

// ---------------------------------------------------------------- request data

/** How a request was created: the document review form, or the questions of a service. */
export const REQUEST_SOURCES = ['documents', 'questionnaire'] as const;
export type RequestSource = (typeof REQUEST_SOURCES)[number];
export const REQUEST_SOURCE_LABELS: Record<RequestSource, string> = { documents: 'مراجعة مستندات', questionnaire: 'طلب خدمة' };

/** Preferred contact method (PDF p.1 "توقيت التواصل"). */
export const CONTACT_PREFERENCES = ['whatsapp', 'call', 'office'] as const;
export type ContactPreference = (typeof CONTACT_PREFERENCES)[number];
export const CONTACT_PREFERENCE_LABELS: Record<ContactPreference, string> = {
  whatsapp: 'رسالة واتساب',
  call: 'مكالمة تليفونية',
  office: 'حجز ميعاد في المكتب',
};

/** "صفتك في الشركة" (PDF p.23). */
export const COMPANY_ROLES = ['owner', 'finance', 'admin_hr', 'entrepreneur'] as const;
export const COMPANY_ROLE_LABELS: Record<(typeof COMPANY_ROLES)[number], string> = {
  owner: 'صاحب الشركة / الشريك المدير',
  finance: 'مدير مالي / محاسب الشركة',
  admin_hr: 'مدير إداري / موارد بشرية',
  entrepreneur: 'رائد أعمال (تأسيس جديد)',
};

/** "الكيان القانوني الحالي" (PDF p.24). */
export const LEGAL_ENTITIES = ['not_established', 'sole_professional', 'llc', 'jsc', 'partnership'] as const;
export const LEGAL_ENTITY_LABELS: Record<(typeof LEGAL_ENTITIES)[number], string> = {
  not_established: 'لسه مأسستش',
  sole_professional: 'منشأة فردية / نشاط مهني',
  llc: 'شركة ذات مسؤولية محدودة (ذ.م.م) / شخص واحد',
  jsc: 'شركة مساهمة مصرية (ش.م.م)',
  partnership: 'شركة أشخاص (تضامن / توصية)',
};

/** "الوضع المحاسبي الحالي" (PDF p.24). */
export const ACCOUNTING_STATUSES = ['no_accountant', 'internal_accountant', 'change_auditor'] as const;
export const ACCOUNTING_STATUS_LABELS: Record<(typeof ACCOUNTING_STATUSES)[number], string> = {
  no_accountant: 'لا يوجد محاسب حالياً (تأسيس جديد)',
  internal_accountant: 'يوجد محاسب داخلي وأحتاج مراجعة واعتماد',
  change_auditor: 'أرغب في تغيير المحاسب القانوني الحالي',
};

/** Same values as the account's annual transaction volume (registration). */
export const TRANSACTION_VOLUMES = ANNUAL_TRANSACTION_VOLUMES;

/** Limits. */
export const REVIEW_DESCRIPTION_MAX = 2000;
export const REVIEW_MESSAGE_MAX = 3000;
export const REVIEW_MAX_DOCUMENTS = 30;
export const REVIEW_DOCUMENTS_PER_CALL = 20;
export const MAX_OPEN_REQUESTS_PER_USER = 20;

// ---------------------------------------------------------------- DQA files

/** Files DQA uploads to a request. */
export const REVIEW_FILE_KINDS = ['review_report', 'final_deliverable', 'quotation', 'supporting_document', 'other'] as const;
export type ReviewFileKind = (typeof REVIEW_FILE_KINDS)[number];
export const REVIEW_FILE_KIND_LABELS: Record<ReviewFileKind, string> = {
  review_report: 'تقرير المراجعة',
  final_deliverable: 'ملفات التسليم النهائية',
  quotation: 'عرض السعر',
  supporting_document: 'مستند داعم',
  other: 'ملف آخر',
};

// ---------------------------------------------------------------- quotations

export const OFFER_STATUSES = ['sent', 'superseded', 'accepted', 'rejected'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];
export const OFFER_STATUS_LABELS: Record<OfferStatus, string> = {
  sent: 'بانتظار ردك',
  superseded: 'تم استبداله بإصدار أحدث',
  accepted: 'تمت الموافقة',
  rejected: 'تم الرفض',
};
export const OFFER_CURRENCIES = ['EGP'] as const;

// ---------------------------------------------------------------- audit events

export const REVIEW_EVENT_TYPES = [
  'created',
  'documents_added',
  'status_changed',
  'customer_message',
  'admin_message',
  'info_requested',
  'internal_note',
  'offer_sent',
  'offer_accepted',
  'offer_rejected',
  'file_uploaded',
  'file_updated',
  'file_visibility_changed',
  'assigned',
  /** The customer deleted one of the request's documents (allowed outside the active review). */
  'document_removed',
] as const;
export type ReviewEventType = (typeof REVIEW_EVENT_TYPES)[number];

/** Events a customer may see in the request timeline (internal ones are never sent to them). */
export const CUSTOMER_EVENT_TYPES: readonly ReviewEventType[] = [
  'created',
  'documents_added',
  'status_changed',
  'customer_message',
  'admin_message',
  'info_requested',
  'offer_sent',
  'offer_accepted',
  'offer_rejected',
  'file_visibility_changed',
  'document_removed',
];
