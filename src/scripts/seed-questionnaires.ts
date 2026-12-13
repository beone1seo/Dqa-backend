/**
 * Imports the reference questionnaires, the sub-services they need and the new price sections.
 *
 * A production server does this by itself at start-up; this script is the manual trigger of the
 * same idempotent logic (modules/questionnaires/seed/flows-seed.ts): nothing that already exists is
 * changed, and an item is never imported twice.
 *
 *   npm run seed:questionnaires                  (development, TypeScript)
 *   node dist/scripts/seed-questionnaires.js     (production, compiled)
 */
import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { importReferenceContent } from '../modules/questionnaires/seed/flows-seed.js';

async function main() {
  await connectDatabase();
  try {
    const outcome = await importReferenceContent();
    console.log(`New sub-services: ${outcome.services.length}.`);
    console.log(`Questionnaires: ${outcome.flows.length} (${outcome.questions} questions).`);
    console.log(`Price sections: ${outcome.prices.length}.`);
    if (outcome.missing.length) console.log(`No matching service for: ${outcome.missing.join(', ')}.`);
    if (!outcome.services.length && !outcome.flows.length && !outcome.prices.length) console.log('Everything was already imported: nothing changed.');
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error: unknown) => {
  console.error(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
