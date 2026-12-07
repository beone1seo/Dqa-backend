import type { CookieOptions, Request, Response } from 'express';
import { env } from '../../config/env.js';
import type { SessionTokens } from './token.service.js';

/**
 * Web sessions live in HttpOnly cookies (never readable by JavaScript, so never exposed to XSS and
 * never stored in localStorage). Mobile clients receive the tokens in the response body instead
 * and keep them in the device's secure storage (Keychain / Keystore via expo-secure-store).
 */
export const ACCESS_COOKIE = 'dqa_at';
export const REFRESH_COOKIE = 'dqa_rt';
/** The refresh cookie is only sent to the auth endpoints that need it. */
const REFRESH_COOKIE_PATH = '/api/auth';

function baseOptions(): CookieOptions {
  return { httpOnly: true, secure: env.auth.cookieSecure, sameSite: env.auth.cookieSameSite };
}

export function setSessionCookies(res: Response, tokens: SessionTokens): void {
  res.cookie(ACCESS_COOKIE, tokens.accessToken, { ...baseOptions(), path: '/api', maxAge: tokens.accessTokenExpiresIn * 1000 });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, { ...baseOptions(), path: REFRESH_COOKIE_PATH, maxAge: tokens.refreshTokenExpiresIn * 1000 });
}

export function clearSessionCookies(res: Response): void {
  res.clearCookie(ACCESS_COOKIE, { ...baseOptions(), path: '/api' });
  res.clearCookie(REFRESH_COOKIE, { ...baseOptions(), path: REFRESH_COOKIE_PATH });
}

const cookie = (req: Request, name: string): string | undefined => {
  const value = (req.cookies as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' && value.length > 0 && value.length < 2048 ? value : undefined;
};

export const readAccessCookie = (req: Request) => cookie(req, ACCESS_COOKIE);
export const readRefreshCookie = (req: Request) => cookie(req, REFRESH_COOKIE);
