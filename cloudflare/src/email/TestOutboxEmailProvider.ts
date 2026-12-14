import { D1DatabaseLike } from '../storage/D1ChunkStorage';
import { EmailDeliveryProvider, EmailDeliveryResult, OtpEmailRequest } from './EmailDeliveryProvider';

export type TestDeliverySimulationMode = 'normal' | 'definitive_failure' | 'ambiguous_timeout';

/**
 * TestOutboxEmailProvider - Test-only EmailDeliveryProvider writing to `test_email_outbox`.
 *
 * Strictly requires ENVIRONMENT === 'test' and TEST_MAIL_ADMIN_KEY to be configured.
 * Never logs plaintext OTPs and is never enabled in production.
 */
export class TestOutboxEmailProvider implements EmailDeliveryProvider {
  constructor(
    private readonly db: D1DatabaseLike,
    private readonly environment: string | undefined,
    private readonly adminKey: string | undefined,
    private readonly simulationMode: TestDeliverySimulationMode = 'normal'
  ) {
    if (this.environment !== 'test' || !this.adminKey || this.adminKey.trim().length === 0) {
      throw new Error('TestOutboxEmailProvider is strictly restricted to ENVIRONMENT=test with TEST_MAIL_ADMIN_KEY.');
    }
  }

  public async sendOtpEmail(params: OtpEmailRequest): Promise<EmailDeliveryResult> {
    if (this.simulationMode === 'definitive_failure') {
      return {
        outcome: 'definitive_failure',
        error: 'Simulated definitive email provider rejection.',
      };
    }

    if (this.simulationMode === 'ambiguous_timeout') {
      return {
        outcome: 'ambiguous_timeout',
        error: 'Simulated ambiguous email provider timeout.',
      };
    }

    const messageId = `test_msg_${crypto.randomUUID()}`;
    await this.db
      .prepare(
        `INSERT INTO test_email_outbox (id, recipient_email, purpose, otp_code, simulated_failure, created_at)
         VALUES (?1, ?2, ?3, ?4, 0, ?5)`
      )
      .bind(messageId, params.to, params.purpose, params.code, new Date().toISOString())
      .run();

    return {
      outcome: 'delivered',
      messageId,
    };
  }
}
