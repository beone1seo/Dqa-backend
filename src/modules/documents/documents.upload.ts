import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';

const maxMb = Math.round(env.documents.maxFileBytes / 1024 / 1024);

/**
 * One file (part "file") plus the text fields name / category / notes. The file is held in memory
 * (at most DOCUMENT_MAX_MB) until its content is checked; nothing is written before that.
 * UTF-8 part parameters keep Arabic file names intact.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: { fileSize: env.documents.maxFileBytes, files: 1, fields: 4, fieldSize: 4096, parts: 5, headerPairs: 20 },
}).single('file');

/** Parses the multipart body; multer errors become clean API errors. */
export function parseDocumentUpload(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('multipart/form-data')) {
    return next(new ApiError(415, 'يجب إرسال المستند كملف (multipart/form-data)', { code: 'UNSUPPORTED_MEDIA_TYPE' }));
  }
  upload(req, res, (error: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(new ApiError(413, `حجم الملف يجب ألا يزيد عن ${maxMb} ميجابايت`, { code: 'DOCUMENT_TOO_LARGE', errors: { file: `حجم الملف يجب ألا يزيد عن ${maxMb} ميجابايت` } }));
      }
      return next(ApiError.validation({ file: 'طلب غير صالح: أرسل ملفاً واحداً مع اسم المستند ونوعه وملاحظاته فقط' }));
    }
    return next(error);
  });
}
