import type { Request, Response } from 'express';
import { getAuth } from '../../middlewares/auth.middleware.js';
import { getRequestId } from '../../middlewares/request-context.middleware.js';
import { getClient } from '../../middlewares/request-guard.middleware.js';
import { recordAdminSessionEvent } from '../admin-access/audit.service.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { deleteOwnAccount } from '../users/account-deletion.service.js';
import { clearSessionCookies, readRefreshCookie, setSessionCookies } from './auth.cookies.js';
import * as auth from './auth.service.js';
import type { ChangePasswordInput, EmailOtpInput, LoginInput, RegisterInput, ResetPasswordInput } from './auth.validation.js';
import { revokeSessionById, revokeSessionByRefreshToken, rotateRefreshToken, verifyAccessToken, type SessionTokens } from './token.service.js';

const context = (req: Request, res: Response): auth.RequestContext => {
  const userAgent = req.get('user-agent');
  return { platform: getClient(res), ...(userAgent && { userAgent }) };
};

/** Web: tokens go into HttpOnly cookies only. Mobile: tokens are returned in the body for SecureStore. */
function deliverSession(res: Response, tokens: SessionTokens) {
  if (getClient(res) === 'web') {
    setSessionCookies(res, tokens);
    return { accessTokenExpiresIn: tokens.accessTokenExpiresIn };
  }
  return { tokens };
}

const body = <T>(req: Request) => req.body as T;

export async function register(req: Request, res: Response) {
  const ticket = await auth.register(body<RegisterInput>(req));
  ApiResponse.created(res, ticket, 'تم إنشاء الحساب، أرسلنا رمز التحقق إلى بريدك الإلكتروني');
}

export async function verifyEmail(req: Request, res: Response) {
  const session = await auth.verifyEmail(body<{ verificationToken: string; otp: string }>(req), context(req, res));
  ApiResponse.success(res, { user: session.user, ...deliverSession(res, session.tokens) }, 'تم تفعيل حسابك بنجاح');
}

export async function resendVerification(req: Request, res: Response) {
  const result = await auth.resendVerification(body<{ verificationToken: string }>(req).verificationToken);
  ApiResponse.success(res, result, 'تم إرسال رمز تحقق جديد إلى بريدك الإلكتروني');
}

export async function verificationStatus(req: Request, res: Response) {
  const result = await auth.verificationStatus(body<{ verificationToken: string }>(req).verificationToken);
  ApiResponse.success(res, result);
}

export async function login(req: Request, res: Response) {
  const result = await auth.login(body<LoginInput>(req), context(req, res));
  if (result.kind === 'unverified') {
    const message = result.ticket.emailSent
      ? 'يجب تفعيل حسابك أولاً، أرسلنا رمز التحقق إلى بريدك الإلكتروني'
      : 'يجب تفعيل حسابك أولاً، وتعذر إرسال رمز التحقق حالياً. حاول إعادة الإرسال بعد قليل';
    throw ApiError.forbidden(message, { code: 'EMAIL_NOT_VERIFIED', details: result.ticket });
  }
  if (result.session.user.role === 'admin') {
    void recordAdminSessionEvent(result.session.user.id, 'auth.login', { requestId: getRequestId(res) ?? '', path: req.originalUrl.split('?')[0] ?? '', platform: getClient(res) });
  }
  ApiResponse.success(res, { user: result.session.user, ...deliverSession(res, result.session.tokens) }, 'تم تسجيل الدخول بنجاح');
}

export async function refresh(req: Request, res: Response) {
  const isWeb = getClient(res) === 'web';
  const token = isWeb ? readRefreshCookie(req) : body<{ refreshToken?: string }>(req).refreshToken;
  if (!token) {
    if (isWeb) clearSessionCookies(res);
    throw ApiError.unauthorized('لا توجد جلسة نشطة، يرجى تسجيل الدخول', { code: 'REFRESH_INVALID' });
  }
  try {
    const { tokens, userId } = await rotateRefreshToken(token);
    const user = await auth.getCurrentUser(userId.toString());
    ApiResponse.success(res, { user, ...deliverSession(res, tokens) }, 'تم تحديث الجلسة');
  } catch (error) {
    if (isWeb) clearSessionCookies(res);
    throw error;
  }
}

export async function logout(req: Request, res: Response) {
  const isWeb = getClient(res) === 'web';
  const refreshToken = isWeb ? readRefreshCookie(req) : body<{ refreshToken?: string }>(req).refreshToken;
  let userId: string | null = null;
  if (refreshToken) {
    userId = await revokeSessionByRefreshToken(refreshToken);
  } else {
    // Fall back to the session of a still-valid access token.
    const bearer = req.get('authorization')?.split(' ')[1];
    if (bearer) {
      try {
        const claims = verifyAccessToken(bearer);
        await revokeSessionById(claims.sessionId, claims.userId);
        userId = claims.userId;
      } catch {
        /* already invalid: nothing to revoke */
      }
    }
  }
  if (isWeb) clearSessionCookies(res);
  if (userId) void recordAdminSessionEvent(userId, 'auth.logout', { requestId: getRequestId(res) ?? '', path: req.originalUrl.split('?')[0] ?? '', platform: getClient(res) });
  ApiResponse.success(res, null, 'تم تسجيل الخروج');
}

export async function me(_req: Request, res: Response) {
  ApiResponse.success(res, { user: await auth.getCurrentUser(getAuth(res).userId) });
}

export async function forgotPassword(req: Request, res: Response) {
  const ack = await auth.requestPasswordReset(body<{ email: string }>(req).email);
  ApiResponse.success(res, ack, 'إذا كان البريد الإلكتروني مسجلاً لدينا، فستصلك رسالة تحتوي على رمز التحقق');
}

export async function verifyResetOtp(req: Request, res: Response) {
  const grant = await auth.verifyPasswordResetOtp(body<EmailOtpInput>(req));
  ApiResponse.success(res, grant, 'تم التحقق من الرمز، يمكنك الآن تعيين كلمة مرور جديدة');
}

export async function resetPassword(req: Request, res: Response) {
  await auth.resetPassword(body<ResetPasswordInput>(req));
  if (getClient(res) === 'web') clearSessionCookies(res);
  ApiResponse.success(res, null, 'تم تغيير كلمة المرور بنجاح');
}

/** Deletes the signed-in user's own account (never another one: the id comes from the session). */
export async function deleteAccount(_req: Request, res: Response) {
  const result = await deleteOwnAccount(getAuth(res).userId);
  if (getClient(res) === 'web') clearSessionCookies(res);
  ApiResponse.success(res, result, 'تم حذف الحساب');
}

export async function changePassword(req: Request, res: Response) {
  const { userId, sessionId } = getAuth(res);
  const result = await auth.changePassword(userId, sessionId, body<ChangePasswordInput>(req), getClient(res));
  ApiResponse.success(res, result, 'تم تغيير كلمة المرور بنجاح');
}
