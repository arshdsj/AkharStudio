# Akhar Studio — Automatic Offline Backup & Recovery System

## 1. Backup Format & Versioning

Akhar Studio stores offline backups in a self-contained, versioned `.akharbackup` container (`formatVersion = 1`):

```
[8 bytes]  Magic: "AKHARBK1"
[4 bytes]  uint32BE Header Length
[N bytes]  UTF-8 JSON Manifest Header (BackupManifestHeader)
[M bytes]  Payload (gzip-compressed binary archive, or AES-256-GCM ciphertext of it)
```

### Archive Payload Structure (before encryption / after decryption)
The gzip-compressed binary archive encodes:
1. `[4 bytes]` `uint32BE` metadata length
2. `[K bytes]` UTF-8 JSON `ArchiveMetadata` (`archiveVersion`, `schemaVersion`, `createdAt`, `hasRecoverySnapshot`, optional `recoverySnapshotJson`)
3. `[Remaining bytes]` Consistent SQLite database snapshot created via SQLite's Online Backup API (`db.backup()`), containing:
   - `projects` (all user screenplays, metadata, settings, revisions, `owner_id`)
   - `drafts` (all screenplay drafts and content blocks)
   - `project_assets` (title card artwork and media BLOBs)
   - `custom_dictionary` (Punjabi & Hindi custom transliteration entries)
   - `app_preferences` (user settings, writer details, shortcuts, language preferences)
   - `recent_external_files`
   - `cloud_sync_state`, `cloud_sync_queue`, `cloud_tombstones`, `cloud_conflicts` (unsynchronized offline changes and conflict snapshots)

### Explicit Exclusion List
Backups **never** include:
- `.cloudflare_session.enc` / `.cloud_session.enc`
- Authentication session tokens, cookies, OTPs, API keys, Cloudflare secrets, or Appwrite credentials
- Unrelated user filesystem directories or OS files

### Backwards Compatibility
Legacy raw SQLite `.akharbackup` / `.db` files (starting with `SQLite format 3\0`) are recognized as `formatVersion = 0` and automatically migrated through `DatabaseManager`'s versioned schema migrations (`v1..v9`) in a staging copy before restoration.

---

## 2. Encryption Architecture

- **Registered Accounts (`accountId !== null`)**:
  - Every backup is encrypted with **AES-256-GCM**.
  - A fresh 12-byte (96-bit) nonce (`crypto.randomBytes(12)`) is generated per backup; nonces are never reused.
  - **Additional Authenticated Data (AAD)** binds `formatVersion`, `backupId`, `accountId`, `createdAt`, `schemaVersion`, and `plaintextSha256` to the 16-byte GCM authentication tag.
  - **Fail-Closed Guarantee**: If Electron's `safeStorage.isEncryptionAvailable()` is `false` when a registered account is active, backup creation fails immediately with an explicit error and **never** falls back to unencrypted storage.
- **Anonymous Usage (`accountId === null`)**:
  - Backups remain unencrypted (`encrypted: false`) and are verified with SHA-256 checksums (`payloadSha256` and `plaintextSha256`).

---

## 3. Key Lifecycle

- Each registered account receives a randomly generated 256-bit Data Encryption Key (`crypto.randomBytes(32)`). Keys are **never** derived from email addresses, user IDs, or session tokens.
- The DEK is sealed using Electron `safeStorage.encryptString(...)` (backed by macOS Keychain, Windows DPAPI, or Linux libsecret) and stored in `<userData>/backup-keys/<sha256(accountId)>.key.enc` with `0o700` directory and `0o600` file permissions.
- Encryption keys are **never** stored alongside `.akharbackup` files and are **never** exposed to the renderer process.
- **Optional Cross-Device Recovery Passphrase**: Users may configure a portable Recovery Passphrase in Backup Settings. When configured, a copy of the DEK is wrapped with `scrypt(passphrase, 16-byte random salt, N=16384, r=8, p=1)` + AES-256-GCM and embedded in the backup manifest (`dual_safestorage_and_passphrase`), allowing unattended scheduled backups on the primary device while enabling offline decryption on another device. **Note:** Changing or removing the Recovery Passphrase only affects *future* backups; existing `.akharbackup` files on disk are not re-encrypted and continue to require the passphrase that was active when they were created.

---

## 4. Account Association

- Backups are bound to the authenticated account's **immutable user ID** (`authProvider.getLocalActorId()`), not its email address.
- An encrypted backup belonging to `account_A` cannot be restored while `account_B` is active or while signed out (`accountId === null`).

---

## 5. Recovery & Portability Matrix

| Scenario | Behavior |
|---|---|
| **Same-device offline recovery** | Works without internet access. `CloudflareAuthManager` / `AppwriteCloudManager` preserve `offline_unverified` identity (`lastVerifiedUserId`) via `safeStorage`, and `<userData>/backup-keys/` retains the sealed DEK. |
| **Cross-device recovery** | **Supported if Recovery Passphrase was configured** prior to backup creation (authenticate as the same `accountId` on the new device and enter the Recovery Passphrase). **Not possible without a Recovery Passphrase**, because OS Keychain (`safeStorage`) keys do not leave the original machine. |
| **Recovery after clearing application data** | Clearing `<userData>` deletes `backup-keys/`. Recoverable only if a **Recovery Passphrase** was configured on the backup. |
| **Recovery after reinstalling the OS** | Reinstalling the OS resets OS Keychain / `safeStorage`. Recoverable only if a **Recovery Passphrase** was configured on the backup. |

---

## 6. Backup Scheduling

- Runs in the Electron main process (`BackupService`), independent of whether Settings is open.
- Frequencies: `disabled`, `every_6_hours`, `every_12_hours`, `daily` (default), `every_3_days`, `weekly`.
- Checks for overdue backups on startup after `authProvider.restoreSession()` completes.
- Hooks Electron `powerMonitor` `resume` events for sleep/wake recovery and runs a periodic check interval.
- **Concurrency & Typing Guard**: Single-flight mutex prevents concurrent backups; active typing defers scheduled backups until a quiet window (default 15s, capped at 5m); unchanged database fingerprints skip redundant scheduled backups.
- `disabled` stops future automatic backups without deleting existing backups.

---

## 7. Retention & Cleanup Behavior

- Maximum of **7 valid backups** (`MAX_RETAINED_BACKUPS = 7`) retained across all frequencies.
- Write pipeline:
  1. Write to `.backup-YYYY-MM-DD-HHmmss.akharbackup.tmp_<uuid>` (`0o600`, `fsync`).
  2. Read back and verify container framing, SHA-256 checksums, and (if encrypted) AES-256-GCM decryption & auth tag.
  3. Atomically `rename` to `backup-YYYY-MM-DD-HHmmss.akharbackup`.
  4. Delete oldest excess backups beyond 7 **only after** step 3 succeeds.
- Temporary/incomplete files are never counted toward the 7-backup limit, and stale `.tmp_*` files from crashes are cleaned up on startup.

---

## 8. Destination Management

- Default path: `<userData>/Backups` (e.g. `~/Library/Application Support/AkharStudio/Backups` on macOS). Never Documents, Desktop, or Downloads.
- **Change Backup Location**: Validates writability and available disk space (`statfs`), copies existing valid backups to temp files in the new folder, verifies each copy's integrity, atomically promotes them, updates the destination preference, and only then removes old copies.
- **Disconnected External Drives**: If a custom destination becomes unavailable, Akhar Studio marks the destination as `unavailable` and surfaces the error without silently switching folders.

---

## 9. Restore Procedure & Failure Recovery

1. Inspect container (`previewBackup`): validate format, compatibility, SHA-256 checksums, and account identity.
2. Decrypt & verify AES-256-GCM auth tag (using `safeStorage` DEK or user-entered Recovery Passphrase).
3. Extract SQLite snapshot to a staging directory and run `DatabaseManager` migrations to bring older schemas up to date.
4. Create a pre-restore safety backup in `<userData>/Backups/safety/safety-pre-restore-YYYY-MM-DD-HHmmss.db`.
5. Execute `restoreFromVerifiedSqlite` inside a single SQLite transaction. If any error occurs, SQLite rolls back atomically, preserving the user's previous database and the original `.akharbackup` file.
