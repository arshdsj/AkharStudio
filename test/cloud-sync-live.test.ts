/**
 * cloud-sync-live.test.ts - Opt-in Live Appwrite Cloud Integration & Function Concurrency Suite
 *
 * Targets ONLY the isolated test project (6b084aac001611494b41) and test database (akhar-test).
 * Explicitly aborts if production Project ID (6b07d492000e1f198c79) or Database ID (akhar-main)
 * is configured.
 *
 * To run:
 *   RUN_LIVE_APPWRITE_TESTS=true \
 *   VITE_APPWRITE_PROJECT_ID=6b084aac001611494b41 \
 *   AKHAR_DATABASE_ID=akhar-test \
 *   APPWRITE_TEST_USER_A_EMAIL="..." \
 *   APPWRITE_TEST_USER_A_PASSWORD="..." \
 *   APPWRITE_TEST_USER_B_EMAIL="..." \
 *   APPWRITE_TEST_USER_B_PASSWORD="..." \
 *   npx vitest run test/cloud-sync-live.test.ts
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { Client, TablesDB, Functions, Permission, Role } from 'node-appwrite';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import {
  AppwriteSyncManager,
  chunkRowId,
  commitTokenRowId,
  deviceSyncRowId,
} from '../src/main/cloud/AppwriteSyncManager';
import { createProjectSnapshot, chunkSnapshot } from '../src/main/cloud/ProjectSnapshotManager';

// Mock Electron safeStorage for headless test environment
vi.mock('electron', () => {
  return {
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (str: string) => Buffer.from(`LIVE_TEST_ENC:${str}`, 'utf8'),
      decryptString: (buf: Buffer) => {
        const text = buf.toString('utf8');
        return text.replace(/^LIVE_TEST_ENC:/, '');
      },
    },
  };
});

const PRODUCTION_PROJECT_ID = '6b07d492000e1f198c79';
const PRODUCTION_DATABASE_ID = 'akhar-main';
const EXPECTED_TEST_PROJECT_ID = '6b084aac001611494b41';
const EXPECTED_TEST_DATABASE_ID = 'akhar-test';

const isLiveTestRequested = process.env.RUN_LIVE_APPWRITE_TESTS === 'true';

function validateTestTargetEnvironment() {
  const endpoint = process.env.VITE_APPWRITE_ENDPOINT || 'https://sgp.cloud.appwrite.io/v1';
  const projectId = process.env.VITE_APPWRITE_PROJECT_ID;
  const databaseId = process.env.AKHAR_DATABASE_ID;
  const gatekeeperFunctionId = process.env.AKHAR_GATEKEEPER_FUNCTION_ID || 'commit-gatekeeper';

  if (!projectId || !databaseId) {
    throw new Error(
      'SAFETY ABORT: Both VITE_APPWRITE_PROJECT_ID and AKHAR_DATABASE_ID must be explicitly set for live tests.'
    );
  }
  if (projectId === PRODUCTION_PROJECT_ID || databaseId === PRODUCTION_DATABASE_ID) {
    throw new Error(
      `SAFETY ABORT: Live tests must NEVER target production (${PRODUCTION_PROJECT_ID} / ${PRODUCTION_DATABASE_ID}).`
    );
  }
  if (projectId !== EXPECTED_TEST_PROJECT_ID || databaseId !== EXPECTED_TEST_DATABASE_ID) {
    throw new Error(
      `SAFETY ABORT: Expected test target ${EXPECTED_TEST_PROJECT_ID} / ${EXPECTED_TEST_DATABASE_ID}, got ${projectId} / ${databaseId}.`
    );
  }
  return { endpoint, projectId, databaseId, gatekeeperFunctionId };
}

interface TrackedRows {
  projects: Set<string>;
  project_chunks: Set<string>;
  sync_state: Set<string>;
}

function createTrackedRows(): TrackedRows {
  return {
    projects: new Set<string>(),
    project_chunks: new Set<string>(),
    sync_state: new Set<string>(),
  };
}

async function cleanupTrackedRows(
  databaseId: string,
  tracked: TrackedRows,
  ownerTables?: TablesDB,
  adminTables?: TablesDB | null
) {
  const failures: string[] = [];
  const tablesClient = adminTables || ownerTables;

  const deleteExactRow = async (client: TablesDB, tableId: string, rowId: string) => {
    try {
      await client.deleteRow({ databaseId, tableId, rowId });
    } catch (err: any) {
      if (err?.code === 404 || err?.status === 404) {
        return; // Expected if row was never created or already deleted
      }
      failures.push(`${tableId}/${rowId}: ${err?.message || String(err)}`);
    }
  };

  if (!tablesClient) {
    if (tracked.project_chunks.size > 0 || tracked.projects.size > 0 || tracked.sync_state.size > 0) {
      failures.push('No TablesDB client available to clean up tracked rows.');
    }
  } else {
    for (const rowId of tracked.project_chunks) {
      await deleteExactRow(tablesClient, 'project_chunks', rowId);
    }
    for (const rowId of tracked.projects) {
      await deleteExactRow(tablesClient, 'projects', rowId);
    }
  }

  // sync_state requires dedicated APPWRITE_CLEANUP_API_KEY (permissions=[] for clients)
  if (tracked.sync_state.size > 0) {
    if (!adminTables) {
      failures.push(
        `APPWRITE_CLEANUP_API_KEY unavailable: ${tracked.sync_state.size} protected sync_state row(s) could not be deleted (${[...tracked.sync_state].join(', ')}).`
      );
    } else {
      for (const rowId of tracked.sync_state) {
        await deleteExactRow(adminTables, 'sync_state', rowId);
      }
    }
  }

  if (failures.length > 0) {
    const msg = `Live test cleanup incomplete:\n  - ${failures.join('\n  - ')}`;
    console.error(msg);
    throw new Error(msg);
  }
}

async function invokeGatekeeper(
  cloudManager: AppwriteCloudManager,
  functionId: string,
  payload: Record<string, any>
): Promise<{ statusCode: number; body: any }> {
  const functions = new Functions(cloudManager.getClient());
  const exec = await functions.createExecution({
    functionId,
    body: JSON.stringify(payload),
    async: false,
  });
  let body: any = {};
  try {
    body = exec.responseBody ? JSON.parse(exec.responseBody) : {};
  } catch {
    body = { raw: exec.responseBody };
  }
  return { statusCode: exec.responseStatusCode, body };
}

function makeTestProject(projectId: string, title: string) {
  return {
    schemaVersion: 1,
    id: projectId,
    title,
    metadata: { author: 'Live E2E Tester' },
    settings: {},
    activeDraftId: 'draft_main',
    drafts: [
      {
        id: 'draft_main',
        name: 'Main Draft',
        isMain: true,
        blocks: [
          { id: 'b1', type: 'scene_heading', text: 'ਦ੍ਰਿਸ਼ ੧: ਪਿੰਡ ਦੀ ਸੱਥ - ਸ਼ਾਮ' },
          { id: 'b2', type: 'action', text: 'A tractor passes through golden mustard fields. 🚜🌾' },
        ],
      },
    ],
    revision: 1,
    lastSavedRevision: 1,
  };
}

(isLiveTestRequested ? describe : describe.skip)('Live Appwrite Cloud Synchronisation & Security Audit (akhar-test)', () => {
  const { endpoint, projectId, databaseId, gatekeeperFunctionId } = isLiveTestRequested
    ? validateTestTargetEnvironment()
    : { endpoint: '', projectId: '', databaseId: '', gatekeeperFunctionId: 'commit-gatekeeper' };

  // Use dedicated APPWRITE_CLEANUP_API_KEY only (do not fall back to audit or provisioning keys)
  const adminCleanupKey = process.env.APPWRITE_CLEANUP_API_KEY || '';
  const adminTables =
    isLiveTestRequested && adminCleanupKey
      ? new TablesDB(new Client().setEndpoint(endpoint).setProject(projectId).setKey(adminCleanupKey))
      : null;

  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-sync-live-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  async function authenticateAccount(subDir: string, email?: string, password?: string) {
    if (!email || !password) {
      throw new Error(
        'Missing pre-created live test account credentials (APPWRITE_TEST_USER_A_EMAIL/PASSWORD and APPWRITE_TEST_USER_B_EMAIL/PASSWORD).'
      );
    }
    const dir = path.join(tempDir, subDir);
    fs.mkdirSync(dir, { recursive: true });
    const manager = new AppwriteCloudManager(dir);
    const loginRes = await manager.login({ email, password });
    expect(loginRes.success).toBe(true);
    expect(loginRes.user).toBeDefined();
    return { manager, dir, user: loginRes.user! };
  }

  it('verifies live endpoint connectivity and akhar-test TablesDB schema', async () => {
    const client = new Client().setEndpoint(endpoint).setProject(projectId);
    const pingRes = await client.ping();
    expect(pingRes).toBeDefined();

    const tables = new TablesDB(client);
    for (const tableId of ['projects', 'project_chunks', 'sync_state', 'project_members']) {
      const rows = await tables.listRows({ databaseId, tableId });
      expect(rows).toHaveProperty('total');
      expect(rows).toHaveProperty('rows');
    }
  });

  it('verifies cross-account isolation on direct TablesDB and commit-gatekeeper Function', async () => {
    const accA = await authenticateAccount('iso-a', process.env.APPWRITE_TEST_USER_A_EMAIL, process.env.APPWRITE_TEST_USER_A_PASSWORD);
    const accB = await authenticateAccount('iso-b', process.env.APPWRITE_TEST_USER_B_EMAIL, process.env.APPWRITE_TEST_USER_B_PASSWORD);
    expect(accA.user.id).not.toBe(accB.user.id);

    const tablesA = accA.manager.getTablesDB();
    const tablesB = accB.manager.getTablesDB();
    const tracked = createTrackedRows();
    const testProjId = `proj_live_iso_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    try {
      const ownerPerms = [
        Permission.read(Role.user(accA.user.id)),
        Permission.update(Role.user(accA.user.id)),
        Permission.delete(Role.user(accA.user.id)),
      ];

      tracked.projects.add(testProjId);
      await tablesA.createRow({
        databaseId,
        tableId: 'projects',
        rowId: testProjId,
        data: {
          ownerId: accA.user.id,
          title: 'Account A Private Project',
          description: '',
          contentUpdatedAt: new Date().toISOString(),
          isArchived: false,
          cloudRevision: 1,
        },
        permissions: ownerPerms,
      });

      const chunkId = chunkRowId(testProjId, 1, 0);
      tracked.project_chunks.add(chunkId);
      await tablesA.createRow({
        databaseId,
        tableId: 'project_chunks',
        rowId: chunkId,
        data: {
          ownerId: accA.user.id,
          projectId: testProjId,
          cloudRevision: 1,
          chunkIndex: 0,
          totalChunks: 1,
          chunkData: '{"secret":"accountA"}',
          checksum: 'a'.repeat(64),
          createdAt: new Date().toISOString(),
        },
        permissions: ownerPerms,
      });

      // Direct TablesDB isolation: Account B cannot read, update, or delete Account A's project or chunks
      await expect(tablesB.getRow({ databaseId, tableId: 'projects', rowId: testProjId })).rejects.toThrow();
      await expect(tablesB.updateRow({ databaseId, tableId: 'projects', rowId: testProjId, data: { title: 'Hijacked' } })).rejects.toThrow();
      await expect(tablesB.deleteRow({ databaseId, tableId: 'projects', rowId: testProjId })).rejects.toThrow();
      await expect(tablesB.getRow({ databaseId, tableId: 'project_chunks', rowId: chunkId })).rejects.toThrow();

      // Ordinary client cannot write directly to sync_state
      await expect(
        tablesA.createRow({
          databaseId,
          tableId: 'sync_state',
          rowId: `forged_${testProjId}`,
          data: {
            projectId: testProjId,
            userId: accA.user.id,
            deviceId: 'forged_dev',
            lastSyncedRevision: 1,
            lastSyncedAt: new Date().toISOString(),
          },
        })
      ).rejects.toThrow();

      // Function isolation: Account B cannot acquire lease or forge userId on Account A's project
      const hijackRes = await invokeGatekeeper(accB.manager, gatekeeperFunctionId, {
        action: 'acquire_lease',
        projectId: testProjId,
        deviceId: 'dev_b',
        expectedBaseRevision: 1,
        targetRevision: 2,
      });
      expect(hijackRes.statusCode).toBe(403);
      expect(hijackRes.body.code).toBe('forbidden');

      const forgedRes = await invokeGatekeeper(accB.manager, gatekeeperFunctionId, {
        action: 'acquire_lease',
        projectId: testProjId,
        deviceId: 'dev_b',
        userId: accA.user.id,
        expectedBaseRevision: 1,
        targetRevision: 2,
      });
      expect(forgedRes.statusCode).toBe(403);
      expect(forgedRes.body.code).toBe('identity_mismatch');
    } finally {
      await cleanupTrackedRows(databaseId, tracked, tablesA, adminTables);
      await accA.manager.logout();
      await accB.manager.logout();
    }
  }, 30_000);

  it('executes live two-device snapshot upload, download, reconstruction, and Gurmukhi integrity', async () => {
    const devA = await authenticateAccount('e2e-dev-a', process.env.APPWRITE_TEST_USER_A_EMAIL, process.env.APPWRITE_TEST_USER_A_PASSWORD);
    const devB = await authenticateAccount('e2e-dev-b', process.env.APPWRITE_TEST_USER_A_EMAIL, process.env.APPWRITE_TEST_USER_A_PASSWORD);

    const dbA = new DatabaseManager(path.join(devA.dir, 'db'));
    const dbB = new DatabaseManager(path.join(devB.dir, 'db'));
    const syncA = new AppwriteSyncManager({ dbManager: dbA, cloudManager: devA.manager, databaseId });
    const syncB = new AppwriteSyncManager({ dbManager: dbB, cloudManager: devB.manager, databaseId });
    expect(syncA.getDeviceId()).not.toBe(syncB.getDeviceId());

    const tracked = createTrackedRows();
    const projId = `proj_live_sync_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const project = makeTestProject(projId, 'Live Gurmukhi Screenplay 🎬');

    try {
      dbA.createProject(project as any);
      tracked.projects.add(projId);
      tracked.project_chunks.add(chunkRowId(projId, 1, 0));
      tracked.sync_state.add(commitTokenRowId(projId, 1, 1));
      tracked.sync_state.add(commitTokenRowId(projId, 1, 2));
      tracked.sync_state.add(deviceSyncRowId(syncA.getDeviceId(), projId));

      const upA = await syncA.uploadProjectSnapshot(project as any);
      expect(upA, `uploadProjectSnapshot failed: ${upA.error}`).toMatchObject({ success: true });

      const dlB = await syncB.downloadProjectSnapshot(projId);
      expect(dlB, `downloadProjectSnapshot failed: ${dlB.error}`).toMatchObject({ success: true });

      const projOnB = dbB.getProject(projId);
      expect(projOnB).toBeDefined();
      expect(projOnB!.title).toBe(project.title);
      expect(projOnB!.drafts[0].blocks[0].text).toBe('ਦ੍ਰਿਸ਼ ੧: ਪਿੰਡ ਦੀ ਸੱਥ - ਸ਼ਾਮ');
      expect(projOnB!.drafts[0].blocks[1].text).toContain('🚜🌾');
    } finally {
      await cleanupTrackedRows(databaseId, tracked, devA.manager.getTablesDB(), adminTables);
      dbA.close();
      dbB.close();
      await devA.manager.logout();
      await devB.manager.logout();
    }
  }, 30_000);

  it('executes live commit-gatekeeper concurrency & transaction scenarios (A, B, C, D, E, G)', async () => {
    const devA = await authenticateAccount('gk-dev-a', process.env.APPWRITE_TEST_USER_A_EMAIL, process.env.APPWRITE_TEST_USER_A_PASSWORD);
    const devB = await authenticateAccount('gk-dev-b', process.env.APPWRITE_TEST_USER_A_EMAIL, process.env.APPWRITE_TEST_USER_A_PASSWORD);
    const tablesA = devA.manager.getTablesDB();
    const tracked = createTrackedRows();
    const projId = `proj_live_gk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const ownerPerms = [
      Permission.read(Role.user(devA.user.id)),
      Permission.update(Role.user(devA.user.id)),
      Permission.delete(Role.user(devA.user.id)),
    ];

    try {
      // Seed r1 via gatekeeper
      const projR1 = makeTestProject(projId, 'Live Gatekeeper R1');
      const snapR1 = createProjectSnapshot(projR1 as any);
      const chunksR1 = chunkSnapshot(snapR1, 32768, devA.user.id);

      tracked.projects.add(projId);
      tracked.sync_state.add(commitTokenRowId(projId, 1, 1));
      tracked.sync_state.add(commitTokenRowId(projId, 1, 2));
      tracked.sync_state.add(deviceSyncRowId('dev_a', projId));
      tracked.sync_state.add(deviceSyncRowId('dev_b', projId));

      const leaseR1 = await invokeGatekeeper(devA.manager, gatekeeperFunctionId, {
        action: 'acquire_lease',
        projectId: projId,
        deviceId: 'dev_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
      });
      expect(leaseR1.statusCode).toBe(200);

      for (const c of chunksR1) {
        const cId = chunkRowId(projId, 1, c.chunkIndex);
        tracked.project_chunks.add(cId);
        await tablesA.createRow({
          databaseId,
          tableId: 'project_chunks',
          rowId: cId,
          data: {
            ownerId: devA.user.id,
            projectId: projId,
            cloudRevision: 1,
            chunkIndex: c.chunkIndex,
            totalChunks: c.totalChunks,
            chunkData: c.chunkData,
            checksum: c.checksum,
            createdAt: new Date().toISOString(),
          },
          permissions: ownerPerms,
        });
      }

      const pubR1 = await invokeGatekeeper(devA.manager, gatekeeperFunctionId, {
        action: 'publish',
        projectId: projId,
        deviceId: 'dev_a',
        expectedBaseRevision: 0,
        targetRevision: 1,
        fenceEpoch: leaseR1.body.fenceEpoch,
        headChecksum: snapR1.checksum,
        totalChunks: chunksR1.length,
        title: projR1.title,
      });
      expect(pubR1.statusCode).toBe(200);

      // Scenario A: Simultaneous lease acquisition for r2
      tracked.sync_state.add(commitTokenRowId(projId, 2, 1));
      const [acqA, acqB] = await Promise.all([
        invokeGatekeeper(devA.manager, gatekeeperFunctionId, {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'dev_a',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
        invokeGatekeeper(devB.manager, gatekeeperFunctionId, {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'dev_b',
          expectedBaseRevision: 1,
          targetRevision: 2,
        }),
      ]);
      expect([acqA.statusCode, acqB.statusCode].sort()).toEqual([200, 409]);

      // Scenario E: Incomplete chunks cannot publish
      const incompleteRes = await invokeGatekeeper(devA.manager, gatekeeperFunctionId, {
        action: 'publish',
        projectId: projId,
        deviceId: acqA.statusCode === 200 ? 'dev_a' : 'dev_b',
        expectedBaseRevision: 1,
        targetRevision: 2,
        fenceEpoch: 1,
        headChecksum: 'c'.repeat(64),
        totalChunks: 2,
        title: 'Incomplete',
      });
      expect(incompleteRes.statusCode).toBe(409);
      expect(incompleteRes.body.code).toBe('incomplete_chunks');

      // Scenario B: Simultaneous takeover from e1 -> e2
      tracked.sync_state.add(commitTokenRowId(projId, 2, 2));
      const [takeB, takeC] = await Promise.all([
        invokeGatekeeper(devB.manager, gatekeeperFunctionId, {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'dev_b_rec',
          expectedBaseRevision: 1,
          targetRevision: 2,
          takeover: true,
          expectedEpoch: 1,
        }),
        invokeGatekeeper(devA.manager, gatekeeperFunctionId, {
          action: 'acquire_lease',
          projectId: projId,
          deviceId: 'dev_c_rec',
          expectedBaseRevision: 1,
          targetRevision: 2,
          takeover: true,
          expectedEpoch: 1,
        }),
      ]);
      expect([takeB.statusCode, takeC.statusCode].sort()).toEqual([200, 409]);
      const winnerDev = takeB.statusCode === 200 ? 'dev_b_rec' : 'dev_c_rec';

      // Scenario C & D & G: Upload r2 chunks, publish with winning epoch 2, verify stale epoch 1 & duplicate retry rejected
      const projR2 = makeTestProject(projId, 'Live Gatekeeper R2 Winner');
      projR2.revision = 2;
      const snapR2 = createProjectSnapshot(projR2 as any);
      const chunksR2 = chunkSnapshot(snapR2, 32768, devA.user.id);
      tracked.sync_state.add(commitTokenRowId(projId, 2, 3));
      tracked.sync_state.add(deviceSyncRowId(winnerDev, projId));

      for (const c of chunksR2) {
        const cId = chunkRowId(projId, 2, c.chunkIndex);
        tracked.project_chunks.add(cId);
        await tablesA.createRow({
          databaseId,
          tableId: 'project_chunks',
          rowId: cId,
          data: {
            ownerId: devA.user.id,
            projectId: projId,
            cloudRevision: 2,
            chunkIndex: c.chunkIndex,
            totalChunks: c.totalChunks,
            chunkData: c.chunkData,
            checksum: c.checksum,
            createdAt: new Date().toISOString(),
          },
          permissions: ownerPerms,
        });
      }

      // Stale epoch 1 cannot publish
      const stalePub = await invokeGatekeeper(devA.manager, gatekeeperFunctionId, {
        action: 'publish',
        projectId: projId,
        deviceId: acqA.statusCode === 200 ? 'dev_a' : 'dev_b',
        expectedBaseRevision: 1,
        targetRevision: 2,
        fenceEpoch: 1,
        headChecksum: snapR2.checksum,
        totalChunks: chunksR2.length,
        title: 'Stale E1',
      });
      expect(stalePub.statusCode).toBe(409);

      // Simultaneous publication with winning epoch 2 -> only 1 succeeds
      const [pub2a, pub2b] = await Promise.all([
        invokeGatekeeper(devB.manager, gatekeeperFunctionId, {
          action: 'publish',
          projectId: projId,
          deviceId: winnerDev,
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 2,
          headChecksum: snapR2.checksum,
          totalChunks: chunksR2.length,
          title: projR2.title,
        }),
        invokeGatekeeper(devB.manager, gatekeeperFunctionId, {
          action: 'publish',
          projectId: projId,
          deviceId: winnerDev,
          expectedBaseRevision: 1,
          targetRevision: 2,
          fenceEpoch: 2,
          headChecksum: snapR2.checksum,
          totalChunks: chunksR2.length,
          title: projR2.title,
        }),
      ]);
      expect([pub2a.statusCode, pub2b.statusCode].sort()).toEqual([200, 409]);

      // Scenario G: Duplicate retry after publication is rejected
      const dupRetry = await invokeGatekeeper(devB.manager, gatekeeperFunctionId, {
        action: 'publish',
        projectId: projId,
        deviceId: winnerDev,
        expectedBaseRevision: 1,
        targetRevision: 2,
        fenceEpoch: 2,
        headChecksum: snapR2.checksum,
        totalChunks: chunksR2.length,
        title: projR2.title,
      });
      expect(dupRetry.statusCode).toBe(409);
      expect(dupRetry.body.code).toBe('stale_base_revision');
    } finally {
      await cleanupTrackedRows(databaseId, tracked, tablesA, adminTables);
      await devA.manager.logout();
      await devB.manager.logout();
    }
  }, 60_000);
});
