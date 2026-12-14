import { model, Schema, type InferSchemaType, type Types } from 'mongoose';
import { NOTIFICATION_DESTINATIONS } from './notification-destinations.js';

/** Review request events (modules/reviews). */
export const REVIEW_NOTIFICATION_TYPES = [
  'review_request_submitted',
  'review_request_under_review',
  'review_request_info_required',
  'review_request_reviewed',
  'review_request_offer_sent',
  'review_request_message',
  'review_request_completed',
  'review_request_customer_replied',
  'review_request_offer_accepted',
  'review_request_offer_rejected',
  'review_request_deliverable_added',
] as const;
export type ReviewNotificationType = (typeof REVIEW_NOTIFICATION_TYPES)[number];

/** Contact form events (modules/contact). */
export const CONTACT_NOTIFICATION_TYPES = ['contact_message_submitted', 'contact_customer_replied', 'contact_reply'] as const;
export type ContactNotificationType = (typeof CONTACT_NOTIFICATION_TYPES)[number];

export const NOTIFICATION_TYPES = [
  'account_created',
  'password_reset',
  'password_changed',
  'new_login',
  'campaign',
  ...REVIEW_NOTIFICATION_TYPES,
  ...CONTACT_NOTIFICATION_TYPES,
  /** Admins: a customer uploaded documents (modules/documents). */
  'documents_uploaded',
  /** An existing account is invited to join the Dashboard administrators (modules/admin-access). */
  'admin_invitation',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_CATEGORIES = ['account', 'security', 'announcement', 'review', 'contact', 'document'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** Platform an event came from, shown to the user as safe context ("from the website"). */
export const EVENT_PLATFORMS = ['web', 'mobile'] as const;
export type InboxPlatform = (typeof EVENT_PLATFORMS)[number];

const destinationSchema = new Schema(
  {
    screen: { type: String, enum: NOTIFICATION_DESTINATIONS, required: true },
    /** Safe navigation parameters only (ids, slug paths, a validated https link; never secrets). */
    params: { type: Map, of: String, default: undefined },
  },
  { _id: false, strict: 'throw' },
);

/**
 * One entry of a user's in-app notification inbox (the website and the mobile app).
 *
 *  - Always stored, whatever the push permission / preference: push is only an extra channel.
 *  - `eventKey` identifies the event that produced it (e.g. "login:<sessionId>", "campaign:<id>");
 *    the unique (user, eventKey) index makes processing idempotent, so a retried or replayed event
 *    never creates a second notification.
 *  - `platforms`: inboxes it appears in. Missing (every account notification) = both the website
 *    and the app; admin campaigns may target one platform only.
 *  - `destination` is a stable, allow-listed screen identifier; `appDestination` optionally
 *    overrides it for the mobile app (campaigns with a separate app deep link).
 *  - Never contains passwords, OTPs, reset tokens, device identifiers or other secrets.
 */
const notificationSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    category: { type: String, enum: NOTIFICATION_CATEGORIES, required: true },
    title: { type: String, required: true, maxlength: 120 },
    body: { type: String, required: true, maxlength: 500 },
    destination: { type: destinationSchema, default: null },
    appDestination: { type: destinationSchema, default: undefined },
    /** Extra https link shown with the notification (the map of an appointment). */
    link: {
      type: new Schema({ label: { type: String, required: true, maxlength: 60 }, url: { type: String, required: true, maxlength: 500 } }, { _id: false, strict: 'throw' }),
      default: undefined,
    },
    platforms: { type: [{ type: String, enum: EVENT_PLATFORMS }], default: undefined },
    /** Admin campaign that produced it (campaign notifications only). */
    campaign: { type: Schema.Types.ObjectId, ref: 'NotificationCampaign', default: undefined },
    /** Safe context of the event (platform it came from). */
    context: {
      type: new Schema({ platform: { type: String, enum: EVENT_PLATFORMS } }, { _id: false, strict: 'throw' }),
      default: undefined,
    },
    eventKey: { type: String, required: true, maxlength: 128 },
    readAt: { type: Date, default: null },
    /** Push delivery outcome (diagnostics only; the inbox entry exists regardless). */
    delivery: {
      type: new Schema(
        {
          status: { type: String, enum: ['pending', 'sent', 'skipped', 'failed'], required: true },
          /** Why push was skipped: 'preference' (user disabled push) or 'no-destination'. */
          reason: { type: String, maxlength: 32 },
          /** Push messages accepted by the push services (not a confirmation of display). */
          web: { type: Number, min: 0 },
          expo: { type: Number, min: 0 },
          /** Push messages rejected by the push services or that could not be sent. */
          failed: { type: Number, min: 0 },
          at: { type: Date },
        },
        { _id: false, strict: 'throw' },
      ),
      default: () => ({ status: 'pending' }),
    },
  },
  { timestamps: true, strict: 'throw', versionKey: false },
);

/** Inbox listing (newest first, cursor = _id) and unread counts. */
notificationSchema.index({ user: 1, _id: -1 }, { name: 'by_user_newest' });
notificationSchema.index({ user: 1, readAt: 1 }, { name: 'by_user_read' });
/** Idempotency: one notification per event and user. */
notificationSchema.index({ user: 1, eventKey: 1 }, { unique: true, name: 'uniq_user_event' });
/** Recipients of an admin campaign. */
notificationSchema.index({ campaign: 1 }, { sparse: true, name: 'by_campaign' });

export type Notification = InferSchemaType<typeof notificationSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const NotificationModel = model('Notification', notificationSchema);

/**
 * Notifications shown in the inbox of a platform: those without `platforms` (both) and those
 * that list it. (`$in` with null also matches documents where the field is missing.)
 */
export const visibleOn = (platform: InboxPlatform) => ({ platforms: { $in: [platform, null] } });

/** The only notification representation sent to clients. */
export interface PublicNotification {
  id: string;
  type: NotificationType;
  category: NotificationCategory;
  title: string;
  body: string;
  read: boolean;
  readAt: string | null;
  createdAt: string;
  destination: { screen: string; params: Record<string, string> } | null;
  link: { label: string; url: string } | null;
  context: { platform?: 'web' | 'mobile' } | null;
}

type DestinationLike = { screen: string; params?: unknown } | null | undefined;

/** A hydrated document or a lean object (where Map fields are plain objects). */
interface NotificationLike {
  _id: Types.ObjectId;
  type: string;
  category: string;
  title: string;
  body: string;
  readAt?: Date | null | undefined;
  createdAt: Date;
  destination?: DestinationLike;
  appDestination?: DestinationLike;
  link?: { label: string; url: string } | null | undefined;
  context?: { platform?: string | null | undefined } | null | undefined;
}

function paramsOf(params: unknown): Record<string, string> {
  if (!params) return {};
  if (params instanceof Map) return Object.fromEntries(params) as Record<string, string>;
  return { ...(params as Record<string, string>) };
}

/** `platform`: the client it is sent to (the app gets its own destination when one is set). */
export function toPublicNotification(doc: NotificationLike, platform?: InboxPlatform): PublicNotification {
  const destination = platform === 'mobile' && doc.appDestination ? doc.appDestination : doc.destination;
  return {
    id: doc._id.toString(),
    type: doc.type as NotificationType,
    category: doc.category as NotificationCategory,
    title: doc.title,
    body: doc.body,
    read: Boolean(doc.readAt),
    readAt: doc.readAt ? doc.readAt.toISOString() : null,
    createdAt: doc.createdAt.toISOString(),
    destination: destination ? { screen: destination.screen, params: paramsOf(destination.params) } : null,
    link: doc.link ? { label: doc.link.label, url: doc.link.url } : null,
    context: doc.context?.platform ? { platform: doc.context.platform as 'web' | 'mobile' } : null,
  };
}
