import swaggerJsdoc from 'swagger-jsdoc';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../utils/logger.js';
import { env } from './env.js';

/**
 * OpenAPI (Swagger) specification, served by swagger-ui at /api-docs (see src/app.ts).
 *
 * Paths come from the `@openapi` JSDoc blocks next to each route (src/modules/** /*.routes.ts and
 * the /health route in src/app.ts). Shared schemas, parameters and responses are defined once
 * below and referenced from those blocks with `$ref`.
 *
 * Route discovery follows the file this module was loaded from, not NODE_ENV: running from
 * TypeScript sources (tsx, `npm run dev`) scans `.ts` files under src/, running the compiled build
 * (`npm start`) scans `.js` files under dist/ (tsc keeps the JSDoc comments). Globs use forward
 * slashes, as glob requires, also on Windows.
 */
const currentFile = fileURLToPath(import.meta.url);
const sourceRoot = path.resolve(path.dirname(currentFile), '..');
const extension = path.extname(currentFile) === '.ts' ? 'ts' : 'js';
const toGlob = (...segments: string[]) => path.join(sourceRoot, ...segments).split(path.sep).join('/');

const apis = [toGlob('modules', '**', `*.routes.${extension}`), toGlob(`app.${extension}`)];

const log = createLogger('swagger');

/**
 * Public production API origin (Hostinger), as documented in README "Production deployment" and
 * used by the website build (website/DQA/.env.production VITE_API_URL).
 */
const PRODUCTION_API_URL = 'https://api.dqaaccounting.com';

/**
 * Production "Try it out" target: API_BASE_URL when it is set to a valid https origin (e.g. if the
 * API moves to another domain), otherwise the documented production origin. An invalid value is
 * ignored with a warning instead of stopping the server.
 */
function productionServerUrl(): string {
  const configured = process.env.API_BASE_URL?.trim().replace(/\/+$/, '');
  if (!configured) return PRODUCTION_API_URL;
  try {
    const url = new URL(configured);
    if (url.protocol === 'https:' && url.origin === configured) return configured;
  } catch {
    /* reported below */
  }
  log.warn('API_BASE_URL ignored: it must be an https origin without a path, e.g. https://api.dqaaccounting.com', { fallback: PRODUCTION_API_URL });
  return PRODUCTION_API_URL;
}

/**
 * Production: the public https API, so the docs at https://api.dqaaccounting.com/api-docs call the
 * live API. Development / test: the server the docs page is opened from (any localhost port).
 */
const servers = env.isProduction
  ? [{ url: productionServerUrl(), description: 'Production API (Hostinger)' }]
  : [{ url: '/', description: `Development server (this host, e.g. http://localhost:${env.port})` }];

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
});

const swaggerOptions: swaggerJsdoc.Options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'DQA Backend API',
      version: '1.0.0',
      description: [
        'DQA Backend API Documentation.',
        '',
        '**Client header.** Every `/api/auth/*` and `/api/notifications/*` request must send',
        '`X-DQA-Client: web` or `X-DQA-Client: mobile`. It decides how sessions are delivered:',
        'web sessions use HttpOnly cookies (`dqa_at`, `dqa_rt`), mobile sessions receive the tokens',
        'in the response body and send the access token as `Authorization: Bearer <token>`.',
        '',
        '**JSON only.** `POST`, `PUT` and `PATCH` requests must use `Content-Type: application/json`',
        '(otherwise 415). Request bodies are strict: unknown fields are rejected with 400.',
        '',
        '**Envelope.** Success: `{ success: true, message, data, meta? }`.',
        'Error: `{ success: false, message, code, errors?, details?, requestId? }`.',
        'Messages are user-facing Arabic text; clients branch on `code`.',
        '',
        '**Testing with Try it out.**',
        '- Pick `mobile` or `web` in the required `X-DQA-Client` field of each operation.',
        '- Bearer (mobile): call `POST /api/auth/login` with `X-DQA-Client: mobile`, copy `data.tokens.accessToken`,',
        '  then click **Authorize** → BearerAuth and paste it (without the `Bearer ` prefix).',
        '- Cookie (web): call `POST /api/auth/login` with `X-DQA-Client: web`; the browser stores the HttpOnly',
        '  `dqa_at` / `dqa_rt` cookies and sends them on later same-site requests automatically',
        '  (HttpOnly cookies cannot be typed into the Authorize dialog).',
        '- These are real requests against the selected server: in production they act on live accounts and data.',
      ].join('\n'),
    },
    servers,
    tags: [
      { name: 'Health', description: 'Infrastructure health check' },
      { name: 'Auth', description: 'Registration, email verification, sessions and password recovery' },
      { name: 'Profile', description: "The signed-in user's own personal and establishment details" },
      { name: 'Push subscriptions', description: 'Push destinations (open to guests)' },
      { name: 'Notifications', description: 'In-app notification inbox and preferences (signed-in users)' },
      { name: 'SEO', description: 'Public SEO settings of the website pages' },
      { name: 'Documents', description: "The signed-in customer's own documents (strictly isolated per account)" },
      { name: 'Admin - Documents', description: 'Customers and their documents, read-only (role admin only)' },
      { name: 'Review Requests', description: "The signed-in customer's document review requests, quotations and DQA files (strictly isolated per account)" },
      { name: 'Admin - Review Requests', description: 'Review request queue, status workflow, messages, internal notes, quotations and files (role admin only)' },
      { name: 'Contact', description: "Contact details, the contact form (guests included) and the customer's own conversations" },
      { name: 'Admin - Contact', description: 'Contact details, social links and customer messages (role admin only)' },
      { name: 'Admin - Notification campaigns', description: 'Admin announcements to website / app users (role admin only)' },
      { name: 'Admin - SEO', description: 'Website SEO settings per page (role admin only)' },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Access token (mobile clients, `X-DQA-Client: mobile`).',
        },
        CookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: 'dqa_at',
          description:
            'HttpOnly access-token cookie (web clients, `X-DQA-Client: web`). Set by POST /api/auth/login, ' +
            'POST /api/auth/verify-email or POST /api/auth/refresh with the web client; the browser sends it automatically.',
        },
      },
      parameters: {
        ClientHeader: {
          name: 'X-DQA-Client',
          in: 'header',
          required: true,
          description: 'Client platform. Decides how sessions are delivered (cookies for web, response body for mobile).',
          schema: { type: 'string', enum: ['web', 'mobile'] },
        },
        NotificationId: {
          name: 'id',
          in: 'path',
          required: true,
          description: 'Notification id (24-character hex ObjectId).',
          schema: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' },
        },
      },
      schemas: {
        // ------------------------------------------------------------ envelope
        ErrorResponse: {
          type: 'object',
          required: ['success', 'message', 'code'],
          properties: {
            success: { type: 'boolean', enum: [false] },
            message: { type: 'string', description: 'User-facing message (Arabic).' },
            code: { type: 'string', description: 'Stable machine-readable error code.', example: 'VALIDATION_FAILED' },
            errors: {
              type: 'object',
              description: 'Per-field messages (validation and duplicate-record errors).',
              additionalProperties: { type: 'string' },
            },
            details: { description: 'Extra non-sensitive data, e.g. `{ retryAfterSeconds }`.' },
            requestId: { type: 'string', description: 'Matches the X-Request-Id response header.' },
          },
        },
        SuccessResponse: {
          type: 'object',
          required: ['success', 'message', 'data'],
          properties: {
            success: { type: 'boolean', enum: [true] },
            message: { type: 'string', description: 'User-facing message (Arabic).' },
            data: {},
            meta: { type: 'object', additionalProperties: true },
          },
        },
        NullDataResponse: {
          allOf: [
            { $ref: '#/components/schemas/SuccessResponse' },
            { type: 'object', properties: { data: { type: 'object', nullable: true, enum: [null] } } },
          ],
        },

        HealthStatus: {
          type: 'object',
          required: ['status', 'environment', 'uptime', 'timestamp', 'database'],
          properties: {
            status: { type: 'string', enum: ['ok', 'degraded'] },
            environment: { type: 'string' },
            uptime: { type: 'integer', description: 'Process uptime in seconds.' },
            timestamp: { type: 'string', format: 'date-time' },
            database: { type: 'string', description: 'Mongoose connection state, e.g. connected, disconnected.' },
          },
        },

        // ------------------------------------------------------------ auth
        PublicUser: {
          type: 'object',
          required: ['id', 'firstName', 'secondName', 'thirdName', 'email', 'phone', 'annualTransactionVolume', 'isEmailVerified', 'role', 'createdAt'],
          properties: {
            id: { type: 'string' },
            firstName: { type: 'string' },
            secondName: { type: 'string' },
            thirdName: { type: 'string' },
            email: { type: 'string', format: 'email' },
            phone: { type: 'string', description: 'E.164 Egyptian mobile number.', example: '+201012345678' },
            annualTransactionVolume: { $ref: '#/components/schemas/AnnualTransactionVolumeNullable' },
            isEmailVerified: { type: 'boolean' },
            role: { type: 'string', enum: ['user', 'admin'], description: 'admin opens the Admin Dashboard on the website.' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        AnnualTransactionVolume: {
          type: 'string',
          enum: ['just_starting', 'under_1m', 'from_1m_to_20m', 'over_20m'],
        },
        AnnualTransactionVolumeNullable: {
          type: 'string',
          nullable: true,
          enum: ['just_starting', 'under_1m', 'from_1m_to_20m', 'over_20m', null],
        },
        SessionTokens: {
          type: 'object',
          required: ['accessToken', 'refreshToken', 'accessTokenExpiresIn', 'refreshTokenExpiresIn'],
          properties: {
            accessToken: { type: 'string', description: 'JWT access token (send as `Authorization: Bearer`).' },
            refreshToken: { type: 'string' },
            accessTokenExpiresIn: { type: 'integer', description: 'Seconds.' },
            refreshTokenExpiresIn: { type: 'integer', description: 'Seconds.' },
          },
        },
        SessionData: {
          description:
            'Mobile clients receive `{ user, tokens }`. Web clients receive `{ user, accessTokenExpiresIn }`; ' +
            'their tokens are set as HttpOnly cookies (`dqa_at`, `dqa_rt`).',
          oneOf: [
            {
              title: 'Mobile session',
              type: 'object',
              required: ['user', 'tokens'],
              properties: { user: { $ref: '#/components/schemas/PublicUser' }, tokens: { $ref: '#/components/schemas/SessionTokens' } },
            },
            {
              title: 'Web session',
              type: 'object',
              required: ['user', 'accessTokenExpiresIn'],
              properties: { user: { $ref: '#/components/schemas/PublicUser' }, accessTokenExpiresIn: { type: 'integer', description: 'Seconds.' } },
            },
          ],
        },
        SessionResponse: {
          allOf: [{ $ref: '#/components/schemas/SuccessResponse' }, { type: 'object', properties: { data: { $ref: '#/components/schemas/SessionData' } } }],
        },
        OtpTimers: {
          type: 'object',
          required: ['expiresInSeconds', 'resendAvailableInSeconds'],
          properties: {
            expiresInSeconds: { type: 'integer' },
            resendAvailableInSeconds: { type: 'integer' },
          },
        },
        VerificationTicket: {
          allOf: [
            {
              type: 'object',
              required: ['email', 'maskedEmail', 'verificationToken'],
              properties: {
                email: { type: 'string', format: 'email' },
                maskedEmail: { type: 'string' },
                verificationToken: { type: 'string', description: 'Opaque ticket required to verify / resend for this registration.' },
              },
            },
            { $ref: '#/components/schemas/OtpTimers' },
          ],
        },
        UnverifiedLoginDetails: {
          description: '`details` of the 403 EMAIL_NOT_VERIFIED login error.',
          allOf: [
            { $ref: '#/components/schemas/VerificationTicket' },
            { type: 'object', required: ['emailSent'], properties: { emailSent: { type: 'boolean' } } },
          ],
        },
        RegisterRequest: {
          type: 'object',
          additionalProperties: false,
          required: ['firstName', 'secondName', 'thirdName', 'email', 'phone', 'password', 'confirmPassword', 'legalConsent'],
          properties: {
            firstName: { type: 'string', maxLength: 100, description: 'Arabic or English letters, 2-30 characters after normalization.' },
            secondName: { type: 'string', maxLength: 100 },
            thirdName: { type: 'string', maxLength: 100 },
            email: { type: 'string', format: 'email', maxLength: 320 },
            phone: {
              type: 'string',
              maxLength: 32,
              description: 'Egyptian mobile number: 01[0125]XXXXXXXX, +201[0125]XXXXXXXX or 00201[0125]XXXXXXXX.',
              example: '01012345678',
            },
            password: {
              type: 'string',
              format: 'password',
              maxLength: 512,
              description: '8-64 characters with an uppercase letter, a lowercase letter and a special character.',
            },
            confirmPassword: { type: 'string', format: 'password', maxLength: 512 },
            annualTransactionVolume: { $ref: '#/components/schemas/AnnualTransactionVolumeNullable' },
            legalConsent: {
              type: 'object',
              additionalProperties: false,
              required: ['accepted', 'termsVersion', 'privacyVersion'],
              description: 'Acceptance of the Terms of Use and Privacy Policy versions currently in force.',
              properties: {
                accepted: { type: 'boolean', enum: [true] },
                termsVersion: { type: 'string', maxLength: 16, example: '1.0' },
                privacyVersion: { type: 'string', maxLength: 16, example: '1.0' },
              },
            },
          },
        },
        VerificationTicketRequest: {
          type: 'object',
          additionalProperties: false,
          required: ['verificationToken'],
          properties: { verificationToken: { type: 'string', maxLength: 128 } },
        },
        VerifyEmailRequest: {
          type: 'object',
          additionalProperties: false,
          required: ['verificationToken', 'otp'],
          properties: {
            verificationToken: { type: 'string', maxLength: 128 },
            otp: { type: 'string', maxLength: 16, description: '6-digit code (Arabic-Indic digits are accepted).', example: '123456' },
          },
        },
        LoginRequest: {
          type: 'object',
          additionalProperties: false,
          required: ['identifier', 'password'],
          properties: {
            identifier: { type: 'string', maxLength: 320, description: 'Email address or Egyptian mobile number.', example: 'name@company.com' },
            password: { type: 'string', format: 'password', maxLength: 512 },
          },
        },
        RefreshTokenRequest: {
          type: 'object',
          additionalProperties: false,
          properties: {
            refreshToken: { type: 'string', maxLength: 256, description: 'Mobile clients only; web clients use the `dqa_rt` cookie.' },
          },
        },
        EmailRequest: {
          type: 'object',
          additionalProperties: false,
          required: ['email'],
          properties: { email: { type: 'string', format: 'email', maxLength: 320 } },
        },
        EmailOtpRequest: {
          type: 'object',
          additionalProperties: false,
          required: ['email', 'otp'],
          properties: {
            email: { type: 'string', format: 'email', maxLength: 320 },
            otp: { type: 'string', maxLength: 16, description: '6-digit code.', example: '123456' },
          },
        },
        ResetPasswordRequest: {
          type: 'object',
          additionalProperties: false,
          required: ['resetToken', 'newPassword', 'confirmNewPassword'],
          properties: {
            resetToken: { type: 'string', maxLength: 256, pattern: '^[A-Za-z0-9_-]{20,}$' },
            newPassword: { type: 'string', format: 'password', maxLength: 512 },
            confirmNewPassword: { type: 'string', format: 'password', maxLength: 512 },
          },
        },
        ChangePasswordRequest: {
          type: 'object',
          additionalProperties: false,
          required: ['currentPassword', 'newPassword', 'confirmNewPassword'],
          properties: {
            currentPassword: { type: 'string', format: 'password', maxLength: 512 },
            newPassword: { type: 'string', format: 'password', maxLength: 512, description: 'Must differ from currentPassword.' },
            confirmNewPassword: { type: 'string', format: 'password', maxLength: 512 },
          },
        },
        RecoveryAck: {
          type: 'object',
          required: ['maskedEmail', 'expiresInSeconds', 'resendAvailableInSeconds'],
          properties: {
            maskedEmail: { type: 'string' },
            expiresInSeconds: { type: 'integer' },
            resendAvailableInSeconds: { type: 'integer' },
          },
        },

        // ------------------------------------------------------------ notifications
        PublicNotification: {
          type: 'object',
          required: ['id', 'type', 'category', 'title', 'body', 'read', 'readAt', 'createdAt', 'destination', 'context'],
          properties: {
            id: { type: 'string' },
            type: { type: 'string', enum: ['account_created', 'password_reset', 'password_changed', 'new_login'] },
            category: { type: 'string', enum: ['account', 'security'] },
            title: { type: 'string' },
            body: { type: 'string' },
            read: { type: 'boolean' },
            readAt: { type: 'string', format: 'date-time', nullable: true },
            createdAt: { type: 'string', format: 'date-time' },
            destination: {
              type: 'object',
              nullable: true,
              required: ['screen', 'params'],
              properties: {
                screen: { type: 'string', enum: ['home', 'notifications', 'terms', 'privacy'] },
                params: { type: 'object', additionalProperties: { type: 'string' } },
              },
            },
            context: {
              type: 'object',
              nullable: true,
              properties: { platform: { type: 'string', enum: ['web', 'mobile'] } },
            },
          },
        },
        NotificationPreferences: {
          type: 'object',
          required: ['pushEnabled', 'updatedAt'],
          properties: {
            pushEnabled: { type: 'boolean' },
            updatedAt: { type: 'string', format: 'date-time', nullable: true },
          },
        },
        // ------------------------------------------------------------ SEO
        SeoPageInput: {
          type: 'object',
          description: 'Settings of one website page. Empty strings mean "use the page default".',
          required: ['path', 'label', 'metaTitle', 'metaDescription', 'keywords', 'canonicalUrl', 'robotsIndex', 'robotsFollow', 'ogTitle', 'ogDescription', 'ogImageUrl', 'twitterCard', 'twitterTitle', 'twitterDescription', 'twitterImageUrl', 'contentHeading', 'contentBody'],
          additionalProperties: false,
          properties: {
            path: { type: 'string', maxLength: 200, example: '/services/*', description: 'Route pattern: "/x", "/x/:param" or "/x/*".' },
            label: { type: 'string', maxLength: 80 },
            metaTitle: { type: 'string', maxLength: 120 },
            metaDescription: { type: 'string', maxLength: 320 },
            keywords: { type: 'string', maxLength: 300 },
            canonicalUrl: { type: 'string', maxLength: 500, description: 'https URL, a site path ("/services") or empty.' },
            robotsIndex: { type: 'boolean' },
            robotsFollow: { type: 'boolean' },
            ogTitle: { type: 'string', maxLength: 120 },
            ogDescription: { type: 'string', maxLength: 320 },
            ogImageUrl: { type: 'string', description: 'Uploaded image (/uploads/...) or https URL, or empty.' },
            twitterCard: { type: 'string', enum: ['summary', 'summary_large_image'] },
            twitterTitle: { type: 'string', maxLength: 120 },
            twitterDescription: { type: 'string', maxLength: 320 },
            twitterImageUrl: { type: 'string' },
            contentHeading: { type: 'string', maxLength: 160 },
            contentBody: { type: 'string', maxLength: 5000 },
          },
        },
        PublicSeoPage: {
          allOf: [
            { type: 'object', required: ['key'], properties: { key: { type: 'string', example: 'home' } } },
            { $ref: '#/components/schemas/SeoPageInput' },
          ],
        },
        // ------------------------------------------------------------ notification campaigns
        CampaignDestination: {
          type: 'object',
          nullable: true,
          description: 'Tap target. null = the notification itself in the inbox. service: slug path; link: https URL.',
          required: ['screen'],
          properties: {
            screen: { type: 'string', enum: ['home', 'services', 'service', 'health-check', 'terms', 'privacy', 'link'] },
            path: { type: 'string', example: 'company-formation/new-company' },
            url: { type: 'string', example: 'https://example.com/offer' },
          },
        },
        CampaignInput: {
          type: 'object',
          required: ['title', 'body', 'platform', 'audience'],
          properties: {
            title: { type: 'string', minLength: 3, maxLength: 120 },
            body: { type: 'string', minLength: 3, maxLength: 500 },
            webDestination: { $ref: '#/components/schemas/CampaignDestination' },
            appDestination: { $ref: '#/components/schemas/CampaignDestination' },
            platform: { type: 'string', enum: ['mobile', 'web', 'both'] },
            audience: {
              type: 'object',
              required: ['type'],
              description: 'All verified users, or one user by email.',
              properties: { type: { type: 'string', enum: ['all', 'user'] }, email: { type: 'string', format: 'email' } },
            },
          },
        },
        CampaignChannelTally: {
          type: 'object',
          properties: { accepted: { type: 'integer' }, failed: { type: 'integer' }, unavailable: { type: 'integer' } },
        },
        CampaignPerson: {
          type: 'object',
          nullable: true,
          properties: { fullName: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' } },
        },
        Campaign: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            body: { type: 'string' },
            webDestination: { $ref: '#/components/schemas/CampaignDestination' },
            appDestination: { $ref: '#/components/schemas/CampaignDestination' },
            platform: { type: 'string', enum: ['mobile', 'web', 'both'] },
            audience: { type: 'object', properties: { type: { type: 'string', enum: ['all', 'user'] }, user: { $ref: '#/components/schemas/CampaignPerson' } } },
            status: { type: 'string', enum: ['draft', 'queued', 'sending', 'sent', 'failed'] },
            createdBy: { $ref: '#/components/schemas/CampaignPerson' },
            sentBy: { $ref: '#/components/schemas/CampaignPerson' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
            queuedAt: { type: 'string', format: 'date-time', nullable: true },
            startedAt: { type: 'string', format: 'date-time', nullable: true },
            completedAt: { type: 'string', format: 'date-time', nullable: true },
            lastError: { type: 'string', nullable: true },
            stats: {
              type: 'object',
              description: 'Push results are what the push services accepted or rejected; they do not confirm display.',
              properties: {
                targeted: { type: 'integer' },
                inboxCreated: { type: 'integer' },
                duplicates: { type: 'integer' },
                pushDisabled: { type: 'integer' },
                noDevices: { type: 'integer' },
                web: { $ref: '#/components/schemas/CampaignChannelTally' },
                mobile: { $ref: '#/components/schemas/CampaignChannelTally' },
              },
            },
          },
        },
        RegisterSubscriptionRequest: {
          oneOf: [
            {
              title: 'Web Push subscription',
              type: 'object',
              additionalProperties: false,
              required: ['channel', 'installationId', 'subscription'],
              properties: {
                channel: { type: 'string', enum: ['web'] },
                installationId: { $ref: '#/components/schemas/InstallationId' },
                subscription: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['endpoint', 'keys'],
                  description: 'Browser `PushSubscription.toJSON()`.',
                  properties: {
                    endpoint: { type: 'string', format: 'uri', maxLength: 2048, description: 'https URL of the push service.' },
                    expirationTime: { type: 'integer', nullable: true, minimum: 1 },
                    keys: {
                      type: 'object',
                      additionalProperties: false,
                      required: ['p256dh', 'auth'],
                      properties: {
                        p256dh: { type: 'string', maxLength: 256, pattern: '^[A-Za-z0-9_-]+={0,2}$' },
                        auth: { type: 'string', maxLength: 64, pattern: '^[A-Za-z0-9_-]+={0,2}$' },
                      },
                    },
                  },
                },
              },
            },
            {
              title: 'Expo push token',
              type: 'object',
              additionalProperties: false,
              required: ['channel', 'installationId', 'platform', 'token'],
              properties: {
                channel: { type: 'string', enum: ['expo'] },
                installationId: { $ref: '#/components/schemas/InstallationId' },
                platform: { type: 'string', enum: ['ios', 'android'] },
                token: {
                  type: 'string',
                  maxLength: 256,
                  pattern: '^Expo(nent)?PushToken\\[[A-Za-z0-9_-]{8,200}\\]$',
                  example: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]',
                },
              },
            },
          ],
          discriminator: { propertyName: 'channel' },
        },
        RemoveSubscriptionRequest: {
          type: 'object',
          additionalProperties: false,
          required: ['installationId', 'key'],
          properties: {
            installationId: { $ref: '#/components/schemas/InstallationId' },
            key: { type: 'string', minLength: 1, maxLength: 2048, description: 'The Web Push endpoint or the Expo token to remove.' },
          },
        },
        InstallationId: {
          type: 'string',
          pattern: '^[A-Za-z0-9_-]{16,64}$',
          description: 'Random id of this app install / browser.',
        },
        EmptyObject: {
          type: 'object',
          additionalProperties: false,
          description: 'Bodyless action: send `{}`.',
        },
      },
      responses: {
        BadRequest: errorResponse('Malformed request: unknown fields, invalid JSON or wrong shape (BAD_REQUEST, INVALID_JSON), or a missing / unknown X-DQA-Client header (CLIENT_REQUIRED).'),
        Unauthorized: errorResponse('Not signed in or session invalid (AUTH_REQUIRED, TOKEN_EXPIRED, INVALID_TOKEN, SESSION_REVOKED, ACCOUNT_NOT_FOUND).'),
        Forbidden: errorResponse('Browser origin not allowed (ORIGIN_NOT_ALLOWED).'),
        UnsupportedMediaType: errorResponse('The request body is not JSON (UNSUPPORTED_MEDIA_TYPE).'),
        ValidationFailed: errorResponse('Field validation failed (VALIDATION_FAILED); `errors` maps each field to its message.'),
        TooManyRequests: errorResponse('Rate limit exceeded (TOO_MANY_REQUESTS); `details.retryAfterSeconds` and the Retry-After header give the wait.'),
        ServiceUnavailable: errorResponse('A dependency is unavailable (e.g. DATABASE_UNAVAILABLE).'),
      },
    },
  },
  apis,
};

const swaggerSpec = swaggerJsdoc(swaggerOptions);

export default swaggerSpec;
