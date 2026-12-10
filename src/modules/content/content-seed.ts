import { createLogger, serializeError } from '../../utils/logger.js';
import { ContentPageModel } from './content-page.model.js';
import { CONTENT_PAGE_KEYS, INITIAL_LEGAL_VERSION, SYSTEM_PAGE_SETTINGS } from './content.constants.js';
import { pageContentSchema } from './content.validation.js';
import { INITIAL_CONTENT } from './initial-content.js';

const log = createLogger('content-seed');

/**
 * Creates each system page (من نحن, سياسة الخصوصية, الشروط والأحكام) that does not exist yet, with
 * its initial content already published (the site never shows an empty page). A page that exists
 * is never touched: what admins edit or delete in the Dashboard stays that way across restarts.
 * Safe to run concurrently (upsert with $setOnInsert on the unique key).
 */
export async function ensureContentPages(): Promise<string[]> {
  const created: string[] = [];
  for (const key of CONTENT_PAGE_KEYS) {
    const content = pageContentSchema.parse(INITIAL_CONTENT[key]);
    const settings = SYSTEM_PAGE_SETTINGS[key];
    const now = new Date();
    const result = await ContentPageModel.updateOne(
      { key },
      {
        $setOnInsert: {
          key,
          slug: settings.slug,
          layout: settings.layout,
          order: settings.order,
          showInMenu: false,
          draft: content,
          draftRevision: 1,
          published: content,
          publishedRevision: 1,
          publishedAt: now,
          hasUnpublishedChanges: false,
          legalVersion: INITIAL_LEGAL_VERSION,
        },
      },
      { upsert: true },
    );
    if (result.upsertedCount) created.push(key);
  }
  await migratePageAddresses();
  return created;
}

/**
 * Pages stored before slugs were editable have no `slug` / `layout` / `order`: they get the address
 * they always had (slug = key: /about, /privacy, /terms), so no existing URL changes. Only missing
 * fields are written; values set from the Dashboard are never overwritten.
 */
export async function migratePageAddresses(): Promise<number> {
  let changed = 0;
  for (const key of CONTENT_PAGE_KEYS) {
    const settings = SYSTEM_PAGE_SETTINGS[key];
    const steps = [
      { filter: { key, slug: { $exists: false } }, set: { slug: settings.slug } },
      { filter: { key, layout: { $exists: false } }, set: { layout: settings.layout } },
      { filter: { key, order: { $exists: false } }, set: { order: settings.order } },
      { filter: { key, showInMenu: { $exists: false } }, set: { showInMenu: false } },
    ];
    for (const step of steps) {
      const result = await ContentPageModel.updateOne(step.filter, { $set: step.set });
      changed += result.modifiedCount;
    }
  }
  return changed;
}

/** Startup hook: a failure is logged, never fatal (the pages answer 404 until it succeeds). */
export async function ensureContentPagesOnStartup(): Promise<void> {
  try {
    const created = await ensureContentPages();
    if (created.length) log.info('Created the managed content pages', { pages: created });
  } catch (error) {
    log.error('Could not create the managed content pages', { error: serializeError(error) });
  }
}
