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
