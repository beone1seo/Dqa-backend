import { getLegalVersions } from '../content/content.service.js';
import { INITIAL_LEGAL_VERSION } from '../content/content.constants.js';

/**
 * Legal documents (Terms of Use and Privacy Policy): which versions are in force.
 *
 * The documents are managed from the Dashboard ("إدارة الصفحات", module content). Their text and
 * version come from the published pages (GET /api/pages/terms, /api/pages/privacy); the website and
 * the mobile app send the versions they displayed when a user registers, and registration only
 * succeeds when they are the versions in force. Publishing a changed document "as a new version"
 * bumps it ('1.0' -> '1.1'): from then on new registrations must accept the new text.
 *
 * Acceptance of an older version is never treated as acceptance of the new one: stored consents
 * keep the versions the user actually accepted (see `hasCurrentLegalConsent`).
 */

/** Versions of the documents before they were managed from the Dashboard (fallback). */
export const LEGAL_DOCUMENT_VERSIONS = Object.freeze({
  terms: INITIAL_LEGAL_VERSION,
  privacy: INITIAL_LEGAL_VERSION,
});

export type LegalDocumentId = keyof typeof LEGAL_DOCUMENT_VERSIONS;

/** Versions a user accepted, as stored on the user account. */
export interface LegalConsentVersions {
  termsVersion: string;
  privacyVersion: string;
}

/** The versions in force right now (published pages). */
export const currentLegalVersions = (): Promise<Record<LegalDocumentId, string>> => getLegalVersions();

/** True when the given versions are exactly the ones in force (`current`). */
export function isCurrentLegalVersions({ termsVersion, privacyVersion }: LegalConsentVersions, current: Record<LegalDocumentId, string>): boolean {
  return termsVersion === current.terms && privacyVersion === current.privacy;
}

/**
 * True when a stored consent covers the documents in force. Accounts created before consent was
 * recorded have none (false); they are not blocked, but can be asked to accept the current
 * documents when a re-acceptance flow is introduced.
 */
export async function hasCurrentLegalConsent(consent: Partial<LegalConsentVersions> | null | undefined): Promise<boolean> {
  if (typeof consent?.termsVersion !== 'string' || typeof consent.privacyVersion !== 'string') return false;
  return isCurrentLegalVersions({ termsVersion: consent.termsVersion, privacyVersion: consent.privacyVersion }, await currentLegalVersions());
}
