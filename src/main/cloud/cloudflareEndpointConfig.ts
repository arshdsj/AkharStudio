/**
 * cloudflareEndpointConfig.ts - Environment-isolated Cloudflare API origin resolution.
 *
 * Ensures:
 * - Production/packaged builds can never accidentally use the test Worker URL.
 * - Test/development builds can never accidentally use a production origin.
 * - HTTPS is strictly required with no embedded credentials, paths, or queries.
 * - Renderer-controlled inputs cannot override main-process origins.
 */

export const CLOUDFLARE_TEST_ENDPOINT = 'https://akhar-api-test.arshdsj.workers.dev';
export const CLOUDFLARE_PRODUCTION_ENDPOINT = 'https://api.arshdsj.in';

export interface ResolveCloudflareEndpointOptions {
  isPackaged: boolean;
  nodeEnv?: string;
  requestedEndpoint?: string;
  label?: string;
}

/**
 * Validates and resolves the Cloudflare API origin for the current runtime environment.
 * Fails closed on invalid URLs, non-HTTPS protocols, or test/production origin mismatches.
 */
export function resolveCloudflareEndpoint(options: ResolveCloudflareEndpointOptions): string {
  const isProduction = options.isPackaged || options.nodeEnv === 'production';
  const raw = (options.requestedEndpoint ?? '').trim();
  const label = options.label ?? (isProduction ? 'Cloudflare production' : 'Cloudflare test');

  if (isProduction) {
    if (!raw) {
      throw new Error('Production Cloudflare endpoint is not configured.');
    }
    const parsed = parseStrictHttpsOrigin(raw, `${label} endpoint`);
    if (parsed === CLOUDFLARE_TEST_ENDPOINT) {
      throw new Error('Production builds cannot use the Cloudflare test Worker endpoint.');
    }
    return parsed;
  }

  // Non-production (development / test)
  if (!raw) {
    return CLOUDFLARE_TEST_ENDPOINT;
  }
  const parsed = parseStrictHttpsOrigin(raw, `${label} endpoint`);
  if (parsed !== CLOUDFLARE_TEST_ENDPOINT) {
    throw new Error(`Unsupported ${label} origin: ${parsed}`);
  }
  return parsed;
}

export function parseStrictHttpsOrigin(raw: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label} URL.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use HTTPS.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not embed credentials.`);
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error(`${label} must be an origin without path, query, or fragment.`);
  }
  return parsed.origin;
}
