import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Wraps an async route handler and forwards rejected promises to the error middleware.
 * Express 5 already does this natively; the wrapper keeps the intent explicit and
 * keeps handlers portable.
 */
export const asyncHandler =
  <Req extends Request = Request, Res extends Response = Response>(
    handler: (req: Req, res: Res, next: NextFunction) => Promise<unknown>,
  ): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(handler(req as Req, res as Res, next)).catch(next);
  };
