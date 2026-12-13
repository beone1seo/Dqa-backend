/**
 * Profile rules ("حسابي" / "استكمال البيانات"). The role, legal entity and accounting status lists
 * are shared with the review requests (modules/reviews/review.constants.ts), and the annual volume
 * with registration (modules/auth/auth.rules.ts): the same questions of the requirements PDF, p.24.
 */

/** "نوع الحساب" */
export const ACCOUNT_TYPES = ['company', 'individual'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const TAX_REGISTRATION_PATTERN = /^\d{9}$/;
export const COMMERCIAL_REGISTER_MAX_DIGITS = 20;
export const COMMERCIAL_REGISTER_PATTERN = /^\d{1,20}$/;

export const PROFILE_LIMITS = { companyName: 120, headquarters: 160, taxOffice: 120 } as const;

/** Establishment fields stored in `user.profile`. */
export const PROFILE_FIELDS = [
  'accountType',
  'companyRole',
  'companyName',
  'taxRegistrationNumber',
  'commercialRegisterNumber',
  'headquarters',
  'additionalPhone',
  'taxOffice',
  'legalEntity',
  'accountingStatus',
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

/** Needed from everyone before the profile counts as complete. */
export const REQUIRED_PROFILE_FIELDS = ['accountType', 'companyRole', 'headquarters'] as const satisfies readonly ProfileField[];
/** Also needed, unless the business is not established yet (it has neither of them). */
export const REQUIRED_WHEN_ESTABLISHED = ['companyName', 'taxRegistrationNumber'] as const satisfies readonly ProfileField[];
export const NOT_ESTABLISHED = 'not_established';
