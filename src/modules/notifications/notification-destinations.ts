/**
 * Deep-link destinations a notification may carry.
 *
 * Stable identifiers, never free-form routes: each client translates an identifier into its own
 * route (website: React Router paths, mobile: Expo Router screens) through one central mapping; an
 * identifier a client does not know is ignored (the inbox is shown instead).
 *
 *  - home:          public landing / home screen
 *  - notifications: the user's notification inbox (signed in), optionally focused on `params.id`
 *  - terms/privacy: the legal documents
 *  - services:      all services
 *  - service:       one service / sub-service: `params.serviceId` (stable id, preferred) and
 *                   `params.path` = slug path ("company-formation/new"), refreshed at send time
 *  - page:          a content page: `params.key` (stable key) and `params.path` ("/slug")
 *  - health-check:  the quick health check
 *  - link:          an external https page, `params.url` (admin campaigns only, validated on input)
 *  - review-request:       the customer's request ("طلباتي"), `params.id`; `params.focus` = 'documents'
 *                          opens its document upload
 *  - review-form:          the new review request form, optional `params.serviceId` (app)
 *  - admin-review-request: a review request in the Admin Dashboard, `params.id` (admins, website)
 *  - contact:              the contact form, optional `params.serviceId`
 *  - contact-message:      the customer's own conversation with DQA, `params.id`
 *  - documents-upload:     add a document ("مستنداتي")
 *  - complete-profile:     the establishment details form
 *  - admin-contact-message: a conversation in the Admin Dashboard, `params.id` (admins, website)
 *  - admin-documents:      the documents of the customer who uploaded document `params.id` (admins, website)
 *  - admin-invitation:     an invitation to join the Dashboard administrators, `params.invitation` =
 *                          its reference. The reference is bound to the invited account: it grants
 *                          nothing by itself (accepting needs that account's session, once).
 */
export const NOTIFICATION_DESTINATIONS = [
  'home',
  'notifications',
  'terms',
  'privacy',
  'services',
  'service',
  'page',
  'health-check',
  'link',
  'review-request',
  'review-form',
  'admin-review-request',
  'contact',
  'contact-message',
  'documents-upload',
  'complete-profile',
  'admin-contact-message',
  'admin-documents',
  'admin-invitation',
] as const;
export type NotificationDestination = (typeof NOTIFICATION_DESTINATIONS)[number];

export const isNotificationDestination = (value: unknown): value is NotificationDestination =>
  typeof value === 'string' && (NOTIFICATION_DESTINATIONS as readonly string[]).includes(value);

/** Destinations an admin may pick for a campaign (the inbox itself is the default when none is set). */
export const CAMPAIGN_DESTINATIONS = ['home', 'services', 'service', 'page', 'health-check', 'terms', 'privacy', 'link'] as const;
export type CampaignDestination = (typeof CAMPAIGN_DESTINATIONS)[number];
