/**
 * BackupCrypto.ts - Authenticated Encryption, Key Management & Container Framing
 *
 * Implements:
 * - Versioned `.akharbackup` container (`AKHARBK1` + uint32BE header len + JSON manifest + payload)
 * - AES-256-GCM authenticated encryption with AAD binding (formatVersion, backupId, accountId, createdAt, schemaVersion, plaintextSha256)
 * - Per-account random 256-bit DEKs protected by Electron safeStorage (OS Keychain / DPAPI / libsecret)
 * - Optional portable Recovery Passphrase dual-wrapping (scrypt + AES-256-GCM) for cross-device recovery
 * - Fail-closed behavior when safeStorage is unavailable for registered accounts
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  BackupKdfParams,
  BackupManifestHeader,
  BackupSummaryCounts,
  CURRENT_BACKUP_FORMAT_VERSION,
} from '../../types/backup';

export const BACKUP_MAGIC = Buffer.from('AKHARBK1', 'ascii'); // 8 bytes
export const LEGACY_SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii'); // 16 bytes
const KEY_ENVELOPE_PREFIX = 'AKHARKEY1:';
const RP_ENVELOPE_PREFIX = 'AKHARRP1:';
const MAX_HEADER_BYTES = 2 * 1024 * 1024; // 2 MiB sanity cap
const DEFAULT_KDF_PARAMS: BackupKdfParams = { N: 16384, r: 8, p: 1 };

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

function getDefaultSafeStorage(): SafeStorageLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron');
    if (electron && electron.safeStorage) {
      return electron.safeStorage as SafeStorageLike;
    }
  } catch {
    // Not running inside Electron main process (e.g. unit tests without mock)
  }
  return null;
}

export function sha256Hex(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function buildGcmAad(params: {
  formatVersion: number;
  backupId: string;
  accountId: string | null;
  createdAt: string;
  schemaVersion: number;
  plaintextSha256: string;
}): Buffer {
  return Buffer.from(
    JSON.stringify({
      formatVersion: params.formatVersion,
      backupId: params.backupId,
      accountId: params.accountId,
      createdAt: params.createdAt,
      schemaVersion: params.schemaVersion,
      plaintextSha256: params.plaintextSha256,
    }),
    'utf8'
  );
}

function accountKeyFilename(accountId: string, ext: string): string {
  const hash = crypto.createHash('sha256').update(accountId, 'utf8').digest('hex');
  return `${hash}${ext}`;
}

export function setSecurePermissions(targetPath: string, isDir: boolean): void {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(targetPath, isDir ? 0o700 : 0o600);
  } catch {
    // Best-effort on filesystems that don't support POSIX modes
  }
}

/**
 * Manages per-account 256-bit Data Encryption Keys (DEKs) protected by Electron safeStorage,
 * plus optional Recovery Passphrase wrapping for cross-device / OS-reinstall recovery.
 */
export class BackupKeyStore {
  private readonly keysDir: string;
  private readonly safeStorageProvider: () => SafeStorageLike | null;

  constructor(userDataPath: string, safeStorageOverride?: SafeStorageLike | null) {
    this.keysDir = path.join(userDataPath, 'backup-keys');
    this.safeStorageProvider =
      safeStorageOverride !== undefined ? () => safeStorageOverride : getDefaultSafeStorage;
  }

  public isSafeStorageAvailable(): boolean {
    const ss = this.safeStorageProvider();
    return Boolean(ss && typeof ss.isEncryptionAvailable === 'function' && ss.isEncryptionAvailable());
  }

  private assertSafeStorage(): SafeStorageLike {
    const ss = this.safeStorageProvider();
    if (!ss || typeof ss.isEncryptionAvailable !== 'function' || !ss.isEncryptionAvailable()) {
      throw new Error(
        'OS secure credential storage (safeStorage) is unavailable. Registered-account backups require hardware/OS-backed key protection and will not fall back to unencrypted storage.'
      );
    }
    return ss;
  }

  private ensureKeysDir(): void {
    if (!fs.existsSync(this.keysDir)) {
      fs.mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
    }
    setSecurePermissions(this.keysDir, true);
  }

  public hasAccountKey(accountId: string): boolean {
    const keyPath = path.join(this.keysDir, accountKeyFilename(accountId, '.key.enc'));
    return fs.existsSync(keyPath);
  }

  public hasRecoveryPassphrase(accountId: string): boolean {
    const rpPath = path.join(this.keysDir, accountKeyFilename(accountId, '.rp.enc'));
    return fs.existsSync(rpPath);
  }

  /**
   * Returns the existing 32-byte DEK for `accountId`, or generates & seals a new random 256-bit DEK
   * using Electron safeStorage if none exists yet. Fails closed if safeStorage is unavailable.
   */
  public getOrCreateAccountDek(accountId: string): Buffer {
    if (!accountId || !accountId.trim()) {
      throw new Error('Cannot resolve backup encryption key without a valid account ID.');
    }
    const ss = this.assertSafeStorage();
    this.ensureKeysDir();

    const keyPath = path.join(this.keysDir, accountKeyFilename(accountId, '.key.enc'));
    if (fs.existsSync(keyPath)) {
      return this.readSealedDek(keyPath, accountId, ss);
    }

    const dek = crypto.randomBytes(32);
    const envelope = JSON.stringify({
      v: 1,
      accountId,
      createdAt: new Date().toISOString(),
      dekBase64: dek.toString('base64'),
    });
    const encrypted = ss.encryptString(envelope);
    const bufferToWrite = Buffer.concat([Buffer.from(KEY_ENVELOPE_PREFIX, 'utf8'), encrypted]);

    const tmpPath = `${keyPath}.tmp_${crypto.randomUUID()}`;
    fs.writeFileSync(tmpPath, bufferToWrite, { mode: 0o600 });
    setSecurePermissions(tmpPath, false);
    fs.renameSync(tmpPath, keyPath);
    setSecurePermissions(keyPath, false);

    return dek;
  }

  /**
   * Reads an existing 32-byte DEK for `accountId` from safeStorage. Returns null if missing.
   * Throws if safeStorage is unavailable or key file is corrupted/mismatched.
   */
  public getExistingAccountDek(accountId: string): Buffer | null {
    if (!accountId || !accountId.trim()) return null;
    const keyPath = path.join(this.keysDir, accountKeyFilename(accountId, '.key.enc'));
    if (!fs.existsSync(keyPath)) {
      return null;
    }
    const ss = this.assertSafeStorage();
    return this.readSealedDek(keyPath, accountId, ss);
  }

  private readSealedDek(keyPath: string, expectedAccountId: string, ss: SafeStorageLike): Buffer {
    const raw = fs.readFileSync(keyPath);
    const prefixBuf = Buffer.from(KEY_ENVELOPE_PREFIX, 'utf8');
    if (raw.length <= prefixBuf.length || !raw.subarray(0, prefixBuf.length).equals(prefixBuf)) {
      throw new Error('Backup encryption key file is corrupted or has an invalid format.');
    }
    const decrypted = ss.decryptString(raw.subarray(prefixBuf.length));
    const parsed = JSON.parse(decrypted) as { v?: number; accountId?: string; dekBase64?: string };
    if (parsed.v !== 1 || parsed.accountId !== expectedAccountId || !parsed.dekBase64) {
      throw new Error('Backup encryption key metadata mismatch.');
    }
    const dek = Buffer.from(parsed.dekBase64, 'base64');
    if (dek.length !== 32) {
      throw new Error('Invalid backup encryption key length.');
    }
    return dek;
  }

  /**
   * Stores a portable Recovery Passphrase (sealed via safeStorage) so unattended scheduled
   * backups can include a passphrase-wrapped copy of the DEK for cross-device recovery.
   */
  public setRecoveryPassphrase(accountId: string, passphrase: string): void {
    if (!accountId || !accountId.trim()) {
      throw new Error('Valid account ID is required to set a recovery passphrase.');
    }
    if (!passphrase || passphrase.trim().length < 8) {
      throw new Error('Recovery passphrase must be at least 8 non-whitespace characters long.');
    }
    const ss = this.assertSafeStorage();
    this.ensureKeysDir();

    // Ensure DEK exists first
    this.getOrCreateAccountDek(accountId);

    const rpPath = path.join(this.keysDir, accountKeyFilename(accountId, '.rp.enc'));
    const envelope = JSON.stringify({
      v: 1,
      accountId,
      passphrase,
      updatedAt: new Date().toISOString(),
    });
    const encrypted = ss.encryptString(envelope);
    const bufferToWrite = Buffer.concat([Buffer.from(RP_ENVELOPE_PREFIX, 'utf8'), encrypted]);
    const tmpPath = `${rpPath}.tmp_${crypto.randomUUID()}`;
    fs.writeFileSync(tmpPath, bufferToWrite, { mode: 0o600 });
    setSecurePermissions(tmpPath, false);
    fs.renameSync(tmpPath, rpPath);
    setSecurePermissions(rpPath, false);
  }

  public clearRecoveryPassphrase(accountId: string): void {
    if (!accountId) return;
    const rpPath = path.join(this.keysDir, accountKeyFilename(accountId, '.rp.enc'));
    if (fs.existsSync(rpPath)) {
      fs.unlinkSync(rpPath);
    }
  }

  public getSealedRecoveryPassphrase(accountId: string): string | null {
    if (!accountId) return null;
    const rpPath = path.join(this.keysDir, accountKeyFilename(accountId, '.rp.enc'));
    if (!fs.existsSync(rpPath)) return null;
    const ss = this.assertSafeStorage();
    const raw = fs.readFileSync(rpPath);
    const prefixBuf = Buffer.from(RP_ENVELOPE_PREFIX, 'utf8');
    if (raw.length <= prefixBuf.length || !raw.subarray(0, prefixBuf.length).equals(prefixBuf)) {
      return null;
    }
    const decrypted = ss.decryptString(raw.subarray(prefixBuf.length));
    const parsed = JSON.parse(decrypted) as { v?: number; accountId?: string; passphrase?: string };
    if (parsed.v !== 1 || parsed.accountId !== accountId || !parsed.passphrase) {
      return null;
    }
    return parsed.passphrase;
  }
}

export interface PackBackupInput {
  plaintextPayload: Buffer;
  appVersion: string;
  schemaVersion: number;
  accountId: string | null;
  projectCount: number;
  summary: BackupSummaryCounts;
  dek?: Buffer;
  recoveryPassphrase?: string | null;
  backupId?: string;
  createdAt?: string;
}

/**
 * Packs and optionally encrypts (AES-256-GCM) a backup payload into an `AKHARBK1` container.
 */
export function packBackupContainer(input: PackBackupInput): {
  buffer: Buffer;
  header: BackupManifestHeader;
} {
  const backupId = input.backupId || crypto.randomUUID();
  const createdAt = input.createdAt || new Date().toISOString();
  const plaintextSha256 = sha256Hex(input.plaintextPayload);

  let finalPayload: Buffer;
  let header: BackupManifestHeader;

  if (input.accountId !== null) {
    if (!input.dek || input.dek.length !== 32) {
      throw new Error('Cannot create encrypted backup: valid 256-bit DEK is required for registered accounts.');
    }

    const iv = crypto.randomBytes(12); // Fresh 96-bit CSPRNG nonce; never reused
    const aad = buildGcmAad({
      formatVersion: CURRENT_BACKUP_FORMAT_VERSION,
      backupId,
      accountId: input.accountId,
      createdAt,
      schemaVersion: input.schemaVersion,
      plaintextSha256,
    });

    const cipher = crypto.createCipheriv('aes-256-gcm', input.dek, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(input.plaintextPayload), cipher.final()]);
    const authTag = cipher.getAuthTag();

    finalPayload = ciphertext;

    let keyWrapMode: BackupManifestHeader['keyWrapMode'] = 'device_safestorage';
    let passphraseWrappedDekBase64: string | undefined;
    let passphraseWrapIvBase64: string | undefined;
    let passphraseWrapAuthTagBase64: string | undefined;
    let kdfSaltBase64: string | undefined;
    let kdfParams: BackupKdfParams | undefined;

    if (input.recoveryPassphrase) {
      const salt = crypto.randomBytes(16);
      kdfParams = { ...DEFAULT_KDF_PARAMS };
      const kek = crypto.scryptSync(input.recoveryPassphrase, salt, 32, kdfParams);
      const wrapIv = crypto.randomBytes(12);
      const wrapCipher = crypto.createCipheriv('aes-256-gcm', kek, wrapIv);
      wrapCipher.setAAD(Buffer.from(input.accountId, 'utf8'));
      const wrappedDek = Buffer.concat([wrapCipher.update(input.dek), wrapCipher.final()]);
      const wrapTag = wrapCipher.getAuthTag();

      keyWrapMode = 'dual_safestorage_and_passphrase';
      passphraseWrappedDekBase64 = wrappedDek.toString('base64');
      passphraseWrapIvBase64 = wrapIv.toString('base64');
      passphraseWrapAuthTagBase64 = wrapTag.toString('base64');
      kdfSaltBase64 = salt.toString('base64');
    }

    header = {
      formatVersion: CURRENT_BACKUP_FORMAT_VERSION,
      appVersion: input.appVersion,
      schemaVersion: input.schemaVersion,
      createdAt,
      backupId,
      accountId: input.accountId,
      encrypted: true,
      encryptionAlgorithm: 'aes-256-gcm',
      ivBase64: iv.toString('base64'),
      authTagBase64: authTag.toString('base64'),
      keyWrapMode,
      passphraseWrappedDekBase64,
      passphraseWrapIvBase64,
      passphraseWrapAuthTagBase64,
      kdfSaltBase64,
      kdfParams,
      payloadSha256: sha256Hex(finalPayload),
      plaintextSha256,
      payloadByteLength: finalPayload.length,
      projectCount: input.projectCount,
      summary: input.summary,
    };
  } else {
    finalPayload = input.plaintextPayload;
    header = {
      formatVersion: CURRENT_BACKUP_FORMAT_VERSION,
      appVersion: input.appVersion,
      schemaVersion: input.schemaVersion,
      createdAt,
      backupId,
      accountId: null,
      encrypted: false,
      payloadSha256: sha256Hex(finalPayload),
      plaintextSha256,
      payloadByteLength: finalPayload.length,
      projectCount: input.projectCount,
      summary: input.summary,
    };
  }

  const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(headerBuf.length, 0);

  return {
    buffer: Buffer.concat([BACKUP_MAGIC, lenBuf, headerBuf, finalPayload]),
    header,
  };
}

export interface InspectedContainer {
  isLegacySqlite: boolean;
  header?: BackupManifestHeader;
  payloadOffset?: number;
}

/**
 * Parses and validates the outer container framing and payload SHA-256 without decrypting.
 */
export function inspectBackupContainerBuffer(fileBuffer: Buffer): InspectedContainer {
  if (
    fileBuffer.length >= LEGACY_SQLITE_MAGIC.length &&
    fileBuffer.subarray(0, LEGACY_SQLITE_MAGIC.length).equals(LEGACY_SQLITE_MAGIC)
  ) {
    return { isLegacySqlite: true };
  }

  if (
    fileBuffer.length < BACKUP_MAGIC.length + 4 ||
    !fileBuffer.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)
  ) {
    throw new Error('Unrecognized backup file format. Expected Akhar Studio (.akharbackup) container.');
  }

  const headerLen = fileBuffer.readUInt32BE(BACKUP_MAGIC.length);
  if (headerLen === 0 || headerLen > MAX_HEADER_BYTES) {
    throw new Error('Corrupted backup container: invalid manifest header length.');
  }

  const headerStart = BACKUP_MAGIC.length + 4;
  const headerEnd = headerStart + headerLen;
  if (fileBuffer.length < headerEnd) {
    throw new Error('Corrupted or truncated backup container: incomplete manifest header.');
  }

  let header: BackupManifestHeader;
  try {
    header = JSON.parse(fileBuffer.subarray(headerStart, headerEnd).toString('utf8')) as BackupManifestHeader;
  } catch {
    throw new Error('Corrupted backup container: malformed JSON manifest.');
  }

  if (typeof header.formatVersion !== 'number' || header.formatVersion < 1) {
    throw new Error('Invalid backup format version.');
  }
  if (header.formatVersion > CURRENT_BACKUP_FORMAT_VERSION) {
    throw new Error(
      `Backup format version v${header.formatVersion} is newer than this version of Akhar Studio supports (v${CURRENT_BACKUP_FORMAT_VERSION}). Please update Akhar Studio.`
    );
  }

  if (typeof header.createdAt !== 'string' || Number.isNaN(new Date(header.createdAt).getTime())) {
    throw new Error('Corrupted backup container: invalid createdAt timestamp.');
  }
  if (typeof header.plaintextSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(header.plaintextSha256)) {
    throw new Error('Corrupted backup container: invalid plaintext checksum metadata.');
  }
  if (header.encrypted === false && header.accountId !== null) {
    throw new Error('Invalid backup header: account-bound backups must be encrypted.');
  }
  if (header.encrypted === true && (typeof header.accountId !== 'string' || !header.accountId.trim())) {
    throw new Error('Invalid backup header: encrypted backup is missing account identity.');
  }

  const payload = fileBuffer.subarray(headerEnd);
  if (typeof header.payloadByteLength === 'number' && payload.length !== header.payloadByteLength) {
    throw new Error('Corrupted or truncated backup file: payload length mismatch.');
  }
  if (!header.payloadSha256 || sha256Hex(payload) !== header.payloadSha256) {
    throw new Error('Backup integrity check failed: payload checksum mismatch.');
  }

  return {
    isLegacySqlite: false,
    header,
    payloadOffset: headerEnd,
  };
}

export function unwrapDekWithPassphrase(header: BackupManifestHeader, passphrase: string): Buffer {
  if (
    !header.passphraseWrappedDekBase64 ||
    !header.passphraseWrapIvBase64 ||
    !header.passphraseWrapAuthTagBase64 ||
    !header.kdfSaltBase64 ||
    !header.accountId
  ) {
    throw new Error('This backup does not contain a portable recovery passphrase key.');
  }
  const salt = Buffer.from(header.kdfSaltBase64, 'base64');
  const params = header.kdfParams || DEFAULT_KDF_PARAMS;
  const kek = crypto.scryptSync(passphrase, salt, 32, params);
  const iv = Buffer.from(header.passphraseWrapIvBase64, 'base64');
  const authTag = Buffer.from(header.passphraseWrapAuthTagBase64, 'base64');
  const wrapped = Buffer.from(header.passphraseWrappedDekBase64, 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', kek, iv);
  decipher.setAAD(Buffer.from(header.accountId, 'utf8'));
  decipher.setAuthTag(authTag);
  try {
    return Buffer.concat([decipher.update(wrapped), decipher.final()]);
  } catch {
    throw new Error('Incorrect recovery passphrase or corrupted key envelope.');
  }
}

/**
 * Unpacks and (if encrypted) decrypts + authenticates a backup container.
 */
export function unpackBackupContainer(
  fileBuffer: Buffer,
  resolveDek: (header: BackupManifestHeader) => Buffer
): { header: BackupManifestHeader; plaintextPayload: Buffer } {
  const inspected = inspectBackupContainerBuffer(fileBuffer);
  if (inspected.isLegacySqlite || !inspected.header || inspected.payloadOffset === undefined) {
    throw new Error('Cannot unpack legacy raw SQLite file as AKHARBK1 container.');
  }

  const header = inspected.header;
  const payload = fileBuffer.subarray(inspected.payloadOffset);

  if (!header.encrypted) {
    if (sha256Hex(payload) !== header.plaintextSha256) {
      throw new Error('Unencrypted backup integrity check failed: plaintext checksum mismatch.');
    }
    return { header, plaintextPayload: payload };
  }

  if (header.encryptionAlgorithm !== 'aes-256-gcm' || !header.ivBase64 || !header.authTagBase64) {
    throw new Error('Unsupported or incomplete encryption metadata in backup header.');
  }

  const dek = resolveDek(header);
  if (dek.length !== 32) {
    throw new Error('Invalid decryption key length.');
  }

  const iv = Buffer.from(header.ivBase64, 'base64');
  const authTag = Buffer.from(header.authTagBase64, 'base64');
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new Error('Corrupted encryption nonce or authentication tag.');
  }

  const aad = buildGcmAad({
    formatVersion: header.formatVersion,
    backupId: header.backupId,
    accountId: header.accountId,
    createdAt: header.createdAt,
    schemaVersion: header.schemaVersion,
    plaintextSha256: header.plaintextSha256,
  });

  const decipher = crypto.createDecipheriv('aes-256-gcm', dek, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);

  let plaintextPayload: Buffer;
  try {
    plaintextPayload = Buffer.concat([decipher.update(payload), decipher.final()]);
  } catch {
    throw new Error(
      'Backup authentication tag verification failed. The backup file may be corrupted, tampered with, or encrypted with a different key.'
    );
  }

  if (sha256Hex(plaintextPayload) !== header.plaintextSha256) {
    throw new Error('Decrypted backup failed plaintext SHA-256 integrity verification.');
  }

  return { header, plaintextPayload };
}
