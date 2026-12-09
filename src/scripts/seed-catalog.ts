/**
 * Imports the initial service catalogue and quick health check into the database, so the website
 * and app have content before an admin builds their own. It only writes into EMPTY collections:
 * services are imported only if there are no services at all, and the health check only if there
 * are no questions. Running it again changes nothing. Everything can then be edited, reordered or
 * deleted from the Admin Dashboard.
 *
 *   npm run seed:catalog                  (development, TypeScript)
 *   node dist/scripts/seed-catalog.js     (production, compiled)
 */
import type { Types } from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { DEFAULT_SERVICE_ICON, isServiceIcon } from '../modules/catalog/service-icons.js';
import { ServiceModel } from '../modules/catalog/service.model.js';
import { getSettingsDoc, HealthCheckQuestionModel, HealthCheckSettingsModel } from '../modules/health-check/health-check.model.js';
import { SEED_HEALTH_CHECK, SEED_SERVICES, type SeedService } from './seed-data/initial-catalog.js';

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

async function main() {
  await connectDatabase();
  try {
    if ((await ServiceModel.estimatedDocumentCount()) === 0) {
      const count = await insertTree(SEED_SERVICES, null, []);
      console.log(`Services imported: ${count}.`);
    } else {
      console.log('Services already exist: skipped.');
    }

    if ((await HealthCheckQuestionModel.estimatedDocumentCount()) === 0) {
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
      console.log('Quick health check imported.');
    } else {
      console.log('Health check questions already exist: skipped.');
    }
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error: unknown) => {
  console.error(`Seeding failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
