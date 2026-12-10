import { createLogger, serializeError } from '../../utils/logger.js';
import { isServiceIcon, DEFAULT_SERVICE_ICON } from '../catalog/service-icons.js';
import { SEED_PRICING_SECTIONS, SEED_PRICING_SETTINGS } from './initial-pricing.js';
import { PRICING_SETTINGS_KEY, PricingSectionModel, PricingSettingsModel } from './pricing.model.js';

const log = createLogger('pricing-seed');

/**
 * Inserts the original price list once per database (flag `initializedAt` on the settings
 * document). A database that already has sections is only marked as initialized; after that an
 * admin who deletes every section does not get the originals back on the next restart.
 */
export async function ensureInitialPricing(): Promise<void> {
  const settings = await PricingSettingsModel.findOne({ key: PRICING_SETTINGS_KEY }).lean();
  if (settings?.initializedAt) return;

  const existing = await PricingSectionModel.estimatedDocumentCount();
  if (existing === 0) {
    await PricingSectionModel.insertMany(
      SEED_PRICING_SECTIONS.map((section, order) => ({
        ...section,
        icon: isServiceIcon(section.icon) ? section.icon : DEFAULT_SERVICE_ICON,
        order,
        isActive: true,
        items: section.items.map((item) => ({ period: '', badge: '', note: '', isActive: true, ...item })),
      })),
    );
  }
  // Page texts: only fields still missing are filled (an admin's texts are never overwritten).
  await PricingSettingsModel.updateOne(
    { key: PRICING_SETTINGS_KEY },
    { $setOnInsert: { key: PRICING_SETTINGS_KEY, ...SEED_PRICING_SETTINGS }, $set: { initializedAt: new Date() } },
    { upsert: true },
  );
  log.info('Pricing initialized', { sectionsInserted: existing === 0 ? SEED_PRICING_SECTIONS.length : 0 });
}

/** Startup wrapper: a failure is logged and never stops the API. */
export async function ensureInitialPricingOnStartup(): Promise<void> {
  try {
    await ensureInitialPricing();
  } catch (error) {
    log.error('Could not initialize the price list', { error: serializeError(error) });
  }
}
