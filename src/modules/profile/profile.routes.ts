import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { rateLimiters as rl } from '../../middlewares/rate-limit.middleware.js';
import { requireClient, requireJson } from '../../middlewares/request-guard.middleware.js';
import { validateBody } from '../../middlewares/validate.middleware.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import * as controller from './profile.controller.js';
import { updateProfileSchema } from './profile.validation.js';

/**
 * /api/profile: the signed-in user's own profile ("حسابي"). Guests get 401. The account is the
 * session's user, so there is no id to pass and no way to address another account. The password is
 * changed with POST /api/auth/change-password, notifications with /api/notifications/preferences.
 *
 * @openapi
 * components:
 *   schemas:
 *     ProfileDetails:
 *       type: object
 *       description: Establishment details. null = not provided yet.
 *       properties:
 *         accountType: { type: string, nullable: true, enum: [company, individual] }
 *         companyRole: { type: string, nullable: true, enum: [owner, finance, admin_hr, entrepreneur] }
 *         companyName: { type: string, nullable: true, maxLength: 120 }
 *         taxRegistrationNumber: { type: string, nullable: true, pattern: '^[0-9]{9}$' }
 *         commercialRegisterNumber: { type: string, nullable: true, pattern: '^[0-9]{1,20}$' }
 *         headquarters: { type: string, nullable: true, maxLength: 160, description: Governorate / address }
 *         additionalPhone: { type: string, nullable: true, example: '+201012345678' }
 *         taxOffice: { type: string, nullable: true, maxLength: 120 }
 *         legalEntity: { type: string, nullable: true, enum: [not_established, sole_professional, llc, jsc, partnership] }
 *         accountingStatus: { type: string, nullable: true, enum: [no_accountant, internal_accountant, change_auditor] }
 *     Profile:
 *       type: object
 *       required: [user, profile, completion]
 *       properties:
 *         user: { $ref: '#/components/schemas/PublicUser' }
 *         profile: { $ref: '#/components/schemas/ProfileDetails' }
 *         completion:
 *           type: object
 *           properties:
 *             complete: { type: boolean }
 *             missingFields: { type: array, items: { type: string } }
 *     UpdateProfileRequest:
 *       description: Partial; only the fields sent are changed. null or '' clears an optional field.
 *       allOf:
 *         - $ref: '#/components/schemas/ProfileDetails'
 *         - type: object
 *           properties:
 *             firstName: { type: string }
 *             secondName: { type: string }
 *             thirdName: { type: string }
 *             phone: { type: string, example: '01012345678' }
 *             annualTransactionVolume: { $ref: '#/components/schemas/AnnualTransactionVolumeNullable' }
 * /api/profile:
 *   get:
 *     tags: [Profile]
 *     summary: The signed-in user's profile and what is still missing from it
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     responses:
 *       200:
 *         description: Own profile.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Profile' }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *   patch:
 *     tags: [Profile]
 *     summary: Update the signed-in user's profile
 *     description: The email address cannot be changed here. A phone number used by another account answers 409.
 *     security: [{ BearerAuth: [] }, { CookieAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/ClientHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/UpdateProfileRequest' }
 *     responses:
 *       200:
 *         description: Updated profile.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Profile' }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       409:
 *         description: The phone number belongs to another account (DUPLICATE_ACCOUNT); `errors.phone` has the message.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       415: { $ref: '#/components/responses/UnsupportedMediaType' }
 *       422: { $ref: '#/components/responses/ValidationFailed' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 */
export const profileRouter = Router();
profileRouter.use(requireClient, requireJson);
profileRouter.get('/', rl.profile.ip, requireAuth, asyncHandler(controller.getProfile));
profileRouter.patch('/', rl.profileWrites.ip, requireAuth, validateBody(updateProfileSchema), asyncHandler(controller.updateProfile));
