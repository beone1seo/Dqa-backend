import { getLegalVersions } from '../content/content.service.js';
import { INITIAL_LEGAL_VERSION } from '../content/content.constants.js';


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

export async function hasCurrentLegalConsent(consent: Partial<LegalConsentVersions> | null | undefined): Promise<boolean> {
  if (typeof consent?.termsVersion !== 'string' || typeof consent.privacyVersion !== 'string') return false;
  return isCurrentLegalVersions({ termsVersion: consent.termsVersion, privacyVersion: consent.privacyVersion }, await currentLegalVersions());
}
