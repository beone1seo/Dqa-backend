import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';

/**
 * Service images uploaded from the Admin Dashboard.
 *
 * Files are kept in memory (max 2 MB), checked by their real content (magic bytes, not the
 * client's file name or MIME type), then written under <UPLOADS_DIR>/services with a random name.
 * They are served read-only at /uploads/services/<name> (see app.ts). SVG is refused on purpose
 * (it can carry scripts).
 */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0 },
}).single('image');

/** Detects PNG, JPEG and WebP from the first bytes. */
export function detectImageType(buffer: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** Parses the multipart body; multer errors become clean API errors. */
export function parseImageUpload(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('multipart/form-data')) {
    return next(new ApiError(415, 'يجب إرسال الصورة كملف (multipart/form-data)', { code: 'UNSUPPORTED_MEDIA_TYPE' }));
  }
  upload(req, res, (error: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') return next(ApiError.validation({ image: 'حجم الصورة يجب ألا يزيد عن 2 ميجابايت' }));
      return next(ApiError.validation({ image: 'ملف غير صالح، أرسل صورة واحدة فقط' }));
    }
    return next(error);
  });
}

export async function uploadServiceImage(req: Request, res: Response): Promise<void> {
  const file = req.file;
  if (!file) throw ApiError.validation({ image: 'اختر صورة لرفعها' });
  const type = detectImageType(file.buffer);
  if (!type) throw ApiError.validation({ image: 'نوع الصورة غير مدعوم. استخدم PNG أو JPG أو WebP' });

  const directory = path.join(env.uploadsDir, 'services');
  await mkdir(directory, { recursive: true });
  const name = `${Date.now().toString(36)}-${randomBytes(8).toString('hex')}.${type}`;
  await writeFile(path.join(directory, name), file.buffer, { flag: 'wx' });

  ApiResponse.created(res, { url: `/uploads/services/${name}` }, 'تم رفع الصورة');
}
