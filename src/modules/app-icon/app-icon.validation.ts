import { z } from 'zod';
import { APP_ICONS } from './app-icon.constants.js';

export const updateAppIconSchema = z.strictObject({
  selected: z.enum(APP_ICONS, { error: 'اختر أيقونة من القائمة' }),
  active: z.boolean({ error: 'حدد هل الأيقونة مفعلة' }),
});
export type UpdateAppIconInput = z.infer<typeof updateAppIconSchema>;
