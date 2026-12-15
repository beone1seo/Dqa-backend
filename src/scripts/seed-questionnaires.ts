import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { importReferenceContent } from '../modules/questionnaires/seed/flows-seed.js';

async function main() {
  await connectDatabase();
  try {
    const outcome = await importReferenceContent();
    console.log(`New sub-services: ${outcome.services.length}.`);
    console.log(`Questionnaires: ${outcome.flows.length} (${outcome.questions} questions).`);
    console.log(`Price sections: ${outcome.prices.length}.`);
    console.log(`Notices added to existing questionnaires: ${outcome.notices.length}.`);
    if (outcome.unplaced.length) console.log(`Notices without their text (add them in the Dashboard): ${outcome.unplaced.join(', ')}.`);
    if (outcome.missing.length) console.log(`No matching service for: ${outcome.missing.join(', ')}.`);
    if (!outcome.services.length && !outcome.flows.length && !outcome.prices.length && !outcome.notices.length) console.log('Everything was already imported: nothing changed.');
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error: unknown) => {
  console.error(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
