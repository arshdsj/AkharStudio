import {
  AppwriteChunkRow,
  AppwriteProject,
  AppwriteSnapshot,
  AppwriteSyncStateRow,
  AppwriteUser,
} from './types';

export interface AppwriteSourceConfig {
  endpoint: string;
  projectId: string;
  databaseId: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

async function fetchAppwriteJson<T>(
  cfg: AppwriteSourceConfig,
  pathWithQuery: string
): Promise<T> {
  const base = cfg.endpoint.replace(/\/+$/, '');
  const url = `${base}${pathWithQuery}`;
  const fetcher = cfg.fetchImpl || fetch;
  const res = await fetcher(url, {
    method: 'GET',
    headers: {
      'X-Appwrite-Project': cfg.projectId,
      'X-Appwrite-Key': cfg.apiKey,
      'Content-Type': 'application/json',
    },
  });
  if (res.status === 429) {
    throw new Error(`Appwrite rate limit (429) on ${pathWithQuery}`);
  }
  if (!res.ok) {
    throw new Error(`Appwrite read error HTTP ${res.status} on ${pathWithQuery}`);
  }
  return (await res.json()) as T;
}

async function paginateAppwrite<T extends { $id: string }>(
  entityName: string,
  fetchPage: (cursorAfter: string | null) => Promise<{ items: T[]; total?: number }>
): Promise<T[]> {
  const all: T[] = [];
  const seenIds = new Set<string>();
  let cursor: string | null = null;
  let expectedTotal: number | undefined;

  for (;;) {
    const { items, total } = await fetchPage(cursor);
    if (expectedTotal === undefined && typeof total === 'number') {
      expectedTotal = total;
    }
    if (items.length === 0) break;

    for (const item of items) {
      if (!item.$id) {
        throw new Error(`Appwrite pagination error on ${entityName}: record missing $id.`);
      }
      if (seenIds.has(item.$id)) {
        throw new Error(`Appwrite pagination error on ${entityName}: duplicate cursor record ${item.$id}.`);
      }
      seenIds.add(item.$id);
      all.push(item);
    }

    const nextCursor = items[items.length - 1].$id;
    if (nextCursor === cursor) {
      throw new Error(`Appwrite pagination stalled on ${entityName} at cursor ${cursor}.`);
    }
    cursor = nextCursor;

    if (items.length < 100) break;
  }

  if (expectedTotal !== undefined && all.length !== expectedTotal) {
    throw new Error(
      `Incomplete Appwrite extraction on ${entityName}: expected ${expectedTotal} records, got ${all.length}.`
    );
  }

  return all;
}

export async function extractAppwriteSnapshot(cfg: AppwriteSourceConfig): Promise<AppwriteSnapshot> {
  if (!cfg.endpoint || !cfg.projectId || !cfg.databaseId || !cfg.apiKey) {
    throw new Error('Missing required Appwrite source configuration (endpoint, projectId, databaseId, or apiKey).');
  }

  const buildQueries = (cursorAfter: string | null): string => {
    const q: string[] = [
      JSON.stringify({ method: 'limit', values: [100] }),
      JSON.stringify({ method: 'orderAsc', attribute: '$id' }),
    ];
    if (cursorAfter) {
      q.push(JSON.stringify({ method: 'cursorAfter', values: [cursorAfter] }));
    }
    return q.map((item, idx) => `queries[${idx}]=${encodeURIComponent(item)}`).join('&');
  };

  const users = await paginateAppwrite<AppwriteUser>('users', async (cursor) => {
    const data = await fetchAppwriteJson<{ users?: AppwriteUser[]; total?: number }>(
      cfg,
      `/users?${buildQueries(cursor)}`
    );
    return { items: data.users || [], total: data.total };
  });

  const listTable = async <T extends { $id: string }>(tableId: string): Promise<T[]> =>
    paginateAppwrite<T>(tableId, async (cursor) => {
      const data = await fetchAppwriteJson<{ rows?: T[]; documents?: T[]; total?: number }>(
        cfg,
        `/tablesdb/${encodeURIComponent(cfg.databaseId)}/tables/${encodeURIComponent(tableId)}/rows?${buildQueries(cursor)}`
      );
      return { items: data.rows || data.documents || [], total: data.total };
    });

  const [projects, syncState, chunks] = await Promise.all([
    listTable<AppwriteProject>('projects'),
    listTable<AppwriteSyncStateRow>('sync_state'),
    listTable<AppwriteChunkRow>('project_chunks'),
  ]);

  return {
    sourceProjectId: cfg.projectId,
    sourceDatabaseId: cfg.databaseId,
    capturedAt: new Date().toISOString(),
    users,
    projects,
    syncState,
    chunks,
  };
}
