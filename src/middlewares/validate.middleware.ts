import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodError, ZodType } from 'zod';
import { ApiError, type FieldErrors } from '../utils/ApiError.js';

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

export function validateBody<T>(schema: ZodType<T>): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) return next(zodErrorToApiError(result.error));
    req.body = result.data;
    next();
  };
}

export function validateParams<T>(schema: ZodType<T>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = schema.safeParse({ ...req.params });
    if (!result.success) return next(zodErrorToApiError(result.error));
    res.locals.params = result.data;
    next();
  };
}

/** Validates the query string into `res.locals.query` (Express 5's req.query is read-only). */
export function validateQuery<T>(schema: ZodType<T>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = schema.safeParse({ ...(req.query as Record<string, unknown>) });
    if (!result.success) return next(zodErrorToApiError(result.error));
    res.locals.query = result.data;
    next();
  };
}
