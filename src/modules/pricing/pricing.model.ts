import { model, Schema, type InferSchemaType, type Types } from 'mongoose';

/**
 * "أسعارنا": the price list shown on the website (/pricing) and in the mobile app, managed in the
 * Admin Dashboard ("إدارة الأسعار"). Nothing of it is bundled in the clients.
 *
 *  - pricing_sections: one document per section (تأسيس الشركات, الباقات الشهرية, ...) with its
 *    items embedded (a section is always read and reordered as a whole). Inactive sections / items
 *    stay in the Dashboard but are never sent to the public API.
 *  - pricing_settings: the page texts (intro banner, note, bottom call to action, currency label),
 *    one document (key "pricing").
 */

export const PRICING_TONES = ['orange', 'navy'] as const;
export type PricingTone = (typeof PRICING_TONES)[number];

/** "list" = rows (title + price), "cards" = package cards (monthly packages). */
export const PRICING_LAYOUTS = ['list', 'cards'] as const;
export type PricingLayout = (typeof PRICING_LAYOUTS)[number];

const pricingItemSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    /** Price in Egyptian pounds (the currency label comes from the settings). */
    amount: { type: Number, required: true, min: 0 },
    /** Period / unit shown after the price ("شهريًا", "سنويًا", "ربع سنوي"); '' = one-off. */
    period: { type: String, trim: true, maxlength: 40, default: '' },
    /** Optional highlight badge on a package card ("الأكثر طلبًا"). */
    badge: { type: String, trim: true, maxlength: 40, default: '' },
    /** Optional short note under the title. */
    note: { type: String, trim: true, maxlength: 300, default: '' },
    isActive: { type: Boolean, default: true },
  },
  { _id: true, timestamps: false },
);

const pricingSectionSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    /** Short label of the section's filter chip on the website ('' = the title). */
    shortTitle: { type: String, trim: true, maxlength: 60, default: '' },
    icon: { type: String, required: true, default: 'folder_open' },
    tone: { type: String, enum: PRICING_TONES, default: 'orange' },
    layout: { type: String, enum: PRICING_LAYOUTS, default: 'list' },
    /** Opened when the page loads. */
    expanded: { type: Boolean, default: false },
    order: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    /** Order of this array = display order of the items. */
    items: { type: [pricingItemSchema], default: [] },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'pricing_sections' },
);
pricingSectionSchema.index({ order: 1 }, { name: 'by_order' });

export type PricingSection = InferSchemaType<typeof pricingSectionSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export type PricingItem = PricingSection['items'][number] & { _id: Types.ObjectId };

export const PricingSectionModel = model('PricingSection', pricingSectionSchema);

const pricingSettingsSchema = new Schema(
  {
    key: { type: String, required: true },
    badge: { type: String, trim: true, maxlength: 80, default: '' },
    tagline: { type: String, trim: true, maxlength: 160, default: '' },
    heading: { type: String, trim: true, maxlength: 160, default: '' },
    intro: { type: String, trim: true, maxlength: 600, default: '' },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    currency: { type: String, trim: true, maxlength: 30, default: 'جنيه مصري' },
    ctaTitle: { type: String, trim: true, maxlength: 120, default: '' },
    ctaText: { type: String, trim: true, maxlength: 300, default: '' },
    ctaLabel: { type: String, trim: true, maxlength: 60, default: '' },
    /** Set once the original price list was inserted: never inserted again after that. */
    initializedAt: { type: Date, default: null },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'pricing_settings' },
);
pricingSettingsSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });

export type PricingSettings = InferSchemaType<typeof pricingSettingsSchema> & { _id: Types.ObjectId; updatedAt: Date };

export const PricingSettingsModel = model('PricingSettings', pricingSettingsSchema);

export const PRICING_SETTINGS_KEY = 'pricing';
