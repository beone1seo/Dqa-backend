import { Types } from 'mongoose';
import { PRICING_SETTINGS_KEY, PricingSectionModel, PricingSettingsModel, type PricingSection } from './pricing.model.js';

/**
 * "السعر الاسترشادي": the one place that turns a reference to an "أسعارنا" item into a price a
 * customer may see. Sub-services and questionnaire results only store the item's id; amount,
 * currency, period and label are always read from the price list at request time, so a change in
 * "إدارة الأسعار" applies everywhere at once and a price is never duplicated.
 *
 * A price is shown only when it is real: the item exists, it and its section are active, its
 * amount is above zero and its label is not empty. Otherwise the reference resolves to nothing
 * (never to a zero, a placeholder or a stale value). Internal ids are never part of the result.
 */
export interface IndicativePrice {
  amount: number;
  currency: string;
  /** '' = one-off; otherwise "شهريًا", "سنويًا", ... */
  period: string;
  /** The price list item's title (what the price is for). */
  label: string;
  /** The item's short description ('' = none). */
  note: string;
}

const DEFAULT_CURRENCY = 'جنيه مصري';

async function currencyLabel(): Promise<string> {
  const settings = await PricingSettingsModel.findOne({ key: PRICING_SETTINGS_KEY }, { currency: 1 }).lean();
  return settings?.currency?.trim() || DEFAULT_CURRENCY;
}

const toIds = (ids: readonly (Types.ObjectId | string | null | undefined)[]) =>
  [...new Set(ids.filter(Boolean).map(String))].filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id));

/** Resolves several item references at once (item id -> price; unavailable ones are absent). */
export async function resolveIndicativePrices(ids: readonly (Types.ObjectId | string | null | undefined)[]): Promise<Map<string, IndicativePrice>> {
  const wanted = toIds(ids);
  const result = new Map<string, IndicativePrice>();
  if (!wanted.length) return result;
  const [sections, currency] = await Promise.all([
    PricingSectionModel.find({ isActive: true, 'items._id': { $in: wanted } }, { items: 1 }).lean() as unknown as Promise<Pick<PricingSection, '_id' | 'items'>[]>,
    currencyLabel(),
  ]);
  const wantedSet = new Set(wanted.map(String));
  for (const section of sections) {
    for (const item of section.items ?? []) {
      const id = String((item as { _id: Types.ObjectId })._id);
      if (!wantedSet.has(id) || item.isActive === false) continue;
      const amount = Number(item.amount);
      const label = (item.title ?? '').trim();
      if (!Number.isFinite(amount) || amount <= 0 || !label) continue;
      result.set(id, { amount, currency, period: (item.period ?? '').trim(), label, note: (item.note ?? '').trim() });
    }
  }
  return result;
}

export async function resolveIndicativePrice(id: Types.ObjectId | string | null | undefined): Promise<IndicativePrice | null> {
  if (!id) return null;
  return (await resolveIndicativePrices([id])).get(String(id)) ?? null;
}

/** One selectable item of the price list (Dashboard pickers), with why it may not be shown. */
export interface PriceOption {
  id: string;
  label: string;
  section: string;
  amount: number;
  period: string;
  note: string;
  currency: string;
  /** False when the item or its section is hidden, or its amount is zero: it would show nothing. */
  available: boolean;
}

/** Every item of the price list, for the Dashboard's price pickers (bounded by the price list limits). */
export async function listPriceOptions(): Promise<PriceOption[]> {
  const [sections, currency] = await Promise.all([
    PricingSectionModel.find({}, { title: 1, isActive: 1, items: 1, order: 1 }).sort({ order: 1, _id: 1 }).limit(200).lean() as unknown as Promise<PricingSection[]>,
    currencyLabel(),
  ]);
  return sections.flatMap((section) =>
    (section.items ?? []).map((item) => {
      const amount = Number(item.amount) || 0;
      return {
        id: String((item as { _id: Types.ObjectId })._id),
        label: item.title,
        section: section.title,
        amount,
        period: item.period ?? '',
        note: item.note ?? '',
        currency,
        available: section.isActive !== false && item.isActive !== false && amount > 0 && Boolean(item.title?.trim()),
      };
    }),
  );
}

/** True when the id names an existing item of the price list (stored references are validated). */
export async function priceItemExists(id: string): Promise<boolean> {
  if (!Types.ObjectId.isValid(id)) return false;
  return Boolean(await PricingSectionModel.exists({ 'items._id': new Types.ObjectId(id) }));
}

/** Dashboard view of a stored reference: the item it names now, or why it shows nothing. */
export async function describePriceReference(id: Types.ObjectId | string | null | undefined): Promise<{ itemId: string; label: string; section: string; amount: number; period: string; available: boolean } | null> {
  if (!id) return null;
  const option = (await listPriceOptions()).find((item) => item.id === String(id));
  return option
    ? { itemId: option.id, label: option.label, section: option.section, amount: option.amount, period: option.period, available: option.available }
    : { itemId: String(id), label: '', section: '', amount: 0, period: '', available: false };
}
