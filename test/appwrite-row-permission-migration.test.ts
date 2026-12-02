import { describe, it, expect } from 'vitest';
import { Permission, Role } from 'node-appwrite';
// @ts-expect-error ESM migration script without separate .d.mts declaration
import { TEST_PROJECT_ID, PRODUCTION_PROJECT_ID, TEST_DATABASE_ID, assertTestTarget, migrateRowPermissions } from '../scripts/appwrite-migrate-row-permissions.mjs';
// @ts-expect-error ESM provisioning script without separate .d.mts declaration
import { parseProvisionFlags, assertProvisionTarget, buildPlan, applyProvisionPlan, TARGET_TABLES } from '../scripts/appwrite-provision.mjs';

function createMockTables(seed: Record<string, any[]> = {}) {
  const store: Record<string, Map<string, any>> = {
    projects: new Map(),
    project_chunks: new Map(),
    sync_state: new Map(),
  };

  for (const [tableId, rows] of Object.entries(seed)) {
    store[tableId] = new Map(rows.map((r) => [r.$id, { ...r }]));
  }

  let updateCalls = 0;
  let deleteCalls = 0;
  let syncStateTouches = 0;

  const tables = {
    store,
    get updateCalls() {
      return updateCalls;
    },
    get deleteCalls() {
      return deleteCalls;
    },
    get syncStateTouches() {
      return syncStateTouches;
    },
    async listRows(_dbId: string, tableId: string, queries: string[] = []) {
      if (tableId === 'sync_state') syncStateTouches++;
      let rows = Array.from(store[tableId]?.values() || []);
      let limitVal = 100;
      let cursorAfterId: string | null = null;
      for (const q of queries) {
        try {
          const parsed = JSON.parse(q);
          if (parsed.method === 'limit' && Array.isArray(parsed.values)) {
            limitVal = Math.min(100, Number(parsed.values[0]) || 100);
          } else if (parsed.method === 'cursorAfter' && Array.isArray(parsed.values)) {
            cursorAfterId = String(parsed.values[0] || '');
          }
        } catch {
          // ignore
        }
      }
      rows.sort((a, b) => String(a.$id).localeCompare(String(b.$id)));
      const total = rows.length;
      if (cursorAfterId) {
        const idx = rows.findIndex((r) => r.$id === cursorAfterId);
        rows = idx >= 0 ? rows.slice(idx + 1) : [];
      }
      rows = rows.slice(0, limitVal);
      return { total, rows };
    },
    async updateRow(_dbId: string, tableId: string, rowId: string, _data: any, permissions?: string[]) {
      if (tableId === 'sync_state') syncStateTouches++;
      updateCalls++;
      const existing = store[tableId]?.get(rowId);
      if (!existing) {
        const err: any = new Error(`Row ${rowId} not found`);
        err.code = 404;
        throw err;
      }
      const updated = { ...existing, $permissions: permissions || existing.$permissions };
      store[tableId].set(rowId, updated);
      return { ...updated };
    },
    async deleteRow(_dbId: string, tableId: string, rowId: string) {
      if (tableId === 'sync_state') syncStateTouches++;
      deleteCalls++;
      store[tableId]?.delete(rowId);
      return {};
    },
  };

  return tables;
}

describe('Phase 5.2.3A: Test Row-Permission Migration Safety & Pagination', () => {
  it('rejects production project ID and non-test targets', () => {
    expect(() =>
      assertTestTarget({ projectId: PRODUCTION_PROJECT_ID, databaseId: 'akhar-main' })
    ).toThrow('Production project ID');
    expect(() =>
      assertTestTarget({ projectId: PRODUCTION_PROJECT_ID, databaseId: TEST_DATABASE_ID })
    ).toThrow('Production project ID');
    expect(() =>
      assertTestTarget({ projectId: 'other_project', databaseId: TEST_DATABASE_ID })
    ).toThrow('Expected test project ID');
    expect(() =>
      assertTestTarget({ projectId: TEST_PROJECT_ID, databaseId: 'akhar-main' })
    ).toThrow('Expected test database ID');
    expect(() =>
      assertTestTarget({ projectId: TEST_PROJECT_ID, databaseId: TEST_DATABASE_ID })
    ).not.toThrow();
  });

  it('dry-run performs zero writes while reporting accurate counts', async () => {
    const tables = createMockTables({
      projects: [
        { $id: 'p1', ownerId: 'user_a', $permissions: [Permission.read(Role.user('user_a')), Permission.update(Role.user('user_a'))] },
        { $id: 'p2', ownerId: 'user_b', $permissions: [Permission.read(Role.user('user_b'))] },
      ],
      project_chunks: [
        { $id: 'c1', ownerId: 'user_a', $permissions: [Permission.delete(Role.user('user_a'))] },
      ],
      sync_state: [{ $id: 's1', deviceId: 'dev_a', $permissions: [] }],
    });

    const summary = await migrateRowPermissions({
      tables,
      projectId: TEST_PROJECT_ID,
      databaseId: TEST_DATABASE_ID,
      apply: false,
      log: () => {},
    });

    expect(tables.updateCalls).toBe(0);
    expect(tables.deleteCalls).toBe(0);
    expect(tables.syncStateTouches).toBe(0);
    expect(summary.totals).toEqual({
      inspected: 3,
      alreadyCorrect: 1,
      changed: 2,
      skipped: 0,
      failed: 0,
    });
    // Original permissions untouched in dry-run
    expect(tables.store.projects.get('p1').$permissions).toHaveLength(2);
  });

  it('normalizes legacy permissions to owner-read-only, is idempotent, and never touches sync_state', async () => {
    const tables = createMockTables({
      projects: [
        {
          $id: 'p1',
          ownerId: 'user_a',
          title: 'Keep Me',
          $permissions: [
            Permission.read(Role.user('user_a')),
            Permission.update(Role.user('user_a')),
            Permission.delete(Role.user('user_a')),
          ],
        },
        {
          $id: 'p2',
          ownerId: 'user_b',
          title: 'Already Clean',
          $permissions: [Permission.read(Role.user('user_b'))],
        },
      ],
      project_chunks: [
        {
          $id: 'c1',
          ownerId: 'user_a',
          chunkData: 'payload',
          $permissions: [Permission.read(Role.user('user_a')), Permission.update(Role.user('user_a'))],
        },
      ],
      sync_state: [{ $id: 's1', deviceId: 'dev_a', $permissions: [] }],
    });

    const run1 = await migrateRowPermissions({
      tables,
      projectId: TEST_PROJECT_ID,
      databaseId: TEST_DATABASE_ID,
      apply: true,
      log: () => {},
    });

    expect(run1.totals).toEqual({
      inspected: 3,
      alreadyCorrect: 1,
      changed: 2,
      skipped: 0,
      failed: 0,
    });
    expect(tables.updateCalls).toBe(2);
    expect(tables.deleteCalls).toBe(0);
    expect(tables.syncStateTouches).toBe(0);
    expect(tables.store.projects.get('p1').$permissions).toEqual([Permission.read(Role.user('user_a'))]);
    expect(tables.store.projects.get('p1').title).toBe('Keep Me');
    expect(tables.store.project_chunks.get('c1').$permissions).toEqual([Permission.read(Role.user('user_a'))]);
    expect(tables.store.project_chunks.get('c1').chunkData).toBe('payload');

    // Idempotent rerun performs zero additional updates
    const run2 = await migrateRowPermissions({
      tables,
      projectId: TEST_PROJECT_ID,
      databaseId: TEST_DATABASE_ID,
      apply: true,
      log: () => {},
    });
    expect(run2.totals).toEqual({
      inspected: 3,
      alreadyCorrect: 3,
      changed: 0,
      skipped: 0,
      failed: 0,
    });
    expect(tables.updateCalls).toBe(2);
  });

  it('quarantines missing, null, empty, and invalid ownerId rows without guessing or deleting', async () => {
    const tables = createMockTables({
      projects: [
        { $id: 'p_missing', $permissions: [Permission.update(Role.users())] },
        { $id: 'p_null', ownerId: null, $permissions: [Permission.update(Role.users())] },
        { $id: 'p_empty', ownerId: '', $permissions: [Permission.update(Role.users())] },
        { $id: 'p_invalid', ownerId: 'bad user id', $permissions: [Permission.update(Role.users())] },
        { $id: 'p_nonstring', ownerId: 12345, $permissions: [Permission.update(Role.users())] },
      ],
      project_chunks: [
        { $id: 'c_null', ownerId: null, $permissions: [] },
      ],
    });

    const res = await migrateRowPermissions({
      tables,
      projectId: TEST_PROJECT_ID,
      databaseId: TEST_DATABASE_ID,
      apply: true,
      log: () => {},
    });

    expect(res.totals).toEqual({
      inspected: 6,
      alreadyCorrect: 0,
      changed: 0,
      skipped: 6,
      failed: 0,
    });
    expect(tables.updateCalls).toBe(0);
    expect(tables.deleteCalls).toBe(0);
    expect(res.quarantined).toHaveLength(6);
    expect(tables.store.projects.size).toBe(5);
    expect(tables.store.project_chunks.size).toBe(1);
  });

  it('paginates across >100 rows and multiple pages accurately', async () => {
    const manyChunks = Array.from({ length: 125 }, (_, i) => ({
      $id: `ck_${String(i).padStart(3, '0')}`,
      ownerId: 'user_a',
      $permissions: [Permission.read(Role.user('user_a')), Permission.update(Role.user('user_a'))],
    }));
    const tables = createMockTables({
      projects: [
        { $id: 'p_001', ownerId: 'user_a', $permissions: [] },
      ],
      project_chunks: manyChunks,
    });

    const res = await migrateRowPermissions({
      tables,
      projectId: TEST_PROJECT_ID,
      databaseId: TEST_DATABASE_ID,
      apply: true,
      pageSize: 50,
      log: () => {},
    });

    expect(res.totals).toEqual({
      inspected: 126,
      alreadyCorrect: 0,
      changed: 126,
      skipped: 0,
      failed: 0,
    });
    for (const chunk of tables.store.project_chunks.values()) {
      expect(chunk.$permissions).toEqual([Permission.read(Role.user('user_a'))]);
    }
  });

  it('aborts on duplicate row IDs and on API failure during pagination', async () => {
    const dupTables = {
      async listRows() {
        return {
          total: 2,
          rows: [
            { $id: 'dup_1', ownerId: 'user_a', $permissions: [] },
            { $id: 'dup_1', ownerId: 'user_a', $permissions: [] },
          ],
        };
      },
      async updateRow() {
        return {};
      },
    };

    await expect(
      migrateRowPermissions({
        tables: dupTables,
        projectId: TEST_PROJECT_ID,
        databaseId: TEST_DATABASE_ID,
        apply: true,
        log: () => {},
      })
    ).rejects.toThrow('Duplicate row ID detected');

    let calls = 0;
    const errTables = {
      async listRows() {
        calls++;
        if (calls === 2) {
          throw new Error('Appwrite 503 Service Unavailable');
        }
        return {
          total: 2,
          rows: [{ $id: 'r1', ownerId: 'user_a', $permissions: [Permission.read(Role.user('user_a'))] }],
        };
      },
      async updateRow() {
        return {};
      },
    };

    await expect(
      migrateRowPermissions({
        tables: errTables,
        projectId: TEST_PROJECT_ID,
        databaseId: TEST_DATABASE_ID,
        apply: true,
        pageSize: 1,
        log: () => {},
      })
    ).rejects.toThrow('503 Service Unavailable');
  });

  it('reports empty table total=0 separately from inspected and aborts if total > 0 with 0 rows returned', async () => {
    const emptyTables = createMockTables({ projects: [], project_chunks: [] });
    const emptySummary = await migrateRowPermissions({
      tables: emptyTables,
      projectId: TEST_PROJECT_ID,
      databaseId: TEST_DATABASE_ID,
      apply: false,
      log: () => {},
    });
    expect(emptySummary.tables.projects.total).toBe(0);
    expect(emptySummary.tables.projects.emptyConfirmed).toBe(true);
    expect(emptySummary.tables.projects.inspected).toBe(0);
    expect(emptySummary.tables.project_chunks.total).toBe(0);
    expect(emptySummary.tables.project_chunks.emptyConfirmed).toBe(true);

    const anomalousTables = {
      async listRows() {
        return { total: 5, rows: [] };
      },
      async updateRow() {
        return {};
      },
    };
    await expect(
      migrateRowPermissions({
        tables: anomalousTables,
        projectId: TEST_PROJECT_ID,
        databaseId: TEST_DATABASE_ID,
        apply: false,
        log: () => {},
      })
    ).rejects.toThrow('Pagination anomaly');
  });
});

describe('Phase 5.2.3B.1: Provisioning Mode Separation (--schema-only & --permissions-only)', () => {
  function createProvisionMock() {
    const calls: string[] = [];
    const tablePerms: Record<string, string[]> = {
      projects: [Permission.create(Role.users())],
      project_chunks: [Permission.create(Role.users())],
      sync_state: [],
      project_members: [],
    };
    const report: Record<string, any> = {
      projects: { exists: true, table: { name: 'Projects', rowSecurity: true, $permissions: tablePerms.projects }, columns: [{ key: 'ownerId' }, { key: 'title' }, { key: 'description' }, { key: 'contentUpdatedAt' }, { key: 'isArchived' }, { key: 'cloudRevision' }, { key: 'headChecksum' }, { key: 'totalChunks' }, { key: 'fenceEpoch' }], indexes: [{ key: 'owner_lookup' }] },
      project_chunks: { exists: true, table: { name: 'Project Chunks', rowSecurity: true, $permissions: tablePerms.project_chunks }, columns: [{ key: 'ownerId' }, { key: 'projectId' }, { key: 'cloudRevision' }, { key: 'chunkIndex' }, { key: 'totalChunks' }, { key: 'chunkData' }, { key: 'checksum' }, { key: 'createdAt' }], indexes: [{ key: 'chunk_unique_idx' }, { key: 'chunk_owner_idx' }] },
      sync_state: { exists: true, table: { name: 'Sync State', rowSecurity: true, $permissions: tablePerms.sync_state }, columns: [{ key: 'projectId' }, { key: 'userId' }, { key: 'deviceId' }, { key: 'lastSyncedRevision' }, { key: 'lastSyncedAt' }, { key: 'fenceEpoch' }], indexes: [{ key: 'user_device_lookup' }, { key: 'unique_device_project' }] },
      project_members: { exists: true, table: { name: 'Project Members', rowSecurity: true, $permissions: tablePerms.project_members }, columns: [{ key: 'projectId' }, { key: 'userId' }, { key: 'role' }, { key: 'status' }, { key: 'invitedBy' }], indexes: [{ key: 'user_lookup' }, { key: 'project_lookup' }, { key: 'unique_project_member' }] },
    };

    const tables = {
      calls,
      tablePerms,
      async updateTable({ tableId, permissions, rowSecurity }: any) {
        calls.push(`updateTable:${tableId}`);
        tablePerms[tableId] = permissions;
        report[tableId].table.$permissions = permissions;
        report[tableId].table.rowSecurity = rowSecurity;
      },
      async createVarcharColumn({ tableId, key }: any) {
        calls.push(`createVarchar:${tableId}.${key}`);
        report[tableId].columns.push({ key });
      },
      async createIntegerColumn({ tableId, key }: any) {
        calls.push(`createInteger:${tableId}.${key}`);
        report[tableId].columns.push({ key });
      },
      async createIndex({ tableId, key }: any) {
        calls.push(`createIndex:${tableId}.${key}`);
        report[tableId].indexes.push({ key });
      },
    };
    return { tables, report };
  }

  it('rejects invalid flag combinations and production project ID in test mode', () => {
    expect(() => parseProvisionFlags(['node', 's', '--schema-only', '--permissions-only'])).toThrow('INVALID FLAGS');
    expect(() => assertProvisionTarget({ isTestMode: true, projectId: PRODUCTION_PROJECT_ID })).toThrow('SAFETY ABORT');
    expect(() => assertProvisionTarget({ isTestMode: true, projectId: TEST_PROJECT_ID })).not.toThrow();
  });

  it('--schema-only adds missing columns without changing permissions and is idempotent', async () => {
    const { tables, report } = createProvisionMock();
    const plan1 = buildPlan(true, report, { schemaOnly: true, databaseId: TEST_DATABASE_ID });
    expect(plan1.some((p: string) => p.includes('UPDATE PERMISSIONS'))).toBe(false);
    expect(plan1.some((p: string) => p.includes('sync_state.headChecksum'))).toBe(true);
    expect(plan1.some((p: string) => p.includes('sync_state.totalChunks'))).toBe(true);

    await applyProvisionPlan({ tables, databaseId: TEST_DATABASE_ID, dbExists: true, report, schemaOnly: true, log: () => {} });
    expect(tables.calls).toEqual(['createVarchar:sync_state.headChecksum', 'createInteger:sync_state.totalChunks']);
    expect(tables.tablePerms.projects).toEqual([Permission.create(Role.users())]);
    expect(tables.tablePerms.project_chunks).toEqual([Permission.create(Role.users())]);

    // Idempotent rerun
    await applyProvisionPlan({ tables, databaseId: TEST_DATABASE_ID, dbExists: true, report, schemaOnly: true, log: () => {} });
    expect(tables.calls).toHaveLength(2);
  });

  it('--permissions-only updates table permissions to [] with rowSecurity=true without changing schema and is idempotent', async () => {
    const { tables, report } = createProvisionMock();
    const plan1 = buildPlan(true, report, { permissionsOnly: true, databaseId: TEST_DATABASE_ID });
    expect(plan1.some((p: string) => p.includes('ADD COLUMN'))).toBe(false);
    expect(plan1.some((p: string) => p.includes('UPDATE PERMISSIONS on akhar-test.projects'))).toBe(true);
    expect(plan1.some((p: string) => p.includes('UPDATE PERMISSIONS on akhar-test.project_chunks'))).toBe(true);

    await applyProvisionPlan({ tables, databaseId: TEST_DATABASE_ID, dbExists: true, report, permissionsOnly: true, log: () => {} });
    expect(tables.calls).toEqual(['updateTable:projects', 'updateTable:project_chunks']);
    for (const t of TARGET_TABLES) {
      expect(tables.tablePerms[t]).toEqual([]);
      expect(report[t].table.rowSecurity).toBe(true);
    }

    // Idempotent rerun
    await applyProvisionPlan({ tables, databaseId: TEST_DATABASE_ID, dbExists: true, report, permissionsOnly: true, log: () => {} });
    expect(tables.calls).toHaveLength(2);
  });
});
