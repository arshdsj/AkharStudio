/**
 * appwrite-client.test.ts - Unit and Integration Tests for Appwrite Client
 * Baseline: Verification of Client instantiation, configuration, non-blocking ping & console reporting
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Client } from 'appwrite';
import {
  client,
  appwriteConfig,
  isAppwriteConfigured,
  createAppwriteClient,
  pingAppwrite,
  initAppwriteConnectivityCheck,
  resetConnectivityCheckForTesting,
} from '../src/core/appwrite';

describe('Appwrite Client Module', () => {
  beforeEach(() => {
    resetConnectivityCheckForTesting();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    resetConnectivityCheckForTesting();
    vi.restoreAllMocks();
  });

  describe('Configuration & Initialization', () => {
    it('initializes the default client as an Appwrite Client instance', () => {
      expect(client).toBeDefined();
      expect(client).toBeInstanceOf(Client);
    });

    it('exposes appwriteConfig with expected project properties', () => {
      expect(appwriteConfig).toBeDefined();
      expect(typeof appwriteConfig.endpoint).toBe('string');
      expect(typeof appwriteConfig.projectId).toBe('string');
      expect(typeof appwriteConfig.projectName).toBe('string');
    });

    it('allows creating custom client instances via createAppwriteClient factory', () => {
      const customClient = createAppwriteClient({
        endpoint: 'https://custom.appwrite.io/v1',
        projectId: 'custom-proj-id',
      });
      expect(customClient).toBeInstanceOf(Client);
      expect((customClient as any).config.endpoint).toBe('https://custom.appwrite.io/v1');
      expect((customClient as any).config.project).toBe('custom-proj-id');
    });

    it('correctly reports configuration presence via isAppwriteConfigured', () => {
      const configured = isAppwriteConfigured();
      if (appwriteConfig.endpoint && appwriteConfig.projectId) {
        expect(configured).toBe(true);
      } else {
        expect(configured).toBe(false);
      }
    });
  });

  describe('Ping Connectivity Test (pingAppwrite)', () => {
    it('returns success: true and formatted response when SDK ping succeeds', async () => {
      const mockClient = new Client();
      vi.spyOn(mockClient, 'ping').mockResolvedValue({ message: 'Pong!' } as any);

      const result = await pingAppwrite(mockClient);

      expect(result.success).toBe(true);
      expect(result.message).toBe('Pong!');
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
      expect(result.error).toBeUndefined();
    });

    it('returns success: false and error message when SDK ping fails', async () => {
      const mockClient = new Client();
      vi.spyOn(mockClient, 'ping').mockRejectedValue(new Error('Network connection timeout'));

      const result = await pingAppwrite(mockClient);

      expect(result.success).toBe(false);
      expect(result.error).toContain('Network connection timeout');
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Non-blocking Startup Connectivity Check (initAppwriteConnectivityCheck)', () => {
    it('reports connection result to console and executes only once', async () => {
      const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'info').mockImplementation(() => {});

      const mockClient = new Client();
      vi.spyOn(mockClient, 'ping').mockResolvedValue({ message: 'Pong!' } as any);

      // First run: executes ping
      const firstRunPromise = initAppwriteConnectivityCheck(mockClient);
      expect(firstRunPromise).toBeInstanceOf(Promise);

      const result = await firstRunPromise;
      if (isAppwriteConfigured()) {
        expect(result).not.toBeNull();
        expect(result?.success).toBe(true);
        expect(consoleLogSpy).toHaveBeenCalledWith(
          expect.stringContaining('[Appwrite] Connected successfully!'),
          expect.any(String)
        );
      }

      // Second run: guard prevents duplicate execution
      const secondRun = await initAppwriteConnectivityCheck(mockClient);
      expect(secondRun).toBeNull();
    });

    it('logs warning to console without throwing when ping fails', async () => {
      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'info').mockImplementation(() => {});

      const mockClient = new Client();
      vi.spyOn(mockClient, 'ping').mockRejectedValue(new Error('Connection refused'));

      if (isAppwriteConfigured()) {
        const result = await initAppwriteConnectivityCheck(mockClient);
        expect(result?.success).toBe(false);
        expect(consoleWarnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[Appwrite] Connectivity check failed'),
          expect.any(String)
        );
      }
    });
  });

  describe('Live Cloud Connectivity Integration', () => {
    const isLiveTestRequested = process.env.RUN_LIVE_APPWRITE_TESTS === 'true';

    (isLiveTestRequested ? it : it.skip)(
      'successfully pings the live Appwrite project when RUN_LIVE_APPWRITE_TESTS=true is enabled',
      async () => {
        if (!isAppwriteConfigured()) {
          console.warn('Skipping live Appwrite ping: VITE_APPWRITE_* variables not set in test environment');
          return;
        }

        const liveResult = await pingAppwrite(client);
        expect(liveResult.success).toBe(true);
        expect(liveResult.message).toBe('Pong!');
        expect(liveResult.durationMs).toBeGreaterThan(0);
      }
    );
  });
});
