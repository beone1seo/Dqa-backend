import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { claimPhone, duplicateKeyErrors } from '../auth/auth.service.js';
import { toPublicUser, UserModel, type PublicUser, type UserDocument } from '../users/user.model.js';
import { NOT_ESTABLISHED, PROFILE_FIELDS, REQUIRED_PROFILE_FIELDS, REQUIRED_WHEN_ESTABLISHED, type ProfileField } from './profile.constants.js';
import type { UpdateProfileInput } from './profile.validation.js';

/** Own profile of the signed-in user. Every function takes the session's user id, nothing else. */
export interface ProfileView {
  user: PublicUser;
  /** Every field is present; null = not provided yet. */
  profile: Record<ProfileField, string | null>;
  completion: { complete: boolean; missingFields: ProfileField[] };
}

const accountNotFound = () => ApiError.unauthorized('الحساب غير موجود، يرجى تسجيل الدخول مرة أخرى', { code: 'ACCOUNT_NOT_FOUND' });

function toProfileView(user: UserDocument): ProfileView {
  const profile = Object.fromEntries(PROFILE_FIELDS.map((field) => [field, user.profile?.[field] ?? null])) as ProfileView['profile'];
  const required: ProfileField[] = [...REQUIRED_PROFILE_FIELDS, ...(profile.legalEntity === NOT_ESTABLISHED ? [] : REQUIRED_WHEN_ESTABLISHED)];
  const missingFields = required.filter((field) => !profile[field]);
  return { user: toPublicUser(user), profile, completion: { complete: missingFields.length === 0, missingFields } };
}

export async function getProfile(userId: string): Promise<ProfileView> {
  const user = await UserModel.findById(userId);
  if (!user) throw accountNotFound();
  return toProfileView(user);
}

/** Saves the fields sent (one atomic write); null clears an optional one. */
export async function updateProfile(userId: string, input: UpdateProfileInput): Promise<ProfileView> {
  const id = new Types.ObjectId(userId);
  const isProfileField = (field: string): field is ProfileField => (PROFILE_FIELDS as readonly string[]).includes(field);

  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  for (const [field, value] of Object.entries(input)) {
    if (value === undefined) continue;
    const path = isProfileField(field) ? `profile.${field}` : field;
    if (isProfileField(field)) set['profile.updatedAt'] = new Date();
    if (value === null) unset[path] = 1;
    else set[path] = value;
  }

  if (input.phone) await claimPhone(input.phone, id);
  try {
    const user = await UserModel.findOneAndUpdate(
      { _id: id },
      { ...(Object.keys(set).length && { $set: set }), ...(Object.keys(unset).length && { $unset: unset }) },
      { returnDocument: 'after', runValidators: true },
    );
    if (!user) throw accountNotFound();
    return toProfileView(user);
  } catch (error) {
    // Two accounts claiming the same number at once: the unique index decides.
    const errors = duplicateKeyErrors(error);
    if (errors) throw ApiError.conflict(errors.phone, { errors, code: 'DUPLICATE_ACCOUNT' });
    throw error;
  }
}
