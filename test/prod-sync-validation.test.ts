/**
 * prod-sync-validation.test.ts
 *
 * Separate production validation suite targeting akhar-main (6b07d492000e1f198c79).
 * Preserves test/cloud-sync-live.test.ts completely untouched.
 *
 * Safety:
 * - Default mode is read-only (tests are skipped unless explicitly opted in).
 * - Stage 1 (Read-Only Smoke): RUN_PROD_SMOKE_TESTS=true
 * - Stage 2 (Mutating Multi-Device): RUN_PROD_MUTATING_TESTS=true AND CONFIRM_PROD_TARGET=akhar-main
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Client, Functions, TablesDB } from 'node-appwrite';
import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import {
  AppwriteSyncManager,
  chunkRowId,
  commitTokenRowId,
  deviceSyncRowId,
} from '../src/main/cloud/AppwriteSyncManager';
import { createProjectSnapshot } from '../src/main/cloud/ProjectSnapshotManager';
import {
  PROD_DATABASE_ID,
  PROD_PROJECT_ID,
  DEFAULT_LOCK_PATH,
  resolveExecutionMode,
  generateRunId,
  buildTestProjectId,
  acquireRunLock,
  releaseRunLock,
  createRunLedger,
  registerResource,
  cleanupRegisteredResources,
} from '../scripts/prod-validation-harness.mjs';

const executionMode =
  process.env.RUN_PROD_SMOKE_TESTS === 'true' || process.env.RUN_PROD_MUTATING_TESTS === 'true'
    ? resolveExecutionMode(process.env)
    : 'read-only';

const ENDPOINT = process.env.APPWRITE_ENDPOINT || 'https://sgp.cloud.appwrite.io/v1';
const FUNCTION_ID = 'commit-gatekeeper';

async function invokeGatekeeper(
  client: Client,
  payload: Record<string, unknown>
): Promise<{ statusCode: number; body: any }> {
  const functions = new Functions(client);
  const exec = await functions.createExecution({
    functionId: FUNCTION_ID,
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

(executionMode === 'smoke-readonly' || executionMode === 'mutating' ? describe : describe.skip)(
  'Stage 1 — Production Read-Only Smoke Validation (akhar-main)',
  () => {
    it('rejects missing syncProtocolVersion with HTTP 426 before any mutation', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-prod-smoke-'));
      try {
        const mgr = new AppwriteCloudManager(tmpDir);
        const login = await mgr.login({
          email: process.env.APPWRITE_PROD_TEST_USER_A_EMAIL!,
          password: process.env.APPWRITE_PROD_TEST_USER_A_PASSWORD!,
        });
        expect(login.success).toBe(true);

        const res = await invokeGatekeeper(mgr.getClient(), {
          action: 'acquire_lease',
          projectId: 'proj_prodval_smoke_nonexistent',
          deviceId: 'smoke_dev_1',
        });
        expect(res.statusCode).toBe(426);
        await mgr.logout();
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('rejects forged ownerId with HTTP 403 identity_mismatch', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-prod-smoke-'));
      try {
        const mgr = new AppwriteCloudManager(tmpDir);
        const login = await mgr.login({
          email: process.env.APPWRITE_PROD_TEST_USER_A_EMAIL!,
          password: process.env.APPWRITE_PROD_TEST_USER_A_PASSWORD!,
        });
        expect(login.success).toBe(true);

        const res = await invokeGatekeeper(mgr.getClient(), {
          syncProtocolVersion: 1,
          action: 'acquire_lease',
          projectId: 'proj_prodval_smoke_nonexistent',
          deviceId: 'smoke_dev_1',
          ownerId: 'forged_user_id',
        });
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('identity_mismatch');
        await mgr.logout();
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  }
);

(executionMode === 'mutating' ? describe : describe.skip)(
  'Stage 2 — Production Mutating Multi-Device Validation (akhar-main)',
  () => {
    const runId = generateRunId();
    const ledgerDir = path.join(os.tmpdir(), 'akhar-prodval-ledgers');
    let ledger: any;
    let ledgerPath = '';
    let cleanupTables: TablesDB;
    let userAId = '';
    let userBId = '';

    beforeAll(async () => {
      acquireRunLock(DEFAULT_LOCK_PATH, runId);
      const cleanupClient = new Client()
        .setEndpoint(ENDPOINT)
        .setProject(PROD_PROJECT_ID)
        .setKey(process.env.APPWRITE_PROD_CLEANUP_API_KEY!);
      cleanupTables = new TablesDB(cleanupClient);

      const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-prod-a-'));
      const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-prod-b-'));
      try {
        const mgrA = new AppwriteCloudManager(tmpA);
        const mgrB = new AppwriteCloudManager(tmpB);
        const loginA = await mgrA.login({
          email: process.env.APPWRITE_PROD_TEST_USER_A_EMAIL!,
          password: process.env.APPWRITE_PROD_TEST_USER_A_PASSWORD!,
        });
        const loginB = await mgrB.login({
          email: process.env.APPWRITE_PROD_TEST_USER_B_EMAIL!,
          password: process.env.APPWRITE_PROD_TEST_USER_B_PASSWORD!,
        });
        expect(loginA.success).toBe(true);
        expect(loginB.success).toBe(true);
        userAId = loginA.user!.id;
        userBId = loginB.user!.id;
        expect(userAId).not.toBe(userBId);
        await mgrA.logout();
        await mgrB.logout();
      } finally {
        fs.rmSync(tmpA, { recursive: true, force: true });
        fs.rmSync(tmpB, { recursive: true, force: true });
      }

      const created = createRunLedger({
        ledgerDir,
        runId,
        databaseId: PROD_DATABASE_ID,
        allowedOwnerIds: [userAId, userBId],
      });
      ledger = created.ledger;
      ledgerPath = created.ledgerPath;
    });

    afterAll(async () => {
      try {
        if (ledger && cleanupTables) {
          const report = await cleanupRegisteredResources({
            tables: cleanupTables,
            databaseId: PROD_DATABASE_ID,
            ledger,
            ledgerPath,
            extraSecrets: [
              process.env.APPWRITE_PROD_CLEANUP_API_KEY,
              process.env.APPWRITE_PROD_TEST_USER_A_PASSWORD,
              process.env.APPWRITE_PROD_TEST_USER_B_PASSWORD,
            ],
          });
          expect(report.incomplete).toBe(false);
        }
      } finally {
        releaseRunLock(DEFAULT_LOCK_PATH, runId);
      }
    });

    it('completes two-device upload, download, and ownership-verified cleanup', async () => {
      const projId = buildTestProjectId(runId, 'two_device_sync');
      const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-prod-deva-'));
      const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-prod-devb-'));
      const mgrA = new AppwriteCloudManager(dirA);
      const mgrB = new AppwriteCloudManager(dirB);
      const dbA = new DatabaseManager(path.join(dirA, 'db'));
      const dbB = new DatabaseManager(path.join(dirB, 'db'));

      try {
        await mgrA.login({
          email: process.env.APPWRITE_PROD_TEST_USER_A_EMAIL!,
          password: process.env.APPWRITE_PROD_TEST_USER_A_PASSWORD!,
        });
        await mgrB.login({
          email: process.env.APPWRITE_PROD_TEST_USER_A_EMAIL!,
          password: process.env.APPWRITE_PROD_TEST_USER_A_PASSWORD!,
        });

        const syncA = new AppwriteSyncManager({ dbManager: dbA, cloudManager: mgrA, databaseId: PROD_DATABASE_ID });
        const syncB = new AppwriteSyncManager({ dbManager: dbB, cloudManager: mgrB, databaseId: PROD_DATABASE_ID });

        const project = {
          schemaVersion: 1,
          id: projId,
          title: 'Prod Validation Gurmukhi Test',
          metadata: { author: 'Prod Validation' },
          settings: {},
          activeDraftId: 'draft_main',
          drafts: [
            {
              id: 'draft_main',
              name: 'Main Draft',
              isMain: true,
              blocks: [{ id: 'b1', type: 'action', text: 'ਦ੍ਰਿਸ਼ ੧: ਉਤਪਾਦਨ ਜਾਂਚ' }],
            },
          ],
          revision: 1,
          lastSavedRevision: 1,
        };
        const snap = createProjectSnapshot(project as any);
        expect(snap.checksum).toBeTruthy();

        // Persist intended resource identities BEFORE any production write
        registerResource(ledger, ledgerPath, { tableId: 'projects', rowId: projId, projectId: projId, ownerId: userAId });
        registerResource(ledger, ledgerPath, { tableId: 'project_chunks', rowId: chunkRowId(projId, 1, 0), projectId: projId, ownerId: userAId });
        registerResource(ledger, ledgerPath, { tableId: 'sync_state', rowId: commitTokenRowId(projId, 1, 1), projectId: projId, ownerId: userAId });
        registerResource(ledger, ledgerPath, { tableId: 'sync_state', rowId: commitTokenRowId(projId, 1, 2), projectId: projId, ownerId: userAId });
        registerResource(ledger, ledgerPath, { tableId: 'sync_state', rowId: deviceSyncRowId(syncA.getDeviceId(), projId), projectId: projId, ownerId: userAId });

        dbA.createProject(project as any);
        const upRes = await syncA.uploadProjectSnapshot(project as any);
        expect(upRes.success).toBe(true);

        const dlRes = await syncB.downloadProjectSnapshot(projId);
        expect(dlRes.success).toBe(true);
        expect(dbB.getProject(projId)?.title).toBe(project.title);
      } finally {
        dbA.close();
        dbB.close();
        await mgrA.logout().catch(() => {});
        await mgrB.logout().catch(() => {});
        fs.rmSync(dirA, { recursive: true, force: true });
        fs.rmSync(dirB, { recursive: true, force: true });
      }
    });
  }
);
