import { model, Schema, Types } from 'mongoose';
import { createLogger, serializeError } from '../../utils/logger.js';
import { getSettingsDoc, HealthCheckQuestionModel, HealthCheckSettingsModel } from '../health-check/health-check.model.js';
import { SEED_HEALTH_CHECK, SEED_SERVICES, type SeedService } from './initial-catalog.js';
import { DEFAULT_SERVICE_ICON, isServiceIcon } from './service-icons.js';
import { ServiceModel } from './service.model.js';

const log = createLogger('catalog-seed');

/**
 * Records that the initial catalogue was handled, so it happens exactly once per database:
 * after that, an admin who deletes every service (or question) does not get the originals back
 * on the next restart.
 */
const catalogMetaSchema = new Schema(
  {
    key: { type: String, required: true },
    servicesInitializedAt: { type: Date, default: null },
    healthCheckInitializedAt: { type: Date, default: null },
  },
  { timestamps: true, strict: 'throw', versionKey: false, collection: 'catalog_meta' },
);
catalogMetaSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });
const CatalogMetaModel = model('CatalogMeta', catalogMetaSchema);

const META_KEY = 'initial-catalog';

async function insertTree(nodes: readonly SeedService[], parent: Types.ObjectId | null, ancestors: Types.ObjectId[]): Promise<number> {
  let count = 0;
  for (const [order, node] of nodes.entries()) {
    const { children, icon, ...fields } = node;
    const created = await ServiceModel.create({
      ...fields,
      icon: isServiceIcon(icon) ? icon : DEFAULT_SERVICE_ICON,
      parent,
      ancestors,
      order,
      isActive: true,
      showOnHome: fields.showOnHome ?? true,
    });
    count += 1;
    if (children?.length) count += await insertTree(children, created._id, [...ancestors, created._id]);
  }
  return count;
}

async function insertHealthCheck(): Promise<void> {
  const { settings, question } = SEED_HEALTH_CHECK;
  const slugs = question.options.flatMap((o) => (o.serviceSlug ? [o.serviceSlug] : []));
  const services = await ServiceModel.find({ slug: { $in: slugs } }, { slug: 1 }).lean();
  const idOf = new Map<string, Types.ObjectId>(services.map((s): [string, Types.ObjectId] => [s.slug, s._id]));
  const created = await HealthCheckQuestionModel.create({
    text: question.text,
    hint: question.hint,
    stepLabel: question.stepLabel,
    stepCaption: question.stepCaption,
    order: 0,
    isActive: true,
    options: question.options.map((o, order) => {
      const service = o.serviceSlug ? idOf.get(o.serviceSlug) : undefined;
      return {
        label: o.label,
        description: o.description,
        icon: isServiceIcon(o.icon) ? o.icon : DEFAULT_SERVICE_ICON,
        order,
        action: o.serviceSlug
          ? service
            ? { type: 'service' as const, service }
            : { type: 'none' as const }
          : { type: 'emergency' as const },
      };
    }),
  });
  await getSettingsDoc();
  await HealthCheckSettingsModel.updateOne(
    { key: 'default' },
    {
      $set: {
        title: settings.title,
        badge: settings.badge,
        heroTitle: settings.heroTitle,
        heroText: settings.heroText,
        startQuestion: created._id,
        emergency: { ...settings.emergency, action: { ...settings.emergency.action, service: null } },
      },
    },
  );
}

export type SeedOutcome = { services: 'imported' | 'kept' | 'done-before'; healthCheck: 'imported' | 'kept' | 'done-before'; servicesCreated: number };

/**
 * Makes sure a fresh database starts with the original catalogue (6 services and all their
 * sub-services) and quick health check, so the website and app show content on first use.
 *
 * Idempotent and non-destructive:
 *  - runs its import at most once per database (marker in `catalog_meta`);
 *  - imports services only when the services collection is completely EMPTY, and the health check
 *    only when there are no questions; anything an admin already created is kept untouched;
 *  - slugs are unique (index), so even a concurrent second run cannot create duplicates.
 */
export async function ensureInitialCatalog(): Promise<SeedOutcome> {
  await CatalogMetaModel.updateOne({ key: META_KEY }, { $setOnInsert: { key: META_KEY } }, { upsert: true });
  const meta = await CatalogMetaModel.findOne({ key: META_KEY }).lean();
  const outcome: SeedOutcome = { services: 'done-before', healthCheck: 'done-before', servicesCreated: 0 };

  if (!meta?.servicesInitializedAt) {
    if ((await ServiceModel.countDocuments({})) === 0) {
      outcome.servicesCreated = await insertTree(SEED_SERVICES, null, []);
      outcome.services = 'imported';
    } else {
      outcome.services = 'kept';
    }
    await CatalogMetaModel.updateOne({ key: META_KEY }, { $set: { servicesInitializedAt: new Date() } });
  }

  if (!meta?.healthCheckInitializedAt) {
    if ((await HealthCheckQuestionModel.countDocuments({})) === 0) {
      await insertHealthCheck();
      outcome.healthCheck = 'imported';
    } else {
      outcome.healthCheck = 'kept';
    }
    await CatalogMetaModel.updateOne({ key: META_KEY }, { $set: { healthCheckInitializedAt: new Date() } });
  }

  return outcome;
}

/** Server start-up wrapper: logs the outcome and never prevents the API from starting. */
export async function ensureInitialCatalogOnStartup(): Promise<void> {
  try {
    const outcome = await ensureInitialCatalog();
    if (outcome.services === 'imported' || outcome.healthCheck === 'imported') {
      log.info('Initial catalogue imported', { ...outcome });
    }
  } catch (error) {
    log.error('Initial catalogue import failed (the API keeps running; it is retried on the next start)', { error: serializeError(error) });
  }
}
