import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  PROD_TEST_NAMESPACE_PREFIX,
  MAX_APPWRITE_ID_LENGTH,
  computeRunTag,
  resolveExecutionMode,
  generateRunId,
  buildTestProjectId,
  assertTestProjectNamespace,
  acquireRunLock,
  releaseRunLock,
  createRunLedger,
  loadRunLedger,
  registerResource,
  buildSnapshotEnvelope,
  validateSequentialRevisionPayload,
  validateLeaseRequestPayload,
  redactSecrets,
  cleanupRegisteredResources,
} from '../scripts/prod-validation-harness.mjs';

describe('Phase 6.14H.2B — Production Validation Harness Safety & Cleanup', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-harness-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('defaults to read-only mode and requires explicit opt-in for mutating tests', () => {
    expect(resolveExecutionMode({})).toBe('read-only');

    expect(() =>
      resolveExecutionMode({ RUN_PROD_MUTATING_TESTS: 'true' })
    ).toThrow(/CONFIRM_PROD_TARGET=akhar-main/);

    expect(() =>
      resolveExecutionMode({
        RUN_PROD_MUTATING_TESTS: 'true',
        CONFIRM_PROD_TARGET: 'akhar-main',
      })
    ).toThrow(/APPWRITE_PROD_CLEANUP_API_KEY/);

    expect(
      resolveExecutionMode({
        RUN_PROD_SMOKE_TESTS: 'true',
        APPWRITE_PROD_TEST_USER_A_EMAIL: 'a@example.com',
        APPWRITE_PROD_TEST_USER_A_PASSWORD: 'pw',
      })
    ).toBe('smoke-readonly');

    expect(
      resolveExecutionMode({
        RUN_PROD_MUTATING_TESTS: 'true',
        CONFIRM_PROD_TARGET: 'akhar-main',
        APPWRITE_PROD_CLEANUP_API_KEY: 'key',
        APPWRITE_PROD_TEST_USER_A_EMAIL: 'a@example.com',
        APPWRITE_PROD_TEST_USER_A_PASSWORD: 'pw',
        APPWRITE_PROD_TEST_USER_B_EMAIL: 'b@example.com',
        APPWRITE_PROD_TEST_USER_B_PASSWORD: 'pw',
      })
    ).toBe('mutating');
  });

  it('generates valid run IDs and deterministic <=36-char proj_prodval_ project IDs', () => {
    const fixedDate = new Date('2026-12-01T18:55:00Z');
    const runId = generateRunId(fixedDate, 'a3f9');
    expect(runId).toBe('20261201T185500_a3f9');

    const projId = buildTestProjectId(runId, 'Two Device Sync!');
    expect(projId).toBe(`${PROD_TEST_NAMESPACE_PREFIX}${computeRunTag(runId)}_two_device_syn`);
    expect(projId.length).toBeLessThanOrEqual(MAX_APPWRITE_ID_LENGTH);
    expect(assertTestProjectNamespace(projId, runId)).toBe(true);

    // Supports short and long runIds while staying <= 36 chars
    const shortProj = buildTestProjectId('r1_a', 'single_proj');
    const longProj = buildTestProjectId('20261201T185500_very_long_run_id_suffix_12345', 'very_long_case_slug_name');
    expect(shortProj.length).toBeLessThanOrEqual(MAX_APPWRITE_ID_LENGTH);
    expect(longProj.length).toBeLessThanOrEqual(MAX_APPWRITE_ID_LENGTH);
    expect(assertTestProjectNamespace(shortProj, 'r1_a')).toBe(true);
    expect(assertTestProjectNamespace(longProj, '20261201T185500_very_long_run_id_suffix_12345')).toBe(true);

    // Collision resistance between different runIds
    const runA = generateRunId(fixedDate, 'aaaa');
    const runB = generateRunId(fixedDate, 'bbbb');
    expect(buildTestProjectId(runA, 'single_proj')).not.toBe(buildTestProjectId(runB, 'single_proj'));
  });

  it('rejects project IDs outside proj_prodval_, >36 chars, invalid UID chars, or mismatched runId', () => {
    expect(() => assertTestProjectNamespace('real_user_project_123')).toThrow(/SAFETY ABORT/);
    expect(() =>
      assertTestProjectNamespace('proj_prodval_20261201T134240_1104_single_proj')
    ).toThrow(/exceeds Appwrite max length/);
    expect(() => assertTestProjectNamespace('proj_prodval_bad$char')).toThrow(/invalid Appwrite UID/);
    expect(() => buildTestProjectId('bad/run', 'slug')).toThrow(/Invalid runId/);
    expect(() => buildTestProjectId('20261201T185500_a3f9', '!!!')).toThrow(/alphanumeric/);
    const projId = buildTestProjectId('20261201T185500_a3f9', 'sync');
    expect(() =>
      assertTestProjectNamespace(projId, '20261201T185500_beef')
    ).toThrow(/does not match expected runId/);
  });

  it('persists ledger before writes, recovers from disk, and handles duplicate registration', () => {
    const runId = generateRunId(new Date('2026-12-01T19:00:00Z'), '12ab');
    const projId = buildTestProjectId(runId, 'sync');
    const { ledger, ledgerPath } = createRunLedger({
      ledgerDir: tmpDir,
      runId,
      allowedOwnerIds: ['user_a'],
    });

    const first = registerResource(ledger, ledgerPath, {
      tableId: 'projects',
      rowId: projId,
      projectId: projId,
      ownerId: 'user_a',
    });
    expect(first.duplicate).toBe(false);

    // Idempotent duplicate registration
    const dup = registerResource(ledger, ledgerPath, {
      tableId: 'projects',
      rowId: projId,
      projectId: projId,
      ownerId: 'user_a',
    });
    expect(dup.duplicate).toBe(true);
    expect(ledger.resources).toHaveLength(1);

    // Conflicting duplicate registration
    expect(() =>
      registerResource(ledger, ledgerPath, {
        tableId: 'projects',
        rowId: projId,
        projectId: buildTestProjectId(runId, 'other'),
        ownerId: 'user_a',
      })
    ).toThrow(/CONFLICT/);

    // Crash recovery from disk
    const recovered = loadRunLedger(ledgerPath);
    expect(recovered.runId).toBe(runId);
    expect(recovered.resources).toHaveLength(1);
    expect(recovered.resources[0].rowId).toBe(projId);
  });

  it('enforces exclusive lockfile acquisition, concurrent-run rejection, and safe release', () => {
    const lockPath = path.join(tmpDir, 'test.lock');
    acquireRunLock(lockPath, 'run_1');
    expect(fs.existsSync(lockPath)).toBe(true);

    expect(() => acquireRunLock(lockPath, 'run_2')).toThrow(/CONCURRENT RUN REJECTED/);
    expect(() => releaseRunLock(lockPath, 'run_2')).toThrow(/belongs to run "run_1"/);

    const rel = releaseRunLock(lockPath, 'run_1');
    expect(rel.released).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('never scans tables or deletes unregistered rows, and refuses mismatched owners/namespaces/lookup errors', async () => {
    const runId = '20261201T190000_c0de';
    const validProjId = buildTestProjectId(runId, 'valid');
    const { ledger, ledgerPath } = createRunLedger({
      ledgerDir: tmpDir,
      runId,
      allowedOwnerIds: ['user_a'],
    });

    // Valid registered project row
    registerResource(ledger, ledgerPath, {
      tableId: 'projects',
      rowId: validProjId,
      projectId: validProjId,
      ownerId: 'user_a',
    });

    // Registered row whose live ownerId in DB belongs to a real user -> must be REFUSED
    const hijackedChunkId = 'chunk_hijacked';
    registerResource(ledger, ledgerPath, {
      tableId: 'project_chunks',
      rowId: hijackedChunkId,
      projectId: validProjId,
      ownerId: 'user_a',
    });

    // Registered row whose getRow fails with 500 -> must be REFUSED
    const failingRowId = 'sync_lookup_fail';
    registerResource(ledger, ledgerPath, {
      tableId: 'sync_state',
      rowId: failingRowId,
      projectId: validProjId,
      ownerId: 'user_a',
    });

    // Inject a tampered ledger entry with non-prodval namespace -> must be REFUSED
    ledger.resources.push({
      tableId: 'projects',
      rowId: 'real_user_proj',
      projectId: 'real_user_proj',
      ownerId: 'user_a',
      runId,
      status: 'registered',
    });

    const listRowsSpy = vi.fn();
    const deletedRows: string[] = [];
    const mockTables = {
      listRows: listRowsSpy,
      getRow: vi.fn(async ({ tableId, rowId }: { tableId: string; rowId: string }) => {
        if (tableId === 'projects' && rowId === validProjId) {
          return { $id: validProjId, ownerId: 'user_a' };
        }
        if (tableId === 'project_chunks' && rowId === hijackedChunkId) {
          return { $id: hijackedChunkId, projectId: validProjId, ownerId: 'REAL_USER_999' };
        }
        if (tableId === 'sync_state' && rowId === failingRowId) {
          throw new Error('500 Internal Server Error');
        }
        throw new Error('Unexpected getRow call');
      }),
      deleteRow: vi.fn(async ({ rowId }: { rowId: string }) => {
        deletedRows.push(rowId);
      }),
    };

    const report = await cleanupRegisteredResources({
      tables: mockTables,
      databaseId: 'akhar-main',
      ledger,
      ledgerPath,
    });

    // Never calls listRows (no broad table scans)
    expect(listRowsSpy).not.toHaveBeenCalled();
    // Only the verified validProjId was deleted
    expect(deletedRows).toEqual([validProjId]);
    expect(report.deletedCount).toBe(1);
    expect(report.refusedCount).toBe(3);
    expect(report.incomplete).toBe(true);
  });

  it('redacts API keys, passwords, and explicit secrets from logs and reports', () => {
    const raw =
      'Error with APPWRITE_API_KEY=standard_0123456789abcdef0123456789abcdef and PASSWORD=MySecretPass123! plus custom_tok_xyz';
    const redacted = redactSecrets(raw, ['custom_tok_xyz']);
    expect(redacted).not.toContain('standard_0123456789abcdef0123456789abcdef');
    expect(redacted).not.toContain('MySecretPass123!');
    expect(redacted).not.toContain('custom_tok_xyz');
    expect(redacted).toContain('[REDACTED]');
  });

  it('builds a valid commit-gatekeeper snapshot envelope matching sha256(project) and rejects invalid inputs', () => {
    const runId = generateRunId(new Date('2026-12-01T19:15:00Z'), 'abcd');
    const projectId = buildTestProjectId(runId, 'single_proj');
    const project = {
      schemaVersion: 1,
      id: projectId,
      title: 'Test Screenplay',
      blocks: [{ id: 'b1', type: 'action', text: 'ਦ੍ਰਿਸ਼ ੧' }],
    };
    const { headChecksum, envelope, chunkData } = buildSnapshotEnvelope({
      projectId,
      revision: 1,
      project,
    });
    expect(headChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(envelope).sort()).toEqual(['checksum', 'project', 'projectId', 'revision']);
    expect(envelope.projectId).toBe(projectId);
    expect(envelope.revision).toBe(1);
    expect(envelope.project).toEqual(project);
    expect(envelope.checksum).toBe(headChecksum);
    expect(JSON.parse(chunkData)).toEqual(envelope);

    // Must not hash the envelope itself
    expect(headChecksum).not.toBe(
      require('crypto').createHash('sha256').update(chunkData).digest('hex')
    );

    // Invalid input rejection
    expect(() => buildSnapshotEnvelope({ projectId: '', revision: 1, project })).toThrow();
    expect(() => buildSnapshotEnvelope({ projectId, revision: 0, project })).toThrow();
    expect(() => buildSnapshotEnvelope({ projectId, revision: 1.5, project })).toThrow();
    expect(() => buildSnapshotEnvelope({ projectId, revision: 1, project: null as any })).toThrow();
  });

  it('enforces sequential expectedBaseRevision and targetRevision across r1->r2 and retry payloads', () => {
    expect(validateSequentialRevisionPayload({ expectedBaseRevision: 0, targetRevision: 1 })).toBe(true);
    expect(validateSequentialRevisionPayload({ expectedBaseRevision: 1, targetRevision: 2 })).toBe(true);

    // Missing expectedBaseRevision
    expect(() =>
      validateSequentialRevisionPayload({ expectedBaseRevision: undefined as any, targetRevision: 2 })
    ).toThrow(/expectedBaseRevision/);

    // Incorrect expectedBaseRevision
    expect(() =>
      validateSequentialRevisionPayload({ expectedBaseRevision: 0, targetRevision: 2 })
    ).toThrow(/Non-sequential revision/);

    // Non-sequential targetRevision
    expect(() =>
      validateSequentialRevisionPayload({ expectedBaseRevision: 1, targetRevision: 3 })
    ).toThrow(/Non-sequential revision/);
  });

  it('validates cross-device takeover, rejects combined takeover+supersedeManifest, and checks concurrent publish shapes', () => {
    const validTakeover = {
      syncProtocolVersion: 1,
      action: 'acquire_lease',
      projectId: 'proj_prodval_e49d3bde_conc',
      deviceId: 'dev_conc_b',
      expectedBaseRevision: 1,
      targetRevision: 2,
      takeover: true,
      expectedEpoch: 1,
    };
    expect(validateLeaseRequestPayload(validTakeover)).toBe(true);

    // Reject invalid combined flags
    expect(() =>
      validateLeaseRequestPayload({ ...validTakeover, supersedeManifest: true })
    ).toThrow(/Cannot combine takeover:true and supersedeManifest:true/);

    // Stale writer retains old fenceEpoch (1)
    const stalePublish = {
      syncProtocolVersion: 1,
      action: 'publish',
      projectId: 'proj_prodval_e49d3bde_conc',
      deviceId: 'dev_conc_a',
      expectedBaseRevision: 1,
      targetRevision: 2,
      fenceEpoch: 1,
    };
    expect(validateSequentialRevisionPayload(stalePublish)).toBe(true);
    expect(stalePublish.fenceEpoch).toBe(1);

    // Concurrent publish payloads use correct base revision 1 -> 2
    const concurrentPub = { ...stalePublish, deviceId: 'dev_conc_b', fenceEpoch: 3 };
    expect(validateSequentialRevisionPayload(concurrentPub)).toBe(true);
  });
});
