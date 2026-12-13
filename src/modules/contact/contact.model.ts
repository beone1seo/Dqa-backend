import { model, Schema, type InferSchemaType, type Types } from 'mongoose';
import { nextSequence } from '../reviews/review-request.model.js';
import { CONTACT_STATUSES, CONTACT_TOPICS, REPLY_DESTINATIONS, SOCIAL_ICONS } from './contact.constants.js';

/**
 * "تواصل معانا":
 *  - contact_settings: the office contact details and social links (one document, key "contact"),
 *    managed in the Dashboard. Nothing of it is bundled in the clients and nothing is invented:
 *    a channel exists only after an admin adds it.
 *  - contact_messages: one document per contact form submission, with its conversation embedded
 *    (always read as a whole). `owner` is the signed-in account; null = sent by a guest.
 */

const channelSchema = new Schema(
  {
    /** Optional name shown next to the value ("المبيعات"). */
    label: { type: String, trim: true, maxlength: 60, default: '' },
    value: { type: String, required: true, trim: true, maxlength: 254 },
    isVisible: { type: Boolean, default: true },
  },
  { _id: true, strict: 'throw' },
);

const socialLinkSchema = new Schema(
  {
    label: { type: String, required: true, trim: true, maxlength: 60 },
    icon: { type: String, enum: SOCIAL_ICONS, required: true },
    url: { type: String, required: true, trim: true, maxlength: 500 },
    isVisible: { type: Boolean, default: true },
  },
  { _id: true, strict: 'throw' },
);

const contactSettingsSchema = new Schema(
  {
    key: { type: String, required: true },
    emails: { type: [channelSchema], default: [] },
    phones: { type: [channelSchema], default: [] },
    whatsapp: { type: [channelSchema], default: [] },
    address: {
      type: new Schema(
        {
          text: { type: String, trim: true, maxlength: 300, default: '' },
          mapUrl: { type: String, trim: true, maxlength: 500, default: '' },
          isVisible: { type: Boolean, default: true },
        },
        { _id: false, strict: 'throw' },
      ),
      default: () => ({}),
    },
    /** Order of this array = display order. */
    socialLinks: { type: [socialLinkSchema], default: [] },
    /** Grows with every save: two admins never silently overwrite each other. */
    revision: { type: Number, required: true, default: 0 },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'contact_settings' },
);
contactSettingsSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });

export type ContactSettings = InferSchemaType<typeof contactSettingsSchema> & { _id: Types.ObjectId; updatedAt: Date };
export const ContactSettingsModel = model('ContactSettings', contactSettingsSchema);
export const CONTACT_SETTINGS_KEY = 'contact';

const conversationMessageSchema = new Schema(
  {
    author: { type: String, enum: ['customer', 'admin'], required: true },
    /** Admin who wrote the reply (Dashboard only, never sent to customers). */
    admin: { type: Schema.Types.ObjectId, ref: 'User' },
    body: { type: String, required: true, maxlength: 3000 },
    /** Admin replies: where the customer is sent. `label` is the text of the button. */
    destination: {
      type: new Schema(
        {
          screen: { type: String, enum: REPLY_DESTINATIONS, required: true },
          params: { type: Map, of: String, default: undefined },
          label: { type: String, required: true, maxlength: 200 },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
    },
    /** Replies to guests: whether the reply was emailed ('none' = no address or email not configured). */
    emailDelivery: { type: String, enum: ['sent', 'failed', 'none'] },
    createdAt: { type: Date, required: true },
  },
  { _id: true, strict: 'throw' },
);

const contactMessageSchema = new Schema(
  {
    /** Reference shown to the customer and the team ("MSG-2026-00012"). */
    number: { type: String, required: true, immutable: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', default: null, immutable: true },
    /** Chosen by the client per submission: a retry never creates a second message. */
    clientKey: { type: String, required: true, immutable: true, maxlength: 64 },
    name: { type: String, required: true, maxlength: 100 },
    phone: { type: String, required: true, maxlength: 20 },
    email: { type: String, maxlength: 254 },
    topic: { type: String, enum: CONTACT_TOPICS, required: true },
    /** The requested service as it was when the message was sent. */
    service: {
      type: new Schema({ id: { type: Schema.Types.ObjectId, required: true }, title: { type: String, required: true }, path: { type: String, default: '' } }, { _id: false }),
      default: undefined,
    },
    platform: { type: String, enum: ['web', 'mobile'], required: true },
    status: { type: String, enum: CONTACT_STATUSES, required: true, default: 'new' },
    /** Who wrote last: 'customer' = waiting for DQA. */
    lastAuthor: { type: String, enum: ['customer', 'admin'], required: true },
    lastMessageAt: { type: Date, required: true },
    messages: { type: [conversationMessageSchema], default: [] },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'contact_messages' },
);
contactMessageSchema.index({ number: 1 }, { unique: true, name: 'uniq_number' });
contactMessageSchema.index({ owner: 1, clientKey: 1 }, { unique: true, name: 'uniq_owner_client_key' });
contactMessageSchema.index({ owner: 1, lastMessageAt: -1 }, { name: 'by_owner' });
contactMessageSchema.index({ status: 1, lastMessageAt: -1 }, { name: 'by_status' });
contactMessageSchema.index({ lastMessageAt: -1 }, { name: 'by_activity' });

export type ContactMessage = InferSchemaType<typeof contactMessageSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const ContactMessageModel = model('ContactMessage', contactMessageSchema);

export async function nextContactNumber(at = new Date()): Promise<string> {
  return `MSG-${at.getFullYear()}-${String(await nextSequence('contact_message')).padStart(5, '0')}`;
}
