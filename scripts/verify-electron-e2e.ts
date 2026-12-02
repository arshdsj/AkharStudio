/**
 * verify-electron-e2e.ts
 *
 * Real Electron runtime verification:
 * Spawns real Electron app with dist-electron/preload.cjs,
 * executes real IPC requests across contextBridge,
 * verifies SQLite persistence, CRUD, and batch operations in true Electron runtime.
 */

import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { DatabaseManager } from '../src/main/database/DatabaseManager';

const rootDir = path.resolve(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'electron_dict_verify_'));
const dbManager = new DatabaseManager(tempDir, 'electron_test.db');

// IPC Handlers matching src/main/main.ts
ipcMain.handle('dictionary:get-entries', async () => {
  return dbManager.getCustomDictionaryEntries();
});

ipcMain.handle('dictionary:save-entry', async (_event, entry) => {
  dbManager.saveCustomDictionaryEntry(entry);
  return { success: true };
});

ipcMain.handle('dictionary:delete-entry', async (_event, id) => {
  const deleted = dbManager.deleteCustomDictionaryEntry(id);
  return { success: deleted };
});

ipcMain.handle('dictionary:save-batch', async (_event, entries) => {
  const result = dbManager.saveCustomDictionaryEntriesBatch(entries);
  return { success: true, ...result };
});

app.whenReady().then(async () => {
  console.log('[Electron Verification] App ready, launching BrowserWindow with preload.cjs...');

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(rootDir, 'dist-electron/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadURL('data:text/html,<html><body><h1>Electron Custom Dictionary Verification</h1></body></html>');

  win.webContents.on('did-finish-load', async () => {
    try {
      console.log('[Electron Verification] Page loaded. Testing preload bridge...');

      const results = await win.webContents.executeJavaScript(`
        (async () => {
          if (!window.electronAPI) throw new Error('window.electronAPI not exposed in preload');
          if (!window.electronAPI.getCustomDictionaryEntries) throw new Error('getCustomDictionaryEntries missing');

          // Step 1: Initial entries should be empty
          const initial = await window.electronAPI.getCustomDictionaryEntries();

          // Step 2: Save a custom entry
          const entry1 = {
            id: 'elec_test_01',
            gurmukhi: 'ਪੰਜਾਬੀ',
            aliases: ['punjabi', 'panjabi'],
            notes: 'Script language',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          const saveRes = await window.electronAPI.saveCustomDictionaryEntry(entry1);

          // Step 3: Fetch entries again and verify persistence
          const afterSave = await window.electronAPI.getCustomDictionaryEntries();

          // Step 4: Batch save
          const batch = [
            { id: 'elec_test_02', gurmukhi: 'ਅਖਰ', aliases: ['akhar'], createdAt: Date.now(), updatedAt: Date.now() },
            { id: 'elec_test_03', gurmukhi: 'ਕਿਰਪਾ', aliases: ['kirpa'], createdAt: Date.now(), updatedAt: Date.now() },
          ];
          const batchRes = await window.electronAPI.saveCustomDictionaryBatch(batch);
          const afterBatch = await window.electronAPI.getCustomDictionaryEntries();

          // Step 5: Delete an entry
          const delRes = await window.electronAPI.deleteCustomDictionaryEntry('elec_test_01');
          const afterDelete = await window.electronAPI.getCustomDictionaryEntries();

          return {
            initialCount: initial.length,
            saveSuccess: saveRes.success,
            afterSaveCount: afterSave.length,
            savedGurmukhi: afterSave[0]?.gurmukhi,
            batchInserted: batchRes.inserted,
            afterBatchCount: afterBatch.length,
            deleteSuccess: delRes.success,
            afterDeleteCount: afterDelete.length,
          };
        })()
      `);

      console.log('[Electron Verification] Results from renderer process:', results);

      if (
        results.initialCount === 0 &&
        results.saveSuccess === true &&
        results.afterSaveCount === 1 &&
        results.savedGurmukhi === 'ਪੰਜਾਬੀ' &&
        results.batchInserted === 2 &&
        results.afterBatchCount === 3 &&
        results.deleteSuccess === true &&
        results.afterDeleteCount === 2
      ) {
        console.log('✅ Real Electron end-to-end verification SUCCEEDED!');
        dbManager.close();
        fs.rmSync(tempDir, { recursive: true, force: true });
        app.exit(0);
      } else {
        console.error('❌ Verification assertions failed:', results);
        dbManager.close();
        fs.rmSync(tempDir, { recursive: true, force: true });
        app.exit(1);
      }
    } catch (err) {
      console.error('❌ Exception during verification:', err);
      dbManager.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
      app.exit(1);
    }
  });
});
