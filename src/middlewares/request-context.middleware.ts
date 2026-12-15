import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { createLogger } from '../utils/logger.js';

const log = createLogger('http');

/** Incoming ids are only reused when they look like a plain id (no spaces, quotes or control characters). */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;
export const REQUEST_ID_HEADER = 'X-Request-Id';

/** The id of the current request, set by `requestContext`. Included in error responses and logs. */
export function getRequestId(res: Response): string | undefined {
  return typeof res.locals.requestId === 'string' ? res.locals.requestId : undefined;
}

export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.get(REQUEST_ID_HEADER);
  const requestId = incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
  res.locals.requestId = requestId;
  res.setHeader(REQUEST_ID_HEADER, requestId);

  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const path = req.originalUrl.split('?')[0] ?? req.originalUrl;
    if (path === '/health' && res.statusCode < 400) return;
    const durationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
    const context = { requestId, method: req.method, path, status: res.statusCode, durationMs };
    if (res.statusCode >= 500) log.error('request failed', context);
    else log.info('request', context);
  });

  next();
}
