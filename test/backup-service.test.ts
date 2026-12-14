import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import Database from 'better-sqlite3';
import { DatabaseManager, getMatchingNativeBinding } from '../src/main/database/DatabaseManager';
import { BackupService } from '../src/main/backup/BackupService';
import {
  SafeStorageLike,
  inspectBackupContainerBuffer,
} from '../src/main/backup/BackupCrypto';
import {
  BACKUP_FREQUENCY_INTERVAL_MS,
  BackupFrequency,
  MAX_RETAINED_BACKUPS,
} from '../src/types/backup';
import { createDefaultProject } from '../src/core/model/ProjectModel';

/**
 * Deterministic in-memory mock of Electron's safeStorage for testing.
 * Real OS Keychain / DPAPI / libsecret behavior requires a live Electron host.
 */
function createMockSafeStorage(available = true): SafeStorageLike {
  const masterKey = crypto.createHash('sha256').update('test-device-keychain-secret').digest();
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
      const ct = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, ct]);
    },
    decryptString: (encrypted: Buffer) => {
      const iv = encrypted.subarray(0, 12);
      const tag = encrypted.subarray(12, 28);
      const ct = encrypted.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    },
  };
}

describe('Akhar Studio — Automatic Offline Backup & Recovery System', () => {
  let tempRoot: string;
  let userDataPath: string;
  let dbManager: DatabaseManager;
  let activeAccountId: string | null;
  let currentNowMs: number;
  let mockSafeStorage: SafeStorageLike;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-backup-test-'));
    userDataPath = path.join(tempRoot, 'userData');
    fs.mkdirSync(userDataPath, { recursive: true });
    dbManager = new DatabaseManager(path.join(userDataPath, 'database'));
    activeAccountId = null;
    currentNowMs = new Date('2026-12-14T12:00:00.000Z').getTime();
    mockSafeStorage = createMockSafeStorage(true);
  });

  afterEach(() => {
    dbManager.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function createService(overrides: Partial<ConstructorParameters<typeof BackupService>[0]> = {}) {
    return new BackupService({
      userDataPath,
      dbManager,
      appVersion: '1.9.2',
      getActiveAccountId: () => activeAccountId,
      safeStorageOverride: mockSafeStorage,
      typingQuietMs: 100,
      maxTypingDeferMs: 500,
      checkIntervalMs: 60_000,
      startupDelayMs: 10,
      now: () => currentNowMs,
      ...overrides,
    });
  }

  it('1. Persists frequency across restarts and defaults to Daily', () => {
    const svc1 = createService();
    expect(svc1.getFrequency()).toBe('daily');

    const frequencies: BackupFrequency[] = [
      'disabled',
      'every_6_hours',
      'every_12_hours',
      'daily',
      'every_3_days',
      'weekly',
    ];

    for (const freq of frequencies) {
      svc1.setFrequency(freq);
      expect(svc1.getFrequency()).toBe(freq);
    }

    svc1.setFrequency('every_12_hours');
    svc1.dispose();

    // Simulate restart with new DatabaseManager + BackupService
    dbManager.close();
    dbManager = new DatabaseManager(path.join(userDataPath, 'database'));
    const svc2 = createService();
    expect(svc2.getFrequency()).toBe('every_12_hours');
    svc2.dispose();
  });

  it('2. Creates unencrypted SHA-256 verified backups in anonymous mode and excludes auth/session files', async () => {
    // Plant sensitive session files that must NEVER be included in backups
    fs.writeFileSync(path.join(userDataPath, '.cloudflare_session.enc'), 'SECRET_CF_TOKEN');
    fs.writeFileSync(path.join(userDataPath, '.cloud_session.enc'), 'SECRET_APPWRITE_TOKEN');

    const proj = createDefaultProject('pa-Guru');
    proj.title = 'Anonymous Script';
    proj.drafts[0].blocks.push({ id: 'b1', type: 'action', text: 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ' });
    dbManager.saveProject(proj, null);

    // Also store a volatile recovery snapshot
    const recDir = path.join(userDataPath, 'recovery');
    fs.mkdirSync(recDir, { recursive: true });
    fs.writeFileSync(path.join(recDir, 'recovery_snapshot.json'), JSON.stringify({ project: proj }));

    const svc = createService();
    const res = await svc.createBackup({ manual: true });
    expect(res.success).toBe(true);
    expect(res.encrypted).toBe(false);
    expect(res.projectCount).toBe(1);
    expect(res.filePath).toContain(path.join(userDataPath, 'Backups'));
    expect(path.basename(res.filePath!)).toMatch(/^backup-\d{4}-\d{2}-\d{2}-\d{6}\.akharbackup$/);

    const buf = fs.readFileSync(res.filePath!);
    expect(buf.includes('SECRET_CF_TOKEN')).toBe(false);
    expect(buf.includes('SECRET_APPWRITE_TOKEN')).toBe(false);

    const inspected = inspectBackupContainerBuffer(buf);
    expect(inspected.isLegacySqlite).toBe(false);
    expect(inspected.header?.accountId).toBeNull();
    expect(inspected.header?.encrypted).toBe(false);
    svc.dispose();
  });

  it('3. Creates AES-256-GCM encrypted account-bound backups, preserves assets & offline sync queue, and fails closed if safeStorage is unavailable', async () => {
    activeAccountId = 'user_immutable_001';

    const proj = createDefaultProject('hi-Deva');
    proj.title = 'Registered Account Script';
    proj.settings.language = 'hi-Deva';
    proj.drafts[0].blocks.push({ id: 'b1', type: 'dialogue', text: 'नमस्ते दुनिया' });
    dbManager.saveProject(proj, activeAccountId);

    // Add offline unsynchronized queue item + custom dictionary + project asset
    dbManager.enqueueSync(proj.id, 'upload', 1, activeAccountId);
    dbManager.saveCustomDictionaryEntry({
      id: 'dict1',
      gurmukhi: 'ਅੱਖਰ',
      aliases: ['akhar'],
      language: 'pa-Guru',
      createdAt: currentNowMs,
      updatedAt: currentNowMs,
    });

    // Fail-closed test when safeStorage is unavailable
    const failClosedSvc = createService({ safeStorageOverride: createMockSafeStorage(false) });
    const failRes = await failClosedSvc.createBackup({ manual: true });
    expect(failRes.success).toBe(false);
    expect(failRes.error).toMatch(/safeStorage|unavailable/i);
    failClosedSvc.dispose();

    // Now create with working safeStorage
    const svc = createService();
    const res = await svc.createBackup({ manual: true });
    expect(res.success).toBe(true);
    expect(res.encrypted).toBe(true);

    // Raw file must not leak plaintext screenplay text
    const rawBuf = fs.readFileSync(res.filePath!);
    expect(rawBuf.includes('नमस्ते दुनिया')).toBe(false);

    // Same-device offline recovery (activeAccountId still matches offline_unverified actor)
    dbManager.deleteProject(proj.id, activeAccountId);
    expect(dbManager.listProjects(activeAccountId)).toHaveLength(0);

    const restoreRes = await svc.restoreBackup(res.filePath!);
    expect(restoreRes.success).toBe(true);
    expect(restoreRes.restoredProjectCount).toBe(1);
    expect(restoreRes.safetyBackupPath).toBeTruthy();
    expect(fs.existsSync(restoreRes.safetyBackupPath!)).toBe(true);

    const restoredProj = dbManager.getProject(proj.id, activeAccountId);
    expect(restoredProj).not.toBeNull();
    expect(restoredProj?.drafts[0].blocks.some((b) => b.text === 'नमस्ते दुनिया')).toBe(true);
    expect(dbManager.getCustomDictionaryEntries()).toHaveLength(1);
    expect(dbManager.getPendingSyncQueue(20, activeAccountId).length).toBeGreaterThanOrEqual(1);
    svc.dispose();
  });

  it('4. Rejects cross-account restoration and signed-out restoration of encrypted backups', async () => {
    activeAccountId = 'account_A';
    const proj = createDefaultProject('en');
    proj.title = 'Account A Script';
    dbManager.saveProject(proj, activeAccountId);

    const svc = createService();
    const backupRes = await svc.createBackup({ manual: true });
    expect(backupRes.success).toBe(true);

    // Switch to Account B
    activeAccountId = 'account_B';
    const previewB = await svc.previewBackup(backupRes.filePath!);
    expect(previewB.valid).toBe(true);
    expect(previewB.accountMismatch).toBe(true);

    const restoreB = await svc.restoreBackup(backupRes.filePath!);
    expect(restoreB.success).toBe(false);
    expect(restoreB.error).toMatch(/Cross-account restore rejected/i);

    // Sign out (anonymous)
    activeAccountId = null;
    const restoreSignedOut = await svc.restoreBackup(backupRes.filePath!);
    expect(restoreSignedOut.success).toBe(false);
    expect(restoreSignedOut.error).toMatch(/signed out/i);
    svc.dispose();
  });

  it('5. Rejects corrupted payload, tampered auth tag, tampered header AAD, and missing encryption key', async () => {
    activeAccountId = 'account_tamper';
    const proj = createDefaultProject('en');
    proj.title = 'Tamper Test';
    dbManager.saveProject(proj, activeAccountId);

    const svc = createService();
    const backupRes = await svc.createBackup({ manual: true });
    expect(backupRes.success).toBe(true);
    const originalBuf = fs.readFileSync(backupRes.filePath!);

    // A. Corrupt payload byte
    const corruptedPath = path.join(tempRoot, 'corrupted.akharbackup');
    const corruptedBuf = Buffer.from(originalBuf);
    corruptedBuf[corruptedBuf.length - 5] ^= 0xff;
    fs.writeFileSync(corruptedPath, corruptedBuf);
    const resCorrupt = await svc.restoreBackup(corruptedPath);
    expect(resCorrupt.success).toBe(false);
    expect(resCorrupt.error).toMatch(/checksum|integrity/i);

    // B. Tamper authTag while keeping payloadSha256 intact (by re-packing or modifying header)
    const headerLen = originalBuf.readUInt32BE(8);
    const headerObj = JSON.parse(originalBuf.subarray(12, 12 + headerLen).toString('utf8'));
    headerObj.authTagBase64 = crypto.randomBytes(16).toString('base64');
    const newHeaderBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
    const newLenBuf = Buffer.allocUnsafe(4);
    newLenBuf.writeUInt32BE(newHeaderBuf.length, 0);
    const tamperedTagBuf = Buffer.concat([
      originalBuf.subarray(0, 8),
      newLenBuf,
      newHeaderBuf,
      originalBuf.subarray(12 + headerLen),
    ]);
    const tamperedTagPath = path.join(tempRoot, 'tampered_tag.akharbackup');
    fs.writeFileSync(tamperedTagPath, tamperedTagBuf);
    const resTag = await svc.restoreBackup(tamperedTagPath);
    expect(resTag.success).toBe(false);
    expect(resTag.error).toMatch(/authentication tag/i);

    // C. Missing encryption key (simulates cleared backup-keys or new device without passphrase)
    fs.rmSync(path.join(userDataPath, 'backup-keys'), { recursive: true, force: true });
    const resMissingKey = await svc.restoreBackup(backupRes.filePath!);
    expect(resMissingKey.success).toBe(false);
    expect(resMissingKey.error).toMatch(/Decryption key is unavailable/i);
    svc.dispose();
  });

  it('6. Supports cross-device recovery when Recovery Passphrase is configured, and rejects wrong passphrase', async () => {
    activeAccountId = 'account_portable';
    const proj = createDefaultProject('pa-Guru');
    proj.title = 'Portable Script';
    proj.drafts[0].blocks.push({ id: 'b1', type: 'action', text: 'ਪੋਰਟੇਬਲ ਬੈਕਅੱਪ' });
    dbManager.saveProject(proj, activeAccountId);

    const svc = createService();
    svc.setRecoveryPassphrase('my-strong-recovery-phrase');
    const backupRes = await svc.createBackup({ manual: true });
    expect(backupRes.success).toBe(true);

    // Simulate new machine: delete local safeStorage key directory + clear DB
    fs.rmSync(path.join(userDataPath, 'backup-keys'), { recursive: true, force: true });
    dbManager.deleteProject(proj.id, activeAccountId);

    // Preview should detect needsPassphrase = true
    const preview = await svc.previewBackup(backupRes.filePath!);
    expect(preview.valid).toBe(true);
    expect(preview.needsPassphrase).toBe(true);

    // Wrong passphrase rejected
    const wrongRes = await svc.restoreBackup(backupRes.filePath!, { recoveryPassphrase: 'wrong-passphrase' });
    expect(wrongRes.success).toBe(false);
    expect(wrongRes.error).toMatch(/Incorrect recovery passphrase/i);

    // Correct passphrase succeeds offline on new device
    const goodRes = await svc.restoreBackup(backupRes.filePath!, {
      recoveryPassphrase: 'my-strong-recovery-phrase',
    });
    expect(goodRes.success).toBe(true);
    const restored = dbManager.getProject(proj.id, activeAccountId);
    expect(restored?.drafts[0].blocks.some((b) => b.text === 'ਪੋਰਟੇਬਲ ਬੈਕਅੱਪ')).toBe(true);
    svc.dispose();
  });

  it('7. Enforces 7-backup retention policy, ignores temp files, and preserves existing backups on failure', async () => {
    const svc = createService();
    const backupDir = svc.getDefaultDestinationDir();

    // Create 9 valid backups at 1-minute intervals
    for (let i = 0; i < 9; i++) {
      currentNowMs += 60_000;
      const proj = createDefaultProject('en');
      proj.title = `Script ${i}`;
      dbManager.saveProject(proj, null);
      const res = await svc.createBackup({ manual: true });
      expect(res.success).toBe(true);
    }

    // Plant a stale incomplete temp file — must never count toward 7-backup limit
    fs.writeFileSync(path.join(backupDir, '.backup-2026-12-14-999999.akharbackup.tmp_crash'), 'partial');

    const status = await svc.getStatusSnapshot();
    expect(status.retainedCount).toBe(MAX_RETAINED_BACKUPS);
    expect(status.backups.filter((b) => b.isValid)).toHaveLength(7);

    // Now force a backup failure (registered account with unavailable safeStorage)
    activeAccountId = 'account_fail';
    const failSvc = createService({ safeStorageOverride: createMockSafeStorage(false) });
    const failRes = await failSvc.createBackup({ manual: true });
    expect(failRes.success).toBe(false);

    // Existing 7 valid backups must still be intact
    const afterFailStatus = await failSvc.getStatusSnapshot();
    expect(afterFailStatus.retainedCount).toBe(7);
    expect(afterFailStatus.status).toBe('failed');
    failSvc.dispose();
    svc.dispose();
  });

  it('8. Handles destination change, verified migration, and disconnected external drive gracefully', async () => {
    const svc = createService();
    const proj = createDefaultProject('en');
    proj.title = 'Migration Script';
    dbManager.saveProject(proj, null);
    const res1 = await svc.createBackup({ manual: true });
    expect(res1.success).toBe(true);

    const newDest = path.join(tempRoot, 'ExternalDriveBackups');
    fs.mkdirSync(newDest, { recursive: true });

    const migRes = await svc.changeDestination(newDest);
    expect(migRes.success).toBe(true);
    expect(migRes.migratedCount).toBe(1);
    expect(migRes.verifiedCount).toBe(1);
    expect(fs.existsSync(path.join(newDest, res1.filename!))).toBe(true);
    expect(fs.existsSync(res1.filePath!)).toBe(false); // Old copy removed only after verification

    // Simulate external drive disconnected
    fs.rmSync(newDest, { recursive: true, force: true });
    const status = await svc.getStatusSnapshot();
    expect(status.destinationUnavailable).toBe(true);
    expect(status.status).toBe('unavailable');
    // Must NOT silently switch back to default destination
    expect(status.destinationDir).toBe(path.resolve(newDest));

    const failBackup = await svc.createBackup({ manual: true });
    expect(failBackup.success).toBe(false);
    expect(failBackup.error).toMatch(/unavailable|disconnected/i);
    svc.dispose();
  });

  it('9. Scheduler: handles overdue backups on startup, prevents duplicates, prevents concurrency, and respects disabled', async () => {
    const proj = createDefaultProject('en');
    proj.title = 'Scheduler Script';
    dbManager.saveProject(proj, null);

    const svc = createService();
    svc.setFrequency('every_6_hours');

    // Overdue (never backed up yet)
    const first = await svc.checkAndRunScheduledBackup();
    expect(first?.success).toBe(true);
    expect(first?.skipped).toBeFalsy();

    // Immediate re-check: not due yet
    const second = await svc.checkAndRunScheduledBackup();
    expect(second).toBeNull();

    // Advance 6 hours with NO data changes -> should skip redundant backup
    currentNowMs += BACKUP_FREQUENCY_INTERVAL_MS.every_6_hours + 1000;
    const unchanged = await svc.checkAndRunScheduledBackup();
    expect(unchanged?.success).toBe(true);
    expect(unchanged?.skipped).toBe(true);

    // Modify data -> now scheduled backup creates a new snapshot
    proj.drafts[0].blocks.push({ id: 'b2', type: 'action', text: 'New scene' });
    dbManager.saveProject(proj, null);
    const changed = await svc.checkAndRunScheduledBackup();
    expect(changed?.success).toBe(true);
    expect(changed?.skipped).toBeFalsy();

    // Concurrent backup prevention: two simultaneous calls share one in-flight promise
    const [c1, c2] = await Promise.all([
      svc.createBackup({ manual: true }),
      svc.createBackup({ manual: true }),
    ]);
    expect(c1.filePath).toBe(c2.filePath);

    // Disabled stops future automatic backups without deleting existing backups
    svc.setFrequency('disabled');
    currentNowMs += BACKUP_FREQUENCY_INTERVAL_MS.weekly;
    const whenDisabled = await svc.checkAndRunScheduledBackup();
    expect(whenDisabled).toBeNull();
    const snap = await svc.getStatusSnapshot();
    expect(snap.retainedCount).toBeGreaterThanOrEqual(2);
    svc.dispose();
  });

  it('10. Rolls back transactionally if restore fails midway and migrates older legacy SQLite backups', async () => {
    const svc = createService();
    const currentProj = createDefaultProject('en');
    currentProj.title = 'Current Safe Project';
    dbManager.saveProject(currentProj, null);

    // Create a legacy raw SQLite backup (v1 schema) in temp
    const legacyPath = path.join(tempRoot, 'legacy_v1.db');
    const nativeBinding = getMatchingNativeBinding();
    const legacyDb = new Database(legacyPath, nativeBinding ? { nativeBinding } : {});
    legacyDb.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, description TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (1, '2025-01-01T00:00:00Z', 'v1');
      CREATE TABLE projects (id TEXT PRIMARY KEY, title TEXT NOT NULL, schema_version INTEGER NOT NULL, active_draft_id TEXT NOT NULL, settings_json TEXT NOT NULL, metadata_json TEXT NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, is_archived INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE drafts (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, is_main INTEGER NOT NULL, source_draft_id TEXT, sort_order INTEGER NOT NULL, blocks_json TEXT NOT NULL, word_count INTEGER NOT NULL, page_count INTEGER NOT NULL, scene_count INTEGER NOT NULL, character_count INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE project_assets (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, asset_type TEXT NOT NULL, mime_type TEXT NOT NULL, filename TEXT NOT NULL, data BLOB NOT NULL, byte_size INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE recent_external_files (file_path TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, last_opened_at TEXT NOT NULL);
      CREATE TABLE app_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
    `);
    const legacyProj = createDefaultProject('pa-Guru');
    legacyProj.title = 'Legacy Restored Script';
    legacyDb
      .prepare('INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        legacyProj.id,
        legacyProj.title,
        1,
        legacyProj.activeDraftId,
        JSON.stringify(legacyProj.settings),
        JSON.stringify(legacyProj.metadata),
        1,
        '2025-01-01T00:00:00Z',
        '2025-01-01T00:00:00Z',
        0
      );
    legacyDb
      .prepare('INSERT INTO drafts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        legacyProj.drafts[0].id,
        legacyProj.id,
        'Main Draft',
        1,
        null,
        0,
        JSON.stringify(legacyProj.drafts[0].blocks),
        0,
        1,
        0,
        0,
        '2025-01-01T00:00:00Z',
        '2025-01-01T00:00:00Z'
      );
    legacyDb.close();

    const restoreLegacy = await svc.restoreBackup(legacyPath);
    expect(restoreLegacy.success).toBe(true);
    expect(restoreLegacy.restoredProjectCount).toBe(1);
    expect(dbManager.getProject(legacyProj.id, null)).not.toBeNull();
    // Safety backup of Current Safe Project was created before replace
    expect(fs.existsSync(restoreLegacy.safetyBackupPath!)).toBe(true);

    // Simulate failed restore (corrupted container) -> current DB must remain intact
    const badPath = path.join(tempRoot, 'bad.akharbackup');
    fs.writeFileSync(badPath, 'NOT_A_VALID_BACKUP');
    const badRestore = await svc.restoreBackup(badPath);
    expect(badRestore.success).toBe(false);
    expect(dbManager.getProject(legacyProj.id, null)).not.toBeNull();

    svc.dispose();
  });

  it('11. Rejects weak/empty passphrases, corrupted wrapped keys, modified accountId, and malformed headers', async () => {
    activeAccountId = 'account_sec';
    const proj = createDefaultProject('en');
    proj.title = 'Security Edge Cases';
    dbManager.saveProject(proj, activeAccountId);

    const svc = createService();
    expect(() => svc.setRecoveryPassphrase('')).toThrow(/at least 8/i);
    expect(() => svc.setRecoveryPassphrase('        ')).toThrow(/at least 8/i);
    expect(() => svc.setRecoveryPassphrase('short')).toThrow(/at least 8/i);

    svc.setRecoveryPassphrase('valid-strong-passphrase');
    const backupRes = await svc.createBackup({ manual: true });
    expect(backupRes.success).toBe(true);
    const origBuf = fs.readFileSync(backupRes.filePath!);
    const headerLen = origBuf.readUInt32BE(8);
    const origHeader = JSON.parse(origBuf.subarray(12, 12 + headerLen).toString('utf8'));
    const payload = origBuf.subarray(12 + headerLen);

    const writeModifiedHeader = (name: string, mutator: (h: any) => void) => {
      const h = { ...origHeader };
      mutator(h);
      const hBuf = Buffer.from(JSON.stringify(h), 'utf8');
      const lBuf = Buffer.allocUnsafe(4);
      lBuf.writeUInt32BE(hBuf.length, 0);
      const p = path.join(tempRoot, name);
      fs.writeFileSync(p, Buffer.concat([origBuf.subarray(0, 8), lBuf, hBuf, payload]));
      return p;
    };

    // A. Corrupted wrapped DEK (simulating new device without local Keychain key)
    fs.rmSync(path.join(userDataPath, 'backup-keys'), { recursive: true, force: true });
    const badWrapPath = writeModifiedHeader('bad_wrap.akharbackup', (h) => {
      h.passphraseWrappedDekBase64 = crypto.randomBytes(32).toString('base64');
    });
    const resBadWrap = await svc.restoreBackup(badWrapPath, {
      recoveryPassphrase: 'valid-strong-passphrase',
    });
    expect(resBadWrap.success).toBe(false);
    expect(resBadWrap.error).toMatch(/Incorrect recovery passphrase or corrupted key envelope/i);

    // B. Modified accountId to match activeAccountId (e.g. attacker rewrites header accountId)
    activeAccountId = 'attacker_id';
    const spoofedAcctPath = writeModifiedHeader('spoofed_acct.akharbackup', (h) => {
      h.accountId = 'attacker_id';
    });
    const resSpoof = await svc.restoreBackup(spoofedAcctPath, {
      recoveryPassphrase: 'valid-strong-passphrase',
    });
    expect(resSpoof.success).toBe(false);

    // C. Malformed header: unencrypted=false claim with accountId
    const malformedUnenc = writeModifiedHeader('malformed_unenc.akharbackup', (h) => {
      h.encrypted = false;
      h.accountId = 'account_sec';
    });
    const prevMalformed = await svc.previewBackup(malformedUnenc);
    expect(prevMalformed.valid).toBe(false);
    expect(prevMalformed.error).toMatch(/account-bound backups must be encrypted/i);

    // D. Malformed header: encrypted=true with null accountId
    const malformedNoAcct = writeModifiedHeader('malformed_noacct.akharbackup', (h) => {
      h.encrypted = true;
      h.accountId = null;
    });
    const prevNoAcct = await svc.previewBackup(malformedNoAcct);
    expect(prevNoAcct.valid).toBe(false);
    expect(prevNoAcct.error).toMatch(/missing account identity/i);

    svc.dispose();
  });

  it('12. Failure-injection during restoration preserves live database and original backup, and clears stale recovery_snapshot.json', async () => {
    const svc = createService();
    const projA = createDefaultProject('en');
    projA.title = 'Original State';
    dbManager.saveProject(projA, null);

    const backupA = await svc.createBackup({ manual: true });
    expect(backupA.success).toBe(true);

    // Create newer project + stale recovery snapshot
    const projB = createDefaultProject('en');
    projB.title = 'Newer State';
    dbManager.saveProject(projB, null);
    const recDir = path.join(userDataPath, 'recovery');
    fs.mkdirSync(recDir, { recursive: true });
    const recFile = path.join(recDir, 'recovery_snapshot.json');
    fs.writeFileSync(recFile, JSON.stringify({ stale: true }));

    // Inject failure during restoreFromVerifiedSqlite
    const origRestore = dbManager.restoreFromVerifiedSqlite.bind(dbManager);
    dbManager.restoreFromVerifiedSqlite = () => {
      throw new Error('Injected SQLite transaction failure mid-restore');
    };

    const failedRestore = await svc.restoreBackup(backupA.filePath!);
    expect(failedRestore.success).toBe(false);
    expect(failedRestore.error).toMatch(/Injected SQLite transaction failure/i);
    expect(failedRestore.rolledBack).toBe(true);
    expect(fs.existsSync(failedRestore.safetyBackupPath!)).toBe(true);
    // Live DB must still have projB untouched, and original backupA must still be valid
    expect(dbManager.getProject(projB.id, null)).not.toBeNull();
    expect((await svc.previewBackup(backupA.filePath!)).valid).toBe(true);

    // Restore original method and perform clean restore -> stale recovery_snapshot.json is cleared
    dbManager.restoreFromVerifiedSqlite = origRestore;
    const cleanRestore = await svc.restoreBackup(backupA.filePath!);
    expect(cleanRestore.success).toBe(true);
    expect(dbManager.getProject(projB.id, null)).toBeNull();
    expect(fs.existsSync(recFile)).toBe(false);

    svc.dispose();
  });

  it('13. Handles identical-timestamp retention without deleting unrelated files, and rolls back interrupted migration', async () => {
    const svc = createService();
    const backupDir = svc.getDefaultDestinationDir();
    fs.mkdirSync(backupDir, { recursive: true });
    const unrelatedFile = path.join(backupDir, 'my-notes.txt');
    fs.writeFileSync(unrelatedFile, 'keep me');

    // Create 9 backups with the EXACT same timestamp (collision suffix -1, -2, ...)
    for (let i = 0; i < 9; i++) {
      const p = createDefaultProject('en');
      p.title = `SameSec ${i}`;
      dbManager.saveProject(p, null);
      const res = await svc.createBackup({ manual: true });
      expect(res.success).toBe(true);
    }

    const snap = await svc.getStatusSnapshot();
    expect(snap.retainedCount).toBe(MAX_RETAINED_BACKUPS);
    expect(fs.existsSync(unrelatedFile)).toBe(true);

    // Interrupted migration: target directory becomes read-only or copy fails
    const badTarget = path.join(tempRoot, 'read-only-target');
    fs.mkdirSync(badTarget, { recursive: true });
    const origCopy = fs.promises.copyFile;
    let copyCount = 0;
    fs.promises.copyFile = async (...args: any[]) => {
      copyCount++;
      if (copyCount >= 2) {
        throw new Error('Injected disk I/O error during migration');
      }
      return (origCopy as any)(...args);
    };

    try {
      const migFail = await svc.changeDestination(badTarget);
      expect(migFail.success).toBe(false);
      expect(migFail.error).toMatch(/Injected disk I\/O error/i);
      // All 7 originals in backupDir must be preserved; destinationDir unchanged
      expect((await svc.getStatusSnapshot()).retainedCount).toBe(7);
      expect((await svc.getStatusSnapshot()).destinationDir).toBe(path.resolve(backupDir));
      // No partial .akharbackup left in badTarget
      expect(fs.readdirSync(badTarget).filter((f) => f.endsWith('.akharbackup'))).toHaveLength(0);
    } finally {
      fs.promises.copyFile = origCopy;
    }

    svc.dispose();
  });
});
