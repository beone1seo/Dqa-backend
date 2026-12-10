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
import swaggerUi from "swagger-ui-express";
import swaggerSpec from "./config/swagger.js";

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
  // JSON bodies: 100 kB, except the Dashboard page drafts (a whole legal document per request).
  const jsonBody = express.json({ limit: '100kb' });
  const pageDraftBody = express.json({ limit: '1mb' });
  app.use((req, res, next) => (/^\/api\/admin\/pages\/[a-z]+\/draft$/.test(req.path) ? pageDraftBody : jsonBody)(req, res, next));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(cookieParser());
  app.use(rejectOperatorInjection);

  // Swagger API Documentation
  app.use(
    '/api-docs',
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec)
  );

  // Infrastructure: health check for the host / uptime monitors. 200 when the database is
  // connected, 503 otherwise. Exposes no configuration or secrets.
  /**
   * @openapi
   * /health:
   *   get:
   *     tags: [Health]
   *     summary: Service health (database connectivity)
   *     description: No X-DQA-Client header required.
   *     responses:
   *       200:
   *         description: Service is healthy.
   *         content:
   *           application/json:
   *             schema:
   *               allOf:
   *                 - $ref: '#/components/schemas/SuccessResponse'
   *                 - type: object
   *                   properties:
   *                     data:
   *                       $ref: '#/components/schemas/HealthStatus'
   *       503:
   *         description: Database is not connected (DATABASE_UNAVAILABLE); `details` holds the same health object.
   *         content:
   *           application/json:
   *             schema:
   *               allOf:
   *                 - $ref: '#/components/schemas/ErrorResponse'
   *                 - type: object
   *                   properties:
   *                     details:
   *                       $ref: '#/components/schemas/HealthStatus'
   */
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

  // Images uploaded from the Admin Dashboard (service images). Read-only, no directory listing,
  // loadable by the website on another origin (helmet's default CORP is same-origin).
  app.use(
    '/uploads',
    express.static(env.uploadsDir, {
      index: false,
      dotfiles: 'deny',
      fallthrough: true,
      maxAge: '7d',
      immutable: true,
      setHeaders: (res) => {
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'");
      },
    }),
  );

  // Feature routes
  app.use('/api', apiRouter);

  // Fallbacks (must be last)
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}
