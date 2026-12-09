/**
 * Icons an admin can pick for services and health-check answers.
 *
 * Both clients use Material Symbols Outlined. The website renders any name (font ligatures), but
 * the mobile app renders glyphs by codepoint and only knows the names in its icon map
 * (mobile/DQA/src/design-system/icons.ts). This list is the intersection that renders on both, so
 * a choice made in the dashboard never shows a blank icon in the app. To offer a new icon, add its
 * codepoint to the mobile icon map first (that needs an app release), then add its name here.
 */
export const SERVICE_ICONS = [
  // Services
  'corporate_fare',
  'fact_check',
  'account_balance',
  'receipt_long',
  'calculate',
  'health_and_safety',
  'rocket_launch',
  'edit_document',
  'verified',
  'local_shipping',
  'factory',
  'trending_up',
  'engineering',
  'handshake',
  'draw',
  'request_quote',
  'payments',
  'approval',
  'price_check',
  'savings',
  'construction',
  'groups',
  'inventory_2',
  'business_center',
  'point_of_sale',
  'person_add',
  'manage_accounts',
  'report',
  'gavel',
  'shield',
  'verified_user',
  'workspace_premium',
  'hub',
  'track_changes',
  'folder_open',
  'assignment',
  'description',
  'badge',
  'account_balance_wallet',
  'lock',
  'key',
  'schedule',
  'timer',
  'explore',
  'search',
  'home',
  'person',
  'settings',
  'info',
  'warning',
  'error',
  'check_circle',
  // Health check
  'support_agent',
  'notification_important',
  'notifications_active',
  'headset_mic',
  'call',
  'mail',
  'celebration',
] as const;

export type ServiceIcon = (typeof SERVICE_ICONS)[number];

export const DEFAULT_SERVICE_ICON: ServiceIcon = 'folder_open';

const ICON_SET: ReadonlySet<string> = new Set(SERVICE_ICONS);
export const isServiceIcon = (value: string): value is ServiceIcon => ICON_SET.has(value);
