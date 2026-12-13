import type { Request, Response } from 'express';
import { getAuth } from '../../middlewares/auth.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import * as profile from './profile.service.js';
import type { UpdateProfileInput } from './profile.validation.js';

export async function getProfile(_req: Request, res: Response) {
  ApiResponse.success(res, await profile.getProfile(getAuth(res).userId));
}

export async function updateProfile(req: Request, res: Response) {
  ApiResponse.success(res, await profile.updateProfile(getAuth(res).userId, req.body as UpdateProfileInput), 'تم حفظ بياناتك بنجاح');
}
