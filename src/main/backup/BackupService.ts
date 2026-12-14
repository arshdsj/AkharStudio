/**
 * BackupService.ts - Main-Process Automatic Offline Backup & Recovery Engine
 *
 * Responsibilities:
 * - Transactionally consistent SQLite snapshots + recovery snapshot archival
 * - Account-bound AES-256-GCM encryption (safeStorage DEK + optional Recovery Passphrase)
 * - Anonymous unencrypted backups with SHA-256 integrity verification
 * - Atomic temp-file writes with post-write verification before promotion
 * - 7-backup retention policy (cleanup only after verified finalization)
 * - User-controlled destination management with verified migration & offline drive handling
 * - Reliable main-process scheduler (overdue startup check, typing-idle deferral,
 *   change-detection skip, concurrency mutex, sleep/wake handling)
 * - Transactional restore with pre-restore safety snapshot & versioned schema migration
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { DatabaseManager } from '../database/DatabaseManager';
import {
  BACKUP_FREQUENCY_INTERVAL_MS,
  BackupChangeLocationResult,
  BackupCreateResult,
  BackupFrequency,
  BackupManifestHeader,
  BackupOperationStatus,
  BackupRecordInfo,
  BackupRestorePreview,
  BackupRestoreResult,
  BackupStatusSnapshot,
  MAX_RETAINED_BACKUPS,
} from '../../types/backup';
import {
  BackupKeyStore,
  SafeStorageLike,
  inspectBackupContainerBuffer,
  packBackupContainer,
  setSecurePermissions,
  unpackBackupContainer,
  unwrapDekWithPassphrase,
} from './BackupCrypto';

const PREF_DEST_DIR = 'backup_destination_dir';
const PREF_LAST_SUCCESS_AT = 'backup_last_successful_at';
const PREF_LAST_ATTEMPT_AT = 'backup_last_attempt_at';
const PREF_LAST_STATUS = 'backup_last_status';
const PREF_LAST_ERROR = 'backup_last_error';
const PREF_LAST_FINGERPRINT = 'backup_last_fingerprint';

const DEFAULT_TYPING_QUIET_MS = 15_000;
const DEFAULT_MAX_TYPING_DEFER_MS = 5 * 60_000;
const DEFAULT_CHECK_INTERVAL_MS = 60_000;
const DEFAULT_STARTUP_DELAY_MS = 5_000;
const MIN_FREE_DISK_MARGIN_BYTES = 10 * 1024 * 1024; // 10 MiB safety margin

export interface BackupServiceOptions {
  userDataPath: string;
  dbManager: DatabaseManager;
  appVersion: string;
  getActiveAccountId: () => string | null;
  safeStorageOverride?: SafeStorageLike | null;
  onStatusChanged?: (snapshot: BackupStatusSnapshot) => void;
  typingQuietMs?: number;
  maxTypingDeferMs?: number;
  checkIntervalMs?: number;
  startupDelayMs?: number;
  now?: () => number;
}

interface ArchiveMetadata {
  archiveVersion: 1;
  schemaVersion: number;
  createdAt: string;
  hasRecoverySnapshot: boolean;
  recoverySnapshotJson?: string;
}

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${yyyy}-${mm}-${dd}-${hh}${min}${ss}`;
}

function encodeArchivePayload(meta: ArchiveMetadata, sqliteBytes: Buffer): Buffer {
  const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(metaBuf.length, 0);
  const raw = Buffer.concat([lenBuf, metaBuf, sqliteBytes]);
  return zlib.gzipSync(raw, { level: 6 });
}

function decodeArchivePayload(compressed: Buffer): { meta: ArchiveMetadata; sqliteBytes: Buffer } {
  let raw: Buffer;
  try {
    raw = zlib.gunzipSync(compressed);
  } catch {
    throw new Error('Failed to decompress backup payload: archive is corrupted.');
  }
  if (raw.length < 4) {
    throw new Error('Corrupted backup archive: truncated metadata header.');
  }
  const metaLen = raw.readUInt32BE(0);
  if (metaLen <= 0 || 4 + metaLen > raw.length) {
    throw new Error('Corrupted backup archive: invalid metadata length.');
  }
  const meta = JSON.parse(raw.subarray(4, 4 + metaLen).toString('utf8')) as ArchiveMetadata;
  const sqliteBytes = raw.subarray(4 + metaLen);
  if (sqliteBytes.length < 16) {
    throw new Error('Corrupted backup archive: missing SQLite database payload.');
  }
  return { meta, sqliteBytes };
}

export class BackupService {
  private readonly userDataPath: string;
  private readonly defaultBackupDir: string;
  private readonly dbManager: DatabaseManager;
  private readonly appVersion: string;
  private readonly getActiveAccountId: () => string | null;
  private readonly keyStore: BackupKeyStore;
  private readonly onStatusChanged?: (snapshot: BackupStatusSnapshot) => void;
  private readonly typingQuietMs: number;
  private readonly maxTypingDeferMs: number;
  private readonly checkIntervalMs: number;
  private readonly startupDelayMs: number;
  private readonly now: () => number;

  private inFlightPromise: Promise<BackupCreateResult> | null = null;
  private isRestoring = false;
  private isMigrating = false;
  private startupTimer: NodeJS.Timeout | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private deferTimer: NodeJS.Timeout | null = null;
  private firstDeferredAt: number | null = null;
  private lastUserEditAt: number = 0;
  private started = false;
  private disposed = false;
  private powerMonitorResumeHandler: (() => void) | null = null;

  constructor(options: BackupServiceOptions) {
    this.userDataPath = options.userDataPath;
    this.defaultBackupDir = path.join(this.userDataPath, 'Backups');
    this.dbManager = options.dbManager;
    this.appVersion = options.appVersion;
    this.getActiveAccountId = options.getActiveAccountId;
    this.keyStore = new BackupKeyStore(this.userDataPath, options.safeStorageOverride);
    this.onStatusChanged = options.onStatusChanged;
    this.typingQuietMs = options.typingQuietMs ?? DEFAULT_TYPING_QUIET_MS;
    this.maxTypingDeferMs = options.maxTypingDeferMs ?? DEFAULT_MAX_TYPING_DEFER_MS;
    this.checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;
    this.startupDelayMs = options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS;
    this.now = options.now ?? (() => Date.now());
  }

  public getDefaultDestinationDir(): string {
    return this.defaultBackupDir;
  }

  public getConfiguredDestinationDir(): string {
    const custom = this.dbManager.getPreference(PREF_DEST_DIR, '');
    if (custom && custom.trim()) {
      return path.resolve(custom.trim());
    }
    return this.defaultBackupDir;
  }

  public isDefaultDestination(): boolean {
    return path.resolve(this.getConfiguredDestinationDir()) === path.resolve(this.defaultBackupDir);
  }

  public getFrequency(): BackupFrequency {
    return this.dbManager.getAppSettings().backup.frequency;
  }

  public setFrequency(frequency: BackupFrequency): BackupFrequency {
    const current = this.dbManager.getAppSettings();
    const updated = this.dbManager.setAppSettings({
      ...current,
      backup: { frequency },
    });
    if (this.started) {
      this.reschedule();
    }
    this.emitStatus();
    return updated.backup.frequency;
  }

  public notifyUserEdit(): void {
    this.lastUserEditAt = this.now();
  }

  public isBusy(): boolean {
    return Boolean(this.inFlightPromise) || this.isRestoring || this.isMigrating;
  }

  // -------------------------------------------------------------
  // Recovery Passphrase Management (for Cross-Device Recovery)
  // -------------------------------------------------------------

  public setRecoveryPassphrase(passphrase: string): void {
    const accountId = this.getActiveAccountId();
    if (!accountId) {
      throw new Error('Sign in to a registered account before setting a recovery passphrase.');
    }
    this.keyStore.setRecoveryPassphrase(accountId, passphrase);
    this.emitStatus();
  }

  public clearRecoveryPassphrase(): void {
    const accountId = this.getActiveAccountId();
    if (!accountId) return;
    this.keyStore.clearRecoveryPassphrase(accountId);
    this.emitStatus();
  }

  // -------------------------------------------------------------
  // Destination Validation & Space Checks
  // -------------------------------------------------------------

  public async checkDestinationWritable(dirPath: string): Promise<{
    ok: boolean;
    error?: string;
    availableBytes?: number;
  }> {
    const resolved = path.resolve(dirPath);
    const isDefault = resolved === path.resolve(this.defaultBackupDir);

    try {
      if (!fs.existsSync(resolved)) {
        if (isDefault) {
          fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
          setSecurePermissions(resolved, true);
        } else {
          // For custom destinations (e.g. external drives), do NOT recreate missing mount roots silently
          return {
            ok: false,
            error: `Backup folder is unavailable or disconnected: ${resolved}`,
          };
        }
      }

      const stat = await fs.promises.stat(resolved);
      if (!stat.isDirectory()) {
        return { ok: false, error: `Backup destination is not a directory: ${resolved}` };
      }

      if (isDefault) {
        setSecurePermissions(resolved, true);
      }

      // Verify write + delete capability
      const probeFile = path.join(resolved, `.akhar_write_probe_${crypto.randomUUID()}`);
      await fs.promises.writeFile(probeFile, 'ok', { mode: 0o600 });
      await fs.promises.unlink(probeFile);

      // Check available disk space if fs.promises.statfs is available (Node >= 18.15 / 22)
      let availableBytes: number | undefined;
      if (typeof (fs.promises as any).statfs === 'function') {
        try {
          const fsStats = await (fs.promises as any).statfs(resolved);
          availableBytes = Number(fsStats.bavail) * Number(fsStats.bsize);
        } catch {
          // statfs may not be supported on all virtual filesystems
        }
      }

      return { ok: true, availableBytes };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: `Backup folder is not writable (${resolved}): ${msg}`,
      };
    }
  }

  private async cleanupStaleTempFiles(dirPath: string): Promise<void> {
    if (!fs.existsSync(dirPath)) return;
    try {
      const entries = await fs.promises.readdir(dirPath);
      for (const name of entries) {
        if (name.includes('.akharbackup.tmp_') || name.startsWith('.akhar_write_probe_')) {
          try {
            await fs.promises.unlink(path.join(dirPath, name));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // -------------------------------------------------------------
  // Listing & Retention Policy (Max 7 Valid Backups)
  // -------------------------------------------------------------

  public listBackupsInDir(dirPath: string): BackupRecordInfo[] {
    if (!fs.existsSync(dirPath)) return [];
    let entries: string[];
    try {
      entries = fs.readdirSync(dirPath);
    } catch {
      return [];
    }

    const records: BackupRecordInfo[] = [];
    for (const filename of entries) {
      // Never count temporary or incomplete files as valid backups
      if (!filename.endsWith('.akharbackup') || filename.startsWith('.') || filename.includes('.tmp_')) {
        continue;
      }
      const fullPath = path.join(dirPath, filename);
      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile()) continue;
        const buf = fs.readFileSync(fullPath);
        const inspected = inspectBackupContainerBuffer(buf);

        if (inspected.isLegacySqlite) {
          records.push({
            filePath: fullPath,
            filename,
            createdAt: stat.mtime.toISOString(),
            sizeBytes: stat.size,
            encrypted: false,
            accountId: null,
            projectCount: 0,
            formatVersion: 0,
            schemaVersion: 0,
            isValid: true,
            isLegacyFormat: true,
          });
        } else if (inspected.header) {
          const h = inspected.header;
          records.push({
            filePath: fullPath,
            filename,
            createdAt: h.createdAt,
            sizeBytes: stat.size,
            encrypted: h.encrypted,
            accountId: h.accountId,
            projectCount: h.projectCount,
            formatVersion: h.formatVersion,
            schemaVersion: h.schemaVersion,
            isValid: true,
            hasRecoveryPassphraseWrap: Boolean(h.passphraseWrappedDekBase64),
          });
        }
      } catch (err) {
        records.push({
          filePath: fullPath,
          filename,
          createdAt: new Date(0).toISOString(),
          sizeBytes: 0,
          encrypted: false,
          accountId: null,
          projectCount: 0,
          formatVersion: 0,
          schemaVersion: 0,
          isValid: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Sort newest first
    records.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return records;
  }

  private enforceRetentionPolicy(dirPath: string): number {
    const validBackups = this.listBackupsInDir(dirPath).filter((b) => b.isValid);
    if (validBackups.length <= MAX_RETAINED_BACKUPS) {
      return validBackups.length;
    }

    const toDelete = validBackups.slice(MAX_RETAINED_BACKUPS);
    for (const old of toDelete) {
      try {
        fs.unlinkSync(old.filePath);
      } catch (err) {
        console.warn('[BackupService] Failed to delete excess backup:', old.filePath, err);
      }
    }

    return Math.min(validBackups.length, MAX_RETAINED_BACKUPS);
  }

  // -------------------------------------------------------------
  // Status Snapshot
  // -------------------------------------------------------------

  public async getStatusSnapshot(): Promise<BackupStatusSnapshot> {
    const destDir = this.getConfiguredDestinationDir();
    const isDefault = this.isDefaultDestination();
    const frequency = this.getFrequency();
    const lastSuccess = this.dbManager.getPreference(PREF_LAST_SUCCESS_AT, '') || null;
    const lastAttempt = this.dbManager.getPreference(PREF_LAST_ATTEMPT_AT, '') || null;
    const rawStatus = (this.dbManager.getPreference(PREF_LAST_STATUS, 'idle') || 'idle') as BackupOperationStatus;
    const lastError = this.dbManager.getPreference(PREF_LAST_ERROR, '') || null;
    const activeAccountId = this.getActiveAccountId();

    const destCheck = await this.checkDestinationWritable(destDir);
    const backups = destCheck.ok ? this.listBackupsInDir(destDir) : [];
    const validCount = backups.filter((b) => b.isValid).length;

    let nextScheduledBackupAt: string | null = null;
    if (frequency !== 'disabled') {
      const intervalMs = BACKUP_FREQUENCY_INTERVAL_MS[frequency];
      if (lastSuccess) {
        const nextMs = new Date(lastSuccess).getTime() + intervalMs;
        nextScheduledBackupAt = new Date(Math.max(nextMs, this.now())).toISOString();
      } else {
        nextScheduledBackupAt = new Date(this.now()).toISOString();
      }
    }

    const status: BackupOperationStatus = this.inFlightPromise
      ? 'running'
      : !destCheck.ok
      ? 'unavailable'
      : rawStatus;

    return {
      frequency,
      status,
      lastSuccessfulBackupAt: lastSuccess,
      lastAttemptAt: lastAttempt,
      lastError: !destCheck.ok ? destCheck.error || 'Destination unavailable' : lastError,
      nextScheduledBackupAt,
      retainedCount: validCount,
      maxRetained: MAX_RETAINED_BACKUPS,
      destinationDir: destDir,
      isDefaultDestination: isDefault,
      destinationUnavailable: !destCheck.ok,
      destinationError: destCheck.ok ? null : destCheck.error || 'Destination unavailable',
      isEncryptedAccount: activeAccountId !== null,
      activeAccountId,
      hasRecoveryPassphrase: activeAccountId ? this.keyStore.hasRecoveryPassphrase(activeAccountId) : false,
      safeStorageAvailable: this.keyStore.isSafeStorageAvailable(),
      isBusy: this.isBusy(),
      backups,
    };
  }

  private emitStatus(): void {
    if (!this.onStatusChanged) return;
    void this.getStatusSnapshot()
      .then((snap) => this.onStatusChanged?.(snap))
      .catch(() => {});
  }

  // -------------------------------------------------------------
  // Backup Creation (Atomic, Verified, Account-Encrypted)
  // -------------------------------------------------------------

  public async createBackup(options: { manual?: boolean; skipIfUnchanged?: boolean } = {}): Promise<BackupCreateResult> {
    if (this.disposed) {
      return { success: false, error: 'Backup service has been disposed.' };
    }
    if (this.isRestoring || this.isMigrating) {
      return { success: false, error: 'Cannot create backup while a restore or migration is in progress.' };
    }
    if (this.inFlightPromise) {
      return this.inFlightPromise;
    }

    this.inFlightPromise = this.executeCreateBackup(options).finally(() => {
      this.inFlightPromise = null;
      this.emitStatus();
    });

    this.emitStatus();
    return this.inFlightPromise;
  }

  private async executeCreateBackup(options: { manual?: boolean; skipIfUnchanged?: boolean }): Promise<BackupCreateResult> {
    const attemptIso = new Date(this.now()).toISOString();

    // Optional change-detection skip for scheduled backups
    const currentFingerprint = this.dbManager.getBackupDataFingerprint();
    if (options.skipIfUnchanged && !options.manual) {
      const lastFingerprint = this.dbManager.getPreference(PREF_LAST_FINGERPRINT, '');
      const destDirCheck = this.getConfiguredDestinationDir();
      const existingValid = this.listBackupsInDir(destDirCheck).filter((b) => b.isValid);
      if (lastFingerprint && lastFingerprint === currentFingerprint && existingValid.length > 0) {
        // Data has not changed; advance last successful check timestamp? No, keep lastSuccessfulBackupAt
        // or return skipped so we don't create redundant identical snapshots.
        return {
          success: true,
          skipped: true,
          reason: 'No local data changes since last backup.',
          retainedCount: existingValid.length,
        };
      }
    }

    this.dbManager.setPreference(PREF_LAST_ATTEMPT_AT, attemptIso);

    const destDir = this.getConfiguredDestinationDir();
    const destCheck = await this.checkDestinationWritable(destDir);
    if (!destCheck.ok) {
      const errMsg = destCheck.error || 'Backup destination is unavailable.';
      this.dbManager.setPreference(PREF_LAST_STATUS, 'failed');
      this.dbManager.setPreference(PREF_LAST_ERROR, errMsg);
      return { success: false, error: errMsg };
    }

    const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-backup-stage-'));
    const tempSqlitePath = path.join(stagingDir, 'snapshot.db');
    let tempDestPath: string | null = null;

    try {
      // 1. Live SQLite online backup (transactionally consistent, non-blocking for normal writes)
      await this.dbManager.backupToFile(tempSqlitePath);
      const sqliteBytes = await fs.promises.readFile(tempSqlitePath);

      // 2. Include volatile recovery snapshot if present (never auth/session tokens)
      const recoveryFilePath = path.join(this.userDataPath, 'recovery', 'recovery_snapshot.json');
      let recoverySnapshotJson: string | undefined;
      if (fs.existsSync(recoveryFilePath)) {
        try {
          recoverySnapshotJson = await fs.promises.readFile(recoveryFilePath, 'utf8');
        } catch {
          // Non-fatal if recovery file is unreadable
        }
      }

      const nowDate = new Date(this.now());
      const createdAt = nowDate.toISOString();
      const schemaVersion = this.dbManager.getSchemaVersion();
      const summary = this.dbManager.getBackupSummaryCounts();

      const archivePayload = encodeArchivePayload(
        {
          archiveVersion: 1,
          schemaVersion,
          createdAt,
          hasRecoverySnapshot: Boolean(recoverySnapshotJson),
          recoverySnapshotJson,
        },
        sqliteBytes
      );

      // 3. Check available disk space against archive size + safety margin
      if (
        destCheck.availableBytes !== undefined &&
        destCheck.availableBytes < archivePayload.length + MIN_FREE_DISK_MARGIN_BYTES
      ) {
        throw new Error(
          `Insufficient disk space at backup destination (${destDir}). Need at least ${Math.ceil(
            (archivePayload.length + MIN_FREE_DISK_MARGIN_BYTES) / (1024 * 1024)
          )} MB free.`
        );
      }

      // 4. Account-based encryption (fail closed for registered accounts if safeStorage unavailable)
      const accountId = this.getActiveAccountId();
      let dek: Buffer | undefined;
      let recoveryPassphrase: string | null = null;
      if (accountId !== null) {
        dek = this.keyStore.getOrCreateAccountDek(accountId);
        recoveryPassphrase = this.keyStore.getSealedRecoveryPassphrase(accountId);
      }

      const { buffer: containerBuf, header } = packBackupContainer({
        plaintextPayload: archivePayload,
        appVersion: this.appVersion,
        schemaVersion,
        accountId,
        projectCount: summary.projects,
        summary,
        dek,
        recoveryPassphrase,
        createdAt,
      });

      // 5. Write to temporary file in destination directory
      const baseStamp = formatBackupTimestamp(nowDate);
      let finalFilename = `backup-${baseStamp}.akharbackup`;
      let finalPath = path.join(destDir, finalFilename);
      let collisionIdx = 1;
      while (fs.existsSync(finalPath)) {
        finalFilename = `backup-${baseStamp}-${collisionIdx}.akharbackup`;
        finalPath = path.join(destDir, finalFilename);
        collisionIdx++;
      }

      tempDestPath = path.join(destDir, `.${finalFilename}.tmp_${crypto.randomUUID()}`);
      const fh = await fs.promises.open(tempDestPath, 'w', 0o600);
      try {
        await fh.writeFile(containerBuf);
        await fh.sync();
      } finally {
        await fh.close();
      }
      setSecurePermissions(tempDestPath, false);

      // 6. Verify completed temporary backup BEFORE atomic promotion
      const writtenBuf = await fs.promises.readFile(tempDestPath);
      const unpacked = unpackBackupContainer(writtenBuf, (h) => {
        if (!h.accountId) throw new Error('Unexpected missing accountId during verification.');
        const key = this.keyStore.getExistingAccountDek(h.accountId);
        if (!key) throw new Error('Verification failed: missing account encryption key.');
        return key;
      });
      if (unpacked.header.backupId !== header.backupId) {
        throw new Error('Backup verification failed: manifest ID mismatch.');
      }

      // 7. Atomically promote temporary file to final filename
      await fs.promises.rename(tempDestPath, finalPath);
      tempDestPath = null; // Promoted; do not unlink in catch/finally

      // 8. Enforce 7-backup retention policy ONLY after new backup is finalized & verified
      const retainedCount = this.enforceRetentionPolicy(destDir);

      this.dbManager.setPreference(PREF_LAST_SUCCESS_AT, createdAt);
      this.dbManager.setPreference('last_backup_at', createdAt);
      this.dbManager.setPreference(PREF_LAST_FINGERPRINT, currentFingerprint);
      this.dbManager.setPreference(PREF_LAST_STATUS, 'success');
      this.dbManager.setPreference(PREF_LAST_ERROR, '');

      return {
        success: true,
        filePath: finalPath,
        filename: finalFilename,
        createdAt,
        encrypted: header.encrypted,
        projectCount: header.projectCount,
        retainedCount,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (!this.disposed) {
        try {
          this.dbManager.setPreference(PREF_LAST_STATUS, 'failed');
          this.dbManager.setPreference(PREF_LAST_ERROR, errMsg);
        } catch {
          // Ignore if DB was closed during shutdown
        }
      }
      return { success: false, error: errMsg };
    } finally {
      if (tempDestPath && fs.existsSync(tempDestPath)) {
        try {
          await fs.promises.unlink(tempDestPath);
        } catch {
          // ignore
        }
      }
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  // -------------------------------------------------------------
  // Destination Migration
  // -------------------------------------------------------------

  public async changeDestination(newDir: string): Promise<BackupChangeLocationResult> {
    if (this.isBusy()) {
      return { success: false, error: 'Cannot change backup location while another backup operation is running.' };
    }

    const resolvedNew = path.resolve(newDir);
    const oldDir = path.resolve(this.getConfiguredDestinationDir());
    if (resolvedNew === oldDir) {
      return { success: true, destinationDir: resolvedNew, migratedCount: 0, verifiedCount: 0 };
    }

    this.isMigrating = true;
    const migratedTemps: Array<{ tempPath: string; finalPath: string; oldPath: string }> = [];

    try {
      // Ensure target exists if user selected an existing folder (writable check)
      const check = await this.checkDestinationWritable(resolvedNew);
      if (!check.ok) {
        return { success: false, error: check.error };
      }

      const oldBackups = fs.existsSync(oldDir)
        ? this.listBackupsInDir(oldDir).filter((b) => b.isValid)
        : [];

      // Calculate total bytes needed
      const totalBytes = oldBackups.reduce((acc, b) => acc + b.sizeBytes, 0);
      if (check.availableBytes !== undefined && check.availableBytes < totalBytes + MIN_FREE_DISK_MARGIN_BYTES) {
        return {
          success: false,
          error: `Insufficient disk space at new backup location (${resolvedNew}).`,
        };
      }

      // Copy & verify each valid backup to temp files in new destination
      for (const b of oldBackups) {
        const finalPath = path.join(resolvedNew, b.filename);
        const tempPath = path.join(resolvedNew, `.${b.filename}.tmp_migrate_${crypto.randomUUID()}`);
        await fs.promises.copyFile(b.filePath, tempPath);
        setSecurePermissions(tempPath, false);

        // Verify copied file integrity
        const copiedBuf = await fs.promises.readFile(tempPath);
        inspectBackupContainerBuffer(copiedBuf);

        migratedTemps.push({ tempPath, finalPath, oldPath: b.filePath });
      }

      // Atomically promote all verified copies
      for (const item of migratedTemps) {
        await fs.promises.rename(item.tempPath, item.finalPath);
      }

      // Update destination preference BEFORE deleting originals
      const destPrefValue =
        resolvedNew === path.resolve(this.defaultBackupDir) ? '' : resolvedNew;
      this.dbManager.setPreference(PREF_DEST_DIR, destPrefValue);

      // Only delete originals after all migrated backups are verified and promoted
      for (const item of migratedTemps) {
        if (fs.existsSync(item.oldPath)) {
          try {
            await fs.promises.unlink(item.oldPath);
          } catch (delErr) {
            console.warn('[BackupService] Could not remove old backup after migration:', item.oldPath, delErr);
          }
        }
      }

      this.emitStatus();
      return {
        success: true,
        destinationDir: resolvedNew,
        migratedCount: migratedTemps.length,
        verifiedCount: migratedTemps.length,
      };
    } catch (err) {
      // Rollback any temp files created in newDir; preserve originals
      for (const item of migratedTemps) {
        if (fs.existsSync(item.tempPath)) {
          try {
            await fs.promises.unlink(item.tempPath);
          } catch {
            // ignore
          }
        }
      }
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.isMigrating = false;
      this.emitStatus();
    }
  }

  // -------------------------------------------------------------
  // Preview & Transactional Restoration
  // -------------------------------------------------------------

  public async previewBackup(filePath: string): Promise<BackupRestorePreview> {
    const filename = path.basename(filePath);
    if (!fs.existsSync(filePath)) {
      return {
        valid: false,
        filePath,
        filename,
        formatVersion: 0,
        schemaVersion: 0,
        accountId: null,
        encrypted: false,
        compatible: false,
        error: `Backup file not found: ${filePath}`,
      };
    }

    try {
      const buf = await fs.promises.readFile(filePath);
      const inspected = inspectBackupContainerBuffer(buf);
      const activeAccountId = this.getActiveAccountId();

      if (inspected.isLegacySqlite) {
        return {
          valid: true,
          filePath,
          filename,
          formatVersion: 0,
          schemaVersion: 0,
          accountId: null,
          encrypted: false,
          isLegacyFormat: true,
          compatible: true,
        };
      }

      const h = inspected.header!;
      const accountMismatch =
        h.accountId !== null && h.accountId !== activeAccountId;
      const accountMismatchReason = accountMismatch
        ? activeAccountId === null
          ? 'This encrypted backup belongs to a registered account. Sign in to that account to restore it.'
          : 'This backup belongs to a different account and cannot be restored while another account is active.'
        : undefined;

      let needsPassphrase = false;
      if (h.encrypted && !accountMismatch && h.accountId) {
        const localDek = this.keyStore.isSafeStorageAvailable()
          ? this.keyStore.getExistingAccountDek(h.accountId)
          : null;
        if (!localDek) {
          needsPassphrase = Boolean(h.passphraseWrappedDekBase64);
        }
      }

      return {
        valid: true,
        filePath,
        filename,
        formatVersion: h.formatVersion,
        schemaVersion: h.schemaVersion,
        appVersion: h.appVersion,
        createdAt: h.createdAt,
        accountId: h.accountId,
        encrypted: h.encrypted,
        hasRecoveryPassphraseWrap: Boolean(h.passphraseWrappedDekBase64),
        needsPassphrase,
        compatible: true,
        accountMismatch,
        accountMismatchReason,
        projectCount: h.projectCount,
        summary: h.summary,
      };
    } catch (err) {
      return {
        valid: false,
        filePath,
        filename,
        formatVersion: 0,
        schemaVersion: 0,
        accountId: null,
        encrypted: false,
        compatible: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async restoreBackup(
    filePath: string,
    options: { recoveryPassphrase?: string } = {}
  ): Promise<BackupRestoreResult> {
    if (this.isBusy()) {
      return { success: false, error: 'Another backup or restore operation is already in progress.' };
    }
    if (!fs.existsSync(filePath)) {
      return { success: false, error: `Backup file does not exist: ${filePath}` };
    }

    this.isRestoring = true;
    this.emitStatus();
    const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-restore-stage-'));
    let safetyBackupPath: string | undefined;

    try {
      const fileBuffer = await fs.promises.readFile(filePath);
      const inspected = inspectBackupContainerBuffer(fileBuffer);
      const activeAccountId = this.getActiveAccountId();

      let sqliteBytes: Buffer;
      let recoverySnapshotJson: string | undefined;

      if (inspected.isLegacySqlite) {
        sqliteBytes = fileBuffer;
      } else {
        const header = inspected.header!;

        // Enforce strict account identity check before decryption or restore
        if (header.accountId !== null) {
          if (activeAccountId === null) {
            return {
              success: false,
              error: 'Cannot restore an account-bound backup while signed out. Please sign in to the owning account first.',
            };
          }
          if (header.accountId !== activeAccountId) {
            return {
              success: false,
              error: 'Cross-account restore rejected: this backup belongs to a different account.',
            };
          }
        }

        const unpacked = unpackBackupContainer(fileBuffer, (h: BackupManifestHeader) => {
          if (!h.accountId) {
            throw new Error('Missing account ID for encrypted backup.');
          }
          if (options.recoveryPassphrase && h.passphraseWrappedDekBase64) {
            return unwrapDekWithPassphrase(h, options.recoveryPassphrase);
          }
          const localDek = this.keyStore.isSafeStorageAvailable()
            ? this.keyStore.getExistingAccountDek(h.accountId)
            : null;
          if (localDek) {
            return localDek;
          }
          if (h.passphraseWrappedDekBase64) {
            const err = new Error(
              'Local device encryption key is not present (e.g. new device or cleared app data). Enter your Recovery Passphrase to unlock this backup.'
            );
            (err as any).needsPassphrase = true;
            throw err;
          }
          throw new Error(
            'Decryption key is unavailable on this device. This backup was sealed with this device’s OS Keychain without a portable Recovery Passphrase.'
          );
        });

        const decoded = decodeArchivePayload(unpacked.plaintextPayload);
        sqliteBytes = decoded.sqliteBytes;
        recoverySnapshotJson = decoded.meta.hasRecoverySnapshot
          ? decoded.meta.recoverySnapshotJson
          : undefined;
      }

      // Write extracted SQLite to staging and run explicit versioned schema migrations
      const stagedDbName = 'restore_staged.db';
      const stagedDbPath = path.join(stagingDir, stagedDbName);
      await fs.promises.writeFile(stagedDbPath, sqliteBytes, { mode: 0o600 });

      // Opening with DatabaseManager runs integrity/migrations up to current schema version
      const migrationDb = new DatabaseManager(stagingDir, stagedDbName);
      migrationDb.close();

      // Create safety backup of current local state before modifying live DB
      const safetyDir = path.join(this.userDataPath, 'Backups', 'safety');
      if (!fs.existsSync(safetyDir)) {
        fs.mkdirSync(safetyDir, { recursive: true, mode: 0o700 });
      }
      setSecurePermissions(safetyDir, true);
      const safetyName = `safety-pre-restore-${formatBackupTimestamp(new Date(this.now()))}.db`;
      safetyBackupPath = path.join(safetyDir, safetyName);
      await this.dbManager.backupToFile(safetyBackupPath);

      // Perform transactional restore into live DB
      const restoreRes = this.dbManager.restoreFromVerifiedSqlite(stagedDbPath);

      // Restore volatile recovery snapshot if present in archive; otherwise clear stale one
      const recDir = path.join(this.userDataPath, 'recovery');
      const recFile = path.join(recDir, 'recovery_snapshot.json');
      if (recoverySnapshotJson) {
        if (!fs.existsSync(recDir)) {
          fs.mkdirSync(recDir, { recursive: true });
        }
        const tmpRec = `${recFile}.tmp_${crypto.randomUUID()}`;
        await fs.promises.writeFile(tmpRec, recoverySnapshotJson, 'utf8');
        await fs.promises.rename(tmpRec, recFile);
      } else if (fs.existsSync(recFile)) {
        try {
          await fs.promises.unlink(recFile);
        } catch {
          // ignore
        }
      }

      if (this.started) {
        this.reschedule();
      }

      return {
        success: true,
        restoredProjectCount: restoreRes.restoredProjectCount,
        safetyBackupPath,
      };
    } catch (err) {
      const needsPassphrase = Boolean((err as any)?.needsPassphrase);
      return {
        success: false,
        needsPassphrase,
        safetyBackupPath,
        rolledBack: Boolean(safetyBackupPath),
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.isRestoring = false;
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      this.emitStatus();
    }
  }

  // -------------------------------------------------------------
  // Automatic Scheduler (Main-Process, Independent of UI)
  // -------------------------------------------------------------

  public start(): void {
    if (this.disposed) return;
    this.started = true;

    // Clean up any stale temporary files from previous crashes
    void this.cleanupStaleTempFiles(this.getConfiguredDestinationDir());

    // Check overdue backup after brief startup grace delay
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.checkAndRunScheduledBackup();
    }, this.startupDelayMs);
    if (typeof this.startupTimer.unref === 'function') this.startupTimer.unref();

    // Periodic check timer
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.intervalTimer = setInterval(() => {
      void this.checkAndRunScheduledBackup();
    }, this.checkIntervalMs);
    if (typeof this.intervalTimer.unref === 'function') this.intervalTimer.unref();

    // Hook Electron powerMonitor for sleep/wake if available
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const electron = require('electron');
      if (electron?.powerMonitor && !this.powerMonitorResumeHandler) {
        this.powerMonitorResumeHandler = () => {
          void this.checkAndRunScheduledBackup();
        };
        electron.powerMonitor.on('resume', this.powerMonitorResumeHandler);
      }
    } catch {
      // Not in Electron (e.g. Vitest)
    }
  }

  public reschedule(): void {
    if (this.disposed) return;
    if (this.deferTimer) {
      clearTimeout(this.deferTimer);
      this.deferTimer = null;
    }
    this.firstDeferredAt = null;
    void this.checkAndRunScheduledBackup();
  }

  public async checkAndRunScheduledBackup(): Promise<BackupCreateResult | null> {
    if (this.disposed || this.isBusy()) return null;

    const frequency = this.getFrequency();
    if (frequency === 'disabled') {
      return null;
    }

    const intervalMs = BACKUP_FREQUENCY_INTERVAL_MS[frequency];
    const lastSuccess = this.dbManager.getPreference(PREF_LAST_SUCCESS_AT, '');
    const nowMs = this.now();

    const isDue =
      !lastSuccess ||
      Number.isNaN(new Date(lastSuccess).getTime()) ||
      nowMs - new Date(lastSuccess).getTime() >= intervalMs;

    if (!isDue) {
      return null;
    }

    // Avoid creating backups while user is actively typing
    const msSinceEdit = nowMs - this.lastUserEditAt;
    if (this.lastUserEditAt > 0 && msSinceEdit < this.typingQuietMs) {
      if (this.firstDeferredAt === null) {
        this.firstDeferredAt = nowMs;
      }
      if (nowMs - this.firstDeferredAt < this.maxTypingDeferMs) {
        if (!this.deferTimer) {
          this.deferTimer = setTimeout(() => {
            this.deferTimer = null;
            void this.checkAndRunScheduledBackup();
          }, Math.min(5_000, this.typingQuietMs));
          if (typeof this.deferTimer.unref === 'function') this.deferTimer.unref();
        }
        return null;
      }
    }

    this.firstDeferredAt = null;
    return this.createBackup({ manual: false, skipIfUnchanged: true });
  }

  public dispose(): void {
    this.started = false;
    this.disposed = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    if (this.deferTimer) {
      clearTimeout(this.deferTimer);
      this.deferTimer = null;
    }
    if (this.powerMonitorResumeHandler) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const electron = require('electron');
        electron?.powerMonitor?.removeListener('resume', this.powerMonitorResumeHandler);
      } catch {
        // ignore
      }
      this.powerMonitorResumeHandler = null;
    }
  }
}
