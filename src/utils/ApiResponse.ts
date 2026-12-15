import type { Response } from 'express';
import type { FieldErrors } from './ApiError.js';

export interface SuccessBody<T> {
  success: true;
  message: string;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ErrorBody {
  success: false;
  message: string;
  code: string;
  errors?: FieldErrors;
  details?: unknown;
  requestId?: string;
}

export class ApiResponse {
  static success<T>(
    res: Response,
    data: T,
    message = 'تمت العملية بنجاح',
    statusCode = 200,
    meta?: Record<string, unknown>,
  ): Response<SuccessBody<T>> {
    const body: SuccessBody<T> = { success: true, message, data };
    if (meta) body.meta = meta;
    return res.status(statusCode).json(body);
  }

  static created<T>(res: Response, data: T, message = 'تم الإنشاء بنجاح'): Response<SuccessBody<T>> {
    return ApiResponse.success(res, data, message, 201);
  }

  static noContent(res: Response): Response {
    return res.status(204).send();
  }
}
