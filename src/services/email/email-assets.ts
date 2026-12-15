import { fileURLToPath } from 'node:url';
import { env } from '../../config/env.js';

export const EMAIL_ASSETS_PATH = '/email-assets';
export const EMAIL_ASSETS_DIR = fileURLToPath(new URL('../../../assets/email', import.meta.url));

export const EMAIL_LOGO = { file: 'dqa-logo-email-v1.png', width: 44, height: 44, alt: '', placeholder: '#142B4F' } as const;

export function emailAssetUrl(file: string, origin: string | null = env.apiPublicUrl): string | null {
  if (!origin || !origin.startsWith('https://')) return null;
  return `${origin}${EMAIL_ASSETS_PATH}/${encodeURIComponent(file)}`;
}
