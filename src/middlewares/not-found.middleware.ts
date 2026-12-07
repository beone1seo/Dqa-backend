import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../utils/ApiError.js';

/** Catches any request that no route handled. The path is not echoed back to the client. */
export function notFoundMiddleware(_req: Request, _res: Response, next: NextFunction): void {
  next(ApiError.notFound('المسار المطلوب غير موجود'));
}
