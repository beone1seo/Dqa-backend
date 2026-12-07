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

authRouter.post('/register', rl.register.ip, validateBody(registerSchema), asyncHandler(controller.register));

authRouter.post('/verify-email', rl.verifyOtp.ip, validateBody(verifyEmailSchema), rl.verifyOtp.account, asyncHandler(controller.verifyEmail));
authRouter.post('/resend-verification', rl.resendOtp.ip, validateBody(ticketSchema), rl.resendOtp.account, asyncHandler(controller.resendVerification));
authRouter.post('/verification-status', rl.session.ip, validateBody(ticketSchema), asyncHandler(controller.verificationStatus));

authRouter.post('/login', rl.login.ip, validateBody(loginSchema), rl.login.account, asyncHandler(controller.login));

authRouter.post('/refresh', rl.session.ip, validateBody(refreshSchema), asyncHandler(controller.refresh));
authRouter.post('/logout', rl.session.ip, validateBody(refreshSchema), asyncHandler(controller.logout));
authRouter.get('/me', rl.session.ip, requireAuth, asyncHandler(controller.me));

authRouter.post('/forgot-password', rl.forgotPassword.ip, validateBody(emailOnlySchema), rl.forgotPassword.account, asyncHandler(controller.forgotPassword));
authRouter.post('/resend-reset-otp', rl.resendOtp.ip, validateBody(emailOnlySchema), rl.resendOtp.account, asyncHandler(controller.forgotPassword));
authRouter.post('/verify-reset-otp', rl.verifyOtp.ip, validateBody(emailOtpSchema), rl.verifyOtp.account, asyncHandler(controller.verifyResetOtp));
authRouter.post('/reset-password', rl.resetPassword.ip, validateBody(resetPasswordSchema), asyncHandler(controller.resetPassword));

authRouter.post('/change-password', rl.changePassword.ip, requireAuth, validateBody(changePasswordSchema), asyncHandler(controller.changePassword));
