import { model, Schema, type InferSchemaType, type Types } from 'mongoose';
import { NOTIFICATION_DESTINATIONS } from './notification-destinations.js';

export const NOTIFICATION_TYPES = ['account_created', 'password_reset', 'password_changed', 'new_login'] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_CATEGORIES = ['account', 'security'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** Platform an event came from, shown to the user as safe context ("from the website"). */
export const EVENT_PLATFORMS = ['web', 'mobile'] as const;

/**
 * One entry of a user's in-app notification inbox (shared by the website and the mobile app).
 *
 *  - Always stored, whatever the push permission / preference: push is only an extra channel.
 *  - `eventKey` identifies the event that produced it (e.g. "login:<sessionId>"); the unique
 *    (user, eventKey) index makes event processing idempotent, so a retried or replayed event
 *    never creates a second notification.
 *  - `destination` is a stable, allow-listed screen identifier (never a URL); each client maps it
 *    to its own route (see notification-destinations.ts).
 *  - Never contains passwords, OTPs, reset tokens, device identifiers or other secrets.
 */
const notificationSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    category: { type: String, enum: NOTIFICATION_CATEGORIES, required: true },
    title: { type: String, required: true, maxlength: 120 },
    body: { type: String, required: true, maxlength: 500 },
    destination: {
      type: new Schema(
        {
          screen: { type: String, enum: NOTIFICATION_DESTINATIONS, required: true },
          /** Safe navigation parameters only (ids, never secrets). */
          params: { type: Map, of: String, default: undefined },
        },
        { _id: false, strict: 'throw' },
      ),
      default: null,
    },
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
          web: { type: Number, min: 0 },
          expo: { type: Number, min: 0 },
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

export type Notification = InferSchemaType<typeof notificationSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const NotificationModel = model('Notification', notificationSchema);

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
  context: { platform?: 'web' | 'mobile' } | null;
}

/** A hydrated document or a lean object (where Map fields are plain objects). */
interface NotificationLike {
  _id: Types.ObjectId;
  type: string;
  category: string;
  title: string;
  body: string;
  readAt?: Date | null | undefined;
  createdAt: Date;
  destination?: { screen: string; params?: unknown } | null | undefined;
  context?: { platform?: string | null | undefined } | null | undefined;
}

function paramsOf(params: unknown): Record<string, string> {
  if (!params) return {};
  if (params instanceof Map) return Object.fromEntries(params) as Record<string, string>;
  return { ...(params as Record<string, string>) };
}

export function toPublicNotification(doc: NotificationLike): PublicNotification {
  return {
    id: doc._id.toString(),
    type: doc.type as NotificationType,
    category: doc.category as NotificationCategory,
    title: doc.title,
    body: doc.body,
    read: Boolean(doc.readAt),
    readAt: doc.readAt ? doc.readAt.toISOString() : null,
    createdAt: doc.createdAt.toISOString(),
    destination: doc.destination ? { screen: doc.destination.screen, params: paramsOf(doc.destination.params) } : null,
    context: doc.context?.platform ? { platform: doc.context.platform as 'web' | 'mobile' } : null,
  };
}
