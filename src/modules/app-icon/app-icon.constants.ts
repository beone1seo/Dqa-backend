export const APP_ICONS = ['default', 'ramadan', 'eid'] as const;
export type AppIconKey = (typeof APP_ICONS)[number];
/** Icons an admin can activate (the default icon is what shows when none is active). */
export const SEASONAL_ICONS = ['ramadan', 'eid'] as const satisfies readonly AppIconKey[];

export const APP_ICON_LABELS: Record<AppIconKey, string> = {
  default: 'الأيقونة الأساسية',
  ramadan: 'أيقونة رمضان',
  eid: 'أيقونة العيد',
};
