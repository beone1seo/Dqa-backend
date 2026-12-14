import jwt from 'jsonwebtoken';
import type { ClientSession, Types } from 'mongoose';
import { env } from '../../config/env.js';
import type { ClientPlatform } from '../../middlewares/request-guard.middleware.js';
import { ApiError } from '../../utils/ApiError.js';
import { generateToken, hashToken } from '../../utils/crypto.js';
import { createLogger } from '../../utils/logger.js';
import { SessionModel } from './models/session.model.js';

const log = createLogger('auth');

const ISSUER = 'dqa-api';
const AUDIENCE = 'dqa-app';
const MAX_REMEMBERED_HASHES = 20;

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresIn: number;
  refreshTokenExpiresIn: number;
}

export interface AccessTokenClaims {
  userId: string;
  sessionId: string;
}

function signAccessToken(userId: string, sessionId: string): string {
  return jwt.sign({ sid: sessionId, typ: 'access' }, env.auth.accessTokenSecret, {
    algorithm: 'HS256',
    subject: userId,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: env.auth.accessTokenTtlSeconds,
  });
}

/** Verifies signature, algorithm, issuer, audience, expiry and token type. Throws 401 on failure. */
export function verifyAccessToken(token: string): AccessTokenClaims {
  try {
    const payload = jwt.verify(token, env.auth.accessTokenSecret, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE });
    if (typeof payload === 'string' || payload.typ !== 'access' || typeof payload.sid !== 'string' || !payload.sub) {
      throw new Error('wrong token type');
    }
    return { userId: payload.sub, sessionId: payload.sid };
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw ApiError.unauthorized('انتهت صلاحية الجلسة، يرجى تحديثها', { code: 'TOKEN_EXPIRED' });
    }
    throw ApiError.unauthorized('جلسة غير صالحة، يرجى تسجيل الدخول مرة أخرى', { code: 'INVALID_TOKEN' });
  }
}

function tokensFor(userId: string, sessionId: string, refreshToken: string): SessionTokens {
  return {
    accessToken: signAccessToken(userId, sessionId),
    refreshToken,
    accessTokenExpiresIn: env.auth.accessTokenTtlSeconds,
    refreshTokenExpiresIn: env.auth.refreshTokenTtlSeconds,
  };
}

/** Starts a new session (login / successful email verification). */
export async function createSession(userId: Types.ObjectId, platform: ClientPlatform, userAgent?: string): Promise<SessionTokens> {
  const refreshToken = generateToken(48);
  const now = Date.now();
  const session = await SessionModel.create({
    user: userId,
    tokenHash: hashToken(refreshToken),
    platform,
    ...(userAgent && { userAgent: userAgent.slice(0, 256) }),
    expiresAt: new Date(now + env.auth.refreshTokenTtlSeconds * 1000),
    lastUsedAt: new Date(now),
  });
  return tokensFor(userId.toString(), session._id.toString(), refreshToken);
}

const invalidRefresh = () => ApiError.unauthorized('انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى', { code: 'REFRESH_INVALID' });

/**
 * Exchanges a refresh token for a new token pair (rotation). The old refresh token stops working
 * immediately. Re-use of a rotated token revokes the whole session.
 */
export async function rotateRefreshToken(refreshToken: string): Promise<{ tokens: SessionTokens; userId: Types.ObjectId }> {
  const oldHash = hashToken(refreshToken);
  const newToken = generateToken(48);
  const now = new Date();

  const session = await SessionModel.findOneAndUpdate(
    { tokenHash: oldHash, revokedAt: null, expiresAt: { $gt: now } },
    {
      $set: { tokenHash: hashToken(newToken), lastUsedAt: now },
      $push: { previousTokenHashes: { $each: [oldHash], $slice: -MAX_REMEMBERED_HASHES } },
    },
    { new: true },
  );

  if (!session) {
    // Was this token already rotated? Then it is being replayed: kill the session family.
    const reused = await SessionModel.findOneAndUpdate(
      { previousTokenHashes: oldHash, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: 'refresh_token_reuse' } },
    );
    if (reused) log.warn('Refresh token reuse detected; session revoked', { sessionId: reused._id.toString() });
    throw invalidRefresh();
  }

  return { tokens: tokensFor(session.user.toString(), session._id.toString(), newToken), userId: session.user };
}

/** True if the session behind an access token is still active (not logged out / revoked / expired). */
export async function isSessionActive(sessionId: string, userId: string): Promise<boolean> {
  const exists = await SessionModel.exists({ _id: sessionId, user: userId, revokedAt: null, expiresAt: { $gt: new Date() } });
  return exists !== null;
}

/** Revokes the session of a refresh token; returns its account (null: no active session). */
export async function revokeSessionByRefreshToken(refreshToken: string): Promise<string | null> {
  const session = await SessionModel.findOneAndUpdate(
    { tokenHash: hashToken(refreshToken), revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: 'logout' } },
    { projection: { user: 1 } },
  ).lean();
  return session ? String(session.user) : null;
}

export async function revokeSessionById(sessionId: string, userId: string): Promise<void> {
  await SessionModel.updateOne({ _id: sessionId, user: userId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedReason: 'logout' } });
}

/** Revokes every active session of a user (password reset / change), optionally keeping one. */
export async function revokeAllSessions(
  userId: Types.ObjectId,
  reason: string,
  options: { exceptSessionId?: string; session?: ClientSession } = {},
): Promise<number> {
  const result = await SessionModel.updateMany(
    { user: userId, revokedAt: null, ...(options.exceptSessionId && { _id: { $ne: options.exceptSessionId } }) },
    { $set: { revokedAt: new Date(), revokedReason: reason } },
    options.session ? { session: options.session } : {},
  );
  return result.modifiedCount;
}
