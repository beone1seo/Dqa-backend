# DQA Backend

REST API for **DQA – دقة للحلول المالية والمراجعة**. It serves the DQA website and the DQA mobile
app: accounts, email verification with one-time codes, sessions, password recovery and push
notification subscriptions.

Built with Node.js, TypeScript, Express 5 and MongoDB (Mongoose).

## Prerequisites

- Node.js **20.19 or newer** (developed on Node 22)
- A MongoDB database (MongoDB Atlas or a local `mongod`)
- An SMTP account for sending verification emails (any provider; a Gmail App Password works for development)

## Getting started

```bash
npm install
cp .env.example .env     # then fill in the values (see below)
npm run dev              # http://localhost:5000
```

Health check: `GET http://localhost:5000/health` reports the service and database status.

## Scripts

| Command             | Description                                        |
| ------------------- | -------------------------------------------------- |
| `npm run dev`       | Start the API with auto-reload (tsx watch)         |
| `npm run typecheck` | Type-check without emitting                        |
| `npm run build`     | Deployment build: same as `npm run build:deploy`   |
| `npm run build:deploy` | Reinstall with dev dependencies (`npm ci --include=dev`), compile TypeScript to `dist/`, then prune dev dependencies (`npm prune --omit=dev`). Run `npm install` afterwards to use `dev`, `typecheck` or `test` again |
| `npx tsc`           | Compile TypeScript to `dist/` only, keeping dev dependencies (use this locally) |
| `npm start`         | Run the compiled server from `dist/`               |
| `npm test`          | API contract tests (no database, no emails sent)   |
| `npm run admin:create` | Create the first admin (or `--promote <email>` / `--demote <email>` an existing account). Prompts for the data, or reads `ADMIN_EMAIL`, `ADMIN_PHONE`, `ADMIN_FIRST_NAME`, `ADMIN_SECOND_NAME`, `ADMIN_THIRD_NAME`, `ADMIN_PASSWORD` from the environment. In production (compiled): `node dist/scripts/create-admin.js` |
| `npm run seed:catalog` | Not needed normally: the server imports the original 6 services (with all sub-services) and the health-check question automatically at start-up, once per database and only into **empty** collections (marker in `catalog_meta`; existing content is never changed). This command runs the same logic manually. Production: `node dist/scripts/seed-catalog.js` |
| `npm run documents:storage -- verify` | Checks that every customer document record has its file in `DOCUMENTS_DIR` (size and SHA-256). `migrate --from <old folder> [--apply]` copies files from an old folder with verification; never deletes anything. Production: `node dist/scripts/documents-storage.js verify` |

## Environment variables

Copy `.env.example` to `.env`. **Never commit `.env`**: it holds secrets. The server validates
the configuration at startup and exits with a clear message if something is missing or invalid.

| Variable | Required | Description |
| --- | --- | --- |
| `NODE_ENV` | no | `development` (default), `production` or `test` |
| `PORT` | no | HTTP port, default `5000` |
| `MONGO_URI` | **yes** | MongoDB connection string (database `dqa`) |
| `WEB_URL` | **prod** | Allowed browser origin(s) for CORS, comma-separated origins only (e.g. `https://dqaaccounting.com`). Must be `https://` in production |
| `SITE_URL` | no | Public website origin used in `/sitemap.xml` (e.g. `https://dqaaccounting.com`). Default: the first `WEB_URL` origin |
| `JWT_ACCESS_SECRET` | **yes** | Long random string (≥ 32 chars) for access tokens |
| `OTP_HASH_SECRET` | **yes** | Long random string (≥ 32 chars, different from the JWT secret) for hashing codes |
| `ACCESS_TOKEN_TTL_MINUTES` / `REFRESH_TOKEN_TTL_DAYS` | no | Session lifetimes (defaults 15 min / 30 days) |
| `COOKIE_SAMESITE` / `COOKIE_SECURE` | no | Web session cookie policy. `COOKIE_SECURE` defaults to `true` in production and cannot be `false` there |
| `TRUST_PROXY` | no | Number of reverse proxies in front of the API. Default: `1` in production, `0` otherwise |
| `LOG_LEVEL` | no | `debug`, `info` (default), `warn`, `error` or `silent` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | for email | SMTP delivery of verification / reset codes |
| `EMAIL_DEV_OUTBOX_DIR` | dev only | Without SMTP, write emails as files to this folder instead of sending (refused in production) |
| `UPLOADS_DIR` | no | Folder for images uploaded from the Admin Dashboard (served at `/uploads/...`). Default `./uploads`; in production point it at a persistent disk so uploads survive redeploys |
| `DOCUMENTS_DIR` | in production | Private folder for customer documents (never served statically; must not be inside `UPLOADS_DIR`). Default `./private-documents`; in production set it to a persistent disk path outside the deployed app folder, or documents are lost on redeploy (a warning is logged at startup while it is unset) |
| `DOCUMENT_MAX_MB` | no | Largest customer document in MB (1–50, default 10) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | for web push | Web Push keys. Generate with `node -e "console.log(require('web-push').generateVAPIDKeys())"`; the subject is `mailto:you@domain` or an `https://` URL |

Generate secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## API overview

All routes are under `/api` and require the header `X-DQA-Client: web` or `X-DQA-Client: mobile`.
The website receives sessions as HttpOnly cookies; the mobile app receives tokens in the response body.

**Auth – `/api/auth`**: `register`, `verify-email`, `resend-verification`, `verification-status`,
`login`, `refresh`, `logout`, `me`, `forgot-password`, `resend-reset-otp`, `verify-reset-otp`,
`reset-password`, `change-password`.

**Legal consent at registration.** `POST /api/auth/register` requires explicit acceptance of the
Terms of Use and the Privacy Policy versions currently in force:

```json
"legalConsent": { "accepted": true, "termsVersion": "1.0", "privacyVersion": "1.0" }
```

Missing or `accepted` other than `true` → 422 with `errors.legalConsent`; any other version (older
or unknown) → 422 asking the user to review the updated documents. The account stores the server's
versions and the server time of acceptance (`legalConsent.termsVersion`, `privacyVersion`,
`acceptedAt`); no client timestamp is accepted. The versions in force are defined in
`src/modules/legal/legal-documents.ts`. When a document changes, bump its version there **and** in
the website and mobile legal content files. Accounts created before consent was recorded are not
blocked.

**Notifications – `/api/notifications`**

- `GET /web-push/public-key`: VAPID public key for browsers
- `PUT /subscriptions`: register a browser Web Push subscription or an Expo push token (guest, or tied to the signed-in user)
- `POST /subscriptions/remove`: remove a subscription

**Services catalogue and quick health check (public)**: read by the website and the mobile app;
content is managed from the Admin Dashboard (no client holds a copy).

- `GET /api/services` → `{ services }`: active tree (main services → sub-services, any depth). Nodes
  are addressed by slug path; a deactivated node hides its whole branch; `category` and
  `bookingAction` are inherited from the nearest ancestor.
- `GET /api/health-check` → the published flow: questions, options (each `action` is
  `{type:"service", path:[slugs]}`, `{type:"question", questionId}` or `{type:"emergency"}`; options
  with a missing or inactive target are omitted), and the emergency screen with its button action
  (`contact`, `phone`, `whatsapp`, `url` or `service`).

**Content pages, addresses (slugs) and SEO (public).** Website and mobile read the same source.

- `GET /api/pages` → published pages `{key, slug, path, layout, legal, system, title, summary,
  showInMenu, order}` in Dashboard order. `key` is stable (`about`, `privacy`, `terms`, `page-xxxxxxxx`);
  `slug` is the website address (`/<slug>`) and can be changed by an admin.
- `GET /api/pages/:key`, `GET /api/pages/by-slug/:slug` → one published page (404 otherwise).
- `GET /api/pages/legal/versions` → `{ versions, documents }`: versions a registration must accept
  and each document's title and address (consent links).
- `GET /api/redirects/resolve?path=` → `{ path, kind }`: current address of an old address
  (service or page whose slug changed), or 404 `REDIRECT_NOT_FOUND`. Old addresses are stored in
  `slug_redirects` as old path → item id, so the answer is always the item's **live** address (no
  chains, no loops); a new item taking an old address replaces its redirect; deleting an item removes
  its redirects. Service slugs are unique across the whole catalogue, so nested renames resolve too.
- `GET /api/seo/pages` → every page of the SEO registry `{key, path, group, label, defaults, custom}`.
  `defaults` are the original system values (stored once in `seo_defaults`, never overwritten;
  generated from the page title / summary for pages without predefined defaults); `custom` is the
  admin's values (`seo_pages`, replaced as a whole on save; `null` = defaults apply).
- `GET /sitemap.xml` (outside `/api`): built live from the published pages, active services and SEO
  settings, using `SITE_URL`; pages set to `noindex` or with a canonical pointing elsewhere are left
  out. 503 `SITEMAP_UNAVAILABLE` when no site origin is configured.

Slugs: lower-case words and dashes, max 80, unique (services across the catalogue; pages among
pages), never a word reserved for a fixed route (`src/modules/slugs/reserved-routes.ts`). Changing an
existing slug requires `confirmSlugChange: true`, else 409 `SLUG_CHANGE_CONFIRMATION_REQUIRED` with
`details {oldSlug, newSlug, oldPath, newPath}`. Notification campaigns store a service by id
(`{screen:'service', serviceId}`) and a page by key (`{screen:'page', pageKey}`); the address is
refreshed at send time.

**Admin – pages, slugs and SEO**: `POST /api/admin/pages` (new draft page), `PUT /api/admin/pages/reorder`,
`PATCH /api/admin/pages/:key/settings` (`slug`, `showInMenu`, `confirmSlugChange`),
`DELETE /api/admin/pages/:key` (pages added by admins only; system pages answer 409
`CONTENT_PAGE_SYSTEM`), `GET /api/admin/slugs/check?kind=service|page&slug=&exclude=`,
`GET /api/admin/redirects`, `POST /api/admin/seo/pages/:key/restore-defaults` and
`POST /api/admin/services/:id/seo/restore-defaults` ("عودة للوضع الافتراضي": remove the custom
values; content and other settings untouched).

**Profile – `/api/profile`** (signed-in users; guests get 401). The account is always the session's
user: no user id is ever accepted, and an unknown field answers 400.

- `GET /` → `{ user, profile, completion: { complete, missingFields } }`
- `PATCH /`: only the fields sent are changed. Personal: `firstName`, `secondName`, `thirdName`,
  `phone`. Establishment (`null` or `''` clears an optional one): `accountType`, `companyRole`,
  `companyName` (optional), `taxRegistrationNumber` (optional, 9 digits), `commercialRegisterNumber`, `headquarters`,
  `additionalPhone`, `taxOffice`, `legalEntity`, `accountingStatus`, `annualTransactionVolume`.
- A phone number used by another account → 409 `DUPLICATE_ACCOUNT`. The email is the verified
  sign-in and recovery address and is not editable here.

**Documents – `/api/documents`** (signed-in customers; guests get 401). The customer's own
documents only: every query is scoped by the session's user id, and another customer's document id
answers 404 `DOCUMENT_NOT_FOUND` exactly like a missing one. The owner is never read from the request
and cannot be changed.

- `GET /` (`category`, `page`, `limit`), `GET /summary` (total, per category, last upload, limits),
  `GET /:id`, `PATCH /:id` (`name`, `category`, `notes`, `docType`), `DELETE /:id` (record and file)
- `POST /` multipart: `file` (PDF / JPG / PNG, type checked from the content, ≤ `DOCUMENT_MAX_MB`)
  plus `name`, `category` (`tax`, `legal`, `identity`) and optional `notes` and `docType`
  (`commercial_register`, `tax_card`, `form_19`, `financial_statements`, `notice`, `other`)
- Each document also carries `requests` (review requests it is attached to) and `locked`. A document
  attached to a review request cannot be deleted (409 `DOCUMENT_LOCKED`); renaming and notes stay allowed.
  The same document can be attached to several requests without copying the file.
- `GET /:id/file?disposition=inline|attachment`: authenticated file stream (`Cache-Control: no-store`)

Files are stored under `DOCUMENTS_DIR` with server-generated names (`<userId>/<random>.<ext>`), never
in MongoDB and never under the public `/uploads`. MongoDB 5.0+ is required (per-customer counts use
`$lookup` with `localField` and a pipeline).

**Review requests – `/api/review-requests`** (signed-in customers; strictly per account, another
customer's request answers 404). A customer submits one or more of their own documents (uploaded first
with `POST /api/documents`) for review by DQA, optionally for a catalogue service, with a profile
snapshot (the account is not modified) and a contact preference. Submission is idempotent per
`clientKey`. Request numbers are `DQA-<year>-<00001>` from an atomic counter.

- `GET /`, `GET /summary`, `GET /profile-defaults`, `GET /files`, `POST /`, `GET /:id`
- `POST /:id/documents`, `POST /:id/messages` (answering `info_required` moves it back to `submitted`)
- `POST /:id/offers/:offerId/accept`, `POST /:id/offers/:offerId/reject` (only the customer decides)
- `GET /:id/files/:fileId`: DQA files the admins made available (private stream, `no-store`)

Statuses: `submitted → under_review → info_required / reviewed → offer_sent → accepted / rejected →
completed`. Admin transitions are enforced on the server (`src/modules/reviews/review.constants.ts`);
`offer_sent` is reached only by sending a quotation, `accepted` / `rejected` only by the
customer, and accepting never completes the request. Every change is written to an append-only audit
trail (`review_request_events`).

**Admin – `/api/admin/review-requests`**: queue with search / filters / sort / counters, details,
status changes, assignment, customer messages, internal notes (never returned to customers),
versioned quotations (custom price per request; previous versions kept) and DQA files (review
reports, deliverables, quotation PDFs; stored privately like customer documents and hidden from the
customer until made available). Customers are notified in the inbox first and by push second, after
the change is saved; a push failure never fails the request. General document uploads send no review
notification.

### Document storage (permanent)

Files live only on the API server, in `DOCUMENTS_DIR` (the database keeps metadata only). Clients
never keep the permanent copy: the app and the dashboard only receive a file when someone opens or
downloads it.

- **Production requires** `DOCUMENTS_DIR` = an absolute path to a persistent folder **outside the
  deployed app folder** (a deployment replaces that folder) and outside any public web root. While it
  is unset, relative, or inside the app folder, uploads are refused with 503
  `DOCUMENT_STORAGE_UNAVAILABLE`; existing documents stay readable.
- Every file is written exclusively (`wx`, mode 600, folders 700) and flushed to disk before its
  record is saved; a failed record removes the file, a failed file write saves no record.
- At startup the API proves read/write access with a probe file and keeps a marker file
  (`.dqa-document-store`) in the folder. If the marker is missing while the database already holds
  documents, it logs an error: the folder was replaced or emptied, or `DOCUMENTS_DIR` changed.
- Maintenance (never deletes anything; prints counts and document ids only):
  - `node dist/scripts/documents-storage.js verify`: every record has its file, same size and SHA-256
  - `node dist/scripts/documents-storage.js migrate --from <old folder>`: dry run, then add
    `--apply` to copy (verified copy, never overwrites, old folder untouched)
  - development: `npm run documents:storage -- verify`
- Backups: include `DOCUMENTS_DIR` in the server backups together with the database; a database
  restore without the matching files (or the reverse) leaves documents that cannot be opened.

**Admin – `/api/admin`** (signed-in **and** `role: "admin"`, checked against the database on every
request; others get 403 `ADMIN_REQUIRED`). Admins are only created by `npm run admin:create`;
there is no way to become admin through the API.

- `GET /overview`: users / services / health-check statistics and configuration warnings
- `GET /icons`: icon names accepted for services and answers (all render on web and mobile)
- `POST /uploads/image` (multipart `file`, PNG/JPEG/WebP ≤ 2 MB) → `{ url }`
- Services: `GET /services` (flat list with `parentId`, `depth`, `referenceCount`), `POST /services`,
  `PATCH /services/:id` (a new `parentId` moves the node with its sub-services), `PUT /services/reorder`
  `{ parentId, orderedIds }`, `GET /services/:id/impact`, `DELETE /services/:id[?force=true]`.
  Deleting a node that has sub-services or is used by the health check returns 409 `SERVICE_IN_USE`
  with the impact; with `force=true` the sub-services are deleted and the referencing answers are
  reset to "no destination" (the emergency button falls back to "contact").
- Health check: `GET /health-check` (settings, questions, warnings), `PUT /health-check/settings`,
  `POST /health-check/questions`, `PATCH /health-check/questions/:id`, `PUT /health-check/questions/reorder`,
  `GET /health-check/questions/:id/impact`, `DELETE /health-check/questions/:id[?force=true]`
  (409 `QUESTION_IN_USE` when answers lead to it or it is the start question).
- Customer documents (read-only for admins): `GET /documents/summary` (customers, documents),
  `GET /documents/customers` (`search`, `sort` = `newest` / `name` / `documents` / `lastUpload`, `page`,
  `limit`), `GET /documents/customers/documents?email=` (the customer and their documents, each with
  its owner), `GET /documents/:id/file` (each access is logged). Admins cannot edit or delete documents.
- Users: `GET /users` (`search` by name / email / phone, `status`, `role`, `volume`, `push`,
  `from` / `to` (YYYY-MM-DD), `sort`, `page`, `limit`), `GET /users/details?email=`. Responses carry
  readable profile data only: no internal ids, password hashes, tokens or OTP data.

## Response format

Every endpoint answers with the same envelope.

```jsonc
// Success
{ "success": true, "message": "تمت العملية بنجاح", "data": { /* ... */ } }

// Error
{
  "success": false,
  "message": "البيانات المدخلة غير صحيحة",   // Arabic, safe to show to the user
  "code": "VALIDATION_FAILED",                // always present; clients branch on it
  "errors": { "email": "يرجى إدخال بريد إلكتروني صحيح" }, // per-field messages, when applicable
  "details": { "retryAfterSeconds": 60 },     // extra non-sensitive data, when applicable
  "requestId": "6d5ccf1f-..."                 // same as the X-Request-Id header and the server log
}
```

All errors go through one handler (`src/middlewares/error.middleware.ts`). Responses never contain
stack traces, database errors, tokens, OTP codes or internal details; unexpected errors are logged
server-side with the request id and answered with a generic 500.

| Status | `code` | When |
| --- | --- | --- |
| 400 | `BAD_REQUEST`, `INVALID_JSON`, `INVALID_ID`, `CLIENT_REQUIRED` | Malformed request, unknown fields, missing `X-DQA-Client` |
| 401 | `AUTH_REQUIRED`, `INVALID_TOKEN`, `TOKEN_EXPIRED`, `SESSION_REVOKED`, `INVALID_CREDENTIALS`, `REFRESH_INVALID` | Not signed in, bad / expired session, wrong credentials |
| 403 | `FORBIDDEN`, `ORIGIN_NOT_ALLOWED`, `EMAIL_NOT_VERIFIED` | Not allowed; browser origin not in `WEB_URL` |
| 404 | `NOT_FOUND` | Unknown route or resource |
| 409 | `DUPLICATE_ACCOUNT`, `DUPLICATE_RECORD`, `CONFLICT` | Value already in use (`errors` names the fields) |
| 413 / 415 | `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE` | Body over 100 kB, or not JSON |
| 422 | `VALIDATION_FAILED` | Field rules failed (`errors` has one message per field) |
| 429 | `TOO_MANY_REQUESTS`, `ACCOUNT_LOCKED`, `OTP_RESEND_COOLDOWN`, ... | Rate limited (`Retry-After` header) |
| 500 | `INTERNAL_ERROR` | Unexpected server error |
| 503 | `DATABASE_UNAVAILABLE`, `SERVICE_UNAVAILABLE`, `WEB_PUSH_NOT_CONFIGURED`, ... | Database or a dependent service is down / not configured |

Feature-specific codes (`OTP_INVALID`, `OTP_EXPIRED`, `RESET_TOKEN_INVALID`, ...) are set by the
services and keep their meaning.

## Production deployment

Target: `https://api.dqaaccounting.com`, serving the website at `https://dqaaccounting.com`.

| Setting | Value |
| --- | --- |
| Node.js | 22.x (20.19+ works) |
| Install | `npm ci` (installing only production dependencies under `NODE_ENV=production` is fine) |
| Build | `npm run build` (installs dev dependencies for the compile, generates `dist/server.js`, then prunes them) |
| Start | `npm start` (entry file `dist/server.js`) |
| Health check | `GET /health` → 200 when the database is connected, 503 otherwise |

Production environment (set in the hosting panel, never committed):
`NODE_ENV=production`, `MONGO_URI`, `WEB_URL=https://dqaaccounting.com`, `JWT_ACCESS_SECRET`,
`OTP_HASH_SECRET`, the `SMTP_*` / `EMAIL_FROM` variables, `DOCUMENTS_DIR` (absolute path of a persistent
folder outside the app directory, for customer documents; see "Document storage") and optionally
the `VAPID_*` keys.
Leave `EMAIL_DEV_OUTBOX_DIR` unset. `PORT` is usually provided by the host.

- **Cookies**: the website and the API share the site `dqaaccounting.com`, so the default
  `COOKIE_SAMESITE=lax` with secure (HTTPS-only) cookies works; no cookie domain is needed.
- **Proxy**: `TRUST_PROXY` defaults to 1 in production so rate limiting sees real client IPs.
- **Indexes**: at startup in production, missing MongoDB indexes (unique email / phone, TTL
  clean-up) are created. Existing indexes and documents are never changed.
- **Shutdown**: on SIGTERM / SIGINT the server stops accepting connections, finishes in-flight
  requests and closes MongoDB (forced after 10 s).
- **Logs**: JSON lines with a request id; no bodies, cookies, tokens or secrets.
- **MongoDB Atlas**: allow the server's outbound IP in Atlas → Network Access.
- **Rate limits** are kept in memory: run a single instance (or add a shared store).

## Security notes

- One-time codes: 6 digits, valid 5 minutes, single use, at most 5 attempts, 60-second resend
  cooldown and an hourly send cap. Only an HMAC of each code is stored, and codes are never logged.
- Passwords are hashed with bcrypt. Requests are rate limited per IP and per account, and request
  bodies are strictly validated.
- Push subscriptions that the push services report as expired are deleted automatically, and so are subscriptions unused for 180 days.

## Project structure

```
src/
  config/         environment, database, CORS
  middlewares/    request id + access log, auth, rate limiting, validation, request guards, errors
  modules/
    auth/         accounts, OTP, sessions, password recovery
    notifications/ push subscriptions (Web Push + Expo) and sender
    users/        user model
  services/email/ SMTP / dev-outbox delivery and branded email templates
  routes/         /api router
  utils/          ApiError / ApiResponse, logger, crypto helpers
assets/email/     inline logo used by the emails
test/             API contract tests (npm test)
```
