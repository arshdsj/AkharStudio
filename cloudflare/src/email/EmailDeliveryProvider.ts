/**
 * EmailDeliveryProvider.ts - Provider-independent OTP email delivery interface.
 */

export type OtpPurpose = 'verify_email' | 'login';

export interface OtpEmailRequest {
  to: string;
  name?: string | null;
  code: string;
  purpose: OtpPurpose;
  expiresMinutes: number;
  idempotencyKey: string;
}

export interface EmailDeliveryResult {
  outcome: 'delivered' | 'definitive_failure' | 'ambiguous_timeout';
  messageId?: string;
  error?: string;
}

export interface EmailDeliveryProvider {
  sendOtpEmail(params: OtpEmailRequest): Promise<EmailDeliveryResult>;
}
