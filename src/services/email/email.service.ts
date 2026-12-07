import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../../config/env.js';
import { generateToken, maskEmail } from '../../utils/crypto.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('email');

/**
 * Email delivery.
 *
 *  - Production / real delivery: SMTP, configured with SMTP_HOST, SMTP_PORT, SMTP_SECURE,
 *    SMTP_USER, SMTP_PASS and EMAIL_FROM. Works with any provider (SES, SendGrid, Mailgun, ...).
 *  - Development only: when SMTP is not configured and EMAIL_DEV_OUTBOX_DIR is set, each email is
 *    written as a JSON file to that folder so the flows can be tested locally. This mode is
 *    rejected at startup when NODE_ENV=production, and codes are never written to the logs.
 *  - Neither configured: sending fails with EmailNotConfiguredError and the API answers 503.
 */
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
  transporter ??= nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    ...(smtp.user && { auth: { user: smtp.user, pass: smtp.pass ?? '' } }),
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

  try {
    await getTransporter().sendMail({ from: env.email.from, to: message.to, subject: message.subject, text: message.text, html: message.html, attachments: message.attachments });
  } catch (error) {
    log.error('SMTP delivery failed', { tag: message.tag, to: maskEmail(message.to), message: (error as Error).message });
    throw new EmailDeliveryError(error);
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
  try {
    await getTransporter().verify();
    log.info('SMTP ready', { host: env.email.smtp!.host, port: env.email.smtp!.port });
  } catch (error) {
    log.error('SMTP connection check failed', { host: env.email.smtp!.host, port: env.email.smtp!.port, message: (error as Error).message });
  }
}
