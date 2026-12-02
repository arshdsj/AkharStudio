/**
 * visibility-isolation.test.ts - Phase 5.2.4E Account-Scoped Project Visibility Tests
 *
 * Verifies main-process / SQLite visibility isolation across authenticated,
 * offline_unverified, signed_out, legacy NULL-owned, and external recent-file paths.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (str: string) => Buffer.from(`MOCK_ENC:${str}`, 'utf8'),
    decryptString: (buf: Buffer) => {
      const text = buf.toString('utf8');
      if (!text.startsWith('MOCK_ENC:')) throw new Error('Corrupted');
      return text.replace('MOCK_ENC:', '');
    },
  },
  app: { getPath: () => os.tmpdir() },
}));

import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { AppwriteCloudManager } from '../src/main/cloud/AppwriteCloudManager';
import { createDefaultProject } from '../src/core/model/ProjectModel';

describe('Phase 5.2.4E — Account-Scoped Project Visibility Isolation', () => {
  let tempDir: string;
  let db: DatabaseManager;
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = originalFetch;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-vis-test-'));
    db = new DatabaseManager(path.join(tempDir, 'db'));
  });

  afterEach(() => {
    global.fetch = originalFetch;
    db.close();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('1. Account A sees its own projects via listProjects and getProject', () => {
    const projA = createDefaultProject();
    projA.title = 'Account A Screenplay';
    db.createProject(projA, 'user_a');

    expect(db.listProjects('user_a').map((p) => p.id)).toEqual([projA.id]);
    expect(db.getProject(projA.id, 'user_a')?.title).toBe('Account A Screenplay');
  });

  it('2. Account B cannot list Account A projects', () => {
    const projA = createDefaultProject();
    projA.title = 'Account A Secret';
    db.createProject(projA, 'user_a');

    const projB = createDefaultProject();
    projB.title = 'Account B Script';
    db.createProject(projB, 'user_b');

    const listB = db.listProjects('user_b');
    expect(listB.map((p) => p.id)).toEqual([projB.id]);
    expect(listB.some((p) => p.id === projA.id)).toBe(false);
  });

  it('3. Account B cannot retrieve Account A project through individual project retrieval', () => {
    const projA = createDefaultProject();
    projA.title = 'Account A Private';
    db.createProject(projA, 'user_a');

    expect(db.getProject(projA.id, 'user_b')).toBeNull();
    expect(db.canAccessProjectOrExternalFile(projA.id, undefined, 'user_b')).toBe(false);
  });

  it('4. Account A projects remain hidden when signed out (actorId === null)', () => {
    const projA = createDefaultProject();
    projA.title = 'Account A Owned';
    db.createProject(projA, 'user_a');

    expect(db.listProjects(null)).toHaveLength(0);
    expect(db.getProject(projA.id, null)).toBeNull();
    expect(db.getRecentProjects(null)).toHaveLength(0);
    expect(db.canAccessProjectOrExternalFile(projA.id, undefined, null)).toBe(false);
  });

  it('5. offline_unverified sees only its last verified owner projects', async () => {
    const projA = createDefaultProject();
    projA.title = 'A Offline Project';
    db.createProject(projA, 'user_a');

    const projB = createDefaultProject();
    projB.title = 'B Project';
    db.createProject(projB, 'user_b');

    const userDataDir = path.join(tempDir, 'ud');
    const cloud1 = new AppwriteCloudManager(userDataDir);
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (h: string) => (h.toLowerCase() === 'x-fallback-cookies' ? '{"a_session":"a"}' : null) },
      json: async () => ({}),
    }) as any;
    (cloud1 as any).account.get = vi.fn().mockResolvedValue({
      $id: 'user_a',
      email: 'a@test.local',
      name: 'A',
      emailVerification: true,
    });
    await cloud1.login({ email: 'a@test.local', password: 'Password123!' });

    // Restart offline
    const cloudOffline = new AppwriteCloudManager(userDataDir);
    (cloudOffline as any).account.get = vi.fn().mockRejectedValue(new Error('offline'));
    const offRes = await cloudOffline.restoreSession();
    expect(offRes.state).toBe('offline_unverified');
    expect(cloudOffline.getSyncAuthContext()).toBeNull();

    const actorId = cloudOffline.getLocalActorId();
    expect(actorId).toBe('user_a');
    expect(db.listProjects(actorId).map((p) => p.id)).toEqual([projA.id]);
    expect(db.getProject(projB.id, actorId)).toBeNull();
  });

  it('6. NULL-owner legacy local projects remain accessible when signed in and are not auto-claimed by authenticated accounts', () => {
    const legacy = createDefaultProject();
    legacy.title = 'Legacy Local Draft';
    db.createProject(legacy, null);

    // Accessible when signed out as local-only
    expect(db.listProjects(null).map((p) => p.id)).toEqual([legacy.id]);
    expect(db.getProject(legacy.id, null)?.title).toBe('Legacy Local Draft');

    // Remains visible and accessible when signed in, without being auto-claimed
    expect(db.listProjects('user_a').map((p) => p.id)).toEqual([legacy.id]);
    expect(db.getProject(legacy.id, 'user_a')?.title).toBe('Legacy Local Draft');
    expect(db.getProjectOwner(legacy.id)).toBeNull();
  });

  it('7. Foreign-owned projects remain preserved in SQLite after account switching', () => {
    const projA = createDefaultProject();
    projA.title = 'Account A Preserved';
    db.createProject(projA, 'user_a');

    // Switch to B, then signed out, then back to A
    expect(db.listProjects('user_b')).toHaveLength(0);
    expect(db.listProjects(null)).toHaveLength(0);
    expect(db.listProjects('user_a').map((p) => p.id)).toEqual([projA.id]);
    expect(db.getProject(projA.id, 'user_a')?.title).toBe('Account A Preserved');
  });

  it('8. Recent-project lists and external file records cannot reveal foreign projects', () => {
    const extPathA = path.join(tempDir, 'A_Script.scriptproject');
    const extPathB = path.join(tempDir, 'B_Script.scriptproject');
    fs.writeFileSync(extPathA, '{}');
    fs.writeFileSync(extPathB, '{}');

    const projA = createDefaultProject();
    projA.title = 'Account A External';
    db.createProject(projA, 'user_a');
    db.recordExternalFile(extPathA, projA.title, projA.id, 'user_a');

    const projB = createDefaultProject();
    projB.title = 'Account B External';
    db.createProject(projB, 'user_b');
    db.recordExternalFile(extPathB, projB.title, projB.id, 'user_b');

    const recentsB = db.getRecentProjects('user_b');
    expect(recentsB.some((r) => r.title === 'Account A External' || r.filePath === extPathA)).toBe(false);
    expect(recentsB.some((r) => r.title === 'Account B External')).toBe(true);

    const recentsSignedOut = db.getRecentProjects(null);
    expect(recentsSignedOut).toHaveLength(0);

    expect(db.canAccessProjectOrExternalFile(projA.id, extPathA, 'user_b')).toBe(false);
    expect(db.canAccessProjectOrExternalFile(projA.id, extPathA, null)).toBe(false);
    expect(db.canAccessProjectOrExternalFile(projA.id, extPathA, 'user_a')).toBe(true);
  });

  it('9. File-open and import flows cannot overwrite foreign-owned records', () => {
    const projA = createDefaultProject();
    projA.title = 'Original A';
    db.createProject(projA, 'user_a');

    const importedByB = db.importProject({ ...projA, title: 'Imported B Copy' }, 'user_b');
    expect(importedByB.id).not.toBe(projA.id);
    expect(db.getProject(projA.id, 'user_a')?.title).toBe('Original A');
    expect(db.getProject(importedByB.id, 'user_b')?.title).toBe('Imported B Copy');
  });

  it('10. Main-process database enforcement blocks direct access regardless of renderer state', () => {
    const projA = createDefaultProject();
    db.createProject(projA, 'user_a');

    // Even if a compromised renderer requests projA.id directly while signed in as user_b or signed out,
    // main-process DatabaseManager visibility checks reject it.
    expect(db.getProject(projA.id, 'user_b')).toBeNull();
    expect(db.getProject(projA.id, null)).toBeNull();
    expect(() => db.saveProject({ ...projA, title: 'Bypass Attempt' }, 'user_b')).toThrow(/Ownership mismatch/);
    expect(() => db.deleteProject(projA.id, 'user_b')).toThrow(/Ownership mismatch/);
    expect(db.getProject(projA.id, 'user_a')?.title).toBe(projA.title);
  });

  it('11. Local-only scripts, blocks, and metadata survive sign-in, empty cloud, sign-out, and DB restart', () => {
    const dbDir = path.join(tempDir, 'db');

    // 1. Signed out: create local script with custom blocks & metadata
    const localScript = createDefaultProject();
    localScript.title = 'Pre-Login Local Script';
    localScript.drafts[0].blocks = [
      { id: 'b-scene', type: 'scene_heading', text: 'INT. STUDIO - DAY' },
      { id: 'b-char', type: 'character', text: 'ARJUN' },
      { id: 'b-dial', type: 'dialogue', text: 'ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ' },
    ];
    localScript.drafts[0].name = 'Draft One';
    db.createProject(localScript, null);

    // Verify signed-out state
    expect(db.listProjects(null).map((p) => p.id)).toContain(localScript.id);

    // 2. Sign in with an account that has empty cloud (no user_a projects)
    const listSignedIn = db.listProjects('user_a');
    const summarySignedIn = listSignedIn.find((p) => p.id === localScript.id);
    expect(summarySignedIn).toBeDefined();
    expect(summarySignedIn?.wordCount).toBeGreaterThan(0);
    const loadedSignedIn = db.getProject(localScript.id, 'user_a');
    expect(loadedSignedIn?.title).toBe('Pre-Login Local Script');
    expect(loadedSignedIn?.drafts[0].name).toBe('Draft One');
    expect(loadedSignedIn?.drafts[0].blocks).toHaveLength(3);
    expect(loadedSignedIn?.drafts[0].blocks[2].text).toBe('ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ');
    // Must not auto-claim local script on sign-in
    expect(db.getProjectOwner(localScript.id)).toBeNull();

    // 3. Restart DB while signed in -> local script still intact
    db.close();
    db = new DatabaseManager(dbDir);
    const afterSignedInRestart = db.getProject(localScript.id, 'user_a');
    expect(afterSignedInRestart?.title).toBe('Pre-Login Local Script');
    expect(afterSignedInRestart?.drafts[0].blocks.map((b) => b.text)).toEqual([
      'INT. STUDIO - DAY',
      'ARJUN',
      'ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ',
    ]);

    // 4. Sign out and restart DB -> local script still intact
    db.close();
    db = new DatabaseManager(dbDir);
    expect(db.listProjects(null).map((p) => p.id)).toContain(localScript.id);
    expect(db.getProject(localScript.id, null)?.drafts[0].name).toBe('Draft One');
  });
});
