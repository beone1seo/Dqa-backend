import { model, Schema, type InferSchemaType, type Types } from 'mongoose';
import { CAMPAIGN_DESTINATIONS } from './notification-destinations.js';

/**
 * Text limits of a campaign (the inbox entry shares them). The Dashboard reads them from
 * GET /api/admin/notifications/config, so the form and the server always agree.
 */
export const CAMPAIGN_LIMITS = {
  title: { min: 3, max: 120, recommended: 65 },
  body: { min: 3, max: 500, recommended: 180 },
  link: { max: 500 },
} as const;

export const CAMPAIGN_PLATFORMS = ['mobile', 'web', 'both'] as const;
export type CampaignPlatform = (typeof CAMPAIGN_PLATFORMS)[number];

export const CAMPAIGN_AUDIENCES = ['all', 'user'] as const;
export type CampaignAudienceType = (typeof CAMPAIGN_AUDIENCES)[number];

/**
 * draft     saved, editable, nothing sent;
 * queued    "إرسال الإشعار" confirmed, waiting for the background sender;
 * sending   recipients being processed in batches (resumable: `progress.cursor`);
 * sent      every recipient processed;
 * failed    stopped by an error (sending again resumes; recipients already done are skipped).
 */
export const CAMPAIGN_STATUSES = ['draft', 'queued', 'sending', 'sent', 'failed'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

const destinationSchema = new Schema(
  {
    screen: { type: String, enum: CAMPAIGN_DESTINATIONS, required: true },
    /** service: { path: "slug/child" }; link: { url: "https://..." }. */
    params: { type: Map, of: String, default: undefined },
  },
  { _id: false, strict: 'throw' },
);

const channelTallySchema = new Schema(
  {
    accepted: { type: Number, default: 0, min: 0 },
    failed: { type: Number, default: 0, min: 0 },
    unavailable: { type: Number, default: 0, min: 0 },
  },
  { _id: false, strict: 'throw' },
);

/**
 * An admin notification campaign. The recipients' inbox entries are ordinary notifications
 * (type "campaign", eventKey "campaign:<id>"), so a retried or resumed send can never create a
 * second entry for the same user. Statistics are aggregated counters: push results are
 * "accepted" by the push services or "failed"; the services do not confirm display.
 */
const campaignSchema = new Schema(
  {
    title: { type: String, required: true, maxlength: CAMPAIGN_LIMITS.title.max },
    body: { type: String, required: true, maxlength: CAMPAIGN_LIMITS.body.max },
    /** Website destination (also used by the app when no app destination is set). */
    webDestination: { type: destinationSchema, default: null },
    /** Mobile app deep link. */
    appDestination: { type: destinationSchema, default: null },
    platform: { type: String, enum: CAMPAIGN_PLATFORMS, required: true },
    audience: {
      type: new Schema(
        {
          type: { type: String, enum: CAMPAIGN_AUDIENCES, required: true },
          user: { type: Schema.Types.ObjectId, ref: 'User', default: null },
        },
        { _id: false, strict: 'throw' },
      ),
      required: true,
    },
    status: { type: String, enum: CAMPAIGN_STATUSES, default: 'draft' },
    /** Client-generated key of the create request: a retried request returns the same draft. */
    requestKey: { type: String, maxlength: 64, default: undefined },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    sentBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    queuedAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    lastError: { type: String, maxlength: 300, default: null },
    /** Background sender: last processed user id and the lease of the instance working on it. */
    progress: {
      type: new Schema(
        {
          cursor: { type: Schema.Types.ObjectId, default: null },
          leaseUntil: { type: Date, default: null },
        },
        { _id: false, strict: 'throw' },
      ),
      default: () => ({}),
    },
    stats: {
      type: new Schema(
        {
          /** Users processed (in the audience). */
          targeted: { type: Number, default: 0, min: 0 },
          /** Inbox entries created. */
          inboxCreated: { type: Number, default: 0, min: 0 },
          /** Already had this campaign (resumed / retried batch): nothing created or pushed again. */
          duplicates: { type: Number, default: 0, min: 0 },
          /** Users who turned push off: inbox only. */
          pushDisabled: { type: Number, default: 0, min: 0 },
          /** Users without a registered browser / phone on the selected platforms: inbox only. */
          noDevices: { type: Number, default: 0, min: 0 },
          web: { type: channelTallySchema, default: () => ({}) },
          mobile: { type: channelTallySchema, default: () => ({}) },
        },
        { _id: false, strict: 'throw' },
      ),
      default: () => ({}),
    },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'notification_campaigns' },
);

campaignSchema.index({ createdAt: -1, _id: -1 }, { name: 'by_newest' });
campaignSchema.index({ status: 1, queuedAt: 1 }, { name: 'by_status_queue' });
campaignSchema.index({ requestKey: 1 }, { unique: true, sparse: true, name: 'uniq_request_key' });

export type Campaign = InferSchemaType<typeof campaignSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const CampaignModel = model('NotificationCampaign', campaignSchema);
