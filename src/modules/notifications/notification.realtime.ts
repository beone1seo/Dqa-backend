import type { Request, Response } from 'express';
import { env } from '../../config/env.js';
import { getAuth } from '../../middlewares/auth.middleware.js';
import { createLogger } from '../../utils/logger.js';
import { isSessionActive } from '../auth/token.service.js';
import type { PublicNotification } from './notification.model.js';

const log = createLogger('notifications-realtime');

/**
 * Real-time inbox synchronization over Server-Sent Events (GET /api/notifications/stream).
 *
 * Every connected website tab and mobile app of a user receives the inbox changes made anywhere
 * (new notification, read, deleted, preference changed) with the new unread count, so the bell
 * badge and the open inbox stay in step across devices without polling. The database stays the
 * source of truth: clients re-fetch the inbox whenever they (re)connect, so a missed event (device
 * offline, server restart) can never leave them out of date.
 *
 * Connections are kept in this process. With several API instances, replace `publish` with a
 * shared bus (e.g. Redis pub/sub or MongoDB change streams); the HTTP contract stays the same.
 */
export type InboxEvent =
  | { kind: 'created'; unreadCount: number; notification: PublicNotification }
  | { kind: 'read'; unreadCount: number; ids: string[] }
  | { kind: 'read_all'; unreadCount: number }
  | { kind: 'deleted'; unreadCount: number; ids: string[] }
  | { kind: 'deleted_all'; unreadCount: number }
  | { kind: 'preferences'; pushEnabled: boolean };

const HEARTBEAT_MS = 25_000;
const SESSION_CHECK_MS = 60_000;
const MAX_STREAMS_PER_USER = 10;

const streams = new Map<string, Set<Response>>();

function write(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** Sends an inbox change to every open stream of the user. Never throws. */
export function publish(userId: string, event: InboxEvent): void {
  const open = streams.get(userId);
  if (!open) return;
  for (const res of open) {
    try {
      write(res, 'inbox', event);
    } catch {
      /* closed socket: removed by its own close handler */
    }
  }
}

export const openStreamCount = (userId?: string) =>
  userId ? (streams.get(userId)?.size ?? 0) : [...streams.values()].reduce((total, set) => total + set.size, 0);

/**
 * Opens the event stream of the signed-in user. The stream ends when the access token it was
 * opened with would have expired, or as soon as its session is revoked (logout, password change),
 * so it never outlives the authentication that opened it; clients reconnect with a fresh token.
 */
export async function openStream(req: Request, res: Response, initial: { unreadCount: number; pushEnabled: boolean }): Promise<void> {
  const { userId, sessionId } = getAuth(res);
  const userStreams = streams.get(userId) ?? new Set<Response>();
  // Too many tabs / devices: the oldest stream is closed (its client reconnects only if still open).
  if (userStreams.size >= MAX_STREAMS_PER_USER) userStreams.values().next().value?.end();

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // reverse proxies must not buffer the stream
  res.flushHeaders();
  res.write(`retry: 5000\n\n`);
  write(res, 'ready', { unreadCount: initial.unreadCount, pushEnabled: initial.pushEnabled });

  userStreams.add(res);
  streams.set(userId, userStreams);

  const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
  const sessionCheck = setInterval(() => {
    isSessionActive(sessionId, userId)
      .then((active) => {
        if (!active) res.end();
      })
      .catch(() => {
        /* database hiccup: keep the stream, checked again later */
      });
  }, SESSION_CHECK_MS);
  const expiry = setTimeout(() => res.end(), env.auth.accessTokenTtlSeconds * 1000);

  const cleanup = () => {
    clearInterval(heartbeat);
    clearInterval(sessionCheck);
    clearTimeout(expiry);
    const set = streams.get(userId);
    set?.delete(res);
    if (set && set.size === 0) streams.delete(userId);
  };
  res.on('close', cleanup);
  req.on('error', () => res.end());
  log.debug('Inbox stream opened', { streams: openStreamCount(userId) });
}
