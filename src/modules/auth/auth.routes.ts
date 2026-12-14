import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody } from '../../middlewares/validate.middleware.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import * as controller from './auth.controller.js';
import {
  changePasswordSchema,
  deleteAccountSchema,
  emailOnlySchema,
  emailOtpSchema,
  loginSchema,
  refreshSchema,
  registerSchema,
  resetPasswordSchema,
} from './auth.validation.js';
import { OTP_PATTERN, toAsciiDigits } from './auth.rules.js';

const ticketSchema = z.strictObject({ verificationToken: z.string({ error: 'جلسة التحقق مطلوبة' }).max(128, 'قيمة غير صالحة') });
const verifyEmailSchema = z.strictObject({
  verificationToken: z.string({ error: 'جلسة التحقق مطلوبة' }).max(128, 'قيمة غير صالحة'),
  otp: z
    .string({ error: 'رمز التحقق مطلوب' })
    .max(16, 'قيمة غير صالحة')
    .transform((v) => toAsciiDigits(v).trim())
    .refine((v) => OTP_PATTERN.test(v), 'رمز التحقق يجب أن يتكون من 6 أرقام'),
});

/**
 * /api/auth. Order per route: rate limit by IP -> validate (strict schema) -> rate limit by
 * account (uses the normalized email/identifier) -> handler.
 */
export const authRouter = Router();
authRouter.use(requireClient, requireJson);

/**
 * @openapi
 * /api/auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Create an account and email a verification code
 *     description: The account stays unverified until POST /api/auth/verify-email succeeds with the returned verificationToken.
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RegisterRequest'
 *     responses:
 *       201:
 *         description: Account created; a verification code was emailed.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/VerificationTicket'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       409:
 *         description: Email or phone already registered (DUPLICATE_ACCOUNT); `errors` names the field.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       503:
 *         description: The verification email cannot be sent (EMAIL_NOT_CONFIGURED, EMAIL_DELIVERY_FAILED) or the database is unavailable.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
authRouter.post('/register', rl.register.ip, validateBody(registerSchema), asyncHandler(controller.register));

/**
 * @openapi
 * /api/auth/verify-email:
 *   post:
 *     tags: [Auth]
 *     summary: Verify the email with the 6-digit code and start a session
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/VerifyEmailRequest'
 *     responses:
 *       200:
 *         description: Account activated and signed in (web also receives the session cookies).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SessionResponse'
 *       400:
 *         description: Wrong, expired, used or missing code (OTP_INVALID with `details.remainingAttempts`, OTP_EXPIRED, OTP_USED, OTP_MISSING), invalid ticket (VERIFICATION_SESSION_INVALID) or malformed request.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       409:
 *         description: The account is already verified (ALREADY_VERIFIED).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         description: Rate limit exceeded (TOO_MANY_REQUESTS) or too many wrong codes (OTP_ATTEMPTS_EXCEEDED).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
authRouter.post('/verify-email', rl.verifyOtp.ip, validateBody(verifyEmailSchema), rl.verifyOtp.account, asyncHandler(controller.verifyEmail));
/**
 * @openapi
 * /api/auth/resend-verification:
 *   post:
 *     tags: [Auth]
 *     summary: Email a new verification code
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/VerificationTicketRequest'
 *     responses:
 *       200:
 *         description: A new code was sent.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       allOf:
 *                         - type: object
 *                           required: [email, maskedEmail]
 *                           properties:
 *                             email:
 *                               type: string
 *                               format: email
 *                             maskedEmail:
 *                               type: string
 *                         - $ref: '#/components/schemas/OtpTimers'
 *       400:
 *         description: Invalid ticket (VERIFICATION_SESSION_INVALID) or malformed request.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       409:
 *         description: The account is already verified (ALREADY_VERIFIED).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       429:
 *         description: Rate limit exceeded (TOO_MANY_REQUESTS) or resend cooldown (OTP_RESEND_COOLDOWN, `details.retryAfterSeconds`).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       503:
 *         description: The email cannot be sent (EMAIL_NOT_CONFIGURED, EMAIL_DELIVERY_FAILED).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
authRouter.post('/resend-verification', rl.resendOtp.ip, validateBody(ticketSchema), rl.resendOtp.account, asyncHandler(controller.resendVerification));
/**
 * @openapi
 * /api/auth/verification-status:
 *   post:
 *     tags: [Auth]
 *     summary: Status of a pending email verification
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/VerificationTicketRequest'
 *     responses:
 *       200:
 *         description: Current verification state and code timers.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       allOf:
 *                         - type: object
 *                           required: [email, maskedEmail, isEmailVerified]
 *                           properties:
 *                             email:
 *                               type: string
 *                               format: email
 *                             maskedEmail:
 *                               type: string
 *                             isEmailVerified:
 *                               type: boolean
 *                         - $ref: '#/components/schemas/OtpTimers'
 *       400:
 *         description: Invalid ticket (VERIFICATION_SESSION_INVALID) or malformed request.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
authRouter.post('/verification-status', rl.session.ip, validateBody(ticketSchema), asyncHandler(controller.verificationStatus));

/**
 * @openapi
 * /api/auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Sign in with an email or Egyptian mobile number
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/LoginRequest'
 *     responses:
 *       200:
 *         description: Signed in (web also receives the session cookies).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SessionResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         description: Wrong identifier or password (INVALID_CREDENTIALS).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         description: >-
 *           Correct password but the email is not verified (EMAIL_NOT_VERIFIED); `details` carries a new
 *           verification ticket (see UnverifiedLoginDetails). Also returned for a disallowed browser origin (ORIGIN_NOT_ALLOWED).
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ErrorResponse'
 *                 - type: object
 *                   properties:
 *                     details:
 *                       $ref: '#/components/schemas/UnverifiedLoginDetails'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         description: Rate limit exceeded (TOO_MANY_REQUESTS) or account temporarily locked after repeated failures (ACCOUNT_LOCKED, `details.retryAfterSeconds`).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
authRouter.post('/login', rl.login.ip, validateBody(loginSchema), rl.login.account, asyncHandler(controller.login));

/**
 * @openapi
 * /api/auth/refresh:
 *   post:
 *     tags: [Auth]
 *     summary: Rotate the refresh token and get a new session
 *     description: Mobile clients send `refreshToken` in the body; web clients send `{}` and rely on the `dqa_rt` cookie.
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RefreshTokenRequest'
 *     responses:
 *       200:
 *         description: Session renewed.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SessionResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         description: No, invalid or expired refresh token (REFRESH_INVALID) or account removed (ACCOUNT_NOT_FOUND). Web session cookies are cleared.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
authRouter.post('/refresh', rl.session.ip, validateBody(refreshSchema), asyncHandler(controller.refresh));
/**
 * @openapi
 * /api/auth/logout:
 *   post:
 *     tags: [Auth]
 *     summary: Revoke the current session
 *     description: >-
 *       Revokes the session of the given refresh token (mobile body / web `dqa_rt` cookie). Without one, the
 *       session of a still-valid Bearer access token is revoked. Always succeeds; web session cookies are cleared.
 *     security:
 *       - {}
 *       - BearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RefreshTokenRequest'
 *     responses:
 *       200:
 *         description: Signed out.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/NullDataResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
authRouter.post('/logout', rl.session.ip, validateBody(refreshSchema), asyncHandler(controller.logout));
/**
 * @openapi
 * /api/auth/me:
 *   get:
 *     tags: [Auth]
 *     summary: Profile of the signed-in user
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: The current user.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [user]
 *                       properties:
 *                         user:
 *                           $ref: '#/components/schemas/PublicUser'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
authRouter.get('/me', rl.session.ip, requireAuth, asyncHandler(controller.me));

/**
 * @openapi
 * /api/auth/forgot-password:
 *   post:
 *     tags: [Auth]
 *     summary: Start password recovery (emails a code)
 *     description: The response is identical whether or not the email is registered.
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/EmailRequest'
 *     responses:
 *       200:
 *         description: Acknowledged.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/RecoveryAck'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       503:
 *         description: Email delivery is not configured or failed (EMAIL_NOT_CONFIGURED, EMAIL_DELIVERY_FAILED).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
authRouter.post('/forgot-password', rl.forgotPassword.ip, validateBody(emailOnlySchema), rl.forgotPassword.account, asyncHandler(controller.forgotPassword));
/**
 * @openapi
 * /api/auth/resend-reset-otp:
 *   post:
 *     tags: [Auth]
 *     summary: Resend the password recovery code
 *     description: Same behavior and response as POST /api/auth/forgot-password (stricter rate limits).
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/EmailRequest'
 *     responses:
 *       200:
 *         description: Acknowledged.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/RecoveryAck'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       503:
 *         description: Email delivery is not configured or failed (EMAIL_NOT_CONFIGURED, EMAIL_DELIVERY_FAILED).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
authRouter.post('/resend-reset-otp', rl.resendOtp.ip, validateBody(emailOnlySchema), rl.resendOtp.account, asyncHandler(controller.forgotPassword));
/**
 * @openapi
 * /api/auth/verify-reset-otp:
 *   post:
 *     tags: [Auth]
 *     summary: Exchange the recovery code for a single-use reset token
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/EmailOtpRequest'
 *     responses:
 *       200:
 *         description: Code accepted.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [resetToken, expiresInSeconds]
 *                       properties:
 *                         resetToken:
 *                           type: string
 *                         expiresInSeconds:
 *                           type: integer
 *       400:
 *         description: Wrong or expired code (OTP_INVALID) or malformed request.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
authRouter.post('/verify-reset-otp', rl.verifyOtp.ip, validateBody(emailOtpSchema), rl.verifyOtp.account, asyncHandler(controller.verifyResetOtp));
/**
 * @openapi
 * /api/auth/reset-password:
 *   post:
 *     tags: [Auth]
 *     summary: Set a new password with the reset token
 *     description: All sessions of the account are revoked; web session cookies are cleared.
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ResetPasswordRequest'
 *     responses:
 *       200:
 *         description: Password changed.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/NullDataResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         description: Invalid, expired or already used reset token (RESET_TOKEN_INVALID).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
authRouter.post('/reset-password', rl.resetPassword.ip, validateBody(resetPasswordSchema), asyncHandler(controller.resetPassword));

/**
 * @openapi
 * /api/auth/change-password:
 *   post:
 *     tags: [Auth]
 *     summary: Change the password of the signed-in user
 *     description: Other sessions of the account are revoked; the current session stays signed in.
 *     security:
 *       - BearerAuth: []
 *       - CookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ChangePasswordRequest'
 *     responses:
 *       200:
 *         description: Password changed.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       required: [revokedSessions]
 *                       properties:
 *                         revokedSessions:
 *                           type: integer
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         description: Invalid fields or wrong current password (VALIDATION_FAILED, `errors.currentPassword`).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
authRouter.post('/change-password', rl.changePassword.ip, requireAuth, validateBody(changePasswordSchema), asyncHandler(controller.changePassword));
/**
 * @openapi
 * /api/auth/delete-account:
 *   post:
 *     tags: [Auth]
 *     summary: Delete the signed-in user's own account
 *     description: >-
 *       Deletes the account of the current session only (the id comes from the session, never from the request).
 *       Requires `{ "confirm": true }`. Every session of the account is revoked first, then push subscriptions,
 *       personal documents and their files, contact conversations, notifications and the account itself are
 *       deleted. Service requests that reached a price quotation are kept as the office's business record, with
 *       the customer's personal details and conversation removed (`retainedRequests`); every other request is
 *       deleted. Web session cookies are cleared. After success every token of the account is refused (401),
 *       so a repeated request cannot act on the account. Admin accounts cannot be deleted here (403).
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [confirm]
 *             additionalProperties: false
 *             properties:
 *               confirm: { type: boolean, enum: [true] }
 *     responses:
 *       200:
 *         description: Account deleted (`data.deleted`, `data.retainedRequests`).
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         description: Admin account (ADMIN_ACCOUNT_DELETION_FORBIDDEN) or rejected request.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       415:
 *         $ref: '#/components/responses/UnsupportedMediaType'
 *       422:
 *         $ref: '#/components/responses/ValidationFailed'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */
authRouter.post('/delete-account', rl.deleteAccount.ip, requireAuth, validateBody(deleteAccountSchema), asyncHandler(controller.deleteAccount));
