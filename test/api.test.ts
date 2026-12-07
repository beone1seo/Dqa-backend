/**
 * API contract tests: error handling, response envelope, CORS, auth middleware, validation and
 * rate limiting.
 *
 * Safe by design: no database connection is ever opened (MONGO_URI points at a closed local port),
 * no email, OTP or push notification is sent, and the real backend/.env is never read. Requests
 * that reach the database therefore exercise the "database unavailable" path.
 *
 * Run: npm test
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

// Isolated environment, set BEFORE the app (and its env validation) is imported.
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: 'test/.env.does-not-exist',
  DOTENV_CONFIG_QUIET: 'true',
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: 'mongodb://127.0.0.1:1/dqa-test',
  WEB_URL: 'https://dqaaccounting.com',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdefghijklmnop',
  OTP_HASH_SECRET: 'test-otp-secret-0123456789abcdefghijklmnopqrstu',
  SMTP_HOST: '',
  EMAIL_DEV_OUTBOX_DIR: '',
  VAPID_PUBLIC_KEY: '',
  VAPID_PRIVATE_KEY: '',
  TRUST_PROXY: '',
});

const mongoose = (await import('mongoose')).default;
// Queries issued while disconnected fail fast instead of after the default 10 s.
mongoose.set('bufferTimeoutMS', 250);

const jwt = (await import('jsonwebtoken')).default;
const { createApp } = await import('../src/app.js');
const { normalizeError } = await import('../src/middlewares/error.middleware.js');
const { ApiError } = await import('../src/utils/ApiError.js');

const ALLOWED_ORIGIN = 'https://dqaaccounting.com';
let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await mongoose.disconnect();
});

interface CallOptions {
  method?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  client?: 'web' | 'mobile' | null;
}

async function call(path: string, options: CallOptions = {}) {
  const headers: Record<string, string> = { ...options.headers };
  if (options.client !== null) headers['X-DQA-Client'] = options.client ?? 'web';
  let body: string | undefined = options.rawBody;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['Content-Type'] ??= 'application/json';
  }
  const response = await fetch(`${baseUrl}${path}`, { method: options.method ?? (body ? 'POST' : 'GET'), headers, ...(body !== undefined && { body }) });
  const text = await response.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
  return { status: response.status, headers: response.headers, json, text };
}

/** Every error response follows the same envelope and never leaks internals. */
function assertErrorEnvelope(result: Awaited<ReturnType<typeof call>>, status: number, code: string) {
  assert.equal(result.status, status, result.text);
  assert.equal(result.json?.success, false);
  assert.equal(result.json?.code, code);
  assert.equal(typeof result.json?.message, 'string');
  assert.ok((result.json?.message as string).length > 0);
  assert.equal(result.json?.requestId, result.headers.get('x-request-id'));
  assert.doesNotMatch(result.text, /\bat .+\.(ts|js):\d+|stack|Mongo|mongoose|ECONNREFUSED|127\.0\.0\.1|test-access-secret/i);
}

describe('response envelope and request id', () => {
  it('unknown routes return 404 NOT_FOUND without echoing the path', async () => {
    const result = await call('/api/does-not-exist-xyz');
    assertErrorEnvelope(result, 404, 'NOT_FOUND');
    assert.doesNotMatch(result.text, /does-not-exist-xyz/);
  });

  it('every response carries an X-Request-Id; a well-formed incoming id is reused', async () => {
    const generated = await call('/api/nope');
    assert.match(generated.headers.get('x-request-id') ?? '', /^[0-9a-f-]{36}$/);
    const reused = await call('/api/nope', { headers: { 'X-Request-Id': 'proxy-req-12345678' } });
    assert.equal(reused.headers.get('x-request-id'), 'proxy-req-12345678');
    const rejected = await call('/api/nope', { headers: { 'X-Request-Id': 'bad id <script>' } });
    assert.notEqual(rejected.headers.get('x-request-id'), 'bad id <script>');
  });

  it('security headers are set and x-powered-by is hidden', async () => {
    const result = await call('/api/nope');
    assert.equal(result.headers.get('x-powered-by'), null);
    assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(result.headers.get('strict-transport-security'));
  });
});

describe('health check', () => {
  it('answers 503 DATABASE_UNAVAILABLE (not cached) when the database is not connected', async () => {
    const result = await call('/health', { client: null });
    assertErrorEnvelope(result, 503, 'DATABASE_UNAVAILABLE');
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal((result.json?.details as { status?: string }).status, 'degraded');
  });
});

describe('request guards', () => {
  it('rejects API calls without the X-DQA-Client header (400 CLIENT_REQUIRED)', async () => {
    assertErrorEnvelope(await call('/api/auth/me', { client: null }), 400, 'CLIENT_REQUIRED');
  });

  it('rejects mutating requests that are not JSON (415)', async () => {
    const result = await call('/api/auth/login', { rawBody: 'email=a@b.co', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assertErrorEnvelope(result, 415, 'UNSUPPORTED_MEDIA_TYPE');
  });

  it('rejects malformed JSON (400 INVALID_JSON)', async () => {
    const result = await call('/api/auth/login', { rawBody: '{"email":', headers: { 'Content-Type': 'application/json' } });
    assertErrorEnvelope(result, 400, 'INVALID_JSON');
  });

  it('rejects bodies over 100 kB (413 PAYLOAD_TOO_LARGE)', async () => {
    const result = await call('/api/auth/login', { body: { email: 'x'.repeat(110_000) } });
    assertErrorEnvelope(result, 413, 'PAYLOAD_TOO_LARGE');
  });

  it('rejects MongoDB operator injection (400 BAD_REQUEST)', async () => {
    const result = await call('/api/auth/login', { body: { identifier: { type: 'email', value: { $ne: null } }, password: { $gt: '' } } });
    assertErrorEnvelope(result, 400, 'BAD_REQUEST');
  });
});

describe('validation errors', () => {
  it('field rule violations return 422 VALIDATION_FAILED with per-field Arabic messages', async () => {
    const result = await call('/api/auth/register', { body: { firstName: '', secondName: '', thirdName: '', email: 'not-an-email', phone: '1', password: 'x', confirmPassword: 'y' } });
    assertErrorEnvelope(result, 422, 'VALIDATION_FAILED');
    const errors = result.json?.errors as Record<string, string>;
    assert.ok(errors && typeof errors === 'object');
    assert.ok(Object.keys(errors).length >= 3, JSON.stringify(errors));
    for (const message of Object.values(errors)) assert.match(message, /[؀-ۿ]/);
  });

  it('unknown fields return 400 BAD_REQUEST (strict schemas, no mass assignment)', async () => {
    const result = await call('/api/auth/forgot-password', { body: { email: 'user@example.com', role: 'admin' } });
    assertErrorEnvelope(result, 400, 'BAD_REQUEST');
  });
});

describe('registration legal consent', async () => {
  const { LEGAL_DOCUMENT_VERSIONS, hasCurrentLegalConsent } = await import('../src/modules/legal/legal-documents.js');
  const { LEGAL_CONSENT_MESSAGES } = await import('../src/modules/auth/auth.validation.js');
  const { UserModel } = await import('../src/modules/users/user.model.js');

  const current = { accepted: true, termsVersion: LEGAL_DOCUMENT_VERSIONS.terms, privacyVersion: LEGAL_DOCUMENT_VERSIONS.privacy };
  // Every other field is valid, so `legalConsent` is the only possible validation error.
  const validBody = {
    firstName: 'محمد',
    secondName: 'أحمد',
    thirdName: 'علي',
    email: 'consent-test@example.com',
    phone: '01012345678',
    password: 'Str0ng!Passw0rd',
    confirmPassword: 'Str0ng!Passw0rd',
  };
  const register = (legalConsent?: unknown) =>
    call('/api/auth/register', { body: legalConsent === undefined ? validBody : { ...validBody, legalConsent } });

  const rejected = async (legalConsent: unknown, message: string) => {
    const result = await register(legalConsent);
    assertErrorEnvelope(result, 422, 'VALIDATION_FAILED');
    assert.deepEqual(result.json?.errors, { legalConsent: message });
  };

  it('missing consent is rejected (422 on legalConsent)', () => rejected(undefined, LEGAL_CONSENT_MESSAGES.required));
  it('accepted: false is rejected', () => rejected({ ...current, accepted: false }, LEGAL_CONSENT_MESSAGES.required));
  it('a truthy non-boolean "accepted" is rejected', () => rejected({ ...current, accepted: 'true' }, LEGAL_CONSENT_MESSAGES.required));
  it('missing versions are rejected', () => rejected({ accepted: true }, LEGAL_CONSENT_MESSAGES.required));
  it('client-supplied timestamps or extra fields are rejected', () => rejected({ ...current, acceptedAt: '2020-01-01T00:00:00Z' }, LEGAL_CONSENT_MESSAGES.required));
  it('operator injection inside consent is rejected (400 by the request guard)', async () => {
    assertErrorEnvelope(await register({ ...current, termsVersion: { $ne: null } }), 400, 'BAD_REQUEST');
  });
  it('a non-string version is rejected', () => rejected({ ...current, termsVersion: 1 }, LEGAL_CONSENT_MESSAGES.required));
  it('an outdated terms version is rejected', () => rejected({ ...current, termsVersion: '0.9' }, LEGAL_CONSENT_MESSAGES.outdated));
  it('an unknown privacy version is rejected', () => rejected({ ...current, privacyVersion: '99.0' }, LEGAL_CONSENT_MESSAGES.outdated));

  it('consent to the current versions passes validation (the request reaches the service)', async () => {
    const result = await register(current);
    // The test environment has no email service, so the service answers 503 right after validation.
    assertErrorEnvelope(result, 503, 'EMAIL_NOT_CONFIGURED');
  });

  it('the user model stores the accepted versions and the acceptance time, and nothing else', () => {
    const base = { firstName: 'محمد', secondName: 'أحمد', thirdName: 'علي', email: validBody.email, phone: '+201012345678', passwordHash: 'x' };
    const acceptedAt = new Date();
    const user = new UserModel({ ...base, legalConsent: { termsVersion: '1.0', privacyVersion: '1.0', acceptedAt } });
    assert.equal(user.validateSync(), undefined);
    assert.deepEqual(user.toObject().legalConsent, { termsVersion: '1.0', privacyVersion: '1.0', acceptedAt });
    // Any other field in the consent fails validation (strict subdocument), so it is never saved.
    const extra = new UserModel({ ...base, legalConsent: { termsVersion: '1.0', privacyVersion: '1.0', acceptedAt, ip: '1.2.3.4' } });
    assert.ok(extra.validateSync()?.errors.legalConsent);
    // Incomplete consent is invalid too.
    assert.ok(new UserModel({ ...base, legalConsent: { termsVersion: '1.0' } }).validateSync()?.errors['legalConsent.acceptedAt']);
    // Accounts created before consent was recorded remain valid.
    assert.equal(new UserModel(base).validateSync(), undefined);
  });

  it('only consent to the versions in force counts as current', () => {
    assert.equal(hasCurrentLegalConsent({ termsVersion: LEGAL_DOCUMENT_VERSIONS.terms, privacyVersion: LEGAL_DOCUMENT_VERSIONS.privacy }), true);
    assert.equal(hasCurrentLegalConsent({ termsVersion: '0.9', privacyVersion: LEGAL_DOCUMENT_VERSIONS.privacy }), false);
    assert.equal(hasCurrentLegalConsent(undefined), false);
  });
});

describe('authentication middleware', () => {
  it('no token: 401 AUTH_REQUIRED', async () => {
    assertErrorEnvelope(await call('/api/auth/me'), 401, 'AUTH_REQUIRED');
  });

  it('malformed token: 401 INVALID_TOKEN', async () => {
    assertErrorEnvelope(await call('/api/auth/me', { client: 'mobile', headers: { Authorization: 'Bearer not.a.jwt' } }), 401, 'INVALID_TOKEN');
  });

  it('token signed with another secret: 401 INVALID_TOKEN', async () => {
    const forged = jwt.sign({ sub: 'x', sid: 'y', typ: 'access' }, 'another-secret-another-secret-another', { expiresIn: 60 });
    assertErrorEnvelope(await call('/api/auth/me', { client: 'mobile', headers: { Authorization: `Bearer ${forged}` } }), 401, 'INVALID_TOKEN');
  });

  it('expired token: 401 TOKEN_EXPIRED (clients refresh the session)', async () => {
    const expired = jwt.sign({ sub: 'x', sid: 'y', typ: 'access', exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_ACCESS_SECRET!);
    assertErrorEnvelope(await call('/api/auth/me', { client: 'mobile', headers: { Authorization: `Bearer ${expired}` } }), 401, 'TOKEN_EXPIRED');
  });
});

describe('CORS', () => {
  it('preflight from the website origin is allowed with credentials', async () => {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: { Origin: ALLOWED_ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-dqa-client' },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
    assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
    assert.match(response.headers.get('access-control-allow-headers') ?? '', /X-DQA-Client/i);
  });

  it('preflight from another origin gets no CORS headers (the browser blocks it)', async () => {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  });

  it('www and localhost are not allowed unless listed in WEB_URL', async () => {
    for (const origin of ['https://www.dqaaccounting.com', 'http://localhost:5173']) {
      assertErrorEnvelope(await call('/api/auth/me', { headers: { Origin: origin } }), 403, 'ORIGIN_NOT_ALLOWED');
    }
  });

  it('requests from the allowed origin pass the origin check', async () => {
    const result = await call('/api/auth/me', { headers: { Origin: ALLOWED_ORIGIN } });
    assertErrorEnvelope(result, 401, 'AUTH_REQUIRED');
    assert.equal(result.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
    assert.match(result.headers.get('access-control-expose-headers') ?? '', /X-Request-Id/i);
  });

  it('native clients (no Origin header) are allowed', async () => {
    assertErrorEnvelope(await call('/api/auth/me', { client: 'mobile' }), 401, 'AUTH_REQUIRED');
  });
});

describe('database and service errors', () => {
  it('a request that needs the database answers 503 DATABASE_UNAVAILABLE without internals', async () => {
    const result = await call('/api/auth/login', { body: { identifier: 'nobody@example.com', password: 'Password123!' } });
    assertErrorEnvelope(result, 503, 'DATABASE_UNAVAILABLE');
  });

  it('web push without VAPID keys answers 503 WEB_PUSH_NOT_CONFIGURED', async () => {
    assertErrorEnvelope(await call('/api/notifications/web-push/public-key'), 503, 'WEB_PUSH_NOT_CONFIGURED');
  });
});

describe('rate limiting', () => {
  it('per-account limiter answers 429 TOO_MANY_REQUESTS with Retry-After', async () => {
    const body = { verificationToken: 'rate-limit-test-ticket' };
    let last: Awaited<ReturnType<typeof call>> | undefined;
    for (let i = 0; i < 8; i++) {
      last = await call('/api/auth/resend-verification', { body });
      if (last.status === 429) break;
    }
    assert.ok(last);
    assertErrorEnvelope(last, 429, 'TOO_MANY_REQUESTS');
    assert.ok(Number(last.headers.get('retry-after')) > 0);
    assert.equal(typeof (last.json?.details as { retryAfterSeconds?: unknown }).retryAfterSeconds, 'number');
  });
});

describe('normalizeError (error mapping)', () => {
  it('every ApiError has a code, defaulting from the status', () => {
    assert.equal(new ApiError(404, 'x').code, 'NOT_FOUND');
    assert.equal(ApiError.conflict().code, 'CONFLICT');
    assert.equal(ApiError.forbidden().code, 'FORBIDDEN');
    assert.equal(ApiError.unauthorized('x', { code: 'AUTH_REQUIRED' }).code, 'AUTH_REQUIRED');
  });

  it('duplicate key: 409 DUPLICATE_RECORD naming the fields, never the values', () => {
    const error = normalizeError({ code: 11000, keyPattern: { email: 1 }, keyValue: { email: 'secret@example.com' } });
    assert.equal(error.statusCode, 409);
    assert.equal(error.code, 'DUPLICATE_RECORD');
    assert.deepEqual(Object.keys(error.errors ?? {}), ['email']);
    assert.doesNotMatch(JSON.stringify(error.errors), /secret@example\.com/);
  });

  it('database outages map to 503 DATABASE_UNAVAILABLE', () => {
    for (const name of ['MongoServerSelectionError', 'MongoNetworkError', 'MongooseServerSelectionError']) {
      const error = Object.assign(new Error('connection refused to cluster0.example.mongodb.net'), { name });
      assert.equal(normalizeError(error).code, 'DATABASE_UNAVAILABLE');
    }
  });

  it('Mongoose validation and cast errors map to 422 / 400', () => {
    const validation = new mongoose.Error.ValidationError();
    validation.addError('email', new mongoose.Error.ValidatorError({ path: 'email', message: 'bad' }));
    assert.equal(normalizeError(validation).statusCode, 422);
    assert.equal(normalizeError(new mongoose.Error.CastError('ObjectId', 'zzz', '_id')).code, 'INVALID_ID');
  });

  it('unexpected errors become a generic 500 INTERNAL_ERROR with no internal message', () => {
    const error = normalizeError(new Error('password=hunter2 at db.internal:27017'));
    assert.equal(error.statusCode, 500);
    assert.equal(error.code, 'INTERNAL_ERROR');
    assert.doesNotMatch(error.message, /hunter2|db\.internal/);
  });
});
