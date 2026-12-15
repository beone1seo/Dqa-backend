import type { CorsOptions } from 'cors';
import { env } from './env.js';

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
