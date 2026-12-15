import { fileURLToPath } from 'node:url';
import { env } from '../../config/env.js';

/**
 * Images used inside emails. They are referenced by an absolute HTTPS address (never a relative
 * path, localhost or a CID attachment): email clients and their image proxies (Gmail, Outlook) fetch
 * them from the public API, served by app.ts at EMAIL_ASSETS_PATH from this folder.
 *
 * File names are versioned (…-v1.png): they are cached for a year, so a new design gets a new name.
 */
export const EMAIL_ASSETS_PATH = '/email-assets';
export const EMAIL_ASSETS_DIR = fileURLToPath(new URL('../../../assets/email', import.meta.url));

/**
 * 88×88 opaque PNG (navy background baked in, so it stays visible in dark mode and when backgrounds
 * are stripped), shown at 44×44.
 *
 * Decorative: the brand name is written right next to it as text, so its alt text is empty. Clients
 * that do not load remote images (Spam folder, "ask before showing images", Outlook's default) then
 * show a plain brand-colour tile (`placeholder`) instead of a broken-image icon with "دقة DQA"
 * squeezed into 44 px, which is what a non-empty alt produced (error/ERROR EMAIL.png, 2026-12-15).
 */
export const EMAIL_LOGO = { file: 'dqa-logo-email-v1.png', width: 44, height: 44, alt: '', placeholder: '#142B4F' } as const;

/**
 * Absolute address of an email image, or null when the API's public HTTPS origin is unknown
 * (API_PUBLIC_URL unset, or not https): the email is then sent without the image instead of with a
 * broken one.
 */
export function emailAssetUrl(file: string, origin: string | null = env.apiPublicUrl): string | null {
  if (!origin || !origin.startsWith('https://')) return null;
  return `${origin}${EMAIL_ASSETS_PATH}/${encodeURIComponent(file)}`;
}
