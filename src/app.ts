import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { corsOptions } from './config/cors.js';
import { env } from './config/env.js';
import { getDatabaseStatus, isDatabaseConnected } from './config/database.js';
import { errorMiddleware } from './middlewares/error.middleware.js';
import { notFoundMiddleware } from './middlewares/not-found.middleware.js';
import { getRequestId, requestContext } from './middlewares/request-context.middleware.js';
import { rejectOperatorInjection } from './middlewares/request-guard.middleware.js';
import { apiRouter } from './routes/index.js';
import { ApiResponse, type ErrorBody } from './utils/ApiResponse.js';

export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');
  // Number of trusted reverse proxies, so req.ip (used by rate limiting) is the real client address.
  app.set('trust proxy', env.trustProxy);

  // Request id + access log (first, so every response, including errors, carries X-Request-Id)
  app.use(requestContext);

  // Security and parsing
  app.use(helmet());
  app.use(cors(corsOptions));
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(cookieParser());
  app.use(rejectOperatorInjection);

  // Infrastructure: health check for the host / uptime monitors. 200 when the database is
  // connected, 503 otherwise. Exposes no configuration or secrets.
  app.get('/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const health = {
      status: isDatabaseConnected() ? 'ok' : 'degraded',
      environment: env.nodeEnv,
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      database: getDatabaseStatus(),
    };
    if (health.status === 'ok') {
      ApiResponse.success(res, health, 'Service is healthy');
    } else {
      const requestId = getRequestId(res);
      const body: ErrorBody = {
        success: false,
        message: 'Database is not connected',
        code: 'DATABASE_UNAVAILABLE',
        details: health,
        ...(requestId && { requestId }),
      };
      res.status(503).json(body);
    }
  });

  // Feature routes
  app.use('/api', apiRouter);

  // Fallbacks (must be last)
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}
