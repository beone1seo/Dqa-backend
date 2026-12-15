import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { ensureInitialCatalog } from '../modules/catalog/catalog-seed.js';

const DESCRIBE = {
  imported: 'imported',
  kept: 'content already exists: kept as is',
  'done-before': 'already initialised earlier: skipped',
} as const;

async function main() {
  await connectDatabase();
  try {
    const outcome = await ensureInitialCatalog();
    const created = outcome.services === 'imported' ? ` (${outcome.servicesCreated} services and sub-services)` : '';
    console.log(`Services: ${DESCRIBE[outcome.services]}${created}.`);
    console.log(`Quick health check: ${DESCRIBE[outcome.healthCheck]}.`);
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error: unknown) => {
  console.error(`Seeding failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
