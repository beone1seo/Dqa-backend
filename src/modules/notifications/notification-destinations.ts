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
 *  - review-request:       the customer's review request, `params.id` (app; the website shows the inbox)
 *  - admin-review-request: a review request in the Admin Dashboard, `params.id` (admins, website)
 */
export const NOTIFICATION_DESTINATIONS = ['home', 'notifications', 'terms', 'privacy', 'services', 'service', 'page', 'health-check', 'link', 'review-request', 'admin-review-request'] as const;
export type NotificationDestination = (typeof NOTIFICATION_DESTINATIONS)[number];

export const isNotificationDestination = (value: unknown): value is NotificationDestination =>
  typeof value === 'string' && (NOTIFICATION_DESTINATIONS as readonly string[]).includes(value);

/** Destinations an admin may pick for a campaign (the inbox itself is the default when none is set). */
export const CAMPAIGN_DESTINATIONS = ['home', 'services', 'service', 'page', 'health-check', 'terms', 'privacy', 'link'] as const;
export type CampaignDestination = (typeof CAMPAIGN_DESTINATIONS)[number];
