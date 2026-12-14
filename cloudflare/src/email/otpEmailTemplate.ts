import { OtpEmailRequest } from './EmailDeliveryProvider';

export interface RenderedOtpEmail {
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Builds clean, non-marketing HTML and plain-text OTP emails for Akhar Studio.
 * Avoids unnecessary PII and clearly communicates expiry and non-sharing guidance.
 */
export function renderOtpEmail(params: OtpEmailRequest): RenderedOtpEmail {
  const isVerify = params.purpose === 'verify_email';
  const actionLabel = isVerify ? 'verify your email address' : 'sign in to Akhar Studio';
  const subject = isVerify
    ? 'Akhar Studio — Your email verification code'
    : 'Akhar Studio — Your sign-in code';

  const safeCode = escapeHtml(params.code);
  const expiresMinutes = Math.max(1, Math.floor(params.expiresMinutes));

  const text = [
    'Akhar Studio',
    '',
    `You requested a one-time code to ${actionLabel}.`,
    '',
    `Your verification code: ${params.code}`,
    '',
    `This code expires in ${expiresMinutes} minutes.`,
    'Do not share this code with anyone. Akhar Studio will never ask you for this code.',
    '',
    'If you did not request this code, you can safely ignore this email.',
  ].join('\n');

  const html = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>',
    '<body style="margin:0;padding:24px;background-color:#f6f7f9;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;color:#111827;">',
    '  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;padding:24px;">',
    '    <tr><td>',
    '      <p style="margin:0 0 12px 0;font-size:16px;font-weight:600;color:#111827;">Akhar Studio</p>',
    `      <p style="margin:0 0 16px 0;font-size:14px;line-height:1.5;color:#374151;">You requested a one-time code to ${escapeHtml(actionLabel)}.</p>`,
    '      <div style="margin:0 0 16px 0;padding:14px 16px;background:#f3f4f6;border-radius:6px;text-align:center;">',
    `        <span style="font-family:\'SFMono-Regular\',Consolas,\'Liberation Mono\',Menlo,monospace;font-size:28px;font-weight:700;letter-spacing:6px;color:#111827;">${safeCode}</span>`,
    '      </div>',
    `      <p style="margin:0 0 8px 0;font-size:13px;line-height:1.5;color:#374151;">This code expires in <strong>${expiresMinutes} minutes</strong>.</p>`,
    '      <p style="margin:0 0 16px 0;font-size:13px;line-height:1.5;color:#374151;">Do not share this code with anyone. Akhar Studio will never ask you for this code.</p>',
    '      <p style="margin:0;font-size:12px;line-height:1.5;color:#6b7280;">If you did not request this code, you can safely ignore this email.</p>',
    '    </td></tr>',
    '  </table>',
    '</body>',
    '</html>',
  ].join('\n');

  return { subject, text, html };
}
