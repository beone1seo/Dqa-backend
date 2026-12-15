import { model, Schema, type InferSchemaType } from 'mongoose';

export const PUSH_CHANNELS = ['web', 'expo'] as const;
export type PushChannel = (typeof PUSH_CHANNELS)[number];

export const PUSH_PLATFORMS = ['web', 'ios', 'android'] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

/** A subscription not seen for this long is deleted automatically (TTL). */
export const SUBSCRIPTION_RETENTION_DAYS = 180;

const pushSubscriptionSchema = new Schema(
  {
    channel: { type: String, enum: PUSH_CHANNELS, required: true },
    key: { type: String, required: true },
    /** Web Push encryption keys (web channel only). */
    webKeys: {
      type: new Schema({ p256dh: { type: String, required: true }, auth: { type: String, required: true } }, { _id: false, strict: 'throw' }),
      default: null,
    },
    platform: { type: String, enum: PUSH_PLATFORMS, required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    installationId: { type: String, required: true },
    /** Browser-provided expiration of the subscription, when any. */
    expiresAt: { type: Date, default: null },
    lastSeenAt: { type: Date, required: true },
    /** Housekeeping (TTL), pushed forward every time the client re-registers. */
    purgeAt: { type: Date, required: true },
  },
  { timestamps: true, strict: 'throw', versionKey: false },
);

pushSubscriptionSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });
pushSubscriptionSchema.index({ user: 1, channel: 1 }, { name: 'by_user_channel' });
pushSubscriptionSchema.index({ installationId: 1, channel: 1 }, { name: 'by_installation_channel' });
pushSubscriptionSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_purge' });

export type PushSubscription = InferSchemaType<typeof pushSubscriptionSchema>;
export const PushSubscriptionModel = model('PushSubscription', pushSubscriptionSchema);
