import type { OtpPurpose } from '../../modules/auth/models/otp.model.js';
import { EMAIL_LOGO, emailAssetUrl } from './email-assets.js';

/**
 * Branded DQA one-time-code email (Arabic, RTL).
 *
 * Built for email clients: table layout, inline styles, no web fonts, a mobile media query and a
 * plain-text alternative. The only image is the logo, loaded from an absolute HTTPS address of the
 * public API (email-assets.ts) with fixed width, height and alt text; the brand name is also written
 * as text next to it, so the header still reads correctly when images are blocked. No attachment:
 * a transactional message stays a simple text + HTML email. The code is only placed in the message body: never in the subject or the
 * preheader, so it does not appear in inbox previews or lock-screen notifications.
 */

export const BRAND = {
  name: 'دقة',
  latin: 'DQA',
  tagline: 'دقة للحلول المالية والمراجعة',
  navy: '#0A1F3C',
  navyDeep: '#081A33',
  orange: '#F05A22',
  text: '#0A1F3C',
  muted: '#354766',
  subtle: '#7F91B4',
  surface: '#F4F6F9',
  border: '#D9E5FF',
  page: '#EEF1F6',
} as const;


type PurposeCopy = {
  subject: string;
  heading: string;
  /** Why the user received this email. */
  reason: string;
  /** What to do if the request was not made by the user. */
  notYou: string;
};

const COPY: Record<OtpPurpose, PurposeCopy> = {
  email_verification: {
    subject: 'رمز تفعيل حسابك في دقة',
    heading: 'تأكيد بريدك الإلكتروني',
    reason: 'تلقيت هذه الرسالة لأنه تم إنشاء حساب جديد في دقة باستخدام هذا البريد الإلكتروني. لإكمال التسجيل وتفعيل حسابك، أدخل رمز التحقق التالي في التطبيق أو الموقع:',
    notYou: 'إذا لم تقم بإنشاء حساب في دقة، يمكنك تجاهل هذه الرسالة بأمان، ولن يتم تفعيل أي حساب بدون هذا الرمز.',
  },
  password_reset: {
    subject: 'رمز إعادة تعيين كلمة المرور في دقة',
    heading: 'إعادة تعيين كلمة المرور',
    reason: 'تلقيت هذه الرسالة لأننا استلمنا طلباً لإعادة تعيين كلمة المرور لحسابك في دقة. أدخل رمز التحقق التالي للمتابعة واختيار كلمة مرور جديدة:',
    notYou: 'إذا لم تطلب إعادة تعيين كلمة المرور، تجاهل هذه الرسالة وستبقى كلمة مرورك الحالية دون تغيير. ننصحك بمراجعة أمان حسابك.',
  },
};

const SECURITY_WARNING = 'لا تشارك هذا الرمز مع أي شخص. لن يطلب منك فريق دقة رمز التحقق أبداً، لا عبر الهاتف ولا البريد الإلكتروني ولا الرسائل.';

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** "5 دقائق" / "دقيقة واحدة" / "دقيقتان" / "11 دقيقة" (Arabic counted-noun agreement). */
function minutesLabel(minutes: number): string {
  if (minutes === 1) return 'دقيقة واحدة';
  if (minutes === 2) return 'دقيقتان';
  if (minutes >= 3 && minutes <= 10) return `${minutes} دقائق`;
  return `${minutes} دقيقة`;
}

export interface OtpEmailParams {
  purpose: OtpPurpose;
  /** The one-time code. Rendered into the message only; never logged. */
  code: string;
  firstName: string;
  ttlMinutes: number;
}

/** Header logo cell (empty when the API's public HTTPS origin is not configured: no broken image). */
function logoCell(): string {
  const src = emailAssetUrl(EMAIL_LOGO.file);
  if (!src) return '';
  const { width, height, alt, placeholder } = EMAIL_LOGO;
  // Empty alt + role="presentation": a blocked image leaves the navy tile, never a broken icon (see EMAIL_LOGO).
  return `<td valign="middle" width="${width}" style="padding-left:12px;">
                  <img src="${escapeHtml(src)}" width="${width}" height="${height}" alt="${escapeHtml(alt)}" role="presentation" style="display:block;width:${width}px;height:${height}px;max-width:${width}px;border:0;outline:none;text-decoration:none;border-radius:10px;background-color:${placeholder};font-size:0;line-height:0;color:${placeholder};">
                </td>
                `;
}

export function otpEmail(params: OtpEmailParams): { subject: string; text: string; html: string } {
  const copy = COPY[params.purpose];
  const validity = `تنتهي صلاحية هذا الرمز خلال ${minutesLabel(params.ttlMinutes)}، ويمكن استخدامه مرة واحدة فقط.`;
  const year = new Date().getFullYear();
  const subject = `${copy.subject} | ${BRAND.latin}`;

  const text = [
    `${BRAND.tagline} (${BRAND.latin})`,
    '',
    copy.heading,
    '',
    `مرحباً ${params.firstName}،`,
    '',
    copy.reason,
    '',
    `رمز التحقق: ${params.code}`,
    '',
    validity,
    '',
    `تنبيه أمني: ${SECURITY_WARNING}`,
    '',
    copy.notYou,
    '',
    '—',
    `© ${year} مكتب دقة للحلول المالية والمراجعة`,
    'هذه رسالة آلية، يرجى عدم الرد عليها.',
  ].join('\n');

  const name = escapeHtml(params.firstName);
  const code = escapeHtml(params.code);
  // Hidden preview line for inbox lists. It deliberately does not contain the code.
  const preheader = escapeHtml(`${copy.heading} - رمز صالح لمدة ${minutesLabel(params.ttlMinutes)}`);

  const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(subject)}</title>
<style>
  @media only screen and (max-width: 600px) {
    .dqa-shell { padding: 16px 10px !important; }
    .dqa-card-pad { padding: 28px 22px !important; }
    .dqa-head-pad { padding: 22px !important; }
    .dqa-code { font-size: 30px !important; letter-spacing: 8px !important; padding: 18px 10px !important; }
    .dqa-title { font-size: 21px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${BRAND.page};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.page};">
  <tr>
    <td class="dqa-shell" align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;" dir="rtl">

        <!-- Header: logo + brand -->
        <tr>
          <td class="dqa-head-pad" style="background:${BRAND.navyDeep};border-radius:16px 16px 0 0;padding:24px 32px;" align="right">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" dir="rtl">
              <tr>
                ${logoCell()}<td valign="middle" style="font-family:Tahoma,Arial,sans-serif;text-align:right;">
                  <div style="font-size:18px;line-height:24px;font-weight:700;color:#FFFFFF;">${BRAND.name} <span style="font-family:Arial,Helvetica,sans-serif;font-size:12px;letter-spacing:1.5px;color:${BRAND.orange};">${BRAND.latin}</span></div>
                  <div style="font-size:12px;line-height:18px;color:#B4C7EC;">للحلول المالية والمراجعة</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr><td style="height:4px;line-height:4px;font-size:0;background:${BRAND.orange};">&nbsp;</td></tr>

        <!-- Body -->
        <tr>
          <td class="dqa-card-pad" style="background:#FFFFFF;padding:36px 32px;font-family:Tahoma,Arial,sans-serif;text-align:right;color:${BRAND.text};">
            <h1 class="dqa-title" style="margin:0 0 18px;font-size:23px;line-height:34px;font-weight:700;color:${BRAND.navy};">${copy.heading}</h1>
            <p style="margin:0 0 10px;font-size:16px;line-height:26px;color:${BRAND.text};">مرحباً ${name}،</p>
            <p style="margin:0 0 26px;font-size:15px;line-height:26px;color:${BRAND.muted};">${copy.reason}</p>

            <!-- Code -->
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="background:${BRAND.surface};border:1px solid ${BRAND.border};border-radius:14px;padding:22px 16px;" align="center">
                  <div style="font-family:Tahoma,Arial,sans-serif;font-size:13px;line-height:20px;color:${BRAND.muted};margin-bottom:10px;">رمز التحقق</div>
                  <div class="dqa-code" dir="ltr" style="font-family:'Courier New',Courier,monospace;font-size:36px;line-height:44px;font-weight:700;letter-spacing:12px;color:${BRAND.navy};padding:6px 0 6px 12px;">${code}</div>
                </td>
              </tr>
            </table>

            <!-- Validity -->
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:18px;">
              <tr>
                <td style="border-right:3px solid ${BRAND.orange};padding:4px 12px 4px 0;font-size:14px;line-height:22px;color:${BRAND.text};font-family:Tahoma,Arial,sans-serif;">
                  <strong style="font-weight:700;">مدة الصلاحية:</strong> ${validity}
                </td>
              </tr>
            </table>

            <!-- Security warning -->
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;">
              <tr>
                <td style="background:#FFF4EE;border:1px solid #FAD3C2;border-radius:12px;padding:14px 16px;font-family:Tahoma,Arial,sans-serif;font-size:13px;line-height:22px;color:#8A2C06;">
                  <strong style="font-weight:700;">تنبيه أمني:</strong> ${SECURITY_WARNING}
                </td>
              </tr>
            </table>

            <p style="margin:22px 0 0;font-size:13px;line-height:22px;color:${BRAND.subtle};">${copy.notYou}</p>
          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="background:${BRAND.surface};border-top:1px solid ${BRAND.border};border-radius:0 0 16px 16px;padding:20px 32px;font-family:Tahoma,Arial,sans-serif;text-align:center;">
            <div style="font-size:13px;line-height:20px;font-weight:700;color:${BRAND.navy};">${BRAND.tagline}</div>
            <div style="font-size:12px;line-height:20px;color:${BRAND.subtle};margin-top:4px;">هذه رسالة آلية، يرجى عدم الرد عليها.</div>
            <div style="font-size:11px;line-height:18px;color:${BRAND.subtle};margin-top:6px;" dir="rtl">© ${year} مكتب دقة للحلول المالية والمراجعة</div>
          </td>
        </tr>

      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  return { subject, text, html };
}
