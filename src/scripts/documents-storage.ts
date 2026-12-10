/**
 * Customer document storage maintenance (run by an operator on the server, with the same
 * environment as the API). It never deletes a file or a database record.
 *
 *   verify                     Checks that every document record has its file in DOCUMENTS_DIR
 *                              with the recorded size and SHA-256, and counts files that no
 *                              record points to. Exit code 1 when a file is missing or damaged.
 *   migrate --from <folder>    Copies every recorded file from an old folder (e.g. the previous
 *                              ./private-documents inside the app) into DOCUMENTS_DIR. Dry run
 *                              by default; add --apply to copy. Each copy is written under a
 *                              temporary name, flushed, re-hashed against the record and only
 *                              then renamed into place. Existing correct copies are skipped, a
 *                              differing file already at the destination is never overwritten,
 *                              and the old folder is left untouched (remove it manually only after
 *                              `verify` passes and a backup exists).
 *
 *   npm run documents:storage -- verify
 *   npm run documents:storage -- migrate --from /old/folder [--apply]
 *   node dist/scripts/documents-storage.js verify               (production, compiled)
 *
 * Output: counts and document ids only (no names, owners, contents or storage keys).
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { constants, copyFile, mkdir, open, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { env } from '../config/env.js';
import { CustomerDocumentModel } from '../modules/documents/document.model.js';
import { DOCUMENT_STORE_MARKER, documentFilePath, STORAGE_KEY } from '../modules/documents/document-storage.js';

type Record = { id: string; key: string; size: number; sha256?: string };
type FileState = 'ok' | 'missing' | 'damaged';

const MAX_LISTED = 50;

function sha256Of(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/** 'ok' when the file exists with the recorded size and hash (size only for records without a hash). */
async function fileState(file: string, record: Record): Promise<FileState> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return 'missing';
  if (info.size !== record.size) return 'damaged';
  if (record.sha256 && (await sha256Of(file)) !== record.sha256) return 'damaged';
  return 'ok';
}

async function* records(): AsyncGenerator<Record> {
  const cursor = CustomerDocumentModel.find({}).select('+storageKey +sha256 size').lean().cursor();
  for await (const doc of cursor) {
    const raw = doc as unknown as { _id: { toString(): string }; storageKey: string; size: number; sha256?: string };
    yield { id: raw._id.toString(), key: raw.storageKey, size: raw.size, ...(raw.sha256 ? { sha256: raw.sha256 } : {}) };
  }
}

/** Storage keys of every document file found under `root` (other files are ignored). */
async function filesOnDisk(root: string): Promise<Set<string>> {
  const keys = new Set<string>();
  const owners = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const owner of owners) {
    if (!owner.isDirectory()) continue;
    const files = await readdir(path.join(root, owner.name), { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      const key = `${owner.name}/${file.name}`;
      if (file.isFile() && STORAGE_KEY.test(key)) keys.add(key);
    }
  }
  return keys;
}

function list(label: string, ids: string[]): void {
  if (!ids.length) return;
  console.log(`  ${label}: ${ids.slice(0, MAX_LISTED).join(', ')}${ids.length > MAX_LISTED ? ` … (+${ids.length - MAX_LISTED})` : ''}`);
}

async function verify(): Promise<number> {
  const root = env.documents.dir;
  const missing: string[] = [];
  const damaged: string[] = [];
  const recorded = new Set<string>();
  let total = 0;

  for await (const record of records()) {
    total += 1;
    recorded.add(record.key);
    const state = await fileState(documentFilePath(record.key, root), record);
    if (state === 'missing') missing.push(record.id);
    if (state === 'damaged') damaged.push(record.id);
  }
  const unreferenced = [...(await filesOnDisk(root))].filter((key) => !recorded.has(key)).length;

  console.log(`Document records: ${total}`);
  console.log(`  files present and intact: ${total - missing.length - damaged.length}`);
  console.log(`  files missing: ${missing.length}`);
  console.log(`  files with a different size or hash: ${damaged.length}`);
  console.log(`  files without a record (left in place): ${unreferenced}`);
  console.log(`  storage marker present: ${await stat(path.join(root, DOCUMENT_STORE_MARKER)).then(() => 'yes', () => 'no')}`);
  list('missing (document ids)', missing);
  list('damaged (document ids)', damaged);
  return missing.length || damaged.length ? 1 : 0;
}

/** Copies one file into place without ever replacing an existing file. */
async function copyVerified(source: string, target: string, record: Record): Promise<'copied' | 'conflict' | 'failed'> {
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temp = `${target}.migrating-${randomBytes(6).toString('hex')}`;
  try {
    await copyFile(source, temp, constants.COPYFILE_EXCL);
    const handle = await open(temp, 'r+');
    try {
      await handle.chmod(0o600);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if ((await fileState(temp, record)) !== 'ok') {
      await unlink(temp);
      return 'failed';
    }
    // Never overwrite: a file appearing at the destination meanwhile is reported, not replaced.
    if (await stat(target).then(() => true, () => false)) {
      await unlink(temp);
      return 'conflict';
    }
    await rename(temp, target);
    return 'copied';
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function migrate(fromArg: string | undefined, apply: boolean): Promise<number> {
  if (!fromArg) {
    console.error('migrate needs --from <old folder>');
    return 2;
  }
  const from = path.resolve(fromArg);
  const to = env.documents.dir;
  const inside = (target: string, folder: string) => {
    const relative = path.relative(folder, target);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  };
  if (inside(to, from) || inside(from, to)) {
    console.error('The old folder and DOCUMENTS_DIR must be two separate folders (neither inside the other).');
    return 2;
  }
  if (!(await stat(from).then((info) => info.isDirectory(), () => false))) {
    console.error('The old folder does not exist or is not a folder.');
    return 2;
  }

  const result = { already: 0, copied: 0, wouldCopy: 0 };
  const lost: string[] = [];
  const conflicts: string[] = [];
  const failed: string[] = [];

  for await (const record of records()) {
    const target = documentFilePath(record.key, to);
    if ((await fileState(target, record)) === 'ok') {
      result.already += 1;
      continue;
    }
    const source = documentFilePath(record.key, from);
    if ((await fileState(source, record)) !== 'ok') {
      lost.push(record.id);
      continue;
    }
    if (await stat(target).then(() => true, () => false)) {
      conflicts.push(record.id);
      continue;
    }
    if (!apply) {
      result.wouldCopy += 1;
      continue;
    }
    const outcome = await copyVerified(source, target, record).catch(() => 'failed' as const);
    if (outcome === 'copied') result.copied += 1;
    else if (outcome === 'conflict') conflicts.push(record.id);
    else failed.push(record.id);
  }

  if (apply) {
    await mkdir(to, { recursive: true, mode: 0o700 });
    await writeFile(path.join(to, DOCUMENT_STORE_MARKER), JSON.stringify({ createdAt: new Date().toISOString(), migrated: true }) + '\n', {
      flag: 'wx',
      mode: 0o600,
    }).catch(() => undefined);
  }

  console.log(apply ? 'Migration (applied):' : 'Migration (dry run, nothing copied; add --apply to copy):');
  console.log(`  already present in DOCUMENTS_DIR: ${result.already}`);
  console.log(apply ? `  copied and verified: ${result.copied}` : `  would be copied: ${result.wouldCopy}`);
  console.log(`  missing or damaged in BOTH folders: ${lost.length}`);
  console.log(`  different file already at destination (not overwritten): ${conflicts.length}`);
  if (apply) console.log(`  copy failed verification (nothing left at destination): ${failed.length}`);
  list('missing everywhere (document ids)', lost);
  list('conflicts (document ids)', conflicts);
  list('failed (document ids)', failed);
  console.log('The old folder was not changed. Remove it manually only after `verify` passes and a backup exists.');
  return lost.length || conflicts.length || failed.length ? 1 : 0;
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== 'verify' && command !== 'migrate') {
    console.error('Usage: documents-storage verify | migrate --from <old folder> [--apply]');
    return 2;
  }
  const fromIndex = rest.indexOf('--from');
  await connectDatabase();
  try {
    return command === 'verify' ? await verify() : await migrate(fromIndex >= 0 ? rest[fromIndex + 1] : undefined, rest.includes('--apply'));
  } finally {
    await disconnectDatabase();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(`Document storage script failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
