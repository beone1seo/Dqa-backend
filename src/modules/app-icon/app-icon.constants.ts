/**
 * Seasonal launcher icons of the mobile app. Every icon is packaged inside the app (Android
 * activity-aliases): the backend only says which one should show, so an icon can change without a
 * new app build. Keys are shared with the app (mobile src/features/app-icon) and the Dashboard.
 */
export const APP_ICONS = ['default', 'ramadan', 'eid'] as const;
export type AppIconKey = (typeof APP_ICONS)[number];
/** Icons an admin can activate (the default icon is what shows when none is active). */
export const SEASONAL_ICONS = ['ramadan', 'eid'] as const satisfies readonly AppIconKey[];

export const APP_ICON_LABELS: Record<AppIconKey, string> = {
  default: 'الأيقونة الأساسية',
  ramadan: 'أيقونة رمضان',
  eid: 'أيقونة العيد',
};
