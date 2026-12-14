/**
 * backup.ts - Types for Akhar Studio Automatic Offline Backup & Recovery System
 */

export type BackupFrequency =
  | 'disabled'
  | 'every_6_hours'
  | 'every_12_hours'
  | 'daily'
  | 'every_3_days'
  | 'weekly';

export const BACKUP_FREQUENCY_INTERVAL_MS: Record<Exclude<BackupFrequency, 'disabled'>, number> = {
  every_6_hours: 6 * 60 * 60 * 1000,
  every_12_hours: 12 * 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
  every_3_days: 3 * 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

export const MAX_RETAINED_BACKUPS = 7;
export const CURRENT_BACKUP_FORMAT_VERSION = 1;

export interface BackupSummaryCounts {
  projects: number;
  drafts: number;
  assets: number;
  customDictionaryEntries: number;
}

export interface BackupKdfParams {
  N: number;
  r: number;
  p: number;
}

export interface BackupManifestHeader {
  formatVersion: number;
  appVersion: string;
  schemaVersion: number;
  createdAt: string;
  backupId: string;
  /** Immutable userId for registered accounts; null for anonymous usage. */
  accountId: string | null;
  encrypted: boolean;
  encryptionAlgorithm?: 'aes-256-gcm';
  ivBase64?: string;
  authTagBase64?: string;
  keyWrapMode?: 'device_safestorage' | 'dual_safestorage_and_passphrase';
  passphraseWrappedDekBase64?: string;
  passphraseWrapIvBase64?: string;
  passphraseWrapAuthTagBase64?: string;
  kdfSaltBase64?: string;
  kdfParams?: BackupKdfParams;
  payloadSha256: string;
  plaintextSha256: string;
  payloadByteLength: number;
  projectCount: number;
  summary: BackupSummaryCounts;
}

export interface BackupRecordInfo {
  filePath: string;
  filename: string;
  createdAt: string;
  sizeBytes: number;
  encrypted: boolean;
  accountId: string | null;
  projectCount: number;
  formatVersion: number;
  schemaVersion: number;
  isValid: boolean;
  isLegacyFormat?: boolean;
  hasRecoveryPassphraseWrap?: boolean;
  error?: string;
}

export type BackupOperationStatus = 'idle' | 'running' | 'success' | 'failed' | 'unavailable';

export interface BackupStatusSnapshot {
  frequency: BackupFrequency;
  status: BackupOperationStatus;
  lastSuccessfulBackupAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  nextScheduledBackupAt: string | null;
  retainedCount: number;
  maxRetained: number;
  destinationDir: string;
  isDefaultDestination: boolean;
  destinationUnavailable: boolean;
  destinationError: string | null;
  isEncryptedAccount: boolean;
  activeAccountId: string | null;
  hasRecoveryPassphrase: boolean;
  safeStorageAvailable: boolean;
  isBusy: boolean;
  backups: BackupRecordInfo[];
}

export interface BackupCreateResult {
  success: boolean;
  skipped?: boolean;
  reason?: string;
  filePath?: string;
  filename?: string;
  createdAt?: string;
  encrypted?: boolean;
  projectCount?: number;
  retainedCount?: number;
  error?: string;
}

export interface BackupRestorePreview {
  valid: boolean;
  filePath: string;
  filename: string;
  formatVersion: number;
  schemaVersion: number;
  appVersion?: string;
  createdAt?: string;
  accountId: string | null;
  encrypted: boolean;
  isLegacyFormat?: boolean;
  hasRecoveryPassphraseWrap?: boolean;
  needsPassphrase?: boolean;
  compatible: boolean;
  compatibilityReason?: string;
  accountMismatch?: boolean;
  accountMismatchReason?: string;
  projectCount?: number;
  summary?: BackupSummaryCounts;
  error?: string;
}

export interface BackupRestoreResult {
  success: boolean;
  canceled?: boolean;
  restoredProjectCount?: number;
  safetyBackupPath?: string;
  needsPassphrase?: boolean;
  rolledBack?: boolean;
  error?: string;
}

export interface BackupChangeLocationResult {
  success: boolean;
  canceled?: boolean;
  destinationDir?: string;
  migratedCount?: number;
  verifiedCount?: number;
  error?: string;
}
