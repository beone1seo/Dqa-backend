import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { ApiError, type FieldErrors } from '../utils/ApiError.js';
import type { ErrorBody } from '../utils/ApiResponse.js';
import { createLogger, serializeError } from '../utils/logger.js';
import { getRequestId } from './request-context.middleware.js';
import { zodErrorToApiError } from './validate.middleware.js';

const log = createLogger('error');

/** MongoDB driver / Mongoose errors that mean "the database cannot be reached right now". */
const DATABASE_UNAVAILABLE_ERRORS = new Set([
  'MongooseServerSelectionError',
  'MongoServerSelectionError',
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoNotConnectedError',
  'MongoTopologyClosedError',
  'MongoPoolClearedError',
]);

function isDatabaseUnavailable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (DATABASE_UNAVAILABLE_ERRORS.has(err.name)) return true;
  // Mongoose queues queries while disconnected and fails them after `bufferTimeoutMS`.
  return err.name === 'MongooseError' && /buffering timed out/i.test(err.message);
}

/** Field names of a duplicate-key error (never the duplicated values themselves). */
function duplicateFields(err: { keyPattern?: unknown; keyValue?: unknown }): FieldErrors | undefined {
  const source = err.keyPattern ?? err.keyValue;
  if (typeof source !== 'object' || source === null) return undefined;
  const fields = Object.keys(source).filter((field) => /^[A-Za-z][\w.]*$/.test(field));
  return fields.length > 0 ? Object.fromEntries(fields.map((field) => [field, 'هذه القيمة مستخدمة بالفعل'])) : undefined;
}

/**
 * Converts any thrown value into an ApiError with a status code, a stable `code` and a safe
 * Arabic message. Anything unrecognized becomes a generic 500 (details only go to the server log).
 */
export function normalizeError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof ZodError) return zodErrorToApiError(err);

  // Database
  if (isDatabaseUnavailable(err)) {
    return ApiError.serviceUnavailable('الخدمة غير متاحة مؤقتاً، حاول مرة أخرى بعد قليل', 'DATABASE_UNAVAILABLE');
  }
  if (err instanceof mongoose.Error.ValidationError) {
    return ApiError.validation(Object.fromEntries(Object.values(err.errors).map((e) => [e.path, 'قيمة غير صالحة'])));
  }
  if (err instanceof mongoose.Error.CastError) return ApiError.badRequest('معرّف أو قيمة غير صالحة', { code: 'INVALID_ID' });

  // Tokens verified outside token.service (which already maps its own errors)
  if (err instanceof jwt.TokenExpiredError) {
    return ApiError.unauthorized('انتهت صلاحية الجلسة، يرجى تحديثها', { code: 'TOKEN_EXPIRED' });
  }
  if (err instanceof jwt.JsonWebTokenError) {
    return ApiError.unauthorized('جلسة غير صالحة، يرجى تسجيل الدخول مرة أخرى', { code: 'INVALID_TOKEN' });
  }

  if (typeof err === 'object' && err !== null) {
    const e = err as { code?: unknown; type?: unknown; keyPattern?: unknown; keyValue?: unknown };
    // MongoDB duplicate key (services translate the expected ones into specific field errors first)
    if (e.code === 11000) {
      const errors = duplicateFields(e);
      return ApiError.conflict('البيانات مستخدمة بالفعل', { code: 'DUPLICATE_RECORD', ...(errors && { errors }) });
    }
    // Body parser errors
    if (e.type === 'entity.parse.failed') return ApiError.badRequest('صيغة البيانات المرسلة غير صحيحة', { code: 'INVALID_JSON' });
    if (e.type === 'entity.too.large') return new ApiError(413, 'حجم البيانات المرسلة كبير جداً');
    if (e.type === 'charset.unsupported' || e.type === 'encoding.unsupported') {
      return new ApiError(415, 'ترميز البيانات غير مدعوم', { code: 'UNSUPPORTED_ENCODING' });
    }
  }

  return ApiError.internal();
}

/**
 * Centralized error handler. Must be registered after all routes.
 *
 * Response: { success: false, message, code, errors?, details?, requestId }.
 * Clients never receive stack traces, database errors, tokens or other internals. Server-side,
 * 5xx errors are logged with the request id and a reduced error (name / message / code / stack);
 * 4xx errors are expected client mistakes and are not logged as errors.
 */
export function errorMiddleware(err: unknown, req: Request, res: Response, next: NextFunction): void {
  // The response is already streaming: let Express close the connection.
  if (res.headersSent) return next(err);

  const apiError = normalizeError(err);
  const requestId = getRequestId(res);
  const path = req.originalUrl.split('?')[0];

  if (apiError.statusCode >= 500) {
    const expectedOutage = err instanceof ApiError || apiError.code === 'DATABASE_UNAVAILABLE';
    const context = { requestId, method: req.method, path, status: apiError.statusCode, code: apiError.code, error: serializeError(err) };
    if (expectedOutage) log.warn('service unavailable', context);
    else log.error('unhandled error', context);
  }

  const body: ErrorBody = { success: false, message: apiError.message, code: apiError.code };
  if (apiError.errors) body.errors = apiError.errors;
  if (apiError.details !== undefined) body.details = apiError.details;
  if (requestId) body.requestId = requestId;

  const retryAfter = (apiError.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
  if (apiError.statusCode === 429 && typeof retryAfter === 'number') res.setHeader('Retry-After', String(retryAfter));

  res.status(apiError.statusCode).json(body);
}
