import type { Server } from 'node:http';
import { createApp } from './app.js';
import { connectDatabase, disconnectDatabase, ensureIndexes } from './config/database.js';
import { env } from './config/env.js';
import { migrateExistingAdminsOnStartup } from './modules/admin-access/admin-access.js';
import { ensureInitialCatalogOnStartup } from './modules/catalog/catalog-seed.js';
import { ensureContentPagesOnStartup } from './modules/content/content-seed.js';
import { ensureSeoDefaultsOnStartup } from './modules/seo/seo-defaults.js';
import { ensureInitialPricingOnStartup } from './modules/pricing/pricing-seed.js';
import { ensureInitialCalculatorsOnStartup } from './modules/calculators/calculator-seed.js';
import { importReferenceContentOnStartup } from './modules/questionnaires/seed/flows-seed.js';
import { startRedirectSync } from './modules/slugs/redirect-sync.js';
import { startArticleImageSweep } from './modules/articles/article-images.js';
import { startArticlePrerender } from './modules/articles/article-prerender.js';
import { checkDocumentStorage } from './modules/documents/document-storage.js';
import { CustomerDocumentModel } from './modules/documents/document.model.js';
import { kickCampaignWorker } from './modules/notifications/campaign.worker.js';
import { reportEmailConfiguration } from './services/email/email.service.js';
import { createLogger, serializeError } from './utils/logger.js';

const log = createLogger('server');

let server: Server | undefined;
let shuttingDown = false;

/**
 * Graceful shutdown: stop accepting connections, let in-flight requests finish, close MongoDB,
 * then exit. Forced after 10 seconds so a stuck connection cannot block a redeploy.
 */
async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('Shutting down', { signal });

  const forceExit = setTimeout(() => {
    log.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  try {
    if (server) {
      await new Promise<void>((resolve, reject) => server!.close((err) => (err ? reject(err) : resolve())));
    }
    await disconnectDatabase();
    log.info('Shutdown complete');
  } catch (error) {
    log.error('Error during shutdown', { error: serializeError(error) });
    exitCode = 1;
  }
  process.exit(exitCode);
}

async function bootstrap(): Promise<void> {
  // 1. Connect to the database before accepting traffic.
  await connectDatabase();

  // 2. Production does not auto-build indexes on every model load; create missing ones once.
  if (env.isProduction) await ensureIndexes();

  // 2b. A fresh database gets the original services catalogue and quick health check, once.
  //     Existing content is never touched; a failure is logged and does not stop the API.
  // Every existing administrator keeps full access as an owner (admin roles and permissions).
  await migrateExistingAdminsOnStartup();
  await ensureInitialCatalogOnStartup();
  await ensureContentPagesOnStartup();
  // Original SEO defaults of the built-in pages, stored once (restored by "عودة للوضع الافتراضي").
  await ensureSeoDefaultsOnStartup();
  // The original price list ("أسعارنا"), inserted once; then managed in "إدارة الأسعار".
  await ensureInitialPricingOnStartup();
  // The calculators of DQA_Dynamic_Client_System_v13.xlsx, inserted once; then managed in "إدارة الآلة الحاسبة".
  await ensureInitialCalculatorsOnStartup();
  // Questionnaires of the services and the content they need, imported once. Not in development,
  // which may use a shared database: run `npm run seed:questionnaires` there.
  if (env.isProduction) await importReferenceContentOnStartup();
  // Website .htaccess 301 rules (only when WEBSITE_HTACCESS_PATH is set); never blocks startup.
  startRedirectSync();
  // Prerendered article pages in the website folder (when reachable) and the removal of unused
  // article images; neither blocks startup.
  startArticlePrerender();
  startArticleImageSweep();

  // 3. Report whether OTP emails can be delivered (does not block startup).
  void reportEmailConfiguration();
  // 3b. Report whether the private customer-documents folder is configured and writable.
  void checkDocumentStorage(() => CustomerDocumentModel.estimatedDocumentCount());

  // 4. Start the HTTP server.
  const app = createApp();
  server = app.listen(env.port, () => {
    log.info('Listening', { port: env.port, environment: env.nodeEnv, trustProxy: env.trustProxy });
  });
  // 5. Resume notification campaigns that were queued or interrupted (server restart).
  kickCampaignWorker();
  // Behind a reverse proxy, keep idle connections open longer than the proxy does, so the proxy
  // never reuses a connection the app has just closed (which shows up as random 502 errors).
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.on('error', (error) => {
    log.error('HTTP server error', { error: serializeError(error) });
    void shutdown('server error', 1);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  log.error('Unhandled promise rejection', { error: serializeError(reason) });
  void shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  log.error('Uncaught exception', { error: serializeError(error) });
  void shutdown('uncaughtException', 1);
});

bootstrap().catch(async (error: unknown) => {
  // The message only (a failed MongoDB connection error never includes the password).
  log.error('Failed to start', { error: { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error) } });
  await disconnectDatabase().catch(() => undefined);
  process.exit(1);
});
