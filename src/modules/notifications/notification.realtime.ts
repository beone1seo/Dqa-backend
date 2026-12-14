import type { Request, Response } from 'express';
import { env } from '../../config/env.js';
import { getAuth } from '../../middlewares/auth.middleware.js';
import { getClient } from '../../middlewares/request-guard.middleware.js';
import { createLogger } from '../../utils/logger.js';
import { isSessionActive } from '../auth/token.service.js';
import type { InboxPlatform, PublicNotification } from './notification.model.js';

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
 * Each stream knows its platform (website / app): a notification meant for one platform only
 * (admin campaigns) reaches that platform's streams only, and every stream gets the unread count
 * of its own inbox.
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

/** Unread count of each platform's inbox. */
export type UnreadCounts = Record<InboxPlatform, number>;

/**
 * What the server publishes: the event with the unread count of every platform (each stream gets
 * its own), and for new notifications the platforms it is shown on (undefined = both) and the
 * notification as each platform sees it.
 */
export type InboxUpdate =
  | { kind: 'created'; unreadCounts: UnreadCounts; notification: (platform: InboxPlatform) => PublicNotification; platforms?: readonly InboxPlatform[] }
  | { kind: 'read'; unreadCounts: UnreadCounts; ids: string[] }
  | { kind: 'read_all'; unreadCounts: UnreadCounts }
  | { kind: 'deleted'; unreadCounts: UnreadCounts; ids: string[] }
  | { kind: 'deleted_all'; unreadCounts: UnreadCounts }
  | { kind: 'preferences'; pushEnabled: boolean };

const HEARTBEAT_MS = 25_000;
const SESSION_CHECK_MS = 60_000;
const MAX_STREAMS_PER_USER = 10;

/** Open streams of each user, with the platform each was opened from. */
const streams = new Map<string, Map<Response, InboxPlatform>>();

function write(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function eventFor(update: InboxUpdate, platform: InboxPlatform): InboxEvent | null {
  switch (update.kind) {
    case 'created':
      if (update.platforms && !update.platforms.includes(platform)) return null;
      return { kind: 'created', unreadCount: update.unreadCounts[platform], notification: update.notification(platform) };
    case 'read':
    case 'deleted':
      return { kind: update.kind, unreadCount: update.unreadCounts[platform], ids: update.ids };
    case 'read_all':
    case 'deleted_all':
      return { kind: update.kind, unreadCount: update.unreadCounts[platform] };
    case 'preferences':
      return update;
  }
}

/** Sends an inbox change to every open stream of the user (as each platform sees it). Never throws. */
export function publish(userId: string, update: InboxUpdate): void {
  const open = streams.get(userId);
  if (!open) return;
  for (const [res, platform] of open) {
    try {
      const event = eventFor(update, platform);
      if (event) write(res, 'inbox', event);
    } catch {
      /* closed socket: removed by its own close handler */
    }
  }
}

/** Ends every open stream of the user at once (account deleted). Never throws. */
export function closeStreams(userId: string): void {
  for (const res of streams.get(userId)?.keys() ?? []) {
    try {
      res.end();
    } catch {
      /* already closed */
    }
  }
}

export const hasOpenStreams =(userId: string) => (streams.get(userId)?.size ?? 0) > 0;

export const openStreamCount = (userId?: string) =>
  userId ? (streams.get(userId)?.size ?? 0) : [...streams.values()].reduce((total, set) => total + set.size, 0);

/**
 * Opens the event stream of the signed-in user. The stream ends when the access token it was
 * opened with would have expired, or as soon as its session is revoked (logout, password change),
 * so it never outlives the authentication that opened it; clients reconnect with a fresh token.
 */
export async function openStream(req: Request, res: Response, initial: { unreadCount: number; pushEnabled: boolean }): Promise<void> {
  const { userId, sessionId } = getAuth(res);
  const platform = getClient(res);
  const userStreams = streams.get(userId) ?? new Map<Response, InboxPlatform>();
  // Too many tabs / devices: the oldest stream is closed (its client reconnects only if still open).
  if (userStreams.size >= MAX_STREAMS_PER_USER) userStreams.keys().next().value?.end();

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // reverse proxies must not buffer the stream
  res.flushHeaders();
  res.write(`retry: 5000\n\n`);
  write(res, 'ready', { unreadCount: initial.unreadCount, pushEnabled: initial.pushEnabled });

  userStreams.set(res, platform);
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
