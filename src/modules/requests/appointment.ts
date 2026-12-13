import { Schema } from 'mongoose';
import { z } from 'zod';
import { isSafeHttpsUrl } from '../notifications/campaign.validation.js';

/**
 * Appointment details an admin sends with a reply (contact conversations and service requests):
 * date, time, place and an optional Google Maps link. Date and time are Egypt local values exactly
 * as the admin entered them, so no time zone conversion can move an appointment.
 */

export interface Appointment {
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm (24h) */
  time: string;
  location: string;
  mapUrl?: string | null | undefined;
}

/** Text of a reply that only carries an appointment. */
export const APPOINTMENT_DEFAULT_BODY = 'تم تحديد موعدك مع مكتب دقة.';
export const MAP_LINK_LABEL = 'عرض الموقع على الخريطة';

export const appointmentFields = new Schema(
  {
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    time: { type: String, required: true, match: /^\d{2}:\d{2}$/ },
    location: { type: String, required: true, trim: true, maxlength: 300 },
    mapUrl: { type: String, trim: true, maxlength: 500, default: undefined },
  },
  { _id: false, strict: 'throw' },
);

const MAP_HOSTS = /^(maps\.app\.goo\.gl|goo\.gl|g\.co|g\.page|((www|maps)\.)?google\.[a-z]{2,3}(\.[a-z]{2})?)$/;

/** A Google Maps address only: the customer is never sent to an arbitrary site as "the location". */
export function isGoogleMapsUrl(value: string): boolean {
  if (!isSafeHttpsUrl(value)) return false;
  const { hostname, pathname } = new URL(value);
  if (!MAP_HOSTS.test(hostname)) return false;
  if (hostname === 'goo.gl' || hostname.includes('google.')) return hostname.startsWith('maps.') || pathname.startsWith('/maps');
  return true;
}

/** Today in Egypt, YYYY-MM-DD. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

const isCalendarDate = (value: string) => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const appointmentSchema = z
  .strictObject({
    date: z
      .string({ error: 'حدد تاريخ الموعد' })
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'حدد تاريخ الموعد')
      .refine(isCalendarDate, 'تاريخ غير صالح')
      .refine((value) => value >= today(), 'تاريخ الموعد لا يمكن أن يكون في الماضي'),
    time: z.string({ error: 'حدد وقت الموعد' }).regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'حدد وقت الموعد'),
    location: z
      .string({ error: 'اكتب مكان الموعد' })
      .trim()
      .min(2, 'اكتب مكان الموعد')
      .max(300, 'مكان الموعد يجب ألا يزيد عن 300 حرف')
      .refine((value) => !/[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(value), 'مكان الموعد يحتوي على رموز غير مسموح بها'),
    mapUrl: z.preprocess(
      (value) => (value === null || (typeof value === 'string' && !value.trim()) ? undefined : value),
      z.string({ error: 'رابط الموقع غير صالح' }).trim().refine(isGoogleMapsUrl, 'أدخل رابط خرائط جوجل يبدأ بـ https://').optional(),
    ),
  })
  .nullable();

/** "الأحد، ٢٠ ديسمبر ٢٠٢٦" and "٣:٣٠ م". */
const at = (value: Appointment) => new Date(`${value.date}T${value.time}:00Z`);
const dateLabel = (value: Appointment) => new Intl.DateTimeFormat('ar-EG', { dateStyle: 'full', timeZone: 'UTC' }).format(at(value));
const timeLabel = (value: Appointment) => new Intl.DateTimeFormat('ar-EG', { timeStyle: 'short', timeZone: 'UTC' }).format(at(value));

export const appointmentView = (value: Appointment | null | undefined) =>
  value
    ? { date: value.date, time: value.time, dateLabel: dateLabel(value), timeLabel: timeLabel(value), location: value.location, mapUrl: value.mapUrl ?? null }
    : null;
export type AppointmentView = NonNullable<ReturnType<typeof appointmentView>>;

/** One line for notifications and emails. */
export const appointmentLine = (value: Appointment) => `${dateLabel(value)} الساعة ${timeLabel(value)}، المكان: ${value.location}`;

/** Stored form, without an empty map link. */
export const storedAppointment = (value: Appointment) => ({
  date: value.date,
  time: value.time,
  location: value.location,
  ...(value.mapUrl && { mapUrl: value.mapUrl }),
});
