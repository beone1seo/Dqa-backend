import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { DEFAULT_SERVICE_ICON } from '../catalog/service-icons.js';
import {
  PRICING_SETTINGS_KEY,
  PricingSectionModel,
  PricingSettingsModel,
  type PricingItem,
  type PricingSection,
  type PricingSettings,
} from './pricing.model.js';
import type { CreateItemInput, CreateSectionInput, UpdateItemInput, UpdatePricingSettingsInput, UpdateSectionInput } from './pricing.validation.js';

/** Limits that keep the page readable and the documents small. */
export const PRICING_LIMITS = { sections: 60, itemsPerSection: 150 } as const;

const SETTINGS_FIELDS = ['badge', 'tagline', 'heading', 'intro', 'note', 'currency', 'ctaTitle', 'ctaText', 'ctaLabel'] as const;
type SettingsView = Record<(typeof SETTINGS_FIELDS)[number], string>;

const settingsView = (doc: Partial<PricingSettings> | null): SettingsView =>
  Object.fromEntries(SETTINGS_FIELDS.map((field) => [field, (doc?.[field] as string | undefined) ?? (field === 'currency' ? 'جنيه مصري' : '')])) as SettingsView;

const itemView = (item: PricingItem) => ({
  id: item._id.toString(),
  title: item.title,
  amount: item.amount,
  period: item.period ?? '',
  badge: item.badge ?? '',
  note: item.note ?? '',
  isActive: item.isActive !== false,
});

const sectionView = (doc: PricingSection, publicOnly: boolean) => {
  const items = (doc.items as PricingItem[]).filter((item) => !publicOnly || item.isActive !== false).map(itemView);
  const view = {
    id: doc._id.toString(),
    title: doc.title,
    shortTitle: doc.shortTitle || doc.title,
    icon: doc.icon || DEFAULT_SERVICE_ICON,
    tone: doc.tone ?? 'orange',
    layout: doc.layout ?? 'list',
    expanded: doc.expanded === true,
    items: publicOnly ? items.map(({ isActive: _isActive, ...item }) => item) : items,
  };
  return publicOnly ? view : { ...view, shortTitle: doc.shortTitle ?? '', isActive: doc.isActive !== false, updatedAt: doc.updatedAt?.toISOString() ?? null };
};

const sortedSections = async () => (await PricingSectionModel.find().sort({ order: 1, createdAt: 1 }).lean()) as unknown as PricingSection[];
const getSettingsDoc = async () => (await PricingSettingsModel.findOne({ key: PRICING_SETTINGS_KEY }).lean()) as PricingSettings | null;

/**
 * GET /api/pricing (website and app): the page texts and the active sections with their active
 * items, in the Dashboard order. Sections with no active item are left out.
 */
export async function getPublicPricing() {
  const [settings, sections] = await Promise.all([getSettingsDoc(), sortedSections()]);
  return {
    settings: settingsView(settings),
    sections: sections
      .filter((section) => section.isActive !== false)
      .map((section) => sectionView(section, true))
      .filter((section) => section.items.length > 0),
  };
}

/** Dashboard: everything, inactive sections and items included. */
export async function getAdminPricing() {
  const [settings, sections] = await Promise.all([getSettingsDoc(), sortedSections()]);
  return { settings: settingsView(settings), sections: sections.map((section) => sectionView(section, false)), limits: PRICING_LIMITS };
}

async function findSection(id: string) {
  const doc = await PricingSectionModel.findById(id);
  if (!doc) throw ApiError.notFound('قسم الأسعار غير موجود', { code: 'PRICING_SECTION_NOT_FOUND' });
  return doc;
}

const adminSection = async (id: string) => {
  const doc = (await PricingSectionModel.findById(id).lean()) as unknown as PricingSection | null;
  if (!doc) throw ApiError.notFound('قسم الأسعار غير موجود', { code: 'PRICING_SECTION_NOT_FOUND' });
  return { section: sectionView(doc, false) };
};

export async function updateSettings(input: UpdatePricingSettingsInput) {
  const doc = await PricingSettingsModel.findOneAndUpdate(
    { key: PRICING_SETTINGS_KEY },
    { $set: input, $setOnInsert: { key: PRICING_SETTINGS_KEY } },
    { upsert: true, new: true, lean: true },
  );
  return { settings: settingsView(doc as PricingSettings) };
}

export async function createSection(input: CreateSectionInput) {
  const count = await PricingSectionModel.countDocuments();
  if (count >= PRICING_LIMITS.sections) {
    throw ApiError.conflict(`لا يمكن إضافة أكثر من ${PRICING_LIMITS.sections} قسم`, { code: 'PRICING_LIMIT' });
  }
  const last = await PricingSectionModel.findOne({}, { order: 1 }).sort({ order: -1 }).lean();
  // Same pattern as updateSection: set() skips the optional fields left undefined (schema defaults apply).
  const created = new PricingSectionModel({ order: (last?.order ?? -1) + 1, items: [] });
  created.set(input);
  await created.save();
  return adminSection(created._id.toString());
}

export async function updateSection(id: string, input: UpdateSectionInput) {
  const doc = await findSection(id);
  doc.set(input);
  await doc.save();
  return adminSection(id);
}

export async function deleteSection(id: string) {
  const doc = await findSection(id);
  await doc.deleteOne();
  return { deleted: true, id };
}

export async function reorderSections(orderedIds: string[]) {
  const docs = await PricingSectionModel.find({}, { _id: 1 }).lean();
  const ids = new Set(docs.map((doc) => doc._id.toString()));
  const unique = new Set(orderedIds);
  if (unique.size !== orderedIds.length || unique.size !== ids.size || orderedIds.some((id) => !ids.has(id))) {
    throw ApiError.validation({ orderedIds: 'قائمة الترتيب لا تطابق الأقسام الحالية، حدّث الصفحة وحاول مرة أخرى' });
  }
  await PricingSectionModel.bulkWrite(
    orderedIds.map((id, order) => ({ updateOne: { filter: { _id: new Types.ObjectId(id) }, update: { $set: { order } } } })),
  );
  return getAdminPricing();
}

const itemNotFound = () => ApiError.notFound('البند غير موجود', { code: 'PRICING_ITEM_NOT_FOUND' });

export async function createItem(sectionId: string, input: CreateItemInput) {
  const doc = await findSection(sectionId);
  if (doc.items.length >= PRICING_LIMITS.itemsPerSection) {
    throw ApiError.conflict(`لا يمكن إضافة أكثر من ${PRICING_LIMITS.itemsPerSection} بند في القسم`, { code: 'PRICING_LIMIT' });
  }
  doc.items.push(input);
  await doc.save();
  return adminSection(sectionId);
}

export async function updateItem(sectionId: string, itemId: string, input: UpdateItemInput) {
  const doc = await findSection(sectionId);
  const item = doc.items.id(itemId);
  if (!item) throw itemNotFound();
  item.set(input);
  await doc.save();
  return adminSection(sectionId);
}

export async function deleteItem(sectionId: string, itemId: string) {
  const doc = await findSection(sectionId);
  const item = doc.items.id(itemId);
  if (!item) throw itemNotFound();
  item.deleteOne();
  await doc.save();
  return adminSection(sectionId);
}

export async function reorderItems(sectionId: string, orderedIds: string[]) {
  const doc = await findSection(sectionId);
  const current = doc.items.map((item) => item._id.toString());
  const unique = new Set(orderedIds);
  if (unique.size !== orderedIds.length || unique.size !== current.length || orderedIds.some((id) => !current.includes(id))) {
    throw ApiError.validation({ orderedIds: 'قائمة الترتيب لا تطابق البنود الحالية، حدّث الصفحة وحاول مرة أخرى' });
  }
  const byId = new Map(doc.items.map((item) => [item._id.toString(), item.toObject()]));
  doc.set('items', orderedIds.map((id) => byId.get(id)));
  await doc.save();
  return adminSection(sectionId);
}
