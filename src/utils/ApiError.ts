/** Per-field validation messages, e.g. { phone: 'هذا الرقم مسجل بالفعل' }. */
export type FieldErrors = Record<string, string>;

export interface ApiErrorOptions {
  /** Field-level messages returned to the client as `errors`. */
  errors?: FieldErrors;
  /** Stable machine-readable code clients can branch on (e.g. EMAIL_NOT_VERIFIED). */
  code?: string;
  /** Extra non-sensitive data for the client (e.g. retryAfterSeconds). */
  details?: unknown;
}

/** Code used when an error is created without an explicit one, so every error response has a `code`. */
const DEFAULT_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'VALIDATION_FAILED',
  429: 'TOO_MANY_REQUESTS',
  500: 'INTERNAL_ERROR',
  503: 'SERVICE_UNAVAILABLE',
};

export function defaultErrorCode(statusCode: number): string {
  return DEFAULT_CODES[statusCode] ?? (statusCode >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');
}

/**
 * Operational error with an HTTP status code.
 * Throw it anywhere in a request; the error middleware turns it into a response.
 * Messages are user-facing and therefore written in Arabic.
 */
export class ApiError extends Error {
  readonly statusCode: number;
  readonly errors: FieldErrors | undefined;
  /** Stable machine-readable code; defaults from the status code when not given. */
  readonly code: string;
  readonly details: unknown;
  readonly isOperational = true;

  constructor(statusCode: number, message: string, options: ApiErrorOptions = {}) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.errors = options.errors;
    this.code = options.code ?? defaultErrorCode(statusCode);
    this.details = options.details;
    Error.captureStackTrace?.(this, ApiError);
  }

  static badRequest(message = 'طلب غير صالح', options?: ApiErrorOptions): ApiError {
    return new ApiError(400, message, options);
  }

  static unauthorized(message = 'يجب تسجيل الدخول للمتابعة', options?: ApiErrorOptions): ApiError {
    return new ApiError(401, message, options);
  }

  static forbidden(message = 'غير مسموح لك بتنفيذ هذا الإجراء', options?: ApiErrorOptions): ApiError {
    return new ApiError(403, message, options);
  }

  static notFound(message = 'المورد المطلوب غير موجود', options?: ApiErrorOptions): ApiError {
    return new ApiError(404, message, options);
  }

  static conflict(message = 'البيانات مستخدمة بالفعل', options?: ApiErrorOptions): ApiError {
    return new ApiError(409, message, options);
  }

  static validation(errors: FieldErrors, message = 'البيانات المدخلة غير صحيحة'): ApiError {
    return new ApiError(422, message, { errors, code: 'VALIDATION_FAILED' });
  }

  static tooManyRequests(message = 'طلبات كثيرة جداً، حاول مرة أخرى لاحقاً', retryAfterSeconds?: number): ApiError {
    return new ApiError(429, message, {
      code: 'TOO_MANY_REQUESTS',
      ...(retryAfterSeconds !== undefined && { details: { retryAfterSeconds } }),
    });
  }

  static serviceUnavailable(message = 'الخدمة غير متاحة حالياً، حاول مرة أخرى لاحقاً', code = 'SERVICE_UNAVAILABLE'): ApiError {
    return new ApiError(503, message, { code });
  }

  static internal(message = 'حدث خطأ غير متوقع، حاول مرة أخرى لاحقاً'): ApiError {
    return new ApiError(500, message, { code: 'INTERNAL_ERROR' });
  }
}
