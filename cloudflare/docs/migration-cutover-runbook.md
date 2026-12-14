# Phase 4B — Appwrite-to-Cloudflare Snapshot, Cutover, Backup & Rollback Runbook

## 1. Concurrent Appwrite Writes & Cutover Strategy

### Comparison of Approaches
1. **Full Snapshot + Short Appwrite Write Freeze (Recommended)**:
   - Briefly disable Appwrite write operations (or place Appwrite `commit-gatekeeper` / client writes in maintenance mode) before capturing the final Appwrite snapshot.
   - Capture snapshot, run `dry-run`, execute idempotent migration into `akhar-prod-db`, reconcile counts + checksums + `PRAGMA foreign_key_check`, and cut over.
   - **Pros**: Eliminates dual-write divergence, guarantees `cloudRevision`, `headChecksum`, `contentUpdatedAt`, `isArchived`, `description`, `title`, and `tombstones` are 100% consistent without delta merge ambiguity.
   - **Cons**: Brief write window (~2–5 minutes for ~2,058 chunks). Local-first Electron desktop clients continue saving locally in SQLite and automatically queue changes until reconnection.

2. **Initial Bulk Migration + Final Delta Reconciliation**:
   - Run an initial bulk migration while Appwrite remains writable, then freeze Appwrite briefly and run a delta pass.
   - **Important**: `cloudRevision` alone does **not** capture every relevant change! For example:
     - Project metadata updates (`title`, `description`, `isArchived`),
     - Project deletions (where chunks are deleted and `description` becomes `'[DELETED]'`),
     - `sync_state` (`ds_*` device cursor advances without a new revision),
     - Newly registered users or `emailVerification` changes.
   - Therefore, any delta pass must compare `(updatedAt, contentUpdatedAt, cloudRevision, headChecksum, isArchived, description)` across `users`, `projects`, and `sync_state`, and only skip unchanged chunk sets (`projectId + cloudRevision + headChecksum`).

### Exact Cutover Point & Outstanding Desktop Writes
- **Freeze point**: Before the final snapshot/delta extraction begins.
- **Desktop client behavior**: While Appwrite is frozen or during cutover, desktop clients remain fully functional offline in local SQLite (`sync_queue` preserves pending uploads/tombstones). Once cutover completes and the user signs in with Cloudflare OTP, `AppwriteSyncManager` reconciles local revisions against Cloudflare heads without overwriting local drafts.

### 8-Step Snapshot-Consistency & Migration Operational Sequence
1. **Initial Source Inspection**: Verify Appwrite collection totals (`users`, `projects`, `sync_state`, `project_chunks`), latest `$updatedAt`, and canonical metadata hash.
2. **Write-Freeze Initiation**: Enable Appwrite read-only / maintenance gate (no client or function writes to `akhar-main`).
3. **Final Source Extraction**: Run `extractAppwriteSnapshot()` into memory using `APPWRITE_API_KEY` with deterministic `orderAsc('$id')` + `total` completeness verification.
4. **Snapshot Integrity Verification**: Run `verifySnapshotPayloads()` and `planMigration()` in memory (`sha256(JSON.stringify(parsed.project))` for every revision, canonical `snapshotHash`, and explicit `skippedRecords` audit).
5. **D1 Backup Verification**: Capture and SHA-256-verify `akhar-prod-db` pre-migration export/bookmark (`users = 0`, `projects = 0`, `PRAGMA foreign_key_check` = 0).
6. **Migration Execution**: Run `runMigration()` via `RemoteD1MigrationTarget` (`--execute --confirm --allow-production --prod-db-id ... --prod-account-id ...`) with durable checkpointing and conflict detection.
7. **Post-Migration Reconciliation**: Verify exact row counts, `PRAGMA foreign_key_check` = 0, and per-project head checksums on `akhar-prod-db`.
8. **Controlled Cutover or Rollback**: Proceed to Phase 4C desktop cutover only after Step 7 passes; if any check fails, abandon/restore `akhar-prod-db` from Step 5 backup while Appwrite remains intact.

---

## 3. CLI Target Selection, Commands & Safety Gates

### Environment Variables (Never Pass on CLI Arguments)
- `APPWRITE_ENDPOINT`: `https://sgp.cloud.appwrite.io/v1`
- `APPWRITE_PROJECT_ID`: `6b07d492000e1f198c79`
- `APPWRITE_DATABASE_ID`: `akhar-main`
- `APPWRITE_API_KEY`: Read-only Appwrite API key (`users.read`, `databases.read`, `tables.read`, `rows.read`)
- `CLOUDFLARE_API_TOKEN`: Cloudflare D1 write token (required only when `--target-mode remote-d1`)

### Test-Safe Commands (Local SQLite / Test D1 Only)
- **Local SQLite dry-run (default, 0 writes)**:
  ```bash
  node cloudflare/scripts/migrate-appwrite-to-d1.ts \
    --target-mode sqlite --sqlite ./local-test.sqlite \
    --target-name local-test --target-env local \
    --policy <all|exclude-synthetic|allowlist>
  ```
- **Remote Test D1 (`akhar-test-db`) dry-run (0 writes)**:
  ```bash
  node cloudflare/scripts/migrate-appwrite-to-d1.ts \
    --target-mode remote-d1 --target-name akhar-test-db --target-env test \
    --database-id 9f34d78a-4061-4ef0-8792-af83db697474 \
    --account-id f021a0e81f79e4f73e70f9f338b5d52d \
    --policy exclude-synthetic --fixture <synthetic-fixture.json>
  ```

### Production-Capable Commands (Requires Explicit Authorization — NOT EXECUTED)
### Pre-Migration D1 Backup & SHA-256 Verification (NOT EXECUTED)
```bash
npx wrangler d1 export akhar-prod-db --remote --config cloudflare/wrangler.prod.toml --output <backup-path>.sql
shasum -a 256 <backup-path>.sql
```
2. **Production dry-run (0 writes)**:
   ```bash
   node cloudflare/scripts/migrate-appwrite-to-d1.ts \
     --target-mode remote-d1 --target-name akhar-prod-db --target-env production \
     --database-id d5ea4c08-85b8-42a9-b37a-0b76beef9e07 \
     --account-id f021a0e81f79e4f73e70f9f338b5d52d \
     --policy <approved-policy>
   ```
3. **Production execution (requires `--execute --confirm --allow-production --prod-db-id --prod-account-id`)**:
   ```bash
   node cloudflare/scripts/migrate-appwrite-to-d1.ts \
     --target-mode remote-d1 --target-name akhar-prod-db --target-env production \
     --database-id d5ea4c08-85b8-42a9-b37a-0b76beef9e07 \
     --account-id f021a0e81f79e4f73e70f9f338b5d52d \
     --policy <approved-policy> --batch-size 25 \
     --checkpoint <checkpoint-path>.json \
     --execute --confirm --allow-production \
     --prod-db-id d5ea4c08-85b8-42a9-b37a-0b76beef9e07 \
     --prod-account-id f021a0e81f79e4f73e70f9f338b5d52d
   ```

### Failure & Resume Behaviour
- On HTTP 429, HTTP 5xx, or request timeout, `RemoteD1MigrationTarget` fails closed (`ambiguous outcome`) rather than blindly retrying writes.
- Re-running the exact command with `--checkpoint <checkpoint-path>.json` verifies `snapshotHash` + `policy`, skips completed stages, checks any partially written rows for conflicts (aborting on mismatch), and resumes from `committedChunkBatches`.


## 2. Backup & Rollback Procedure

1. **Appwrite Source Preservation**:
   - Appwrite (`6b07d492000e1f198c79` / `akhar-main`) is **read-only** during Phase 4B migration. No Appwrite users, projects, chunks, or sync state are deleted or modified.
2. **Pre-Migration Production D1 Backup**:
   - Before any `akhar-prod-db` write, capture a verified D1 export via Wrangler (`npx wrangler d1 export akhar-prod-db --remote --config cloudflare/wrangler.prod.toml --output <backup-path>.sql`) and verify its SHA-256 (`shasum -a 256 <backup-path>.sql`) and empty-state schema.
3. **Abandoning a Partial or Failed Migration**:
   - Because `akhar-prod-db` is initially empty and Appwrite remains live and unmodified:
     - If any batch fails or reconciliation reports mismatches before Phase 4C cutover, **do not proceed**.
     - Either resume from the durable `MigrationCheckpoint` (pre-insert conflict detection prevents duplicates and aborts on any mismatch) after fixing the issue, **or** restore `akhar-prod-db` to its pre-migration empty snapshot.
4. **Post-Cutover Rollback**:
   - Before desktop clients switch in Phase 4C, rollback requires zero client changes (Appwrite is still active).
   - After Phase 4C cutover, reverting the desktop provider to Appwrite restores Appwrite access for all pre-cutover data; any post-cutover Cloudflare edits would require a reverse delta export before switching back.
