/**
 * Legal documents (Terms of Use and Privacy Policy): the single source of truth for which
 * versions are currently in force.
 *
 * The documents' text lives in the clients (website and mobile app), each of which declares the
 * version it displays. Registration only succeeds when the client proves the user accepted the
 * versions listed here, so a client showing an older text is refused.
 *
 * When a document's text changes:
 *   1. bump its version here (e.g. '1.0' -> '1.1'),
 *   2. update the text and the same version in the website and mobile legal content files.
 * Acceptance of an older version is never treated as acceptance of the new one: stored consents
 * keep the versions the user actually accepted (see `hasCurrentLegalConsent`).
 */
export const LEGAL_DOCUMENT_VERSIONS = Object.freeze({
  terms: '1.0',
  privacy: '1.0',
});

export type LegalDocumentId = keyof typeof LEGAL_DOCUMENT_VERSIONS;

/** Versions a user accepted, as stored on the user account. */
export interface LegalConsentVersions {
  termsVersion: string;
  privacyVersion: string;
}

/** True when the given versions are exactly the ones currently in force. */
export function isCurrentLegalVersions({ termsVersion, privacyVersion }: LegalConsentVersions): boolean {
  return termsVersion === LEGAL_DOCUMENT_VERSIONS.terms && privacyVersion === LEGAL_DOCUMENT_VERSIONS.privacy;
}

/**
 * True when a stored consent covers the documents currently in force. Accounts created before
 * consent was recorded have none (false); they are not blocked, but can be asked to accept the
 * current documents when a re-acceptance flow is introduced.
 */
export function hasCurrentLegalConsent(consent: Partial<LegalConsentVersions> | null | undefined): boolean {
  return (
    typeof consent?.termsVersion === 'string' &&
    typeof consent.privacyVersion === 'string' &&
    isCurrentLegalVersions({ termsVersion: consent.termsVersion, privacyVersion: consent.privacyVersion })
  );
}
