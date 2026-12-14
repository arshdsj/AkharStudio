import { AuthEnv, handleAuthRequest, jsonResponse } from './auth/routes';
import { handleSyncRequest } from './sync/routes';

export type Env = AuthEnv;

async function handleHealth(env: Env): Promise<Response> {
  try {
    const res = await env.DB.prepare('SELECT 1 AS ok').all<{ ok: number }>();
    const healthy = res.results?.[0]?.ok === 1;
    if (!healthy) {
      return jsonResponse({ ok: false, status: 'unhealthy' }, 500);
    }
    return jsonResponse({
      ok: true,
      status: 'healthy',
      timestamp: new Date().toISOString(),
    });
  } catch {
    return jsonResponse({ ok: false, status: 'unhealthy' }, 500);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/health') {
      return handleHealth(env);
    }

    const authResponse = await handleAuthRequest(request, env);
    if (authResponse) {
      return authResponse;
    }

    const syncResponse = await handleSyncRequest(request, env);
    if (syncResponse) {
      return syncResponse;
    }

    return jsonResponse({ ok: false, error: 'Not found' }, 404);
  },
};
