/**
 * Deep-link destinations a notification may carry.
 *
 * Stable identifiers, never URLs: the server never stores or forwards a client-provided URL. Each
 * client translates an identifier into its own route (website: React Router paths, mobile: Expo
 * Router screens) through one central mapping; an identifier a client does not know is ignored
 * (the inbox is shown instead).
 *
 *  - home:          public landing / home screen
 *  - notifications: the user's notification inbox (signed in), optionally focused on `params.id`
 *  - terms/privacy: the legal documents
 */
export const NOTIFICATION_DESTINATIONS = ['home', 'notifications', 'terms', 'privacy'] as const;
export type NotificationDestination = (typeof NOTIFICATION_DESTINATIONS)[number];

export const isNotificationDestination = (value: unknown): value is NotificationDestination =>
  typeof value === 'string' && (NOTIFICATION_DESTINATIONS as readonly string[]).includes(value);
