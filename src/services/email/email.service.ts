import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../../config/env.js';
import { EMAIL_LOGO, emailAssetUrl } from './email-assets.js';
import { addressOf, greetingName, isGmailHost, senderOf, smtpPassword } from './smtp-settings.js';
import { generateToken, maskEmail } from '../../utils/crypto.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('email');

export class EmailNotConfiguredError extends Error {
  constructor() {
    super('Email delivery is not configured (set SMTP_HOST, SMTP_USER, SMTP_PASS and EMAIL_FROM)');
    this.name = 'EmailNotConfiguredError';
  }
}

export class EmailDeliveryError extends Error {
  constructor(cause: unknown) {
    super('Email delivery failed', { cause });
    this.name = 'EmailDeliveryError';
  }
}

/** Inline (CID) or regular attachment, e.g. the logo of a branded email. */
export interface EmailAttachment {
  filename: string;
  path: string;
  /** Content-ID referenced from the HTML as src="cid:..." for inline images. */
  cid?: string;
  contentType?: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments?: EmailAttachment[];
  /** Short tag used only for outbox file names / logs, e.g. "password_reset". */
  tag: string;
}

type Mode = 'smtp' | 'dev-outbox' | 'disabled';

const mode: Mode = env.email.smtp ? 'smtp' : env.email.devOutboxDir ? 'dev-outbox' : 'disabled';

let transporter: Transporter | undefined;
function getTransporter(): Transporter {
  const smtp = env.email.smtp!;
  const name = greetingName(env.apiPublicUrl);
  transporter ??= nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    // Port 587: the connection must be upgraded with STARTTLS, never continue unencrypted.
    requireTLS: !smtp.secure,
    ...(name && { name }),
    ...(smtp.user && { auth: { user: smtp.user.trim(), pass: smtpPassword(smtp) } }),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return transporter;
}

export function isEmailConfigured(): boolean {
  return mode !== 'disabled';
}

export async function sendEmail(message: EmailMessage): Promise<void> {
  if (mode === 'disabled') throw new EmailNotConfiguredError();

  if (mode === 'dev-outbox') {
    const dir = resolve(env.email.devOutboxDir!);
    const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}_${message.tag}_${generateToken(4)}.json`);
    try {
      await mkdir(dir, { recursive: true });
      const { to, subject, text, html } = message;
      const attachments = message.attachments?.map(({ filename, cid }) => ({ filename, cid }));
      await writeFile(file, JSON.stringify({ to, subject, text, html, attachments, createdAt: new Date().toISOString() }, null, 2), 'utf8');
    } catch (error) {
      throw new EmailDeliveryError(error);
    }
    log.info('Development outbox: email written, not sent', { tag: message.tag, to: maskEmail(message.to), file });
    return;
  }

  let info: { accepted?: unknown[] | undefined; rejected?: unknown[] | undefined; messageId?: string | undefined; response?: string | undefined };
  try {
    info = await getTransporter().sendMail({
      from: senderOf(env.email.smtp!, env.email.from),
      ...(env.email.replyTo && { replyTo: env.email.replyTo }),
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      ...(message.attachments?.length && { attachments: message.attachments }),
      // Automatic, transactional message (RFC 3834): no auto-replies (out-of-office) back to it.
      headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'OOF, AutoReply' },
    });
  } catch (error) {
    const smtpError = error as Error & { code?: string; responseCode?: number; command?: string };
    log.error('SMTP delivery failed', {
      tag: message.tag,
      to: maskEmail(message.to),
      code: smtpError.code,
      responseCode: smtpError.responseCode,
      command: smtpError.command,
      message: smtpError.message,
      ...(smtpError.code === 'EAUTH' && { hint: 'Gmail refused the login: check SMTP_USER and the App Password (2-Step Verification must stay on)' }),
    });
    throw new EmailDeliveryError(error);
  }
  // Reported as sent only when the server accepted the recipient.
  const accepted = (info.accepted ?? []).map((entry) => addressOf(String(entry)));
  if (!accepted.includes(addressOf(message.to)) || (info.rejected ?? []).length > 0) {
    log.error('SMTP server did not accept the recipient', { tag: message.tag, to: maskEmail(message.to), response: info.response });
    throw new EmailDeliveryError(new Error('recipient not accepted'));
  }
  log.info('Email accepted by the SMTP server', { tag: message.tag, to: maskEmail(message.to), messageId: info.messageId });
}

function warnAboutDeliverability(): void {
  const smtp = env.email.smtp!;
  const from = addressOf(env.email.from);
  if (isGmailHost(smtp.host)) {
    if (!smtp.user) log.warn('Gmail SMTP without SMTP_USER: set the Gmail account and its App Password');
    else if (from && from !== addressOf(smtp.user)) {
      log.warn('EMAIL_FROM is not the Gmail SMTP account: emails are sent from SMTP_USER under the EMAIL_FROM display name');
    }
    if (smtp.port === 587 && smtp.secure) log.warn('Gmail on port 587 needs SMTP_SECURE=false (STARTTLS); SMTP_SECURE=true is for port 465');
  } else if (/@(gmail|googlemail|outlook|hotmail|yahoo)\./i.test(from)) {
    log.warn('EMAIL_FROM is a free mailbox address on a different SMTP provider: it fails DMARC and lands in spam');
  }
  if (!emailAssetUrl(EMAIL_LOGO.file)) {
    log.warn('API_PUBLIC_URL is not an https origin: emails are sent without the DQA logo (set API_PUBLIC_URL=https://api.dqaaccounting.com)');
  }
}

/** Logs the email configuration at startup and checks the SMTP connection (non-fatal). */
export async function reportEmailConfiguration(): Promise<void> {
  if (mode === 'disabled') {
    log.warn(
      'NOT CONFIGURED: registration and password-recovery emails cannot be sent (API answers 503). ' +
        'Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and EMAIL_FROM.',
    );
    return;
  }
  if (mode === 'dev-outbox') {
    log.warn('Development outbox mode: emails are written to a local folder and NOT sent', { dir: resolve(env.email.devOutboxDir!) });
    return;
  }
  warnAboutDeliverability();
  try {
    await getTransporter().verify();
    log.info('SMTP ready', { host: env.email.smtp!.host, port: env.email.smtp!.port });
  } catch (error) {
    log.error('SMTP connection check failed', { host: env.email.smtp!.host, port: env.email.smtp!.port, message: (error as Error).message });
  }
}
