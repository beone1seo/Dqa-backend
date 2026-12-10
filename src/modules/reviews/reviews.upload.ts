import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';

const maxMb = Math.round(env.documents.maxFileBytes / 1024 / 1024);

/**
 * Multipart parser of DQA file uploads (Admin Dashboard): one "file" part (memory, size-limited,
 * then checked by content like customer documents) and the kind / name / description /
 * customerVisible text fields. Nothing is written anywhere until the service validates it.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: { fileSize: env.documents.maxFileBytes, files: 1, fields: 4, fieldSize: 4096, parts: 5, headerPairs: 20 },
}).single('file');

export function parseReviewFileUpload(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('multipart/form-data')) {
    return next(new ApiError(415, 'يجب إرسال الملف كـ multipart/form-data', { code: 'UNSUPPORTED_MEDIA_TYPE' }));
  }
  upload(req, res, (error: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(new ApiError(413, `حجم الملف يجب ألا يزيد عن ${maxMb} ميجابايت`, { code: 'DOCUMENT_TOO_LARGE', errors: { file: `حجم الملف يجب ألا يزيد عن ${maxMb} ميجابايت` } }));
      }
      return next(ApiError.validation({ file: 'طلب غير صالح: أرسل ملفاً واحداً مع نوعه واسمه ووصفه فقط' }));
    }
    return next(error);
  });
}
