import { Router } from 'express';
import { authRouter } from '../modules/auth/auth.routes.js';
import { notificationsRouter } from '../modules/notifications/notifications.routes.js';

/**
 * Central API router, mounted at /api.
 *
 * Each feature lives in src/modules/<feature>/ and exports its own router.
 * Protected feature routes use `requireAuth` (src/middlewares/auth.middleware.ts); guests have no
 * session and are rejected with 401.
 */
export const apiRouter = Router();

apiRouter.use('/auth', authRouter);
apiRouter.use('/notifications', notificationsRouter);
