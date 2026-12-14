import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { createLogger, serializeError } from '../../utils/logger.js';
import { detectImageType } from '../admin/admin-uploads.js';
import { ServiceModel } from '../catalog/service.model.js';
import { ContentPageModel } from '../content/content-page.model.js';
import { SeoPageModel } from '../seo/seo.model.js';
import { IMAGE_KEY_PATTERN } from './article.constants.js';
import { ArticleModel } from './article.model.js';

/**
 * Article image store: <UPLOADS_DIR>/articles, served read-only at /uploads/articles (app.ts).
 *
 * Every upload is optimized before it is stored, and only the optimized file is kept:
 *  - type checked from the real bytes (PNG, JPEG or WebP; SVG / GIF refused), max 8 MB, max
 *    40 megapixels;
 *  - auto-rotated, resized to fit 1600x1600 (never enlarged), metadata (EXIF, GPS) stripped,
 *    encoded as WebP (quality 80);
 *  - named by the SHA-256 of the uploaded bytes (<key>.webp): the same image uploaded twice is
 *    stored once (the second upload reuses the file, nothing is re-encoded);
 *  - a 640 px thumbnail (<key>-sm.webp) exists only for images used as an article cover (list
 *    cards); it is made when the article is saved and removed when no cover uses the image.
 * Writes go to a temporary file in the same folder, then an atomic rename: a crash never leaves a
 * half-written image under a real name.
 *
 * Deletion is reference-safe: a file is removed only when no article (cover, content, Open Graph
 * image) and no other content (services, content pages, SEO settings, which may hold an
 * /uploads/articles/... address) uses it. Uploads that were never saved in an article (editor
 * closed, image replaced) are removed by the periodic sweep after a grace period.
 */

const log = createLogger('article-images');

// No open-file cache (a cached handle would keep a deleted image locked on some systems) and a
// small memory cache: the server optimizes a few uploads, it is not an image service.
sharp.cache({ files: 0, memory: 32, items: 20 });

export const ARTICLE_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const MAX_INPUT_PIXELS = 40_000_000;
const MAX_SIDE = 1600;
const THUMB_WIDTH = 640;
const QUALITY = 80;
const THUMB_QUALITY = 72;
/** An unsaved upload is kept this long (the admin may still be writing the article). */
const ORPHAN_GRACE_MS = 24 * 60 * 60_000;
const SWEEP_INTERVAL_MS = 6 * 60 * 60_000;
/** A file uploaded (or re-uploaded) this recently is left to the sweep: another admin may be about to save it. */
const RECENT_MS = 60 * 60_000;

export const ARTICLE_IMAGES_URL = '/uploads/articles';
const directory = () => path.join(env.uploadsDir, 'articles');
const fileOf = (key: string) => path.join(directory(), `${key}.webp`);
const thumbOf = (key: string) => path.join(directory(), `${key}-sm.webp`);

export const imageUrl = (key: string) => `${ARTICLE_IMAGES_URL}/${key}.webp`;
export const thumbUrl = (key: string) => `${ARTICLE_IMAGES_URL}/${key}-sm.webp`;

export interface StoredImage {
  key: string;
  w: number;
  h: number;
}

const exists = (file: string) => stat(file).then((info) => info.isFile(), () => false);

async function writeAtomically(target: string, data: Buffer): Promise<void> {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, data, { flag: 'wx' });
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

/** Dimensions of a stored image, cached (files never change: their name is their content). */
const dimensions = new Map<string, { w: number; h: number }>();

/** The stored image of a key, or null when there is no such file. */
export async function storedImage(key: string): Promise<StoredImage | null> {
  if (!IMAGE_KEY_PATTERN.test(key)) return null;
  const cached = dimensions.get(key);
  if (cached) return (await exists(fileOf(key))) ? { key, ...cached } : (dimensions.delete(key), null);
  try {
    const meta = await sharp(fileOf(key)).metadata();
    if (!meta.width || !meta.height) return null;
    const size = { w: meta.width, h: meta.height };
    dimensions.set(key, size);
    return { key, ...size };
  } catch {
    return null;
  }
}

/** Optimizes and stores an uploaded image (or reuses the identical one already stored). */
export async function storeArticleImage(buffer: Buffer): Promise<StoredImage> {
  if (!detectImageType(buffer)) throw ApiError.validation({ image: 'نوع الصورة غير مدعوم. استخدم PNG أو JPG أو WebP' });
  const key = createHash('sha256').update(buffer).digest('hex').slice(0, 32);
  const existing = await storedImage(key);
  if (existing) {
    // Reused by a new upload: it counts as recent again (see releaseArticleImages).
    const now = new Date();
    await utimes(fileOf(key), now, now).catch(() => undefined);
    return existing;
  }

  let output: { data: Buffer; info: sharp.OutputInfo };
  try {
    output = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .rotate()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: QUALITY, effort: 4 })
      .toBuffer({ resolveWithObject: true });
  } catch (error) {
    log.warn('Article image rejected', { error: serializeError(error) });
    throw ApiError.validation({ image: 'تعذر قراءة الصورة. تأكد أن الملف صورة سليمة لا تتجاوز 40 ميجابكسل' });
  }
  await mkdir(directory(), { recursive: true });
  try {
    await writeAtomically(fileOf(key), output.data);
  } catch (error) {
    // Two identical uploads at the same time: the other one won, its file is the same image.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' && !(await exists(fileOf(key)))) throw error;
  }
  const size = { w: output.info.width, h: output.info.height };
  dimensions.set(key, size);
  log.info('Article image stored', { key, bytes: output.data.length, inputBytes: buffer.length, ...size });
  return { key, ...size };
}

/** Makes the cover thumbnail of an image when it does not exist yet. */
export async function ensureThumbnail(key: string): Promise<void> {
  if (!IMAGE_KEY_PATTERN.test(key) || (await exists(thumbOf(key)))) return;
  const data = await sharp(fileOf(key)).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: THUMB_QUALITY, effort: 4 }).toBuffer();
  try {
    await writeAtomically(thumbOf(key), data);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

// ================================================================ references

/** Every image key an article uses (cover, content images, Open Graph image). */
export function articleImageKeys(article: { cover?: { key: string } | null; content?: readonly { type: string; image?: { key: string } }[]; seo?: { ogImage?: { key: string } | null } | null }): Set<string> {
  const keys = new Set<string>();
  if (article.cover?.key) keys.add(article.cover.key);
  if (article.seo?.ogImage?.key) keys.add(article.seo.ogImage.key);
  for (const block of article.content ?? []) if (block.type === 'image' && block.image?.key) keys.add(block.image.key);
  return keys;
}

const ADDRESS = /\/uploads\/articles\/([a-f0-9]{32})(?:-sm)?\.webp/g;
const keysIn = (text: string, into: Set<string>) => {
  for (const match of text.matchAll(ADDRESS)) into.add(match[1]!);
};

/**
 * Keys in use: every article, plus /uploads/articles/... addresses typed into other content
 * (services, content pages, SEO settings accept any uploaded image address). `covers` = keys whose
 * thumbnail is needed.
 */
async function keysInUse(): Promise<{ used: Set<string>; covers: Set<string> }> {
  const used = new Set<string>();
  const covers = new Set<string>();
  const articles = await ArticleModel.find({}, { cover: 1, 'content.type': 1, 'content.image.key': 1, 'seo.ogImage': 1 }).lean();
  for (const article of articles) {
    for (const key of articleImageKeys(article as never)) used.add(key);
    if (article.cover?.key) covers.add(article.cover.key);
  }
  const prefix = /^\/uploads\/articles\//;
  const [services, seoPages, pages] = await Promise.all([
    ServiceModel.find({ $or: [{ imageUrl: prefix }, { heroImageUrl: prefix }, { ogImageUrl: prefix }] }, { imageUrl: 1, heroImageUrl: 1, ogImageUrl: 1 }).lean(),
    SeoPageModel.find({ $or: [{ ogImageUrl: prefix }, { twitterImageUrl: prefix }] }, { ogImageUrl: 1, twitterImageUrl: 1 }).lean(),
    ContentPageModel.find({}).lean(),
  ]);
  for (const doc of [...services, ...seoPages, ...pages]) keysIn(JSON.stringify(doc), used);
  return { used, covers };
}

async function removeFile(file: string): Promise<boolean> {
  try {
    await unlink(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('Article image could not be removed', { file: path.basename(file), error: serializeError(error) });
    return false;
  }
}

/**
 * After an article was saved or deleted: removes the images (and cover thumbnails) it no longer
 * uses, unless something else still uses them. Never throws (the article change already happened).
 */
export async function releaseArticleImages(candidates: Iterable<string>): Promise<void> {
  const keys = [...new Set(candidates)].filter((key) => IMAGE_KEY_PATTERN.test(key));
  if (!keys.length) return;
  try {
    const { used, covers } = await keysInUse();
    for (const key of keys) {
      if (!used.has(key)) {
        const info = await stat(fileOf(key)).catch(() => null);
        if (info && Date.now() - info.mtimeMs < RECENT_MS) continue;
        dimensions.delete(key);
        await removeFile(fileOf(key));
        await removeFile(thumbOf(key));
      } else if (!covers.has(key)) {
        await removeFile(thumbOf(key));
      }
    }
  } catch (error) {
    log.error('Article images could not be released', { error: serializeError(error) });
  }
}

/** Removes unsaved uploads older than the grace period, unused thumbnails and stale temp files. */
export async function sweepArticleImages(): Promise<{ removed: number }> {
  let names: string[];
  try {
    names = await readdir(directory());
  } catch {
    return { removed: 0 };
  }
  const { used, covers } = await keysInUse();
  const now = Date.now();
  let removed = 0;
  for (const name of names) {
    const file = path.join(directory(), name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || now - info.mtimeMs < (name.endsWith('.tmp') ? 60 * 60_000 : ORPHAN_GRACE_MS)) continue;
    const match = /^([a-f0-9]{32})(-sm)?\.webp$/.exec(name);
    const stale = name.endsWith('.tmp') || (match ? (match[2] ? !covers.has(match[1]!) : !used.has(match[1]!)) : false);
    if (stale && (await removeFile(file))) {
      if (match && !match[2]) dimensions.delete(match[1]!);
      removed += 1;
    }
  }
  if (removed) log.info('Unused article images removed', { removed });
  return { removed };
}

export function startArticleImageSweep(): void {
  const run = () => void sweepArticleImages().catch((error) => log.error('Article image sweep failed', { error: serializeError(error) }));
  setTimeout(run, 60_000).unref();
  setInterval(run, SWEEP_INTERVAL_MS).unref();
}

// ================================================================ upload endpoint

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: ARTICLE_IMAGE_MAX_BYTES, files: 1, fields: 0 },
}).single('image');

/** Parses the multipart body (memory only: no temporary file on disk). */
export function parseArticleImageUpload(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('multipart/form-data')) {
    return next(new ApiError(415, 'يجب إرسال الصورة كملف (multipart/form-data)', { code: 'UNSUPPORTED_MEDIA_TYPE' }));
  }
  upload(req, res, (error: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') return next(ApiError.validation({ image: 'حجم الصورة يجب ألا يزيد عن 8 ميجابايت' }));
      return next(ApiError.validation({ image: 'ملف غير صالح، أرسل صورة واحدة فقط' }));
    }
    return next(error);
  });
}

/** POST /api/admin/articles/images: { key, url, width, height } of the optimized image. */
export async function uploadArticleImage(req: Request, res: Response): Promise<void> {
  if (!req.file) throw ApiError.validation({ image: 'اختر صورة لرفعها' });
  const image = await storeArticleImage(req.file.buffer);
  ApiResponse.created(res, { key: image.key, url: imageUrl(image.key), width: image.w, height: image.h }, 'تم رفع الصورة');
}
