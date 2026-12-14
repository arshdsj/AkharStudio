import { describe, it, expect } from 'vitest';
import {
  CLOUDFLARE_PRODUCTION_ENDPOINT,
  CLOUDFLARE_TEST_ENDPOINT,
  resolveCloudflareEndpoint,
} from '../src/main/cloud/cloudflareEndpointConfig';
import { CloudflareAuthManager } from '../src/main/cloud/CloudflareAuthManager';
import { CloudflareSyncProvider } from '../src/main/cloud/CloudflareSyncProvider';
import { resolveCloudAuthProviderKind } from '../src/main/cloud/ICloudAuthProvider';

describe('Phase 3C.8B: Production Endpoint & Provider Separation', () => {
  it('defaults packaged/production builds to Cloudflare while preserving explicit Appwrite rollback and dev/test isolation', () => {
    expect(resolveCloudAuthProviderKind({ isPackaged: true })).toBe('cloudflare');
    expect(resolveCloudAuthProviderKind({ isPackaged: false, nodeEnv: 'production' })).toBe('cloudflare');
    expect(
      resolveCloudAuthProviderKind({
        isPackaged: true,
        requestedProvider: 'cloudflare',
      })
    ).toBe('cloudflare');
    expect(
      resolveCloudAuthProviderKind({
        isPackaged: false,
        nodeEnv: 'production',
        requestedProvider: 'cloudflare',
      })
    ).toBe('cloudflare');
    // Emergency rollback override to Appwrite remains supported in packaged/production builds
    expect(
      resolveCloudAuthProviderKind({
        isPackaged: true,
        requestedProvider: 'appwrite',
      })
    ).toBe('appwrite');
    expect(
      resolveCloudAuthProviderKind({
        isPackaged: false,
        nodeEnv: 'production',
        requestedProvider: 'appwrite',
      })
    ).toBe('appwrite');
    // Development/test builds default to Appwrite unless Cloudflare is explicitly requested
    expect(resolveCloudAuthProviderKind({ isPackaged: false, nodeEnv: 'test' })).toBe('appwrite');
    expect(
      resolveCloudAuthProviderKind({ isPackaged: false, nodeEnv: 'test', requestedProvider: 'cloudflare' })
    ).toBe('cloudflare');
  });

  it('prevents production builds from using the test Worker URL and prevents test builds from using arbitrary/prod origins', () => {
    // Production fails closed if endpoint is omitted or points to test Worker
    expect(() => resolveCloudflareEndpoint({ isPackaged: true })).toThrow(/not configured/);
    expect(() =>
      resolveCloudflareEndpoint({
        isPackaged: true,
        requestedEndpoint: CLOUDFLARE_TEST_ENDPOINT,
      })
    ).toThrow(/cannot use the Cloudflare test Worker/);
    expect(() =>
      resolveCloudflareEndpoint({
        isPackaged: false,
        nodeEnv: 'production',
        requestedEndpoint: CLOUDFLARE_TEST_ENDPOINT,
      })
    ).toThrow(/cannot use the Cloudflare test Worker/);

    // Production accepts a valid HTTPS production origin
    expect(
      resolveCloudflareEndpoint({
        isPackaged: true,
        requestedEndpoint: 'https://api.akharstudio.example',
      })
    ).toBe('https://api.akharstudio.example');

    // Rejects non-HTTPS, credentials, paths, or query params
    expect(() =>
      resolveCloudflareEndpoint({
        isPackaged: true,
        requestedEndpoint: 'http://api.akharstudio.example',
      })
    ).toThrow(/HTTPS/);
    expect(() =>
      resolveCloudflareEndpoint({
        isPackaged: true,
        requestedEndpoint: 'https://user:pass@api.akharstudio.example',
      })
    ).toThrow(/credentials/);
    expect(() =>
      resolveCloudflareEndpoint({
        isPackaged: true,
        requestedEndpoint: 'https://api.akharstudio.example/v1',
      })
    ).toThrow(/origin without path/);

    // Test/dev defaults to test endpoint and rejects other origins
    expect(resolveCloudflareEndpoint({ isPackaged: false, nodeEnv: 'test' })).toBe(
      CLOUDFLARE_TEST_ENDPOINT
    );
    expect(() =>
      resolveCloudflareEndpoint({
        isPackaged: false,
        nodeEnv: 'test',
        requestedEndpoint: 'https://api.akharstudio.example',
      })
    ).toThrow(/Unsupported Cloudflare test origin/);
  });

  it('wires runtime isPackaged/nodeEnv into CloudflareAuthManager and CloudflareSyncProvider with https://api.arshdsj.in in production', () => {
    expect(CLOUDFLARE_PRODUCTION_ENDPOINT).toBe('https://api.arshdsj.in');

    const prodAuth = new CloudflareAuthManager('/tmp/akhar-test-unused', {
      isPackaged: true,
      nodeEnv: 'production',
    });
    expect((prodAuth as any).endpoint).toBe(CLOUDFLARE_PRODUCTION_ENDPOINT);

    const prodSync = new CloudflareSyncProvider({
      authManager: prodAuth,
      isPackaged: true,
      nodeEnv: 'production',
    });
    expect((prodSync as any).endpoint).toBe(CLOUDFLARE_PRODUCTION_ENDPOINT);

    expect(
      () =>
        new CloudflareAuthManager('/tmp/akhar-test-unused', {
          isPackaged: true,
          endpoint: CLOUDFLARE_TEST_ENDPOINT,
        })
    ).toThrow(/cannot use the Cloudflare test Worker/);

    expect(
      () =>
        new CloudflareSyncProvider({
          authManager: prodAuth,
          isPackaged: true,
          endpoint: CLOUDFLARE_TEST_ENDPOINT,
        })
    ).toThrow(/cannot use the Cloudflare test Worker/);

    const testAuth = new CloudflareAuthManager('/tmp/akhar-test-unused', {
      isPackaged: false,
      nodeEnv: 'test',
    });
    expect((testAuth as any).endpoint).toBe(CLOUDFLARE_TEST_ENDPOINT);
  });
});
