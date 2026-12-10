import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { access, constants, mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../../config/env.js';
import { createLogger, serializeError } from '../../utils/logger.js';
import type { DocumentExtension } from './document.model.js';

/**
 * Private storage of customer documents on the server's disk (env DOCUMENTS_DIR).
 *
 *  - The folder is never served statically (unlike UPLOADS_DIR); files are only streamed by the
 *    authenticated document endpoints after an ownership (or admin) check.
 *  - Physical names are generated here (`<ownerId>/<128-bit random hex>.<ext>`); client file names
 *    never become paths. Every key is re-validated and resolved inside the root before use, so a
 *    tampered key cannot escape the folder (path traversal).
 *  - Files are created exclusively (`wx`) with owner-only permissions.
 */

const log = createLogger('documents');

const STORAGE_KEY = /^([a-f0-9]{24})\/([a-f0-9]{32})\.(pdf|jpg|png)$/;

/** Detects PDF, JPEG and PNG from the first bytes (the client's name and MIME type are not trusted). */
export function detectDocumentType(buffer: Buffer): DocumentExtension | null {
  if (buffer.length >= 5 && buffer.toString('latin1', 0, 5) === '%PDF-') return 'pdf';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  return null;
}

/** Absolute path of a storage key, or an error if the key is not one this module generated. */
function resolveKey(key: string): string {
  if (!STORAGE_KEY.test(key)) throw new Error('Invalid document storage key');
  const root = env.documents.dir;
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
  const target = resolveKey(key);
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await writeFile(target, buffer, { flag: 'wx', mode: 0o600 });
  return { key, sha256: createHash('sha256').update(buffer).digest('hex') };
}

/** Removes a stored file. A missing file is not an error; other failures are logged, never thrown. */
export async function removeDocumentFile(key: string): Promise<void> {
  try {
    await unlink(resolveKey(key));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    log.error('Could not remove a document file (orphaned file left in storage)', { error: serializeError(error) });
  }
}

/** Opens a stored file for streaming, or null when it is missing from storage. */
export async function openDocumentFile(key: string): Promise<{ stream: ReadStream; size: number } | null> {
  const target = resolveKey(key);
  try {
    const info = await stat(target);
    if (!info.isFile()) return null;
    return { stream: createReadStream(target), size: info.size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Client file name reduced to a safe display value: last path segment only, no control or
 * bidirectional-override characters, at most 255 characters.
 */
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

/** Startup report: where documents are kept and whether the folder is writable (paths are never logged). */
export async function reportDocumentStorage(): Promise<void> {
  const { dir, dirConfigured, maxFileBytes } = env.documents;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await access(dir, constants.W_OK);
    const context = { configured: dirConfigured, maxFileMb: maxFileBytes / 1024 / 1024 };
    if (env.isProduction && !dirConfigured) {
      log.warn('DOCUMENTS_DIR is not set: customer documents are stored next to the app and may be lost on redeploy', context);
    } else {
      log.info('Document storage ready', context);
    }
  } catch (error) {
    log.error('Document storage folder is not writable: uploads will fail', { configured: dirConfigured, error: serializeError(error) });
  }
}
