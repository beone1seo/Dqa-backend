import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { mkdir, open, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import { createLogger, serializeError } from '../../utils/logger.js';
import type { DocumentExtension } from './document.model.js';


const log = createLogger('documents');

/** Shape of every storage key: <owner id>/<128-bit random hex>.<ext> */
export const STORAGE_KEY = /^([a-f0-9]{24})\/([a-f0-9]{32})\.(pdf|jpg|png)$/;

/** Detects PDF, JPEG and PNG from the first bytes (the client's name and MIME type are not trusted). */
export function detectDocumentType(buffer: Buffer): DocumentExtension | null {
  if (buffer.length >= 5 && buffer.toString('latin1', 0, 5) === '%PDF-') return 'pdf';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  return null;
}

export function documentFilePath(key: string, root: string = env.documents.dir): string {
  if (!STORAGE_KEY.test(key)) throw new Error('Invalid document storage key');
  const target = path.resolve(root, key);
  if (!target.startsWith(root + path.sep)) throw new Error('Document storage key escapes the storage folder');
  return target;
}

export interface StoredFile {
  key: string;
  sha256: string;
}

/** Writes a new file for `ownerId` and returns its storage key. */
export async function storeDocumentFile(ownerId: string, extension: DocumentExtension, buffer: Buffer): Promise<StoredFile> {
  if (!/^[a-f0-9]{24}$/.test(ownerId)) throw new Error('Invalid document owner id');
  const key = `${ownerId}/${randomBytes(16).toString('hex')}.${extension}`;
  const target = documentFilePath(key);
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const handle = await open(target, 'wx', 0o600);
  try {
    await handle.writeFile(buffer);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(target).catch(() => undefined);
    throw error;
  }
  await handle.close();
  return { key, sha256: createHash('sha256').update(buffer).digest('hex') };
}

/** Removes a stored file. A missing file is not an error; other failures are logged, never thrown. */
export async function removeDocumentFile(key: string): Promise<void> {
  try {
    await unlink(documentFilePath(key));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    log.error('Could not remove a document file (orphaned file left in storage)', { error: serializeError(error) });
  }
}

/** Opens a stored file for streaming, or null when it is missing from storage. */
export async function openDocumentFile(key: string): Promise<{ stream: ReadStream; size: number } | null> {
  const target = documentFilePath(key);
  try {
    const info = await stat(target);
    if (!info.isFile()) return null;
    return { stream: createReadStream(target), size: info.size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function sanitizeFileName(raw: string | undefined, fallback: string): string {
  const base = String(raw ?? '')
    .normalize('NFC')
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
  return (base && base !== '.' && base !== '..' ? base : fallback).slice(0, 255);
}

/** Lower-case extension of a client file name ('' when it has none). */
export function fileNameExtension(name: string): string {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(name);
  return match ? match[1]!.toLowerCase() : '';
}

/** RFC 6266 Content-Disposition with an ASCII fallback and the UTF-8 (Arabic) name. */
export function contentDisposition(type: 'inline' | 'attachment', fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// ---------------------------------------------------------------- storage health

export const DOCUMENT_STORE_MARKER = '.dqa-document-store';

/** Result of the last startup check; null until it ran. */
let writable: boolean | null = null;

export function storageProblem(): string | null {
  const { dirConfigured, insideAppDir } = env.documents;
  if (env.isProduction && !dirConfigured) return 'DOCUMENTS_DIR is not set';
  if (env.isProduction && insideAppDir) return 'DOCUMENTS_DIR is inside the app folder (replaced on every deployment)';
  if (writable === false) return 'the documents folder is not writable';
  return null;
}

/** Throws 503 when uploads must be refused (nothing is written, so nothing can be lost later). */
export function assertStorageReady(): void {
  const problem = storageProblem();
  if (!problem) return;
  log.error('Document upload refused: private storage is not safely configured', { reason: problem });
  throw ApiError.serviceUnavailable('رفع المستندات غير متاح حالياً، حاول مرة أخرى لاحقاً', 'DOCUMENT_STORAGE_UNAVAILABLE');
}

/** Writes, reads back and removes a probe file: proves real read/write access to the folder. */
async function probe(dir: string): Promise<void> {
  const file = path.join(dir, `.write-probe-${randomBytes(8).toString('hex')}`);
  const content = randomBytes(16);
  await writeFile(file, content, { flag: 'wx', mode: 0o600 });
  try {
    if (!(await readFile(file)).equals(content)) throw new Error('read back different content');
  } finally {
    await unlink(file).catch(() => undefined);
  }
}

export async function checkDocumentStorage(recordCount: () => Promise<number>): Promise<void> {
  const { dir, dirConfigured, insideAppDir, maxFileBytes } = env.documents;
  const context = { configured: dirConfigured, insideAppDir, maxFileMb: maxFileBytes / 1024 / 1024 };
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await probe(dir);
    writable = true;
  } catch (error) {
    writable = false;
    log.error('Document storage folder is not readable/writable: uploads are refused', { ...context, error: serializeError(error) });
    return;
  }

  const markerPath = path.join(dir, DOCUMENT_STORE_MARKER);
  const hadMarker = await stat(markerPath).then(() => true, () => false);
  if (!hadMarker) {
    await writeFile(markerPath, JSON.stringify({ createdAt: new Date().toISOString() }) + '\n', { flag: 'wx', mode: 0o600 }).catch(() => undefined);
    const records = await recordCount().catch(() => 0);
    if (records > 0) {
      log.error(
        'Document storage folder is new or was emptied, but the database already holds documents: their files are probably missing (folder replaced by a deployment, or DOCUMENTS_DIR changed). Run the documents storage verify script.',
        { ...context, records },
      );
    }
  }

  const problem = storageProblem();
  if (problem) log.error('Customer document uploads are refused until private storage is fixed', { ...context, reason: problem });
  else if (insideAppDir) log.warn('Customer documents are stored inside the app folder (development only: lost on redeploy)', context);
  else log.info('Document storage ready', context);
}
