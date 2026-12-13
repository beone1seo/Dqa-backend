import { ApiError } from '../../utils/ApiError.js';
import { isDuplicateKey } from '../notifications/notification.publisher.js';
import { CONTACT_LIMITS, CONTACT_TOPIC_LABELS, CONTACT_TOPICS, SOCIAL_ICONS } from './contact.constants.js';
import { CONTACT_SETTINGS_KEY, ContactSettingsModel, type ContactSettings } from './contact.model.js';
import { telHref, whatsappDigits, type UpdateContactSettingsInput } from './contact.validation.js';

/** Office contact details and social links: one document, edited and saved as a whole. */

const load = async () => (await ContactSettingsModel.findOne({ key: CONTACT_SETTINGS_KEY }).lean()) as ContactSettings | null;

type Channel = { _id: { toString(): string }; label?: string | null; value: string; isVisible?: boolean | null };

/**
 * GET /api/contact (website and app): visible channels and links only, in the Dashboard order, with
 * the ready-to-open `href` of each, plus the subjects of the contact form.
 */
export async function getPublicContact() {
  const doc = await load();
  const visible = (list: unknown, href: (value: string) => string) =>
    ((list ?? []) as Channel[])
      .filter((item) => item.isVisible !== false)
      .map((item) => ({ id: item._id.toString(), label: item.label ?? '', value: item.value, href: href(item.value) }));
  const address = doc?.address;
  return {
    phones: visible(doc?.phones, telHref),
    whatsapp: visible(doc?.whatsapp, (value) => `https://wa.me/${whatsappDigits(value) ?? ''}`),
    emails: visible(doc?.emails, (value) => `mailto:${value}`),
    address: address?.text && address.isVisible !== false ? { text: address.text, mapUrl: address.mapUrl || null } : null,
    socialLinks: (doc?.socialLinks ?? [])
      .filter((item) => item.isVisible !== false)
      .map((item) => ({ id: item._id.toString(), label: item.label, icon: item.icon, url: item.url })),
    // 'service' is chosen through a service, not as a subject of its own.
    topics: CONTACT_TOPICS.filter((topic) => topic !== 'service').map((value) => ({ value, label: CONTACT_TOPIC_LABELS[value] })),
  };
}

const adminView = (doc: ContactSettings | null) => {
  const channel = (item: Channel) => ({ id: item._id.toString(), label: item.label ?? '', value: item.value, isVisible: item.isVisible !== false });
  return {
    settings: {
      revision: doc?.revision ?? 0,
      emails: ((doc?.emails ?? []) as Channel[]).map(channel),
      phones: ((doc?.phones ?? []) as Channel[]).map(channel),
      whatsapp: ((doc?.whatsapp ?? []) as Channel[]).map(channel),
      address: { text: doc?.address?.text ?? '', mapUrl: doc?.address?.mapUrl ?? '', isVisible: doc?.address?.isVisible !== false },
      socialLinks: (doc?.socialLinks ?? []).map((item) => ({ id: item._id.toString(), label: item.label, icon: item.icon, url: item.url, isVisible: item.isVisible !== false })),
      updatedAt: doc?.updatedAt ? doc.updatedAt.toISOString() : null,
    },
    socialIcons: SOCIAL_ICONS,
    limits: CONTACT_LIMITS,
  };
};

export const getAdminContactSettings = async () => adminView(await load());

const changedMeanwhile = () =>
  ApiError.conflict('قام مدير آخر بتعديل بيانات التواصل للتو، حدّث الصفحة ثم أعد التعديل', { code: 'CONTACT_SETTINGS_CHANGED' });

export async function updateContactSettings({ expectedRevision, ...input }: UpdateContactSettingsInput) {
  const updated = await ContactSettingsModel.findOneAndUpdate(
    { key: CONTACT_SETTINGS_KEY, revision: expectedRevision },
    { $set: input, $inc: { revision: 1 } },
    { returnDocument: 'after', runValidators: true },
  ).lean();
  if (updated) return adminView(updated as ContactSettings);
  if (expectedRevision !== 0) throw changedMeanwhile();
  try {
    // First save: the unique key makes two simultaneous first saves safe.
    const created = await ContactSettingsModel.create({ key: CONTACT_SETTINGS_KEY, ...input, revision: 1 });
    return adminView(created.toObject() as ContactSettings);
  } catch (error) {
    if (isDuplicateKey(error)) throw changedMeanwhile();
    throw error;
  }
}
