import { model, Schema, Types } from 'mongoose';
import { APP_ICONS } from './app-icon.constants.js';

/**
 * The app icon selection: one document (key "app-icon"). `selected` is the icon chosen in the
 * Dashboard and `active` switches it on or off; the app shows `selected` only while `active`,
 * otherwise the default icon.
 */
const appIconSettingsSchema = new Schema(
  {
    key: { type: String, required: true },
    selected: { type: String, enum: APP_ICONS, default: 'default' },
    active: { type: Boolean, default: false },
    updatedBy: { type: Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, versionKey: false },
);
appIconSettingsSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });

export const APP_ICON_SETTINGS_KEY = 'app-icon';
export const AppIconSettingsModel = model('AppIconSettings', appIconSettingsSchema);
