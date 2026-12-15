import { appointmentLine, MAP_LINK_LABEL, type Appointment } from '../../modules/requests/appointment.js';
import { BRAND, escapeHtml } from './email.templates.js';

/** The team's reply to a guest's contact form (registered customers read it in their inbox). */
export function buildContactReplyEmail({ name, number, question, reply, appointment }: { name: string; number: string; question: string; reply: string; appointment?: Appointment }) {
  const multiline = (value: string) => escapeHtml(value).replace(/\r?\n/g, '<br>');
  const subject = `رد فريق دقة على رسالتك رقم ${number}`;
  const text = [`مرحباً ${name}،`, '', reply, '', ...(appointment ? [`موعدك: ${appointmentLine(appointment)}`, ...(appointment.mapUrl ? [`${MAP_LINK_LABEL}: ${appointment.mapUrl}`] : []), ''] : []), '—', `رسالتك رقم ${number}:`, question, '', BRAND.tagline].join('\n');
  const appointmentHtml = appointment
    ? `        <p style="margin:0 0 22px;padding:12px 14px;border:1px solid ${BRAND.orange};border-radius:12px;"><strong>موعدك:</strong> ${escapeHtml(appointmentLine(appointment))}${
        appointment.mapUrl ? `<br><a href="${escapeHtml(appointment.mapUrl)}" title="فتح موقع الموعد على الخريطة" style="color:${BRAND.orange};font-weight:700;">${MAP_LINK_LABEL}</a>` : ''
      }</p>\n`
    : '';
  const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.page};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.page};">
  <tr><td align="center" style="padding:32px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;" dir="rtl">
      <tr><td align="right" style="background:${BRAND.navyDeep};border-radius:16px 16px 0 0;border-bottom:4px solid ${BRAND.orange};padding:20px 28px;font-family:Tahoma,Arial,sans-serif;font-size:17px;font-weight:700;color:#FFFFFF;">${BRAND.tagline}</td></tr>
      <tr><td align="right" style="background:#FFFFFF;padding:28px;font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:26px;color:${BRAND.text};">
        <p style="margin:0 0 12px;">مرحباً ${escapeHtml(name)}،</p>
        <p style="margin:0 0 22px;">${multiline(reply)}</p>
${appointmentHtml}        <div style="border-right:3px solid ${BRAND.orange};background:${BRAND.surface};padding:12px 14px;font-size:13px;line-height:22px;color:${BRAND.muted};">
          <strong>رسالتك رقم <span dir="ltr">${escapeHtml(number)}</span></strong><br>${multiline(question)}
        </div>
      </td></tr>
      <tr><td align="center" style="background:${BRAND.surface};border-radius:0 0 16px 16px;padding:16px;font-family:Tahoma,Arial,sans-serif;font-size:12px;color:${BRAND.muted};">© ${new Date().getFullYear()} مكتب دقة للحلول المالية والمراجعة</td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
  return { subject, text, html };
}
