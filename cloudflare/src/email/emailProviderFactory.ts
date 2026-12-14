import { D1DatabaseLike } from '../storage/D1ChunkStorage';
import { EmailDeliveryProvider } from './EmailDeliveryProvider';
import { ResendEmailProvider } from './ResendEmailProvider';
import {
  TestDeliverySimulationMode,
  TestOutboxEmailProvider,
} from './TestOutboxEmailProvider';

export type SupportedEmailProviderKind = 'test_outbox' | 'resend';

export interface EmailProviderFactoryEnv {
  DB: D1DatabaseLike;
  ENVIRONMENT?: string;
  EMAIL_PROVIDER?: string;
  EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
  TEST_MAIL_ADMIN_KEY?: string;
}

/**
 * Resolves the EmailDeliveryProvider explicitly and fail-closed.
 * - `ENVIRONMENT=test` defaults to `test_outbox` (strictly requiring `TEST_MAIL_ADMIN_KEY`).
 * - Non-test environments (`production`) NEVER allow `test_outbox` and fail closed
 *   unless an explicit production provider (`resend`) and its required secrets are configured.
 */
export function resolveEmailDeliveryProvider(
  env: EmailProviderFactoryEnv,
  simulationMode: TestDeliverySimulationMode = 'normal',
  fetchFn?: typeof fetch
): EmailDeliveryProvider {
  const environment = (env.ENVIRONMENT || '').trim().toLowerCase();
  const rawProvider = (env.EMAIL_PROVIDER || '').trim().toLowerCase();

  if (environment === 'test') {
    const selected: SupportedEmailProviderKind =
      rawProvider === '' ? 'test_outbox' : (rawProvider as SupportedEmailProviderKind);

    if (selected === 'test_outbox') {
      return new TestOutboxEmailProvider(env.DB, env.ENVIRONMENT, env.TEST_MAIL_ADMIN_KEY, simulationMode);
    }
    if (selected === 'resend') {
      return new ResendEmailProvider({
        apiKey: env.RESEND_API_KEY || '',
        from: env.EMAIL_FROM || '',
        fetchFn,
      });
    }
    throw new Error(`Unsupported EMAIL_PROVIDER "${rawProvider}" in test environment.`);
  }

  // Non-test / production: fail closed on missing, unknown, or test-only provider
  if (rawProvider === 'test_outbox') {
    throw new Error('TestOutboxEmailProvider cannot be enabled outside ENVIRONMENT=test.');
  }
  if (rawProvider !== 'resend') {
    throw new Error(
      rawProvider
        ? `Unsupported production EMAIL_PROVIDER "${rawProvider}".`
        : 'Production EMAIL_PROVIDER is not configured.'
    );
  }

  return new ResendEmailProvider({
    apiKey: env.RESEND_API_KEY || '',
    from: env.EMAIL_FROM || '',
    fetchFn,
  });
}
