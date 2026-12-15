import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

Object.assign(process.env, {
  DOTENV_CONFIG_PATH: 'test/.env.does-not-exist',
  DOTENV_CONFIG_QUIET: 'true',
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: 'mongodb://127.0.0.1:1/dqa-email-test',
  WEB_URL: 'https://dqaaccounting.com',
  API_PUBLIC_URL: 'https://api.dqaaccounting.com',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdefghijklmnop',
  OTP_HASH_SECRET: 'test-otp-secret-0123456789abcdefghijklmnopqrstu',
  SMTP_HOST: '',
  EMAIL_DEV_OUTBOX_DIR: '',
  VAPID_PUBLIC_KEY: '',
  VAPID_PRIVATE_KEY: '',
  TRUST_PROXY: '',
});

const mongoose = (await import('mongoose')).default;
const { createApp } = await import('../src/app.js');
const { otpEmail } = await import('../src/services/email/email.templates.js');
const { EMAIL_LOGO, emailAssetUrl } = await import('../src/services/email/email-assets.js');
const { greetingName, senderOf, smtpPassword } = await import('../src/services/email/smtp-settings.js');

const LOGO_URL = 'https://api.dqaaccounting.com/email-assets/dqa-logo-email-v1.png';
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

describe('OTP email', () => {
  const email = (purpose: 'email_verification' | 'password_reset') => otpEmail({ purpose, code: '482913', firstName: 'محمد', ttlMinutes: 5 });

  it('loads the logo from an absolute HTTPS address, sized and decorative, without attachments', () => {
    for (const purpose of ['email_verification', 'password_reset'] as const) {
      const message = email(purpose) as Record<string, unknown> & { html: string };
      const img = /<img\b[^>]*>/.exec(message.html)?.[0] ?? '';
      assert.ok(img.includes(`src="${LOGO_URL}"`), img);
      assert.match(img, /width="44"/);
      assert.match(img, /height="44"/);
      // Decorative (the brand name is text next to it): empty alt, so a blocked image never shows a broken icon.
      assert.match(img, /alt="" role="presentation"/);
      assert.match(img, /background-color:#142B4F/);
      assert.ok(!message.html.includes('cid:'), 'no inline attachment reference');
      assert.ok(!/localhost|127\.0\.0\.1|src="\//.test(message.html), 'no local or relative address');
      assert.equal(message.attachments, undefined);
      assert.equal((message.html.match(/<img\b/g) ?? []).length, 1, 'the logo is the only image');
    }
  });

  it('keeps the code out of the subject and the inbox preview, with a plain-text part', () => {
    const message = email('email_verification');
    assert.ok(!message.subject.includes('482913'));
    const preheader = /<div style="display:none[^>]*>([^<]*)<\/div>/.exec(message.html)?.[1] ?? '';
    assert.ok(preheader.length > 0 && !preheader.includes('482913'));
    assert.ok(message.html.includes('482913'));
    assert.ok(message.text.includes('482913'));
    assert.ok(!message.text.includes('<'), 'the text part has no markup');
  });

  it('omits the logo instead of breaking it when the API has no public HTTPS origin', () => {
    assert.equal(emailAssetUrl(EMAIL_LOGO.file, null), null);
    assert.equal(emailAssetUrl(EMAIL_LOGO.file, 'http://localhost:5000'), null);
    assert.equal(emailAssetUrl(EMAIL_LOGO.file, 'https://api.dqaaccounting.com'), LOGO_URL);
  });
});

describe('Gmail SMTP settings', () => {
  const gmail = { host: 'smtp.gmail.com', port: 587, secure: false, user: 'dqaa93804@gmail.com', pass: 'abcd efgh ijkl mnop' };

  it('always sends from the Gmail account itself, under the display name "DQA" by default', () => {
    assert.deepEqual(senderOf(gmail, 'DQA <dqaa93804@gmail.com>'), { name: 'DQA', address: 'dqaa93804@gmail.com' });
    assert.deepEqual(senderOf(gmail, undefined), { name: 'DQA', address: 'dqaa93804@gmail.com' });
    // Another address would be rewritten by Gmail / fail DMARC: the account is used, with the name kept.
    assert.deepEqual(senderOf(gmail, '"دقة DQA" <no-reply@dqaaccounting.com>'), { name: 'دقة DQA', address: 'dqaa93804@gmail.com' });
    assert.equal(senderOf({ ...gmail, host: 'smtp.example.com' }, 'DQA <no-reply@example.com>'), 'DQA <no-reply@example.com>');
  });

  it('accepts an App Password pasted with the spaces Google shows, for Gmail only', () => {
    assert.equal(smtpPassword(gmail), 'abcdefghijklmnop');
    assert.equal(smtpPassword({ ...gmail, host: 'smtp.example.com', pass: 'a b' }), 'a b');
  });

  it('greets the SMTP server with the public API host', () => {
    assert.equal(greetingName('https://api.dqaaccounting.com'), 'api.dqaaccounting.com');
    assert.equal(greetingName(null), undefined);
  });
});

describe('GET /email-assets', () => {
  it('serves the logo publicly to email clients and image proxies', async () => {
    const response = await fetch(`${baseUrl}/email-assets/${EMAIL_LOGO.file}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'cross-origin');
    assert.match(response.headers.get('cache-control') ?? '', /max-age=31536000/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
    assert.equal(bytes.readUInt32BE(16), EMAIL_LOGO.width * 2, '2x for sharp display');
    assert.ok(bytes.length < 20_000, 'small image');
  });

  it('serves nothing else', async () => {
    for (const path of ['/email-assets/', '/email-assets/missing.png', '/email-assets/..%2F..%2Fpackage.json', '/email-assets/.env']) {
      const response = await fetch(`${baseUrl}${path}`);
      assert.notEqual(response.status, 200, path);
      await response.arrayBuffer();
    }
  });
});
