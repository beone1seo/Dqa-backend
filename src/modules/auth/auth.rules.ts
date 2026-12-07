/**
 * DQA identity rules: the single source of truth for what the server accepts.
 * The mobile app and website mirror these rules (src/features/auth/validation on each client) for
 * instant feedback, but only these server-side checks are trusted.
 */

// ---------------------------------------------------------------------------
// Digits: accept Arabic-Indic (٠-٩) and Eastern Arabic-Indic (۰-۹) digits typed on Arabic keyboards.
// ---------------------------------------------------------------------------
export function toAsciiDigits(value: string): string {
  return value
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------
export const NAME_MIN_LENGTH = 2;
export const NAME_MAX_LENGTH = 30;
const LETTER = 'A-Za-z\\u0621-\\u063A\\u0641-\\u064A\\u0671-\\u06D3';
const MARK = '\\u064B-\\u0652\\u0670'; // Arabic diacritics (tashkeel)
/** One or more words of Arabic/English letters, separated by a single space, hyphen or apostrophe. */
const NAME_PATTERN = new RegExp(`^[${LETTER}][${LETTER}${MARK}]*(?:[ '\\-][${LETTER}][${LETTER}${MARK}]*)*$`, 'u');

export function normalizeName(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ');
}

/** Returns an Arabic error message, or null when the (normalized) name is valid. */
export function nameError(name: string): string | null {
  if (!name) return 'هذا الحقل مطلوب';
  const letters = name.replace(/[ '\-\u064B-\u0652\u0670]/g, '');
  if (letters.length < NAME_MIN_LENGTH) return `يجب ألا يقل الاسم عن ${NAME_MIN_LENGTH} حروف`;
  if (name.length > NAME_MAX_LENGTH) return `يجب ألا يزيد الاسم عن ${NAME_MAX_LENGTH} حرفاً`;
  if (/\d|[\u0660-\u0669\u06F0-\u06F9]/.test(name)) return 'الاسم لا يمكن أن يحتوي على أرقام';
  if (!NAME_PATTERN.test(name)) return 'الاسم يجب أن يحتوي على حروف عربية أو إنجليزية فقط';
  if (/(.)\1\1/u.test(letters)) return 'يرجى إدخال اسم حقيقي';
  return null;
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------
export const EMAIL_MAX_LENGTH = 254;
/** Practical RFC 5322 subset: local part of safe characters, a dotted domain and a 2+ letter TLD. */
const EMAIL_PATTERN =
  /^(?!\.)(?!.*\.\.)[A-Za-z0-9._%+-]{1,64}(?<!\.)@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function emailError(email: string): string | null {
  if (!email) return 'البريد الإلكتروني مطلوب';
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email)) return 'يرجى إدخال بريد إلكتروني صحيح';
  return null;
}

// ---------------------------------------------------------------------------
// Egyptian mobile numbers
// Accepted input: 01[0125]XXXXXXXX, +201[0125]XXXXXXXX, 00201[0125]XXXXXXXX (spaces/dashes allowed).
// Stored format (E.164): +201[0125]XXXXXXXX
// ---------------------------------------------------------------------------
const EGYPT_MOBILE_PATTERN = /^(?:\+20|0020|0)(1[0125]\d{8})$/;

/** Returns the E.164 form (+201XXXXXXXXX), or null if the input is not a valid Egyptian mobile number. */
export function normalizeEgyptianPhone(value: string): string | null {
  const compact = toAsciiDigits(value).replace(/[\s().-]/g, '');
  const match = EGYPT_MOBILE_PATTERN.exec(compact);
  return match ? `+20${match[1]}` : null;
}

// ---------------------------------------------------------------------------
// Password policy (shared by registration, password reset and change password)
// ---------------------------------------------------------------------------
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 64;
/** bcrypt only uses the first 72 bytes of its input; longer secrets are rejected instead of truncated. */
const PASSWORD_MAX_BYTES = 72;

export const PASSWORD_RULES = [
  { id: 'length', message: `${PASSWORD_MIN_LENGTH} أحرف على الأقل`, test: (p: string) => p.length >= PASSWORD_MIN_LENGTH },
  { id: 'uppercase', message: 'حرف كبير واحد على الأقل (A-Z)', test: (p: string) => /[A-Z]/.test(p) },
  { id: 'lowercase', message: 'حرف صغير واحد على الأقل (a-z)', test: (p: string) => /[a-z]/.test(p) },
  { id: 'special', message: 'رمز خاص واحد على الأقل (مثل ! @ # $)', test: (p: string) => /[!-/:-@[-`{-~]/.test(p) },
] as const;

export function passwordError(password: string): string | null {
  if (!password) return 'كلمة المرور مطلوبة';
  if (password.length > PASSWORD_MAX_LENGTH || Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) {
    return `يجب ألا تزيد كلمة المرور عن ${PASSWORD_MAX_LENGTH} حرفاً`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(password)) return 'كلمة المرور تحتوي على رموز غير مسموح بها';
  const failed = PASSWORD_RULES.filter((rule) => !rule.test(password));
  if (failed.length) return `كلمة المرور يجب أن تحتوي على: ${failed.map((rule) => rule.message).join('، ')}`;
  return null;
}

// ---------------------------------------------------------------------------
// Financial classification (optional at registration)
// ---------------------------------------------------------------------------
export const ANNUAL_TRANSACTION_VOLUMES = ['just_starting', 'under_1m', 'from_1m_to_20m', 'over_20m'] as const;
export type AnnualTransactionVolume = (typeof ANNUAL_TRANSACTION_VOLUMES)[number];

/** Arabic labels shown by the clients (question: "حجم تعاملاتك السنوية تقريباً كام؟"). */
export const ANNUAL_TRANSACTION_VOLUME_LABELS: Record<AnnualTransactionVolume, string> = {
  just_starting: 'لسه ببدأ',
  under_1m: 'أقل من مليون',
  from_1m_to_20m: 'من 1 لـ 20 مليون',
  over_20m: 'أكتر من 20 مليون',
};

// ---------------------------------------------------------------------------
// OTP
// ---------------------------------------------------------------------------
export const OTP_LENGTH = 6;
export const OTP_PATTERN = /^\d{6}$/;
