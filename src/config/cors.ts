import type { CorsOptions } from 'cors';
import { env } from './env.js';

/**
 * CORS policy.
 * - Requests without an Origin header (native mobile apps, curl, server-to-server) are allowed:
 *   CORS is a browser mechanism and does not apply to them.
 * - Browser origins must be listed in WEB_URL.
 * - In development, any localhost origin is also allowed (Vite, Expo web, etc.).
 * - Credentials (HttpOnly session cookies) are only ever shared with these origins.
 */
const LOCALHOST_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function isAllowedOrigin(origin: string): boolean {
  if (env.webOrigins.includes(origin)) return true;
  return env.isDevelopment && LOCALHOST_ORIGIN.test(origin);
}

export const corsOptions: CorsOptions = {
  origin(origin, callback) {
    callback(null, !origin || isAllowedOrigin(origin));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'X-DQA-Client', 'X-Request-Id'],
  exposedHeaders: ['Retry-After', 'RateLimit', 'RateLimit-Policy', 'X-Request-Id'],
  maxAge: 600,
};
