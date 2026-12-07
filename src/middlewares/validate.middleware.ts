import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodError, ZodType } from 'zod';
import { ApiError, type FieldErrors } from '../utils/ApiError.js';

/**
 * Maps a ZodError to the API's error contract:
 *  - structural problems (body is not an object, unknown/extra fields) -> 400 Bad Request
 *  - field-level rule violations                                      -> 422 with `errors` per field
 */
export function zodErrorToApiError(error: ZodError): ApiError {
  const structural = error.issues.some(
    (issue) => issue.code === 'unrecognized_keys' || (issue.path.length === 0 && issue.code === 'invalid_type'),
  );
  if (structural) return ApiError.badRequest('طلب غير صالح: يحتوي على حقول غير مسموح بها أو صيغة غير صحيحة');

  const errors: FieldErrors = {};
  for (const issue of error.issues) {
    const field = issue.path.map(String).join('.') || 'body';
    errors[field] ??= issue.message;
  }
  return ApiError.validation(errors);
}

/**
 * Validates and replaces req.body with the parsed value. Schemas are strict objects, so only
 * allow-listed fields reach the services (prevents mass assignment and operator injection).
 */
export function validateBody<T>(schema: ZodType<T>): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) return next(zodErrorToApiError(result.error));
    req.body = result.data;
    next();
  };
}
