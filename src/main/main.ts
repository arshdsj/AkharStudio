/**
 * main.ts - Electron main process for AkharStudio
 * Baseline: V9.1, DEC-013 (Electron on macOS & Windows, 100% Offline)
 */

import { app, BrowserWindow, ipcMain, dialog, Menu, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import { FileSystemManager } from '../core/storage/FileSystemManager';
import { DatabaseManager } from './database/DatabaseManager';
import { AppwriteCloudManager } from './cloud/AppwriteCloudManager';
import { CloudflareAuthManager } from './cloud/CloudflareAuthManager';
import { CloudflareSyncProvider } from './cloud/CloudflareSyncProvider';
import { ICloudAuthProvider, resolveCloudAuthProviderKind } from './cloud/ICloudAuthProvider';
import { AppwriteSyncManager } from './cloud/AppwriteSyncManager';
import { isTrustedSenderFrame } from './security/ipcSecurity';
import { ScriptProject, PaperSize, ScriptDraft, SessionRecoveryCheckpoint, ProjectLanguage } from '../types/screenplay';
import { AppSettings } from '../types/settings';
import type { AvatarDescriptor } from '../core/avatar/avatarDescriptor';
import { BackupFrequency } from '../types/backup';
import { VALID_BACKUP_FREQUENCIES } from '../core/settings/settingsDefaults';
import { BackupService } from './backup/BackupService';
import { CustomDictionaryEntry } from '../core/transliteration/customDictionary';
import { getActiveDraft, isValidProjectLanguage } from '../core/model/ProjectModel';
import { generateScreenplayHtml, generateCharacterSheetHtml } from '../core/export/pdfExporter';
import { validateFontBuffer, EXPECTED_NOTO_SANS_GURMUKHI } from '../core/layout/fontMetrics';
import { exportProjectBundle } from '../core/storage/projectBundle';
import { APP_VERSION, APP_AUTHOR, APP_FULL_NAME } from '../core/version';
import { PaginationResult } from '../core/layout/paginationEngine';

app.name = 'AkharStudio';
app.setName('AkharStudio');

type CloseOrigin = 'window-close' | 'keyboard-quit';

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let closeRequested = false;
let closeRequestTimer: NodeJS.Timeout | null = null;

function requestCloseFromRenderer(origin: CloseOrigin) {
  if (isQuitting) return;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isCrashed()) {
    isQuitting = true;
    dbManager.setCleanShutdown(true);
    app.quit();
    return;
  }
  if (closeRequested) {
    return;
  }
  closeRequested = true;
  mainWindow.webContents.send('app:request-close', { origin });

  if (closeRequestTimer) clearTimeout(closeRequestTimer);
  // Keep a longer safety reset for keyboard-quit so active save/sync loading isn't interrupted by a 4s timer
  const resetDelayMs = origin === 'keyboard-quit' ? 30000 : 4000;
  closeRequestTimer = setTimeout(() => {
    closeRequested = false;
    closeRequestTimer = null;
  }, resetDelayMs);
}
let sessionInterruptedOnLaunch = false;
let startupRecoveryCheckpoint: SessionRecoveryCheckpoint | null = null;
let fileToOpenOnStartup: string | null = null;

const userDataPath = app.getPath('userData');
const fsManager = new FileSystemManager(userDataPath);
const dbManager = new DatabaseManager(path.join(userDataPath, 'database'));
const cloudManager = new AppwriteCloudManager(userDataPath);
const activeAuthProviderKind = resolveCloudAuthProviderKind({
  isPackaged: app.isPackaged,
  nodeEnv: process.env.NODE_ENV,
  requestedProvider: process.env.AKHAR_CLOUD_PROVIDER_OVERRIDE ?? process.env.AKHAR_TEST_CLOUD_PROVIDER,
});
const authProvider: ICloudAuthProvider =
  activeAuthProviderKind === 'cloudflare'
    ? new CloudflareAuthManager(userDataPath, {
        isPackaged: app.isPackaged,
        nodeEnv: process.env.NODE_ENV,
      })
    : cloudManager;
const syncManager = new AppwriteSyncManager({
  dbManager,
  cloudManager,
  authProvider,
  syncProvider:
    activeAuthProviderKind === 'cloudflare'
      ? new CloudflareSyncProvider({
          authManager: authProvider as CloudflareAuthManager,
          isPackaged: app.isPackaged,
          nodeEnv: process.env.NODE_ENV,
        })
      : undefined,
  onStatusChange: (status) => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
      mainWindow.webContents.send('sync:status-changed', status);
    }
  },
  onConflict: (conflict) => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
      mainWindow.webContents.send('sync:conflict-detected', conflict);
    }
  },
});

const backupService = new BackupService({
  userDataPath,
  dbManager,
  appVersion: APP_VERSION,
  getActiveAccountId: () => authProvider.getLocalActorId(),
  onStatusChanged: (snapshot) => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
      mainWindow.webContents.send('backup:status-changed', snapshot);
    }
  },
});

async function openFileAndSendToRenderer(filePath: string) {
  try {
    const actorId = authProvider.getLocalActorId();
    const openedProject = await fsManager.openProject(filePath, dbManager.getDefaultProjectLanguage());
    const project = dbManager.importProject(openedProject, actorId);
    dbManager.recordExternalFile(filePath, project.title, project.id, actorId);
    if (syncManager.isEnabled() && authProvider.getSyncAuthContext()) {
      syncManager.scheduleDebouncedSync();
    }
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
      mainWindow.webContents.send('app:file-opened', { filePath, project });
    }
  } catch (err) {
    console.error('Failed to open file requested by OS:', err);
  }
}

// macOS open-file event: handles double-clicking associated .fountain or .scriptproject files
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isLoading()) {
    openFileAndSendToRenderer(filePath);
  } else {
    fileToOpenOnStartup = filePath;
  }
});

// Windows/Linux Single Instance Lock & file opening
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      const fileArg = argv.slice(1).find(
        (arg) => !arg.startsWith('--') && (arg.endsWith('.scriptproject') || arg.endsWith('.fountain'))
      );
      if (fileArg) {
        openFileAndSendToRenderer(fileArg);
      }
    }
  });
}

interface WindowState {
  isMaximized: boolean;
  bounds?: Electron.Rectangle;
}

const windowStatePath = path.join(userDataPath, 'window-state.json');

function loadWindowState(): WindowState {
  try {
    if (fs.existsSync(windowStatePath)) {
      const parsed = JSON.parse(fs.readFileSync(windowStatePath, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        return {
          isMaximized: typeof parsed.isMaximized === 'boolean' ? parsed.isMaximized : true,
          bounds:
            parsed.bounds &&
            typeof parsed.bounds.width === 'number' &&
            typeof parsed.bounds.height === 'number'
              ? parsed.bounds
              : undefined,
        };
      }
    }
  } catch {
    // Ignore malformed window state
  }
  return { isMaximized: true };
}

function saveWindowState(win: BrowserWindow | null) {
  if (!win || win.isDestroyed()) return;
  try {
    const isMaximized = win.isMaximized();
    const prev = loadWindowState();
    const state: WindowState = {
      isMaximized,
      bounds: isMaximized ? prev.bounds : win.getBounds(),
    };
    fs.writeFileSync(windowStatePath, JSON.stringify(state), 'utf-8');
  } catch {
    // Ignore write errors
  }
}

function createWindow() {
  const iconPath = path.join(__dirname, '../assets/icon.png');
  const savedWindowState = loadWindowState();
  mainWindow = new BrowserWindow({
    width: savedWindowState.bounds?.width ?? 1280,
    height: savedWindowState.bounds?.height ?? 900,
    x: savedWindowState.bounds?.x,
    y: savedWindowState.bounds?.y,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#0d0e12',
    title: 'AkharStudio',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false, // Spellcheck off by default for Punjabi (DEC-020)
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (savedWindowState.isMaximized) {
      mainWindow.maximize();
    }
    mainWindow.show();
  });

  mainWindow.on('maximize', () => saveWindowState(mainWindow));
  mainWindow.on('unmaximize', () => saveWindowState(mainWindow));
  mainWindow.on('resized', () => saveWindowState(mainWindow));
  mainWindow.on('moved', () => saveWindowState(mainWindow));

  // Prevent navigation or popup windows to untrusted external origins
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const devOrigin = process.env.VITE_DEV_SERVER_URL
      ? (() => {
          try {
            return new URL(process.env.VITE_DEV_SERVER_URL!).origin;
          } catch {
            return null;
          }
        })()
      : null;
    const isAllowed = devOrigin
      ? (() => {
          try {
            return new URL(targetUrl).origin === devOrigin;
          } catch {
            return false;
          }
        })()
      : targetUrl.startsWith('file://') &&
        (targetUrl.endsWith('index.html') || targetUrl.includes('/dist/index.html'));
    if (!isAllowed) {
      event.preventDefault();
    }
  });

  // Load from Vite dev server if running, otherwise from packaged dist
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  // Handle opening file on startup (macOS open-file or Windows/Linux process.argv)
  mainWindow.webContents.on('did-finish-load', () => {
    if (fileToOpenOnStartup) {
      openFileAndSendToRenderer(fileToOpenOnStartup);
      fileToOpenOnStartup = null;
    } else {
      const fileArg = process.argv
        .slice(1)
        .find(
          (arg) => !arg.startsWith('--') && (arg.endsWith('.scriptproject') || arg.endsWith('.fountain'))
        );
      if (fileArg && fs.existsSync(fileArg)) {
        openFileAndSendToRenderer(fileArg);
      }
    }
  });

  // Distinguish keyboard quit (Cmd+Q on macOS, Alt+F4 on Windows/Linux) from native window close button
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (
      process.platform === 'darwin' &&
      input.meta &&
      !input.control &&
      !input.alt &&
      !input.shift &&
      input.key.toLowerCase() === 'q'
    ) {
      event.preventDefault();
      requestCloseFromRenderer('keyboard-quit');
    } else if (
      process.platform !== 'darwin' &&
      input.alt &&
      !input.control &&
      !input.meta &&
      input.key === 'F4'
    ) {
      event.preventDefault();
      requestCloseFromRenderer('keyboard-quit');
    }
  });

  mainWindow.on('close', (e) => {
    saveWindowState(mainWindow);
    if (isQuitting) return;
    if (!mainWindow?.webContents || mainWindow.webContents.isCrashed()) {
      isQuitting = true;
      return;
    }
    e.preventDefault();
    requestCloseFromRenderer('window-close');
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Native Application Menu
  setupApplicationMenu();
}


function setupApplicationMenu() {
  const isMac = process.platform === 'darwin';

  app.setAboutPanelOptions({
    applicationName: APP_FULL_NAME,
    applicationVersion: APP_VERSION,
    version: APP_VERSION,
    copyright: `Created By ${APP_AUTHOR}`,
    authors: [APP_AUTHOR],
  });

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: 'AkharStudio',
            submenu: [
              {
                label: `About ${APP_FULL_NAME}`,
                click: () => mainWindow?.webContents.send('menu:about'),
              },
              { type: 'separator' as const },
              {
                label: 'Settings...',
                accelerator: 'Command+,',
                click: () => mainWindow?.webContents.send('menu:settings'),
              },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              {
                label: 'Quit AkharStudio',
                accelerator: 'Command+Q',
                click: () => requestCloseFromRenderer('keyboard-quit'),
              },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Project',
          accelerator: 'CmdOrCtrl+N',
          click: () => mainWindow?.webContents.send('menu:new-project'),
        },
        {
          label: 'Open...',
          accelerator: 'CmdOrCtrl+O',
          click: () => mainWindow?.webContents.send('menu:open-project'),
        },
        { type: 'separator' },
        {
          label: 'Save',
          accelerator: 'CmdOrCtrl+S',
          click: () => mainWindow?.webContents.send('menu:save-project'),
        },
        {
          label: 'Save As...',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => mainWindow?.webContents.send('menu:save-project-as'),
        },
        { type: 'separator' },
        {
          label: 'Export Full Database Backup...',
          click: () => mainWindow?.webContents.send('menu:export-db-backup'),
        },
        {
          label: 'Restore Database Backup...',
          click: () => mainWindow?.webContents.send('menu:import-db-backup'),
        },
        { type: 'separator' },
        {
          label: 'Export PDF...',
          accelerator: 'CmdOrCtrl+E',
          click: () => mainWindow?.webContents.send('menu:export-pdf'),
        },
        ...(isMac
          ? []
          : [
              { type: 'separator' as const },
              {
                label: 'Settings...',
                accelerator: 'Ctrl+,',
                click: () => mainWindow?.webContents.send('menu:settings'),
              },
            ]),
        { type: 'separator' },
        isMac
          ? { role: 'close' as const }
          : {
              label: 'Exit',
              accelerator: 'Alt+F4',
              click: () => requestCloseFromRenderer('keyboard-quit'),
            },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const },
        { role: 'redo' as const },
        { type: 'separator' },
        { role: 'cut' as const },
        { role: 'copy' as const },
        { role: 'paste' as const },
        { role: 'selectAll' as const },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' as const },
        { role: 'forceReload' as const },
        { role: 'toggleDevTools' as const },
        { type: 'separator' },
        { role: 'resetZoom' as const },
        { role: 'zoomIn' as const },
        { role: 'zoomOut' as const },
        { type: 'separator' },
        { role: 'togglefullscreen' as const },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: `About ${APP_FULL_NAME}`,
          click: () => mainWindow?.webContents.send('menu:about'),
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

// IPC Handlers
ipcMain.handle('storage:new-project', async (event) => {
  assertTrustedSender(event);
  const created = dbManager.createProject(undefined, authProvider.getLocalActorId());
  if (syncManager.isEnabled() && authProvider.getSyncAuthContext()) {
    syncManager.scheduleDebouncedSync();
  }
  return created;
});

// Database-First Project Handlers
ipcMain.handle('db:create-project', async (event, project?: ScriptProject) => {
  assertTrustedSender(event);
  const actorId = authProvider.getLocalActorId();
  const created = project
    ? dbManager.importProject(project, actorId)
    : dbManager.createProject(undefined, actorId);
  if (syncManager.isEnabled() && authProvider.getSyncAuthContext()) {
    syncManager.scheduleDebouncedSync();
  }
  return created;
});

ipcMain.handle('db:import-project', async (event, project: ScriptProject) => {
  assertTrustedSender(event);
  const imported = dbManager.importProject(project, authProvider.getLocalActorId());
  if (syncManager.isEnabled() && authProvider.getSyncAuthContext()) {
    syncManager.scheduleDebouncedSync();
  }
  return imported;
});

ipcMain.handle('db:save-project', async (event, project: ScriptProject) => {
  assertTrustedSender(event);
  dbManager.saveProject(project, authProvider.getLocalActorId());
  backupService.notifyUserEdit();
  if (syncManager.isEnabled() && authProvider.getSyncAuthContext()) {
    syncManager.scheduleDebouncedSync();
  }
  return true;
});

ipcMain.handle('db:get-project', async (event, id: string) => {
  assertTrustedSender(event);
  return dbManager.getProject(id, authProvider.getLocalActorId());
});

ipcMain.handle('db:list-projects', async (event) => {
  assertTrustedSender(event);
  return dbManager.listProjects(authProvider.getLocalActorId());
});

ipcMain.handle('db:delete-project', async (event, id: string) => {
  assertTrustedSender(event);
  dbManager.deleteProject(id, authProvider.getLocalActorId());
  if (syncManager.isEnabled() && authProvider.getSyncAuthContext()) {
    syncManager.scheduleDebouncedSync(500);
  }
  return true;
});

ipcMain.handle('app:get-launch-logo-mode', async (event) => {
  assertTrustedSender(event);
  return dbManager.getNextLogoScriptMode();
});

ipcMain.handle('settings:get-default-language', async (event): Promise<ProjectLanguage> => {
  assertTrustedSender(event);
  return dbManager.getDefaultProjectLanguage();
});

ipcMain.handle('settings:set-default-language', async (event, language: unknown): Promise<ProjectLanguage> => {
  assertTrustedSender(event);
  if (!isValidProjectLanguage(language)) {
    throw new Error(
      `Invalid default project language: "${String(language)}". Expected 'pa-Guru', 'hi-Deva', or 'en'.`
    );
  }
  return dbManager.setDefaultProjectLanguage(language);
});

ipcMain.handle('storage:open-file-dialog', async (event) => {
  assertTrustedSender(event);
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Open Punjabi Script',
    filters: [
      {
        name: 'Supported Screenplay Files (*.scriptproject, *.fountain, *.json)',
        extensions: ['scriptproject', 'fountain', 'json'],
      },
      { name: 'Punjabi Script Projects (*.scriptproject)', extensions: ['scriptproject'] },
      { name: 'Fountain Screenplays (*.fountain)', extensions: ['fountain'] },
      { name: 'All Files (*.*)', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  const filePath = result.filePaths[0];
  const actorId = authProvider.getLocalActorId();
  const openedProject = await fsManager.openProject(filePath, dbManager.getDefaultProjectLanguage());
  // Database-First: Immediately import into internal SQLite database with collision safety
  const project = dbManager.importProject(openedProject, actorId);
  dbManager.recordExternalFile(filePath, project.title, project.id, actorId);
  if (syncManager.isEnabled() && authProvider.getSyncAuthContext()) {
    syncManager.scheduleDebouncedSync();
  }
  return { filePath, project };
});

ipcMain.handle('storage:remove-recent-file', async (event, filePath: string) => {
  assertTrustedSender(event);
  dbManager.removeRecentExternalFile(filePath);
  return true;
});

ipcMain.handle('storage:get-project-data', async (event, id: string, filePath?: string) => {
  assertTrustedSender(event);
  const actorId = authProvider.getLocalActorId();
  if (!dbManager.canAccessProjectOrExternalFile(id, filePath, actorId)) {
    return null;
  }
  if (filePath && fs.existsSync(filePath)) {
    return fsManager.openProject(filePath, dbManager.getDefaultProjectLanguage());
  }
  return dbManager.getProject(id, actorId);
});

ipcMain.handle('storage:delete-project', async (event, id: string, filePath?: string) => {
  assertTrustedSender(event);
  if (id) {
    dbManager.deleteProject(id, authProvider.getLocalActorId());
    if (syncManager.isEnabled() && authProvider.getSyncAuthContext()) {
      syncManager.scheduleDebouncedSync(500);
    }
  }
  if (filePath) {
    dbManager.removeRecentExternalFile(filePath);
  }
  return true;
});

ipcMain.handle('storage:open-recent-file', async (event, filePath: string) => {
  assertTrustedSender(event);
  const actorId = authProvider.getLocalActorId();
  const openedProject = await fsManager.openProject(filePath, dbManager.getDefaultProjectLanguage());
  // Database-First: Immediately import into internal SQLite database with collision safety
  const project = dbManager.importProject(openedProject, actorId);
  dbManager.recordExternalFile(filePath, project.title, project.id, actorId);
  if (syncManager.isEnabled() && authProvider.getSyncAuthContext()) {
    syncManager.scheduleDebouncedSync();
  }
  return { filePath, project };
});

ipcMain.handle('storage:save-project', async (event, filePath: string, project: ScriptProject) => {
  assertTrustedSender(event);
  // Always update database as single source of truth
  const actorId = authProvider.getLocalActorId();
  dbManager.saveProject(project, actorId);
  if (syncManager.isEnabled() && authProvider.getSyncAuthContext()) {
    syncManager.scheduleDebouncedSync();
  }
  if (filePath) {
    try {
      await fsManager.saveProjectAtomic(filePath, project);
      dbManager.recordExternalFile(filePath, project.title, project.id, actorId);
    } catch {
      // ignore external file write error if detached
    }
  }
  return true;
});

ipcMain.handle('storage:save-project-dialog', async (event, defaultTitle: string, project: ScriptProject) => {
  assertTrustedSender(event);
  if (!mainWindow) return null;
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Punjabi Script Project',
    defaultPath: `${defaultTitle || 'Screenplay'}.scriptproject`,
    filters: [
      { name: 'Punjabi Script Project (*.scriptproject)', extensions: ['scriptproject'] },
    ],
  });

  if (result.canceled || !result.filePath) {
    return null;
  }

  const filePath = result.filePath;
  await fsManager.saveProjectAtomic(filePath, project);
  dbManager.recordExternalFile(filePath, project.title, project.id, authProvider.getLocalActorId());
  return filePath;
});

ipcMain.handle('storage:autosave-snapshot', async (event, project: ScriptProject, filePath?: string) => {
  assertTrustedSender(event);
  backupService.notifyUserEdit();
  await fsManager.saveRecoverySnapshot(project, filePath);
  return true;
});

ipcMain.handle('storage:check-recovery', async (event) => {
  assertTrustedSender(event);
  return await fsManager.checkRecoverySnapshot();
});

ipcMain.handle('storage:clear-recovery', async (event) => {
  assertTrustedSender(event);
  await fsManager.clearRecoverySnapshot();
  return true;
});

// Stage 1: Session Recovery & Interrupted Session IPC
ipcMain.handle('app:check-interrupted-session', async (event) => {
  assertTrustedSender(event);
  if (sessionInterruptedOnLaunch && startupRecoveryCheckpoint) {
    return startupRecoveryCheckpoint;
  }
  return null;
});

ipcMain.handle('app:save-session-checkpoint', async (event, checkpoint: SessionRecoveryCheckpoint) => {
  assertTrustedSender(event);
  dbManager.saveSessionRecovery(checkpoint);
  return true;
});

ipcMain.handle('app:clear-session-checkpoint', async (event) => {
  assertTrustedSender(event);
  dbManager.clearSessionRecovery();
  startupRecoveryCheckpoint = null;
  sessionInterruptedOnLaunch = false;
  return true;
});

ipcMain.handle('app:toggle-maximize', async (event) => {
  assertTrustedSender(event);
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
  saveWindowState(mainWindow);
  return mainWindow.isMaximized();
});

ipcMain.handle('app:cancel-close', async (event) => {
  assertTrustedSender(event);
  closeRequested = false;
  if (closeRequestTimer) {
    clearTimeout(closeRequestTimer);
    closeRequestTimer = null;
  }
  return true;
});

ipcMain.handle('app:confirm-quit', async (event) => {
  assertTrustedSender(event);
  isQuitting = true;
  closeRequested = false;
  if (closeRequestTimer) {
    clearTimeout(closeRequestTimer);
    closeRequestTimer = null;
  }
  dbManager.setCleanShutdown(true);
  dbManager.clearSessionRecovery();
  if (mainWindow) {
    mainWindow.destroy();
    mainWindow = null;
  }
  app.quit();
  return true;
});

ipcMain.handle('storage:get-recent-projects', async (event) => {
  assertTrustedSender(event);
  return dbManager.getRecentProjects(authProvider.getLocalActorId());
});

// Custom Dictionary IPC Handlers (Phase 3 Persistence Hardening)
ipcMain.handle('dictionary:get-entries', async (event) => {
  assertTrustedSender(event);
  return dbManager.getCustomDictionaryEntries();
});

ipcMain.handle('dictionary:save-entry', async (event, entry: CustomDictionaryEntry) => {
  assertTrustedSender(event);
  dbManager.saveCustomDictionaryEntry(entry);
  return { success: true };
});

ipcMain.handle('dictionary:delete-entry', async (event, id: string) => {
  assertTrustedSender(event);
  const deleted = dbManager.deleteCustomDictionaryEntry(id);
  return { success: deleted };
});

ipcMain.handle('dictionary:save-batch', async (event, entries: CustomDictionaryEntry[]) => {
  assertTrustedSender(event);
  const result = dbManager.saveCustomDictionaryEntriesBatch(entries);
  return { success: true, ...result };
});

function assertTrustedSender(event: Electron.IpcMainInvokeEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('Unauthorized IPC invocation: main application window is unavailable');
  }
  const validation = isTrustedSenderFrame(
    event.sender,
    mainWindow.webContents,
    event.senderFrame,
    mainWindow.webContents.mainFrame,
    process.env.VITE_DEV_SERVER_URL
  );
  if (!validation.trusted) {
    throw new Error(`Unauthorized IPC invocation: ${validation.reason}`);
  }
}

// Application Settings & Host Context IPC Handlers
ipcMain.handle('settings:get-all', async (event): Promise<AppSettings> => {
  assertTrustedSender(event);
  return dbManager.getAppSettings();
});

ipcMain.handle('settings:save-all', async (event, nextSettings: unknown): Promise<AppSettings> => {
  assertTrustedSender(event);
  const saved = dbManager.setAppSettings(nextSettings);
  backupService.reschedule();
  return saved;
});

ipcMain.handle('settings:get-host-context', async (event) => {
  assertTrustedSender(event);
  const projects = dbManager.listProjects(authProvider.getLocalActorId());
  const lastBackupIso = dbManager.getPreference('last_backup_at', '');
  const platform: 'mac' | 'win' | 'linux' =
    process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';
  return {
    projectCount: projects.length,
    lastBackupDate: lastBackupIso ? new Date(lastBackupIso).toLocaleString() : undefined,
    appVersion: APP_VERSION,
    platform,
    dataPath: userDataPath,
  };
});

ipcMain.handle('settings:reveal-data-folder', async (event) => {
  assertTrustedSender(event);
  if (!userDataPath) return false;
  const result = await shell.openPath(userDataPath);
  return result === '';
});

// Account Avatar Descriptor IPC Handlers (account-scoped)
ipcMain.handle('account:get-avatar', async (event): Promise<AvatarDescriptor> => {
  assertTrustedSender(event);
  return dbManager.getAccountAvatar(authProvider.getLocalActorId());
});

ipcMain.handle('account:save-avatar', async (event, descriptor: unknown): Promise<AvatarDescriptor> => {
  assertTrustedSender(event);
  return dbManager.setAccountAvatar(descriptor, authProvider.getLocalActorId());
});

// Phase 2 & 2.1: Main-Process Appwrite Cloud & Authentication Handlers (Hardened)
ipcMain.handle('cloud:ping', async (event) => {
  assertTrustedSender(event);
  return authProvider.ping();
});

ipcMain.handle('cloud:human-challenge', async (event) => {
  assertTrustedSender(event);
  if (!authProvider.createHumanChallenge) {
    throw new Error('Human verification challenge is not supported by the active cloud provider.');
  }
  return await authProvider.createHumanChallenge();
});

ipcMain.handle('cloud:forgot-password', async (event, data) => {
  assertTrustedSender(event);
  if (!authProvider.createPasswordRecovery) {
    return { success: false, error: 'Password recovery is not supported by the active cloud provider.' };
  }
  return await authProvider.createPasswordRecovery(data?.email);
});

ipcMain.handle('cloud:register', async (event, data) => {
  assertTrustedSender(event);
  const res = await authProvider.register({ ...(data || {}), requireHumanVerification: true });
  if (res.success && res.user?.emailVerification && authProvider.getCapabilities().supportsCloudSync) {
    void syncManager.triggerStartupOrAuthSync();
  }
  return res;
});

ipcMain.handle('cloud:login', async (event, data) => {
  assertTrustedSender(event);
  const res = await authProvider.login(data || {});
  if (res.success && res.user?.emailVerification && authProvider.getCapabilities().supportsCloudSync) {
    void syncManager.triggerStartupOrAuthSync();
  }
  backupService.reschedule();
  return res;
});

ipcMain.handle('cloud:logout', async (event) => {
  assertTrustedSender(event);
  const res = await authProvider.logout();
  syncManager.refreshStatus();
  backupService.reschedule();
  return res;
});

ipcMain.handle('cloud:get-account', async (event) => {
  assertTrustedSender(event);
  return authProvider.getAccount();
});

ipcMain.handle('cloud:restore-session', async (event) => {
  assertTrustedSender(event);
  const res = await authProvider.restoreSession();
  if (
    res.success &&
    (res.user?.emailVerification || res.state === 'offline_unverified') &&
    authProvider.getCapabilities().supportsCloudSync
  ) {
    void syncManager.triggerStartupOrAuthSync();
  }
  return res;
});

ipcMain.handle('cloud:get-session-status', async (event) => {
  assertTrustedSender(event);
  return authProvider.getSessionStatus();
});

ipcMain.handle('cloud:create-email-verification-otp', async (event, data?: { email?: string }) => {
  assertTrustedSender(event);
  return authProvider.createEmailVerificationOTP(data?.email ? { email: data.email } : undefined);
});

ipcMain.handle('cloud:verify-email-otp', async (event, data) => {
  assertTrustedSender(event);
  const res = await authProvider.verifyEmailOTP(data || {});
  if (res.success && res.user?.emailVerification && authProvider.getCapabilities().supportsCloudSync) {
    void syncManager.triggerStartupOrAuthSync();
  }
  return res;
});

ipcMain.handle('cloud:get-capabilities', async (event) => {
  assertTrustedSender(event);
  return authProvider.getCapabilities();
});

ipcMain.handle('cloud:start-passwordless-login', async (event, data) => {
  assertTrustedSender(event);
  if (!authProvider.startPasswordlessLogin) {
    return { success: false, error: 'Passwordless login is not supported by the active cloud provider.' };
  }
  return authProvider.startPasswordlessLogin({ email: String(data?.email ?? '') });
});

ipcMain.handle('cloud:verify-passwordless-login', async (event, data) => {
  assertTrustedSender(event);
  if (!authProvider.verifyPasswordlessLogin) {
    return { success: false, error: 'Passwordless login is not supported by the active cloud provider.' };
  }
  const res = await authProvider.verifyPasswordlessLogin({
    email: String(data?.email ?? ''),
    otp: String(data?.otp ?? ''),
    deviceId: typeof data?.deviceId === 'string' ? data.deviceId : syncManager.getDeviceId(),
    deviceName: typeof data?.deviceName === 'string' ? data.deviceName : undefined,
  });
  if (res.success && res.user?.emailVerification && authProvider.getCapabilities().supportsCloudSync) {
    void syncManager.triggerStartupOrAuthSync();
  }
  backupService.reschedule();
  return res;
});

ipcMain.handle('cloud:logout-all', async (event) => {
  assertTrustedSender(event);
  if (authProvider instanceof CloudflareAuthManager) {
    const res = await authProvider.logoutAll();
    syncManager.refreshStatus();
    backupService.reschedule();
    return res;
  }
  const res = await authProvider.logout();
  syncManager.refreshStatus();
  backupService.reschedule();
  return res;
});

// Phase 4: Main-Process Cloud Synchronisation Handlers (Guarded with assertTrustedSender)
ipcMain.handle('sync:network-status-changed', async (event, isOnline: boolean) => {
  assertTrustedSender(event);
  if (!authProvider.getCapabilities().supportsCloudSync) {
    return false;
  }
  syncManager.handleConnectivityChange(Boolean(isOnline));
  return true;
});

ipcMain.handle('sync:get-status', async (event) => {
  assertTrustedSender(event);
  if (!authProvider.getCapabilities().supportsCloudSync) {
    return {
      ...syncManager.getStatusReport(),
      isEnabled: false,
      isSyncing: false,
    };
  }
  return syncManager.getStatusReport();
});

ipcMain.handle('sync:toggle', async (event, enabled: boolean) => {
  assertTrustedSender(event);
  if (!authProvider.getCapabilities().supportsCloudSync) {
    return {
      ...syncManager.getStatusReport(),
      isEnabled: false,
      isSyncing: false,
      lastError: 'Cloud synchronization is not supported by the active authentication provider.',
    };
  }
  return syncManager.setEnabled(Boolean(enabled));
});

ipcMain.handle('sync:trigger-now', async (event) => {
  assertTrustedSender(event);
  if (!authProvider.getCapabilities().supportsCloudSync) {
    return { processed: 0, errors: ['Cloud synchronization is not supported by the active authentication provider.'] };
  }
  return syncManager.processSyncQueue();
});

ipcMain.handle('sync:get-initial-comparison', async (event) => {
  assertTrustedSender(event);
  if (!authProvider.getCapabilities().supportsCloudSync) {
    return { items: [], cloudCount: 0, localCount: 0 };
  }
  return syncManager.getInitialSyncComparison();
});

ipcMain.handle('sync:perform-initial-sync', async (event, options) => {
  assertTrustedSender(event);
  if (!authProvider.getCapabilities().supportsCloudSync) {
    return { uploaded: 0, downloaded: 0, errors: ['Cloud synchronization is not supported by the active authentication provider.'] };
  }
  return syncManager.performInitialSync(options || {});
});

ipcMain.handle('sync:get-conflicts', async (event, projectId?: string) => {
  assertTrustedSender(event);
  if (!authProvider.getCapabilities().supportsCloudSync) {
    return [];
  }
  return dbManager.getConflicts(
    typeof projectId === 'string' ? projectId : undefined,
    authProvider.getCurrentUser()?.id ?? null
  );
});

ipcMain.handle('sync:resolve-conflict', async (event, data: { conflictId: string; choice: any }) => {
  assertTrustedSender(event);
  if (!authProvider.getCapabilities().supportsCloudSync) {
    return { success: false, error: 'Cloud synchronization is not supported by the active authentication provider.' };
  }
  if (!data?.conflictId || !data?.choice) {
    return { success: false, error: 'Invalid conflict resolution arguments' };
  }
  return syncManager.resolveConflict(data.conflictId, data.choice);
});

ipcMain.handle('sync:get-device-id', async (event) => {
  assertTrustedSender(event);
  return syncManager.getDeviceId();
});

// Full Database Backup Dialog Handlers (SQLite Online Backup API)
ipcMain.handle('storage:export-database-backup-dialog', async (event) => {
  assertTrustedSender(event);
  if (!mainWindow) return { canceled: true };
  const dateStr = new Date().toISOString().split('T')[0];
  const defaultFilename = `AkharStudio_Backup_${dateStr}.akharbackup`;

  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Full Database Backup',
    defaultPath: defaultFilename,
    filters: [
      { name: 'AkharStudio Database Backup (*.akharbackup, *.db)', extensions: ['akharbackup', 'db'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });

  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }

  try {
    const backupRes = await dbManager.exportDatabaseBackup(result.filePath);
    dbManager.setPreference('last_backup_at', new Date().toISOString());
    return { success: true, filePath: backupRes.filePath };
  } catch (err) {
    console.error('Database backup export failed:', err);
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle('storage:import-database-backup-dialog', async (event) => {
  assertTrustedSender(event);
  if (!mainWindow) return { canceled: true };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Restore Database Backup',
    filters: [
      { name: 'AkharStudio Database Backup (*.akharbackup, *.db)', extensions: ['akharbackup', 'db'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }

  try {
    const selectedPath = result.filePaths[0];
    const restoreRes = await backupService.restoreBackup(selectedPath);
    if (!restoreRes.success) {
      return { success: false, error: restoreRes.error || 'Restore failed' };
    }
    return { success: true, restoredProjectCount: restoreRes.restoredProjectCount ?? 0 };
  } catch (err) {
    console.error('Database backup import failed:', err);
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
});

// Automatic Offline Backup & Recovery IPC Handlers (Strictly Main-Process)
function validateSafeFilePathInput(rawPath: unknown): string {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('Invalid file path.');
  }
  if (rawPath.includes('\0')) {
    throw new Error('Invalid file path: null bytes are not allowed.');
  }
  const resolved = path.resolve(rawPath);
  if (!path.isAbsolute(resolved)) {
    throw new Error('File path must be absolute.');
  }
  return resolved;
}

ipcMain.handle('backup:get-status', async (event) => {
  assertTrustedSender(event);
  return backupService.getStatusSnapshot();
});

ipcMain.handle('backup:set-frequency', async (event, frequency: unknown) => {
  assertTrustedSender(event);
  if (typeof frequency !== 'string' || !VALID_BACKUP_FREQUENCIES.includes(frequency as BackupFrequency)) {
    throw new Error('Invalid backup frequency.');
  }
  backupService.setFrequency(frequency as BackupFrequency);
  return backupService.getStatusSnapshot();
});

ipcMain.handle('backup:create-now', async (event) => {
  assertTrustedSender(event);
  return backupService.createBackup({ manual: true });
});

ipcMain.handle('backup:open-folder', async (event) => {
  assertTrustedSender(event);
  const destDir = backupService.getConfiguredDestinationDir();
  const check = await backupService.checkDestinationWritable(destDir);
  if (!check.ok) {
    return { success: false, error: check.error || 'Backup folder is unavailable.' };
  }
  const openErr = await shell.openPath(destDir);
  return { success: openErr === '', error: openErr || undefined };
});

ipcMain.handle('backup:change-location', async (event) => {
  assertTrustedSender(event);
  if (!mainWindow) return { canceled: true, success: false };
  const currentDir = backupService.getConfiguredDestinationDir();
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose Backup Folder',
    defaultPath: fs.existsSync(currentDir) ? currentDir : userDataPath,
    properties: ['openDirectory', 'createDirectory'],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true, success: false };
  }

  const selectedDir = validateSafeFilePathInput(result.filePaths[0]);
  return backupService.changeDestination(selectedDir);
});

ipcMain.handle('backup:choose-and-preview-restore', async (event) => {
  assertTrustedSender(event);
  if (!mainWindow) return { canceled: true };
  const currentDir = backupService.getConfiguredDestinationDir();
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Backup to Restore',
    defaultPath: fs.existsSync(currentDir) ? currentDir : userDataPath,
    filters: [
      { name: 'Akhar Studio Backup (*.akharbackup, *.db)', extensions: ['akharbackup', 'db'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }

  const selectedFile = validateSafeFilePathInput(result.filePaths[0]);
  const preview = await backupService.previewBackup(selectedFile);
  return { canceled: false, preview };
});

ipcMain.handle('backup:preview-file', async (event, rawFilePath: unknown) => {
  assertTrustedSender(event);
  const safePath = validateSafeFilePathInput(rawFilePath);
  return backupService.previewBackup(safePath);
});

ipcMain.handle(
  'backup:restore-file',
  async (event, data: { filePath?: unknown; recoveryPassphrase?: unknown }) => {
    assertTrustedSender(event);
    const safePath = validateSafeFilePathInput(data?.filePath);
    const passphrase =
      typeof data?.recoveryPassphrase === 'string' && data.recoveryPassphrase.length > 0
        ? data.recoveryPassphrase
        : undefined;
    return backupService.restoreBackup(safePath, { recoveryPassphrase: passphrase });
  }
);

ipcMain.handle('backup:set-recovery-passphrase', async (event, rawPassphrase: unknown) => {
  assertTrustedSender(event);
  if (typeof rawPassphrase !== 'string' || rawPassphrase.length < 8) {
    return { success: false, error: 'Recovery passphrase must be at least 8 characters long.' };
  }
  try {
    backupService.setRecoveryPassphrase(rawPassphrase);
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle('backup:clear-recovery-passphrase', async (event) => {
  assertTrustedSender(event);
  try {
    backupService.clearRecoveryPassphrase();
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle('window:set-title', (event, title: string) => {
  assertTrustedSender(event);
  if (mainWindow) {
    mainWindow.setTitle(`${title} — AkharStudio`);
  }
});

// Helper to load offline bundled fonts as base64 for PDF rendering
function getEmbeddedFontBase64(fontName: string): string | undefined {
  const possiblePaths = [
    path.join(__dirname, '../assets/fonts', fontName),
    path.join(__dirname, '../../assets/fonts', fontName),
    path.join(process.cwd(), 'assets/fonts', fontName),
    path.join(process.cwd(), 'public/fonts', fontName),
  ];
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      try {
        return fs.readFileSync(p).toString('base64');
      } catch {
        // Continue to next path candidate
      }
    }
  }
  return undefined;
}

// PDF Export IPC Handler (EXPORT-01, PAGE-01, DEC-014)
ipcMain.handle(
  'export:pdf',
  async (
    event,
    options: {
      project: ScriptProject;
      paperSize: PaperSize;
      includeTitlePage: boolean;
      exportArea?: 'entire_script' | 'selected_pages' | 'selected_scenes' | 'highlighted_text' | 'character_sheet';
      pageRanges?: string;
      customDraft?: ScriptDraft;
      password?: string;
      preserveCharacterHighlights?: boolean;
      useUnifiedPagination?: boolean;
      paginationResult?: PaginationResult;
    }
  ) => {
    assertTrustedSender(event);
    if (!mainWindow) return { canceled: true };

    // 1. Immutable snapshot of project data (EXPORT-01)
    const snapshotProject: ScriptProject = JSON.parse(JSON.stringify(options.project));
    const exportArea = options.exportArea || 'entire_script';
    if (exportArea === 'selected_scenes' && (!options.customDraft || options.customDraft.blocks.length === 0)) {
      throw new Error('Cannot export selected scenes PDF: no valid scenes were provided.');
    }
    const activeDraft = options.customDraft || getActiveDraft(snapshotProject);

    // 2. Prompt user with native Save Dialog tailored to export area
    let defaultFilename = `${(snapshotProject.title || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}.pdf`;
    let dialogTitle = 'Export Screenplay PDF';

    if (exportArea === 'character_sheet') {
      defaultFilename = `${(snapshotProject.title || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}_Character_Sheet.pdf`;
      dialogTitle = 'Export Character Sheet PDF';
    } else if (exportArea === 'highlighted_text') {
      defaultFilename = `${(snapshotProject.title || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}_Selection.pdf`;
      dialogTitle = 'Export Selected Text PDF';
    } else if (exportArea === 'selected_scenes') {
      defaultFilename = `${(snapshotProject.title || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')} (selected scenes).pdf`;
      dialogTitle = 'Export Selected Scenes PDF';
    } else if (exportArea === 'selected_pages' && options.pageRanges) {
      defaultFilename = `${(snapshotProject.title || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}_Pages_${options.pageRanges.replace('-', '_to_')}.pdf`;
      dialogTitle = `Export Selected Pages (${options.pageRanges}) PDF`;
    }

    const result = await dialog.showSaveDialog(mainWindow, {
      title: dialogTitle,
      defaultPath: defaultFilename,
      filters: [{ name: 'PDF Document (*.pdf)', extensions: ['pdf'] }],
    });

    if (result.canceled || !result.filePath) {
      return { canceled: true };
    }

    // 3. Load and validate embedded fonts (unified PDF pipeline always enforces certified fonts)
    const courierFontBase64 = getEmbeddedFontBase64('CourierPrime.ttf');
    const gurmukhiFontBase64 = getEmbeddedFontBase64('NotoSansGurmukhi.ttf');
    const devanagariFontBase64 = getEmbeddedFontBase64('NotoSansDevanagari.ttf');

    if (gurmukhiFontBase64) {
      const fontBuf = Buffer.from(gurmukhiFontBase64, 'base64');
      const valRes = await validateFontBuffer(fontBuf.buffer, EXPECTED_NOTO_SANS_GURMUKHI);
      if (!valRes.valid) {
        throw new Error(`Gurmukhi font validation failed: ${valRes.error || valRes.mismatches?.join('; ')}`);
      }
    }

    if (exportArea !== 'character_sheet' && !options.paginationResult) {
      throw new Error(
        'Cannot export PDF: renderer-calculated PaginationResult is required for accurate font-metric pagination.'
      );
    }

    // 4. Generate clean self-contained HTML
    let html = '';
    if (exportArea === 'character_sheet') {
      html = generateCharacterSheetHtml(activeDraft, snapshotProject.metadata, {
        paperSize: options.paperSize,
        includeTitlePage: false,
        courierFontBase64,
        gurmukhiFontBase64,
        devanagariFontBase64,
        language: snapshotProject.settings?.language,
      });
    } else {
      const includeTitle = exportArea === 'entire_script' ? options.includeTitlePage : false;
      let resolvedMetadata = snapshotProject.metadata;
      if (includeTitle && resolvedMetadata?.titleImageUrl) {
        const rawImgUrl = resolvedMetadata.titleImageUrl.trim();
        if (rawImgUrl.startsWith('file://') || rawImgUrl.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(rawImgUrl)) {
          const localPath = rawImgUrl.startsWith('file://')
            ? decodeURIComponent(new URL(rawImgUrl).pathname)
            : rawImgUrl;
          try {
            const imgBytes = await fs.promises.readFile(localPath);
            const ext = path.extname(localPath).toLowerCase();
            const mime =
              ext === '.png'
                ? 'image/png'
                : ext === '.jpg' || ext === '.jpeg'
                ? 'image/jpeg'
                : ext === '.webp'
                ? 'image/webp'
                : ext === '.svg'
                ? 'image/svg+xml'
                : 'image/png';
            resolvedMetadata = {
              ...resolvedMetadata,
              titleImageUrl: `data:${mime};base64,${imgBytes.toString('base64')}`,
            };
          } catch (imgErr) {
            throw new Error(
              `Title page image could not be read from "${localPath}": ${imgErr instanceof Error ? imgErr.message : String(imgErr)}`
            );
          }
        }
      }

      html = generateScreenplayHtml(activeDraft, resolvedMetadata, {
        paperSize: options.paperSize,
        includeTitlePage: includeTitle,
        courierFontBase64,
        gurmukhiFontBase64,
        devanagariFontBase64,
        highlightCharacters: snapshotProject.settings?.highlightCharacters,
        preserveCharacterHighlights: options.preserveCharacterHighlights,
        paginationResult: options.paginationResult,
        contdSetting: snapshotProject.settings?.contdSetting || 'none',
        allowHeadlessFallback: false,
      });
    }

    // 5. Render in hidden BrowserWindow with Chromium printToPDF
    const printWindow = new BrowserWindow({
      show: false,
      width: 1024,
      height: 1400,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
      },
    });

    try {
      await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

      // Verify font readiness in print renderer
      if (gurmukhiFontBase64) {
        const fontReady = await printWindow.webContents.executeJavaScript(`
          document.fonts.ready.then(() => {
            return document.fonts.check('12pt "Noto Sans Gurmukhi"');
          })
        `);
        if (!fontReady) {
          throw new Error('Gurmukhi font validation failed: "Noto Sans Gurmukhi" did not become available in PDF print renderer');
        }
      }

      // Ensure all title-page / embedded images are fully loaded and decoded before printToPDF
      const imageCheck = await printWindow.webContents.executeJavaScript(`
        (async () => {
          const imgs = Array.from(document.images || []);
          for (const img of imgs) {
            if (!img.complete) {
              await new Promise((resolve, reject) => {
                img.addEventListener('load', () => resolve(null), { once: true });
                img.addEventListener('error', () => reject(new Error('Image failed to load')), { once: true });
              });
            }
            if (img.naturalWidth === 0) {
              return { ok: false, error: 'Title page image decoded with 0 width' };
            }
            if (typeof img.decode === 'function') {
              try {
                await img.decode();
              } catch (decErr) {
                return { ok: false, error: 'Title page image decode failed: ' + String(decErr) };
              }
            }
          }
          return { ok: true, count: imgs.length };
        })()
      `);
      if (!imageCheck?.ok) {
        throw new Error(imageCheck?.error || 'Title page image failed to load before PDF export');
      }

      const printOptions: Electron.PrintToPDFOptions = {
        pageSize: options.paperSize === 'a4' ? 'A4' : 'Letter',
        margins: { marginType: 'none' }, // CSS @page controlled margins (PAGE-01)
        printBackground: true,
        preferCSSPageSize: true,
        generateTaggedPDF: true, // Tagged PDF for accessibility and logical order
      };

      if (exportArea === 'selected_pages' && options.pageRanges) {
        printOptions.pageRanges = options.pageRanges;
      }

      const pdfBuffer = await printWindow.webContents.printToPDF(printOptions);

      let finalBuffer: Buffer = pdfBuffer;
      if (options.password && typeof options.password === 'string' && options.password.trim().length > 0) {
        try {
          const { PDFDocument } = await import('@cantoo/pdf-lib');
          const pdfDoc = await PDFDocument.load(pdfBuffer);
          const pwd = options.password.trim();
          pdfDoc.encrypt({
            userPassword: pwd,
            ownerPassword: pwd,
          });
          const encryptedBytes = await pdfDoc.save();
          finalBuffer = Buffer.from(encryptedBytes);
        } catch (encErr) {
          console.error('PDF Encryption failed:', encErr);
          throw new Error(`Failed to apply password to exported PDF: ${encErr instanceof Error ? encErr.message : String(encErr)}`);
        }
      }

      // Write atomically to file
      await fs.promises.writeFile(result.filePath, finalBuffer);
      return { success: true, filePath: result.filePath };
    } finally {
      printWindow.close();
    }
  }
);

// Plain Text Export Dialog & Save Handler (EXPORT-01)
ipcMain.handle('export:text-file', async (event, defaultTitle: string, content: string) => {
  assertTrustedSender(event);
  if (!mainWindow) return { canceled: true };
  const filename = `${(defaultTitle || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}.txt`;
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Plain Text Screenplay',
    defaultPath: filename,
    filters: [{ name: 'Plain Text (*.txt)', extensions: ['txt'] }],
  });

  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }

  await fs.promises.writeFile(result.filePath, content, 'utf8');
  return { success: true, filePath: result.filePath };
});

// Fountain Export Dialog & Save Handler (EXPORT-02, TM-16)
ipcMain.handle('export:fountain-file', async (event, defaultTitle: string, content: string) => {
  assertTrustedSender(event);
  if (!mainWindow) return { canceled: true };
  const filename = `${(defaultTitle || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}.fountain`;
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Fountain Screenplay',
    defaultPath: filename,
    filters: [
      { name: 'Fountain Screenplay (*.fountain)', extensions: ['fountain'] },
      { name: 'Plain Text (*.txt)', extensions: ['txt'] },
    ],
  });

  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }

  await fs.promises.writeFile(result.filePath, content, 'utf8');
  return { success: true, filePath: result.filePath };
});

// Fountain Import Dialog Handler (EXPORT-02, TM-16)
ipcMain.handle('import:fountain-dialog', async (event) => {
  assertTrustedSender(event);
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Fountain Screenplay',
    filters: [
      { name: 'Fountain / Text (*.fountain, *.txt)', extensions: ['fountain', 'txt'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  const filePath = result.filePaths[0];
  const content = await fs.promises.readFile(filePath, 'utf8');
  return { filePath, content };
});

// Native Project Bundle Export (STORE-02, T-11)
ipcMain.handle('storage:export-bundle-dialog', async (event, defaultTitle: string, project: ScriptProject) => {
  assertTrustedSender(event);
  if (!mainWindow) return { canceled: true };
  const filename = `${(defaultTitle || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}.scriptproject`;
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Native Project Bundle',
    defaultPath: filename,
    filters: [{ name: 'Punjabi Script Project (*.scriptproject)', extensions: ['scriptproject'] }],
  });

  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }

  const jsonBundle = exportProjectBundle(project);
  await fs.promises.writeFile(result.filePath, jsonBundle, 'utf8');
  return { success: true, filePath: result.filePath };
});

// Native Project Bundle Import Dialog (STORE-02, T-11)
ipcMain.handle('storage:import-bundle-dialog', async (event) => {
  assertTrustedSender(event);
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Native Project Bundle',
    filters: [
      { name: 'Punjabi Script Project (*.scriptproject, *.json)', extensions: ['scriptproject', 'json'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  const filePath = result.filePaths[0];
  const content = await fs.promises.readFile(filePath, 'utf8');
  return { filePath, content };
});

// App Lifecycle
app.whenReady().then(async () => {
  // Phase 2: Attempt to restore persistent session from Electron safeStorage on startup
  try {
    const sessionResult = await authProvider.restoreSession();
    if (sessionResult.user) {
      console.info(
        `[${activeAuthProviderKind}] Active session restored for ${sessionResult.user.email} (${sessionResult.user.id})`
      );
      if (sessionResult.user.emailVerification && authProvider.getCapabilities().supportsCloudSync) {
        void syncManager.triggerStartupOrAuthSync();
      }
    } else if (sessionResult.state === 'offline_unverified' && authProvider.getCapabilities().supportsCloudSync) {
      void syncManager.triggerStartupOrAuthSync();
    }
  } catch (err) {
    console.warn('[AppwriteCloudManager] Session restore on startup:', err);
  }

  try {
    await dbManager.migrateLegacyFiles(path.join(userDataPath, 'recent-projects.json'));
  } catch (err) {
    console.warn('Legacy recent projects migration check:', err);
  }

  // Stage 1.C: Distinguish between normal exits and unexpected termination
  const wasClean = dbManager.isCleanShutdown();
  startupRecoveryCheckpoint = dbManager.getSessionRecovery();
  sessionInterruptedOnLaunch = !wasClean && startupRecoveryCheckpoint !== null;

  // Mark current session as active/unclean so crash recovery detects unexpected termination
  dbManager.setCleanShutdown(false);

  // Start automatic offline backup scheduler after session restore
  backupService.start();

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', (e) => {
  if (!isQuitting) {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents?.isCrashed()) {
      isQuitting = true;
      dbManager.setCleanShutdown(true);
      return;
    }
    e.preventDefault();
    requestCloseFromRenderer('keyboard-quit');
  }
});

app.on('will-quit', () => {
  backupService.dispose();
  syncManager.dispose();
  if (isQuitting) {
    dbManager.setCleanShutdown(true);
  }
  dbManager.close();
});

app.on('window-all-closed', () => {
  // Stage 1.E: Closing the main window must terminate the application process on all platforms including macOS
  app.quit();
});
