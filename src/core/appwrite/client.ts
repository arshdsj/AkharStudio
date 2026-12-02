/**
 * client.ts - Central Appwrite SDK Client Module for Akhar Studio
 * Baseline: Desktop-first, local-first integration with Appwrite Cloud
 */

import { Client } from 'appwrite';

export interface AppwriteConfig {
  endpoint: string;
  projectId: string;
  projectName: string;
}

export interface PingResult {
  success: boolean;
  message?: string;
  response?: unknown;
  error?: string;
  durationMs: number;
}

/**
 * Resolves client-safe environment variables strictly prefixed with VITE_.
 * In the renderer, Vite only exposes variables with the VITE_ prefix.
 * In Node / testing environments, process.env is inspected for the same VITE_ keys.
 * This guarantees server-side secrets can never be leaked to the browser bundle.
 */
function resolveClientEnv(key: 'VITE_APPWRITE_ENDPOINT' | 'VITE_APPWRITE_PROJECT_ID' | 'VITE_APPWRITE_PROJECT_NAME'): string {
  // Check import.meta.env (Vite frontend client runtime)
  if (typeof import.meta !== 'undefined' && import.meta.env) {
    const val = import.meta.env[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }

  // Check process.env (Node / Vitest / build script runtime)
  if (typeof process !== 'undefined' && process.env) {
    const val = process.env[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }

  return '';
}

/**
 * Appwrite configuration resolved dynamically from environment variables
 */
export const appwriteConfig: AppwriteConfig = {
  endpoint: resolveClientEnv('VITE_APPWRITE_ENDPOINT'),
  projectId: resolveClientEnv('VITE_APPWRITE_PROJECT_ID'),
  projectName: resolveClientEnv('VITE_APPWRITE_PROJECT_NAME'),
};

/**
 * Validates whether the minimum required Appwrite configuration is present
 */
export function isAppwriteConfigured(): boolean {
  return Boolean(appwriteConfig.endpoint && appwriteConfig.projectId);
}

/**
 * Factory to create and configure an Appwrite Client instance
 */
export function createAppwriteClient(customConfig: Partial<AppwriteConfig> = {}): Client {
  const endpoint = customConfig.endpoint ?? appwriteConfig.endpoint;
  const projectId = customConfig.projectId ?? appwriteConfig.projectId;

  const instance = new Client();
  if (endpoint) {
    instance.setEndpoint(endpoint);
  }
  if (projectId) {
    instance.setProject(projectId);
  }
  return instance;
}

/**
 * Default singleton Appwrite Client instance for the application
 */
export const client: Client = createAppwriteClient();

/**
 * Performs a non-blocking connectivity test against Appwrite using the SDK's supported ping()
 */
export async function pingAppwrite(clientInstance: Client = client): Promise<PingResult> {
  const endpoint = appwriteConfig.endpoint;
  const projectId = appwriteConfig.projectId;

  if (!endpoint || !projectId) {
    return {
      success: false,
      error: 'Appwrite configuration missing: ensure VITE_APPWRITE_ENDPOINT and VITE_APPWRITE_PROJECT_ID are configured in environment variables.',
      durationMs: 0,
    };
  }

  const startTime = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();

  try {
    const response = await clientInstance.ping();
    const durationMs = Math.round(
      (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - startTime
    );

    const message =
      typeof response === 'object' && response !== null && 'message' in response
        ? String((response as { message: unknown }).message)
        : typeof response === 'string'
        ? response
        : 'Pong!';

    return {
      success: true,
      message,
      response,
      durationMs,
    };
  } catch (err: unknown) {
    const durationMs = Math.round(
      (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - startTime
    );
    const errorMessage = err instanceof Error ? err.message : String(err);

    return {
      success: false,
      error: errorMessage,
      durationMs,
    };
  }
}

let connectivityCheckInitiated = false;

/**
 * Resets the single-run startup guard (for testing purposes only)
 */
export function resetConnectivityCheckForTesting(): void {
  connectivityCheckInitiated = false;
}

/**
 * Runs the non-blocking connectivity test once during application startup.
 * Logs results clearly to the developer console without delaying editor mounting or interfering with functionality.
 */
export function initAppwriteConnectivityCheck(clientInstance: Client = client): Promise<PingResult | null> {
  if (connectivityCheckInitiated) {
    return Promise.resolve(null);
  }
  connectivityCheckInitiated = true;

  if (!isAppwriteConfigured()) {
    console.info(
      '[Appwrite] Client running in offline/unconfigured mode. Set VITE_APPWRITE_ENDPOINT and VITE_APPWRITE_PROJECT_ID to enable cloud connectivity.'
    );
    return Promise.resolve({
      success: false,
      error: 'Appwrite configuration not provided in environment variables',
      durationMs: 0,
    });
  }

  console.info(
    `[Appwrite] Testing connectivity to project "${appwriteConfig.projectName || appwriteConfig.projectId}" at ${appwriteConfig.endpoint}...`
  );

  return pingAppwrite(clientInstance)
    .then((result) => {
      if (result.success) {
        console.log(
          `%c[Appwrite] Connected successfully! Ping response: ${result.message} (${result.durationMs}ms)`,
          'color: #10b981; font-weight: bold;'
        );
      } else {
        console.warn(
          `%c[Appwrite] Connectivity check failed (${result.durationMs}ms): ${result.error}`,
          'color: #f59e0b; font-weight: bold;'
        );
      }
      return result;
    })
    .catch((unexpectedError) => {
      const errMsg = unexpectedError instanceof Error ? unexpectedError.message : String(unexpectedError);
      console.error(`[Appwrite] Unexpected connectivity test error: ${errMsg}`, unexpectedError);
      return {
        success: false,
        error: errMsg,
        durationMs: 0,
      };
    });
}
