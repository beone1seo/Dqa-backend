/**
 * Notification system integration tests, against a throwaway in-memory MongoDB replica set
 * (mongodb-memory-server; transactions need a replica set). The real backend/.env and its database
 * are never read or touched; emails go to a temporary dev outbox; the push services (Web Push and
 * Expo) are stubbed, so nothing leaves this process.
 *
 * Covers: the four auth events (account created, new login, password reset, password changed),
 * idempotency, inbox listing / read / delete scoped to the owner, preferences, push delivery to
 * multiple devices with dead subscriptions, and real-time sync over the SSE stream.
 *
 * Run: npm test
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import webpush from 'web-push';

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
const outbox = await mkdtemp(join(tmpdir(), 'dqa-outbox-'));
const vapid = webpush.generateVAPIDKeys();

Object.assign(process.env, {
  DOTENV_CONFIG_PATH: 'test/.env.does-not-exist',
  DOTENV_CONFIG_QUIET: 'true',
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: replSet.getUri('dqa-notifications-test'),
  WEB_URL: 'https://dqaaccounting.com',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdefghijklmnop',
  OTP_HASH_SECRET: 'test-otp-secret-0123456789abcdefghijklmnopqrstu',
  SMTP_HOST: '',
  EMAIL_DEV_OUTBOX_DIR: outbox,
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: 'mailto:test@example.com',
  TRUST_PROXY: '',
});

const mongoose = (await import('mongoose')).default;
const { createApp } = await import('../src/app.js');
const { connectDatabase } = await import('../src/config/database.js');
const { NotificationModel } = await import('../src/modules/notifications/notification.model.js');
const { PushSubscriptionModel } = await import('../src/modules/notifications/push-subscription.model.js');
const { createAndDeliver } = await import('../src/modules/notifications/notification.publisher.js');
const { UserModel } = await import('../src/modules/users/user.model.js');

// ---------------------------------------------------------------- push service stubs
type WebCall = { endpoint: string; payload: Record<string, unknown> };
const webCalls: WebCall[] = [];
/** Endpoints the stubbed push service reports as gone (410). */
const deadEndpoints = new Set<string>();
webpush.sendNotification = (async (subscription: { endpoint: string }, payload?: string | Buffer | null) => {
  if (deadEndpoints.has(subscription.endpoint)) {
    throw new webpush.WebPushError('Gone', 410, {}, '', subscription.endpoint);
  }
  webCalls.push({ endpoint: subscription.endpoint, payload: JSON.parse(String(payload)) });
  return { statusCode: 201, body: '', headers: {} };
}) as typeof webpush.sendNotification;

type ExpoMessage = { to: string; title: string; body: string; channelId?: string; priority?: string; data: Record<string, unknown> };
const expoCalls: ExpoMessage[] = [];
const deadTokens = new Set<string>();
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('https://exp.host/')) {
    const messages = JSON.parse(String(init?.body)) as ExpoMessage[];
    expoCalls.push(...messages);
    const data = messages.map((m) =>
      deadTokens.has(m.to) ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok', id: 'ticket' },
    );
    return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(input, init);
}) as typeof fetch;

// ---------------------------------------------------------------- HTTP helpers
let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

before(async () => {
  await connectDatabase();
  await Promise.all([UserModel.init(), NotificationModel.init(), PushSubscriptionModel.init()]);
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await mongoose.disconnect();
  await replSet.stop();
  await rm(outbox, { recursive: true, force: true });
});

type Client = { kind: 'web'; cookie: string } | { kind: 'mobile'; token: string } | { kind: 'anon'; platform: 'web' | 'mobile' };

async function call(path: string, options: { method?: string; body?: unknown; as?: Client } = {}) {
  const as = options.as ?? { kind: 'anon', platform: 'mobile' };
  const headers: Record<string, string> = { 'X-DQA-Client': as.kind === 'anon' ? as.platform : as.kind };
  if (as.kind === 'web') headers.Cookie = as.cookie;
  if (as.kind === 'mobile') headers.Authorization = `Bearer ${as.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await realFetch(`${baseUrl}${path}`, {
    method: options.method ?? (options.body !== undefined ? 'POST' : 'GET'),
    headers,
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
  });
  const json = (await response.json().catch(() => undefined)) as { success: boolean; data: any; code?: string; message?: string } | undefined;
  return { status: response.status, json, headers: response.headers };
}

async function waitFor<T>(probe: () => Promise<T | null | undefined | false>, label: string, timeoutMs = 4000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

/** Latest 6-digit code emailed to the address (dev outbox). */
async function latestCode(email: string, tag: string): Promise<string> {
  return waitFor(async () => {
    const files = (await readdir(outbox)).filter((name) => name.includes(tag)).sort();
    for (const name of files.reverse()) {
      const mail = JSON.parse(await readFile(join(outbox, name), 'utf8')) as { to: string; text: string };
      if (mail.to === email) return mail.text.match(/\b\d{6}\b/)?.[0] ?? null;
    }
    return null;
  }, `${tag} email`);
}

const PASSWORD = 'Dqa!Secure2026';
let phoneSeq = 0;

/** Registers and verifies an account; returns the mobile session. */
async function createAccount(email: string, platform: 'web' | 'mobile' = 'mobile') {
  phoneSeq += 1;
  const register = await call('/api/auth/register', {
    as: { kind: 'anon', platform },
    body: {
      firstName: 'محمد',
      secondName: 'أحمد',
      thirdName: 'علي',
      email,
      phone: `0101234${String(5000 + phoneSeq)}`,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      legalConsent: { accepted: true, termsVersion: '1.0', privacyVersion: '1.0' },
    },
  });
  assert.equal(register.status, 201, JSON.stringify(register.json));
  const otp = await latestCode(email, 'email_verification');
  const verify = await call('/api/auth/verify-email', {
    as: { kind: 'anon', platform },
    body: { verificationToken: register.json!.data.verificationToken, otp },
  });
  assert.equal(verify.status, 200, JSON.stringify(verify.json));
  return { userId: verify.json!.data.user.id as string, verify };
}

async function loginMobile(email: string, password = PASSWORD): Promise<Client> {
  const res = await call('/api/auth/login', { as: { kind: 'anon', platform: 'mobile' }, body: { identifier: email, password } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return { kind: 'mobile', token: res.json!.data.tokens.accessToken };
}

async function loginWeb(email: string, password = PASSWORD): Promise<Client> {
  const res = await call('/api/auth/login', { as: { kind: 'anon', platform: 'web' }, body: { identifier: email, password } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const cookies = res.headers.getSetCookie().map((line) => line.split(';')[0]!);
  return { kind: 'web', cookie: cookies.join('; ') };
}

const inboxOf = (userId: string) => NotificationModel.find({ user: userId }).sort({ _id: 1 }).lean();
const notificationsOfType = (userId: string, type: string) => NotificationModel.find({ user: userId, type }).lean();

// ---------------------------------------------------------------- tests
describe('auth events create inbox notifications', () => {
  it('account created: one welcome notification after verification, none before', async () => {
    const email = 'created@example.com';
    phoneSeq += 1;
    const register = await call('/api/auth/register', {
      body: {
        firstName: 'سارة',
        secondName: 'محمد',
        thirdName: 'حسن',
        email,
        phone: `0101234${String(5000 + phoneSeq)}`,
        password: PASSWORD,
        confirmPassword: PASSWORD,
        legalConsent: { accepted: true, termsVersion: '1.0', privacyVersion: '1.0' },
      },
    });
    assert.equal(register.status, 201);
    const pending = await UserModel.findOne({ email }).lean();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await NotificationModel.countDocuments({ user: pending!._id }), 0, 'no notification before the account is verified');

    const otp = await latestCode(email, 'email_verification');
    const verify = await call('/api/auth/verify-email', { body: { verificationToken: register.json!.data.verificationToken, otp } });
    assert.equal(verify.status, 200);
    const userId = verify.json!.data.user.id as string;

    const [created] = await waitFor(async () => {
      const list = await notificationsOfType(userId, 'account_created');
      return list.length ? list : null;
    }, 'account_created');
    assert.equal(created!.category, 'account');
    assert.equal(created!.destination?.screen, 'home');
    assert.equal(created!.readAt, null);
    // Verification starts a session but is not reported as a "new login".
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal((await notificationsOfType(userId, 'new_login')).length, 0);
  });

  it('new login: one notification per successful login with the platform, none for a wrong password', async () => {
    const { userId } = await createAccount('login@example.com');
    const bad = await call('/api/auth/login', { body: { identifier: 'login@example.com', password: 'Wrong!Pass2026' } });
    assert.equal(bad.status, 401);

    await loginMobile('login@example.com');
    await loginWeb('login@example.com');
    const logins = await waitFor(async () => {
      const list = await notificationsOfType(userId, 'new_login');
      return list.length === 2 ? list : null;
    }, 'two new_login notifications');
    assert.deepEqual(logins.map((n) => n.context?.platform).sort(), ['mobile', 'web']);
    assert.match(logins[0]!.body, /تطبيق الجوال|الموقع الإلكتروني/);
    for (const n of logins) {
      assert.equal(n.category, 'security');
      assert.doesNotMatch(n.body, /Dqa!|token|\d{6}\b(?![\s\S]*٢)/i);
    }
  });

  it('password reset: notification only after the reset succeeds', async () => {
    const email = 'reset@example.com';
    const { userId } = await createAccount(email);
    const forgot = await call('/api/auth/forgot-password', { body: { email } });
    assert.equal(forgot.status, 200);
    const otp = await latestCode(email, 'password_reset');
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal((await notificationsOfType(userId, 'password_reset')).length, 0, 'a reset request alone notifies nothing');

    const grant = await call('/api/auth/verify-reset-otp', { body: { email, otp } });
    assert.equal(grant.status, 200);
    const resetToken = grant.json!.data.resetToken as string;
    const reset = await call('/api/auth/reset-password', {
      body: { resetToken, newPassword: 'New!Secure2026', confirmNewPassword: 'New!Secure2026' },
    });
    assert.equal(reset.status, 200);
    // Replaying the (now used) grant fails and does not notify twice.
    const replay = await call('/api/auth/reset-password', {
      body: { resetToken, newPassword: 'Other!Secure2026', confirmNewPassword: 'Other!Secure2026' },
    });
    assert.equal(replay.status, 401);

    const resets = await waitFor(async () => {
      const list = await notificationsOfType(userId, 'password_reset');
      return list.length ? list : null;
    }, 'password_reset');
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal((await notificationsOfType(userId, 'password_reset')).length, 1);
    assert.doesNotMatch(resets[0]!.body, new RegExp(`${otp}|${resetToken}|New!Secure2026`));
  });

  it('password changed: notification after a successful change, none for a wrong current password', async () => {
    const email = 'change@example.com';
    const { userId } = await createAccount(email);
    const session = await loginMobile(email);
    const wrong = await call('/api/auth/change-password', {
      as: session,
      body: { currentPassword: 'Wrong!Pass2026', newPassword: 'New!Secure2026', confirmNewPassword: 'New!Secure2026' },
    });
    assert.equal(wrong.status, 422);
    const ok = await call('/api/auth/change-password', {
      as: session,
      body: { currentPassword: PASSWORD, newPassword: 'New!Secure2026', confirmNewPassword: 'New!Secure2026' },
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const changes = await waitFor(async () => {
      const list = await notificationsOfType(userId, 'password_changed');
      return list.length ? list : null;
    }, 'password_changed');
    assert.equal(changes.length, 1);
    assert.equal(changes[0]!.context?.platform, 'mobile');
    assert.doesNotMatch(changes[0]!.body, /New!Secure2026/);
  });

  it('idempotency: the same event processed twice creates one notification and one push', async () => {
    const { userId } = await createAccount('idem@example.com');
    const first = await createAndDeliver({ userId, type: 'new_login', eventKey: 'login:replayed-session', platform: 'web' });
    const second = await createAndDeliver({ userId, type: 'new_login', eventKey: 'login:replayed-session', platform: 'web' });
    assert.equal(first.status, 'created');
    assert.equal(second.status, 'duplicate');
    assert.equal(await NotificationModel.countDocuments({ user: userId, eventKey: 'login:replayed-session' }), 1);
  });
});

describe('inbox API', () => {
  it('requires a session', async () => {
    for (const [method, path] of [
      ['GET', '/api/notifications'],
      ['GET', '/api/notifications/unread-count'],
      ['GET', '/api/notifications/preferences'],
      ['POST', '/api/notifications/read-all'],
      ['DELETE', '/api/notifications'],
      ['GET', '/api/notifications/stream'],
    ] as const) {
      const res = await call(path, { method, ...(method === 'POST' && { body: {} }) });
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.equal(res.json?.code, 'AUTH_REQUIRED');
    }
  });

  it('list, read one, read all, delete one, delete all, synchronized between web and mobile', async () => {
    const email = 'inbox@example.com';
    const { userId } = await createAccount(email, 'web');
    const mobile = await loginMobile(email);
    const web = await loginWeb(email);
    // account_created + 2 logins
    await waitFor(async () => ((await inboxOf(userId)).length === 3 ? true : null), 'three notifications');

    const list = await call('/api/notifications', { as: web });
    assert.equal(list.status, 200);
    assert.equal(list.json!.data.items.length, 3);
    assert.equal(list.json!.data.unreadCount, 3);
    const ids = (list.json!.data.items as Array<{ id: string; createdAt: string }>).map((n) => n.id);
    assert.deepEqual([...ids].sort().reverse(), ids, 'newest first');

    // Pagination
    const page1 = await call('/api/notifications?limit=2', { as: mobile });
    assert.equal(page1.json!.data.items.length, 2);
    assert.ok(page1.json!.data.nextCursor);
    const page2 = await call(`/api/notifications?limit=2&cursor=${page1.json!.data.nextCursor}`, { as: mobile });
    assert.equal(page2.json!.data.items.length, 1);
    assert.equal(page2.json!.data.nextCursor, null);

    // Read one on web -> mobile sees it
    const read = await call(`/api/notifications/${ids[0]}/read`, { as: web, body: {} });
    assert.equal(read.status, 200);
    assert.equal(read.json!.data.unreadCount, 2);
    assert.equal(read.json!.data.notification.read, true);
    const fromMobile = await call(`/api/notifications/${ids[0]}`, { as: mobile });
    assert.equal(fromMobile.json!.data.notification.read, true);
    assert.equal((await call('/api/notifications/unread-count', { as: mobile })).json!.data.unreadCount, 2);
    // Marking it again is harmless
    assert.equal((await call(`/api/notifications/${ids[0]}/read`, { as: mobile, body: {} })).json!.data.unreadCount, 2);

    // Delete one on mobile -> gone on web, stays gone
    const del = await call(`/api/notifications/${ids[1]}`, { as: mobile, method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.equal(del.json!.data.unreadCount, 1);
    assert.equal((await call(`/api/notifications/${ids[1]}`, { as: web })).status, 404);
    assert.equal((await call('/api/notifications', { as: web })).json!.data.items.length, 2);

    // Read all
    const readAll = await call('/api/notifications/read-all', { as: mobile, body: {} });
    assert.equal(readAll.json!.data.unreadCount, 0);
    assert.equal((await call('/api/notifications?unread=true', { as: web })).json!.data.items.length, 0);

    // Delete all (does not touch push subscriptions)
    await PushSubscriptionModel.create({
      channel: 'expo',
      key: 'ExponentPushToken[inboxKeepMe12345]',
      platform: 'android',
      user: new mongoose.Types.ObjectId(userId),
      installationId: 'inbox-install-0000001',
      lastSeenAt: new Date(),
      purgeAt: new Date(Date.now() + 86_400_000),
    });
    const delAll = await call('/api/notifications', { as: web, method: 'DELETE' });
    assert.equal(delAll.json!.data.deleted, 2);
    assert.equal((await call('/api/notifications', { as: mobile })).json!.data.items.length, 0);
    assert.equal(await PushSubscriptionModel.countDocuments({ user: userId }), 1);
  });

  it('a user can never read, mark or delete another user\'s notifications', async () => {
    const owner = await createAccount('owner@example.com');
    const intruder = await createAccount('intruder@example.com');
    const intruderSession = await loginMobile('intruder@example.com');
    const [target] = await waitFor(async () => {
      const list = await notificationsOfType(owner.userId, 'account_created');
      return list.length ? list : null;
    }, 'owner notification');
    const id = target!._id.toString();

    assert.equal((await call(`/api/notifications/${id}`, { as: intruderSession })).status, 404);
    assert.equal((await call(`/api/notifications/${id}/read`, { as: intruderSession, body: {} })).status, 404);
    assert.equal((await call(`/api/notifications/${id}`, { as: intruderSession, method: 'DELETE' })).status, 404);
    await call('/api/notifications', { as: intruderSession, method: 'DELETE' });
    await call('/api/notifications/read-all', { as: intruderSession, body: {} });
    const untouched = await NotificationModel.findById(id).lean();
    assert.ok(untouched, 'still exists');
    assert.equal(untouched!.readAt, null, 'still unread');
    assert.ok(intruder.userId !== owner.userId);
  });

  it('validates ids and payloads', async () => {
    await createAccount('validate@example.com');
    const session = await loginMobile('validate@example.com');
    assert.equal((await call('/api/notifications/not-an-id', { as: session })).status, 422);
    assert.equal((await call('/api/notifications?cursor=%7B%22%24gt%22%3A1%7D', { as: session })).status, 422);
    assert.equal((await call('/api/notifications/preferences', { as: session, method: 'PUT', body: { pushEnabled: 'yes' } })).status, 422);
    assert.equal((await call('/api/notifications/preferences', { as: session, method: 'PUT', body: { pushEnabled: true, extra: 1 } })).status, 400);
  });
});

describe('push delivery', () => {
  it('reaches every active browser and phone of the user, removes dead ones, and respects the preference', async () => {
    const email = 'push@example.com';
    const { userId } = await createAccount(email);
    const mobile = await loginMobile(email);
    const web = await loginWeb(email);

    // Two phones (one token is dead) and two browsers (one subscription is gone)
    for (const [installationId, token, platform] of [
      ['phone-install-000001', 'ExponentPushToken[aliveToken123456]', 'android'],
      ['phone-install-000002', 'ExponentPushToken[deadToken1234567]', 'ios'],
    ] as const) {
      const res = await call('/api/notifications/subscriptions', { as: mobile, method: 'PUT', body: { channel: 'expo', installationId, platform, token } });
      assert.equal(res.status, 200);
      assert.equal(res.json!.data.scope, 'user');
    }
    const keys = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' };
    for (const [installationId, endpoint] of [
      ['browser-install-0001', 'https://push.example.com/send/alive'],
      ['browser-install-0002', 'https://push.example.com/send/gone'],
    ] as const) {
      const res = await call('/api/notifications/subscriptions', { as: web, method: 'PUT', body: { channel: 'web', installationId, subscription: { endpoint, keys } } });
      assert.equal(res.status, 200, JSON.stringify(res.json));
    }
    // Someone else's device must not receive this user's notifications
    await PushSubscriptionModel.create({
      channel: 'expo',
      key: 'ExponentPushToken[otherUserToken12]',
      platform: 'android',
      user: new mongoose.Types.ObjectId(),
      installationId: 'other-install-000001',
      lastSeenAt: new Date(),
      purgeAt: new Date(Date.now() + 86_400_000),
    });
    deadTokens.add('ExponentPushToken[deadToken1234567]');
    deadEndpoints.add('https://push.example.com/send/gone');
    expoCalls.length = 0;
    webCalls.length = 0;

    const result = await createAndDeliver({ userId, type: 'new_login', eventKey: 'login:push-test-1', platform: 'web' });
    assert.equal(result.status, 'created');
    assert.equal(result.status === 'created' && result.push, 'sent');

    assert.deepEqual(expoCalls.map((m) => m.to).sort(), ['ExponentPushToken[aliveToken123456]', 'ExponentPushToken[deadToken1234567]']);
    assert.equal(expoCalls[0]!.data.notificationId, result.status === 'created' ? result.id : '');
    assert.equal(expoCalls[0]!.data.destination, 'notifications');
    // Android: the app's high-importance channel, high FCM priority, Arabic laid out right-to-left.
    assert.deepEqual([expoCalls[0]!.channelId, expoCalls[0]!.priority], ['default', 'high']);
    assert.ok(expoCalls[0]!.title.startsWith('\u200F') && expoCalls[0]!.body.startsWith('\u200F'));
    assert.deepEqual(webCalls.map((c) => c.endpoint), ['https://push.example.com/send/alive']);
    assert.equal(webCalls[0]!.payload.notificationId, result.status === 'created' ? result.id : '');
    assert.equal(webCalls[0]!.payload.url, undefined, 'no URL is sent');
    // Dead destinations were removed; the live ones and the other user's stay.
    assert.equal(await PushSubscriptionModel.countDocuments({ key: 'ExponentPushToken[deadToken1234567]' }), 0);
    assert.equal(await PushSubscriptionModel.countDocuments({ key: 'https://push.example.com/send/gone' }), 0);
    assert.equal(await PushSubscriptionModel.countDocuments({ user: userId }), 2);

    const stored = await NotificationModel.findById(result.status === 'created' ? result.id : null).lean();
    assert.equal(stored!.delivery?.status, 'sent');
    assert.equal(stored!.delivery?.expo, 1);
    assert.equal(stored!.delivery?.web, 1);

    // Preference off (from the website) -> no push anywhere, inbox still stored
    const off = await call('/api/notifications/preferences', { as: web, method: 'PUT', body: { pushEnabled: false } });
    assert.equal(off.status, 200);
    assert.equal((await call('/api/notifications/preferences', { as: mobile })).json!.data.pushEnabled, false, 'synchronized to the app');
    expoCalls.length = 0;
    webCalls.length = 0;
    const silent = await createAndDeliver({ userId, type: 'password_changed', eventKey: 'password_changed:pref-test', platform: 'mobile' });
    assert.equal(silent.status === 'created' && silent.push, 'skipped');
    assert.equal(expoCalls.length + webCalls.length, 0);
    const kept = await NotificationModel.findById(silent.status === 'created' ? silent.id : null).lean();
    assert.equal(kept!.delivery?.status, 'skipped');
    assert.equal(kept!.delivery?.reason, 'preference');
    assert.equal((await call('/api/notifications/unread-count', { as: web })).json!.data.unreadCount >= 1, true);

    // Back on (from the app)
    await call('/api/notifications/preferences', { as: mobile, method: 'PUT', body: { pushEnabled: true } });
    const again = await createAndDeliver({ userId, type: 'new_login', eventKey: 'login:push-test-2', platform: 'mobile' });
    assert.equal(again.status === 'created' && again.push, 'sent');
  });

  it('a user without any permitted device still gets the inbox entry (push skipped, nothing sent)', async () => {
    const { userId } = await createAccount('nodevice@example.com');
    expoCalls.length = 0;
    webCalls.length = 0;
    const result = await createAndDeliver({ userId, type: 'new_login', eventKey: 'login:no-device', platform: 'web' });
    assert.equal(result.status === 'created' && result.push, 'skipped');
    assert.equal(expoCalls.length + webCalls.length, 0);
    const stored = await NotificationModel.findById(result.status === 'created' ? result.id : null).lean();
    assert.equal(stored!.delivery?.reason, 'no-destination');
  });

  it('a push failure never fails the auth operation', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://exp.host/')) throw new Error('network down');
      return original(input, init);
    }) as typeof fetch;
    try {
      const email = 'pushdown@example.com';
      const { userId } = await createAccount(email);
      const mobile = await loginMobile(email);
      await call('/api/notifications/subscriptions', {
        as: mobile,
        method: 'PUT',
        body: { channel: 'expo', installationId: 'pushdown-install-01', platform: 'android', token: 'ExponentPushToken[pushDown12345678]' },
      });
      const res = await call('/api/auth/login', { body: { identifier: email, password: PASSWORD } });
      assert.equal(res.status, 200, 'login still succeeds');
      await waitFor(async () => ((await notificationsOfType(userId, 'new_login')).length === 2 ? true : null), 'inbox entries');
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('real-time stream', () => {
  it('pushes new notifications and read / delete changes to the user\'s other open sessions', async () => {
    const email = 'stream@example.com';
    const { userId } = await createAccount(email);
    const mobile = await loginMobile(email);
    const web = await loginWeb(email);
    await waitFor(async () => ((await inboxOf(userId)).length === 3 ? true : null), 'initial inbox');

    const controller = new AbortController();
    const response = await realFetch(`${baseUrl}/api/notifications/stream`, {
      headers: { 'X-DQA-Client': 'mobile', Authorization: `Bearer ${(mobile as { token: string }).token}` },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);

    const events: Array<{ event: string; data: any }> = [];
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const pump = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buffer += decoder.decode(value, { stream: true });
          let index: number;
          while ((index = buffer.indexOf('\n\n')) >= 0) {
            const chunk = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            const event = /^event: (.+)$/m.exec(chunk)?.[1];
            const data = /^data: (.+)$/m.exec(chunk)?.[1];
            if (event && data) events.push({ event, data: JSON.parse(data) });
          }
        }
      } catch {
        /* aborted */
      }
    })();

    await waitFor(async () => events.find((e) => e.event === 'ready'), 'ready event');
    assert.equal(events[0]!.data.unreadCount, 3);

    const created = await createAndDeliver({ userId, type: 'new_login', eventKey: 'login:stream-test', platform: 'web' });
    const createdEvent = await waitFor(async () => events.find((e) => e.data.kind === 'created'), 'created event');
    assert.equal(createdEvent.data.unreadCount, 4);
    assert.equal(createdEvent.data.notification.id, created.status === 'created' ? created.id : '');

    // Read on the website -> the app is told
    await call(`/api/notifications/${createdEvent.data.notification.id}/read`, { as: web, body: {} });
    const readEvent = await waitFor(async () => events.find((e) => e.data.kind === 'read'), 'read event');
    assert.equal(readEvent.data.unreadCount, 3);
    assert.deepEqual(readEvent.data.ids, [createdEvent.data.notification.id]);

    await call(`/api/notifications/${createdEvent.data.notification.id}`, { as: web, method: 'DELETE' });
    await waitFor(async () => events.find((e) => e.data.kind === 'deleted'), 'deleted event');

    await call('/api/notifications/preferences', { as: web, method: 'PUT', body: { pushEnabled: false } });
    const prefEvent = await waitFor(async () => events.find((e) => e.data.kind === 'preferences'), 'preferences event');
    assert.equal(prefEvent.data.pushEnabled, false);

    controller.abort();
    await pump;
  });
});
