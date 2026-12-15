import { Types } from 'mongoose';
import { UserModel } from '../users/user.model.js';
import { APP_ICON_LABELS, APP_ICONS, type AppIconKey } from './app-icon.constants.js';
import { APP_ICON_SETTINGS_KEY, AppIconSettingsModel } from './app-icon.model.js';
import type { UpdateAppIconInput } from './app-icon.validation.js';

type Stored = { selected?: AppIconKey; active?: boolean; updatedAt?: Date; updatedBy?: Types.ObjectId | null } | null;

/** The icon the app should show: the selected one while active, otherwise the default. */
const effectiveOf = (doc: Stored): AppIconKey => (doc?.active && doc.selected ? doc.selected : 'default');

const read = async () => (await AppIconSettingsModel.findOne({ key: APP_ICON_SETTINGS_KEY }).lean()) as Stored;

/** GET /api/app-icon (the app): which packaged icon to show. */
export async function getPublicAppIcon() {
  const doc = await read();
  return { icon: effectiveOf(doc), updatedAt: doc?.updatedAt?.toISOString?.() ?? null };
}

async function adminView(doc: Stored) {
  const editor = doc?.updatedBy ? ((await UserModel.findById(doc.updatedBy, { firstName: 1, secondName: 1 }).lean()) as { firstName?: string; secondName?: string } | null) : null;
  return {
    selected: doc?.selected ?? 'default',
    active: Boolean(doc?.active),
    effective: effectiveOf(doc),
    icons: APP_ICONS.map((key) => ({ key, label: APP_ICON_LABELS[key] })),
    updatedAt: doc?.updatedAt?.toISOString?.() ?? null,
    updatedBy: editor ? [editor.firstName, editor.secondName].filter(Boolean).join(' ') : null,
  };
}

/** GET /api/admin/app-icon */
export async function getAdminAppIcon() {
  return adminView(await read());
}

/** PUT /api/admin/app-icon: choose the icon and switch it on or off. */
export async function updateAppIcon(input: UpdateAppIconInput, adminId: string) {
  // Activating the default icon means "no seasonal icon": stored as inactive.
  const active = input.selected !== 'default' && input.active;
  const doc = await AppIconSettingsModel.findOneAndUpdate(
    { key: APP_ICON_SETTINGS_KEY },
    { $set: { selected: input.selected, active, updatedBy: new Types.ObjectId(adminId) }, $setOnInsert: { key: APP_ICON_SETTINGS_KEY } },
    { upsert: true, returnDocument: 'after', lean: true },
  );
  return adminView(doc as Stored);
}
