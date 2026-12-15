import { Router } from 'express';
import { adminRouter } from '../modules/admin/admin.routes.js';
import { adminInvitationsRouter } from '../modules/admin-access/admin-access.routes.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { catalogRouter } from '../modules/catalog/catalog.routes.js';
import { documentsRouter } from '../modules/documents/documents.routes.js';
import { reviewsRouter } from '../modules/reviews/reviews.routes.js';
import { notificationsRouter } from '../modules/notifications/notifications.routes.js';
import { seoRouter } from '../modules/seo/seo.routes.js';
import { pagesRouter } from '../modules/content/content.routes.js';
import { redirectsRouter } from '../modules/slugs/slugs.routes.js';
import { pricingRouter } from '../modules/pricing/pricing.routes.js';
import { contactRouter } from '../modules/contact/contact.routes.js';
import { questionnairesRouter } from '../modules/questionnaires/questionnaire.routes.js';
import { myRequestsRouter } from '../modules/requests/my-requests.routes.js';
import { profileRouter } from '../modules/profile/profile.routes.js';
import { calculatorsRouter } from '../modules/calculators/calculator.routes.js';
import { articlesRouter } from '../modules/articles/article.routes.js';
import { appIconRouter } from '../modules/app-icon/app-icon.routes.js';

/**
 * Central API router, mounted at /api.
 *
 * Each feature lives in src/modules/<feature>/ and exports its own router.
 * Protected feature routes use `requireAuth` (src/middlewares/auth.middleware.ts); guests have no
 * session and are rejected with 401.
 */
export const apiRouter = Router();

apiRouter.use('/auth', authRouter);
// The signed-in user's own personal and establishment details ("حسابي").
apiRouter.use('/profile', profileRouter);
apiRouter.use('/notifications', notificationsRouter);
// The signed-in customer's own documents ("مستنداتي").
apiRouter.use('/documents', documentsRouter);
apiRouter.use('/review-requests', reviewsRouter);
// "طلباتي": the customer's service requests and contact messages in one list.
apiRouter.use('/my-requests', myRequestsRouter);
// Public SEO settings of the website pages (GET /api/seo/pages).
apiRouter.use('/seo', seoRouter);
// Published content pages: من نحن, سياسة الخصوصية, الشروط والأحكام (GET /api/pages/:key).
apiRouter.use('/pages', pagesRouter);
// Old addresses after a slug change (GET /api/redirects/resolve?path=...).
apiRouter.use('/redirects', redirectsRouter);
// "أسعارنا": price list managed in the Dashboard (GET /api/pricing).
apiRouter.use('/pricing', pricingRouter);
// "الآلة الحاسبة": tax calculators, financial advisor and references (GET /api/calculators).
apiRouter.use('/calculators', calculatorsRouter);
// "المقالات": published articles (GET /api/articles, GET /api/articles/:slug).
apiRouter.use('/articles', articlesRouter);
// "تواصل معانا": contact details, contact form and the customer's own conversations.
apiRouter.use('/contact', contactRouter);
// "أيقونة التطبيق": which packaged launcher icon the mobile app shows (GET /api/app-icon).
apiRouter.use('/app-icon', appIconRouter);
// Admin Dashboard (role admin only).
apiRouter.use('/admin', adminRouter);
// An invited account opens and answers its Dashboard invitation (signed in, any role).
apiRouter.use('/admin-invitations', adminInvitationsRouter);
// Public services catalogue and quick health check (GET /api/services, GET /api/health-check).
apiRouter.use(catalogRouter);
// Guided questions of a service (GET /api/services/:serviceId/questionnaire), signed-in users only.
apiRouter.use(questionnairesRouter);
