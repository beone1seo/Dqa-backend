
export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string | undefined;
  pass?: string | undefined;
}

/** Display name of the sender when EMAIL_FROM has none. */
export const DEFAULT_SENDER_NAME = 'DQA';

export function isGmailHost(host: string): boolean {
  return /(^|\.)(gmail|googlemail)\.com$/i.test(host.trim());
}

/** Display name of "Name <address>" (quotes removed), or null when there is none. */
export function displayNameOf(value: string | undefined): string | null {
  const match = /^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/.exec(value ?? '');
  const name = match?.[1]?.trim();
  return name ? name : null;
}

/** Address part of "Name <address>" (lower-case), or the value itself. */
export function addressOf(value: string | undefined): string {
  return (/<([^>]+)>/.exec(value ?? '')?.[1] ?? value ?? '').trim().toLowerCase();
}

export function senderOf(smtp: SmtpConfig, from: string | undefined): { name: string; address: string } | string | undefined {
  if (isGmailHost(smtp.host) && smtp.user) {
    return { name: displayNameOf(from) ?? DEFAULT_SENDER_NAME, address: smtp.user.trim() };
  }
  return from;
}

export function smtpPassword(smtp: SmtpConfig): string {
  const pass = smtp.pass ?? '';
  return isGmailHost(smtp.host) ? pass.replace(/\s+/g, '') : pass;
}

export function greetingName(apiPublicUrl: string | null): string | undefined {
  if (!apiPublicUrl) return undefined;
  try {
    return new URL(apiPublicUrl).hostname || undefined;
  } catch {
    return undefined;
  }
}
