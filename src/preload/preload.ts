/**
 * preload.ts - Secure typed context bridge for renderer process
 * Baseline: V9.1, SEC-01, EXPORT-01, EXPORT-02, STORE-02
 */

import { contextBridge, ipcRenderer } from 'electron';
import {
  ScriptProject,
  RecentProject,
  RecoverySnapshot,
  SessionRecoveryCheckpoint,
  PaperSize,
  ScriptDraft,
  DatabaseProjectSummary,
  BackupExportResult,
  BackupImportResult,
  ProjectLanguage,
} from '../types/screenplay';
import { CustomDictionaryEntry } from '../core/transliteration/customDictionary';
import {
  LocalSyncState,
  SyncQueueItem,
  SyncConflict,
  InitialSyncOverview,
  InitialSyncComparisonItem,
  CloudSyncStatusReport,
  ConflictResolutionChoice,
} from '../types/sync';
import { AppSettings, SettingsHostContext } from '../types/settings';
import type { AvatarDescriptor } from '../core/avatar/avatarDescriptor';
import {
  BackupChangeLocationResult,
  BackupCreateResult,
  BackupFrequency,
  BackupRestorePreview,
  BackupRestoreResult,
  BackupStatusSnapshot,
} from '../types/backup';

export interface ExportResult {
  success?: boolean;
  filePath?: string;
  canceled?: boolean;
}

export interface ElectronAPI {
  newProject: () => Promise<ScriptProject>;
  openFileDialog: () => Promise<{ filePath: string; project: ScriptProject } | null>;
  openRecentFile: (filePath: string) => Promise<{ filePath: string; project: ScriptProject }>;
  saveProject: (filePath: string, project: ScriptProject) => Promise<boolean>;
  saveProjectDialog: (defaultTitle: string, project: ScriptProject) => Promise<string | null>;
  autosaveSnapshot: (project: ScriptProject, filePath?: string) => Promise<boolean>;
  checkRecovery: () => Promise<RecoverySnapshot | null>;
  clearRecovery: () => Promise<boolean>;
  getRecentProjects: () => Promise<RecentProject[]>;
  setWindowTitle: (title: string) => void;
  onMenuAction: (callback: (action: string) => void) => () => void;

  // Local Database Project Management
  dbCreateProject: (project?: ScriptProject) => Promise<ScriptProject>;
  dbImportProject: (project: ScriptProject) => Promise<ScriptProject>;
  dbSaveProject: (project: ScriptProject) => Promise<boolean>;
  dbGetProject: (id: string) => Promise<ScriptProject | null>;
  dbListProjects: () => Promise<DatabaseProjectSummary[]>;
  dbDeleteProject: (id: string) => Promise<boolean>;
  getLaunchLogoMode: () => Promise<'en' | 'pa'>;
  getDefaultProjectLanguage: () => Promise<ProjectLanguage>;
  setDefaultProjectLanguage: (language: ProjectLanguage) => Promise<ProjectLanguage>;
  exportDatabaseBackupDialog: () => Promise<BackupExportResult>;
  importDatabaseBackupDialog: () => Promise<BackupImportResult>;

  // Phase 4 Export & Interchange (EXPORT-01, EXPORT-02, STORE-02)
  exportPdf: (options: {
    project: ScriptProject;
    paperSize: PaperSize;
    includeTitlePage: boolean;
    exportArea?: 'entire_script' | 'selected_pages' | 'selected_scenes' | 'highlighted_text' | 'character_sheet';
    pageRanges?: string;
    customDraft?: ScriptDraft;
    password?: string;
    preserveCharacterHighlights?: boolean;
    useUnifiedPagination?: boolean;
    paginationResult?: any;
  }) => Promise<ExportResult>;
  exportTextFile: (defaultTitle: string, content: string) => Promise<ExportResult>;
  exportFountainFile: (defaultTitle: string, content: string) => Promise<ExportResult>;
  importFountainDialog: () => Promise<{ filePath: string; content: string } | null>;
  exportProjectBundleDialog: (defaultTitle: string, project: ScriptProject) => Promise<ExportResult>;
  importProjectBundleDialog: () => Promise<{ filePath: string; content: string } | null>;

  // Session Recovery & Lifecycle (Stage 1)
  saveSessionCheckpoint: (checkpoint: SessionRecoveryCheckpoint) => Promise<boolean>;
  checkInterruptedSession: () => Promise<SessionRecoveryCheckpoint | null>;
  clearSessionCheckpoint: () => Promise<boolean>;
  confirmQuit: (options?: { forceQuit?: boolean }) => Promise<boolean>;
  cancelClose: () => Promise<boolean>;
  toggleMaximize: () => Promise<boolean>;
  onRequestClose: (callback: (payload?: { origin?: 'window-close' | 'keyboard-quit' }) => void) => () => void;
  removeRecentFile: (filePath: string) => Promise<boolean>;
  getProjectData: (id: string, filePath?: string) => Promise<ScriptProject | null>;
  deleteProject: (id: string, filePath?: string) => Promise<boolean>;
  onFileOpened: (callback: (data: { filePath: string; project: ScriptProject }) => void) => () => void;

  // Custom Dictionary (Phase 3 Persistence Hardening)
  getCustomDictionaryEntries: () => Promise<CustomDictionaryEntry[]>;
  saveCustomDictionaryEntry: (entry: CustomDictionaryEntry) => Promise<{ success: boolean }>;
  deleteCustomDictionaryEntry: (id: string) => Promise<{ success: boolean }>;
  saveCustomDictionaryBatch: (
    entries: CustomDictionaryEntry[]
  ) => Promise<{ success: boolean; inserted: number; updated: number; failed: number }>;

  // Cloud Networking & Authentication Prototype (Phase 2 IPC Bridge)
  cloudPing: () => Promise<CloudPingResult>;
  cloudHumanChallenge: () => Promise<{
    challengeId?: string;
    algorithm: 'SHA-256';
    challenge: string;
    salt: string;
    maxnumber: number;
    signature: string;
    expiresAt: number;
  }>;
  cloudForgotPassword: (params: { email: string }) => Promise<{ success: boolean; error?: string }>;
  cloudRegister: (params: {
    email: string;
    password?: string;
    name?: string;
    humanToken?: string;
    hp?: string;
    elapsedMs?: number;
  }) => Promise<CloudAuthResult>;
  cloudLogin: (params: { email: string; password: string }) => Promise<CloudAuthResult>;
  cloudLogout: () => Promise<{ success: boolean; error?: string }>;
  cloudGetAccount: () => Promise<CloudUser | null>;
  cloudRestoreSession: () => Promise<CloudAuthResult>;
  cloudGetSessionStatus: () => Promise<CloudSessionStatus>;
  cloudCreateEmailVerificationOTP: (params?: { email?: string }) => Promise<CloudOtpResult>;
  cloudVerifyEmailOTP: (params: { userId?: string; email?: string; otp: string }) => Promise<CloudAuthResult>;
  cloudGetCapabilities: () => Promise<{
    providerId: 'appwrite' | 'cloudflare';
    authMode: 'password' | 'passwordless_otp';
    supportsPasswordRecovery: boolean;
    supportsHumanChallenge: boolean;
    supportsCloudSync: boolean;
  }>;
  cloudStartPasswordlessLogin: (params: { email: string }) => Promise<CloudOtpResult>;
  cloudVerifyPasswordlessLogin: (params: {
    email: string;
    otp: string;
    deviceId?: string;
    deviceName?: string;
  }) => Promise<CloudAuthResult>;
  cloudLogoutAll: () => Promise<{ success: boolean; revokedCount?: number; error?: string }>;

  // Cloud Synchronisation (Phase 4 Single-User Sync)
  syncGetStatus: () => Promise<CloudSyncStatusReport>;
  syncToggle: (enabled: boolean) => Promise<CloudSyncStatusReport>;
  syncTriggerNow: () => Promise<{ processed: number; errors: string[] }>;
  syncGetInitialComparison: () => Promise<InitialSyncOverview>;
  syncPerformInitialSync: (options: {
    uploadLocalIds?: string[];
    downloadCloudIds?: string[];
  }) => Promise<{ uploaded: number; downloaded: number; errors: string[] }>;
  syncGetConflicts: (projectId?: string) => Promise<SyncConflict[]>;
  syncResolveConflict: (
    conflictId: string,
    choice: ConflictResolutionChoice
  ) => Promise<{ success: boolean; error?: string }>;
  syncGetDeviceId: () => Promise<string>;
  syncNotifyNetworkStatus: (isOnline: boolean) => Promise<boolean>;
  onSyncStatusChanged: (callback: (status: CloudSyncStatusReport) => void) => () => void;
  onSyncConflictDetected: (callback: (conflict: SyncConflict) => void) => () => void;

  // Application Settings & Host Context
  getAllSettings: () => Promise<AppSettings>;
  saveAllSettings: (settings: AppSettings) => Promise<AppSettings>;
  getSettingsHostContext: () => Promise<SettingsHostContext>;
  revealDataFolder: () => Promise<boolean>;

  // Account Avatar Descriptor
  getAccountAvatar: () => Promise<AvatarDescriptor>;
  saveAccountAvatar: (descriptor: AvatarDescriptor) => Promise<AvatarDescriptor>;

  // Automatic Offline Backup & Recovery
  getBackupStatus: () => Promise<BackupStatusSnapshot>;
  setBackupFrequency: (frequency: BackupFrequency) => Promise<BackupStatusSnapshot>;
  createBackupNow: () => Promise<BackupCreateResult>;
  openBackupFolder: () => Promise<{ success: boolean; error?: string }>;
  changeBackupLocation: () => Promise<BackupChangeLocationResult>;
  chooseAndPreviewBackupRestore: () => Promise<{ canceled?: boolean; preview?: BackupRestorePreview; error?: string }>;
  previewBackupFile: (filePath: string) => Promise<BackupRestorePreview>;
  restoreBackupFile: (filePath: string, recoveryPassphrase?: string) => Promise<BackupRestoreResult>;
  setBackupRecoveryPassphrase: (passphrase: string) => Promise<{ success: boolean; error?: string }>;
  clearBackupRecoveryPassphrase: () => Promise<{ success: boolean; error?: string }>;
  onBackupStatusChanged: (callback: (snapshot: BackupStatusSnapshot) => void) => () => void;
}

export type CloudAuthState =
  | 'signed_out'
  | 'restoring'
  | 'authenticated'
  | 'offline_unverified'
  | 'auth_unverified'
  | 'session_invalid';

export interface CloudUser {
  id: string;
  email: string;
  name: string;
  emailVerification: boolean;
}

export interface CloudPingResult {
  success: boolean;
  message?: string;
  error?: string;
  durationMs: number;
}

export interface CloudAuthResult {
  success: boolean;
  user?: CloudUser | null;
  error?: string;
  isOffline?: boolean;
  isRestricted?: boolean;
  state?: CloudAuthState;
}

export interface CloudSessionStatus {
  isAuthenticated: boolean;
  user: CloudUser | null;
  isEncryptionAvailable: boolean;
  state: CloudAuthState;
}

export interface CloudOtpResult {
  success: boolean;
  message?: string;
  error?: string;
}

const api: ElectronAPI = {
  newProject: () => ipcRenderer.invoke('storage:new-project'),
  openFileDialog: () => ipcRenderer.invoke('storage:open-file-dialog'),
  openRecentFile: (filePath: string) => ipcRenderer.invoke('storage:open-recent-file', filePath),
  saveProject: (filePath: string, project: ScriptProject) =>
    ipcRenderer.invoke('storage:save-project', filePath, project),
  saveProjectDialog: (defaultTitle: string, project: ScriptProject) =>
    ipcRenderer.invoke('storage:save-project-dialog', defaultTitle, project),
  autosaveSnapshot: (project: ScriptProject, filePath?: string) =>
    ipcRenderer.invoke('storage:autosave-snapshot', project, filePath),
  checkRecovery: () => ipcRenderer.invoke('storage:check-recovery'),
  clearRecovery: () => ipcRenderer.invoke('storage:clear-recovery'),
  getRecentProjects: () => ipcRenderer.invoke('storage:get-recent-projects'),
  setWindowTitle: (title: string) => ipcRenderer.invoke('window:set-title', title),
  onMenuAction: (callback: (action: string) => void) => {
    const listeners = [
      'menu:new-project',
      'menu:open-project',
      'menu:save-project',
      'menu:save-project-as',
      'menu:export-pdf',
      'menu:export-db-backup',
      'menu:import-db-backup',
      'menu:about',
      'menu:settings',
    ];

    const cleanups = listeners.map((event) => {
      const handler = () => callback(event.replace('menu:', ''));
      ipcRenderer.on(event, handler);
      return () => ipcRenderer.removeListener(event, handler);
    });

    return () => {
      cleanups.forEach((c) => c());
    };
  },

  // Local Database methods
  dbCreateProject: (project) => ipcRenderer.invoke('db:create-project', project),
  dbImportProject: (project) => ipcRenderer.invoke('db:import-project', project),
  dbSaveProject: (project) => ipcRenderer.invoke('db:save-project', project),
  dbGetProject: (id) => ipcRenderer.invoke('db:get-project', id),
  dbListProjects: () => ipcRenderer.invoke('db:list-projects'),
  dbDeleteProject: (id) => ipcRenderer.invoke('db:delete-project', id),
  getLaunchLogoMode: () => ipcRenderer.invoke('app:get-launch-logo-mode'),
  getDefaultProjectLanguage: () => ipcRenderer.invoke('settings:get-default-language'),
  setDefaultProjectLanguage: (language) => ipcRenderer.invoke('settings:set-default-language', language),
  exportDatabaseBackupDialog: () => ipcRenderer.invoke('storage:export-database-backup-dialog'),
  importDatabaseBackupDialog: () => ipcRenderer.invoke('storage:import-database-backup-dialog'),

  // Phase 4 methods
  exportPdf: (options) => ipcRenderer.invoke('export:pdf', options),
  exportTextFile: (defaultTitle, content) => ipcRenderer.invoke('export:text-file', defaultTitle, content),
  exportFountainFile: (defaultTitle, content) => ipcRenderer.invoke('export:fountain-file', defaultTitle, content),
  importFountainDialog: () => ipcRenderer.invoke('import:fountain-dialog'),
  exportProjectBundleDialog: (defaultTitle, project) =>
    ipcRenderer.invoke('storage:export-bundle-dialog', defaultTitle, project),
  importProjectBundleDialog: () => ipcRenderer.invoke('storage:import-bundle-dialog'),

  // Session Recovery & Lifecycle (Stage 1)
  saveSessionCheckpoint: (checkpoint) => ipcRenderer.invoke('app:save-session-checkpoint', checkpoint),
  checkInterruptedSession: () => ipcRenderer.invoke('app:check-interrupted-session'),
  clearSessionCheckpoint: () => ipcRenderer.invoke('app:clear-session-checkpoint'),
  confirmQuit: (options) => ipcRenderer.invoke('app:confirm-quit', options),
  cancelClose: () => ipcRenderer.invoke('app:cancel-close'),
  toggleMaximize: () => ipcRenderer.invoke('app:toggle-maximize'),
  onRequestClose: (callback: (payload?: { origin?: 'window-close' | 'keyboard-quit' }) => void) => {
    const handler = (_event: any, payload?: { origin?: 'window-close' | 'keyboard-quit' }) => callback(payload);
    ipcRenderer.on('app:request-close', handler);
    return () => ipcRenderer.removeListener('app:request-close', handler);
  },
  removeRecentFile: (filePath: string) => ipcRenderer.invoke('storage:remove-recent-file', filePath),
  getProjectData: (id: string, filePath?: string) => ipcRenderer.invoke('storage:get-project-data', id, filePath),
  deleteProject: (id: string, filePath?: string) => ipcRenderer.invoke('storage:delete-project', id, filePath),
  onFileOpened: (callback: (data: { filePath: string; project: ScriptProject }) => void) => {
    const handler = (_event: any, data: { filePath: string; project: ScriptProject }) => callback(data);
    ipcRenderer.on('app:file-opened', handler);
    return () => ipcRenderer.removeListener('app:file-opened', handler);
  },

  // Custom Dictionary (Phase 3 Persistence Hardening)
  getCustomDictionaryEntries: () => ipcRenderer.invoke('dictionary:get-entries'),
  saveCustomDictionaryEntry: (entry) => ipcRenderer.invoke('dictionary:save-entry', entry),
  deleteCustomDictionaryEntry: (id) => ipcRenderer.invoke('dictionary:delete-entry', id),
  saveCustomDictionaryBatch: (entries) => ipcRenderer.invoke('dictionary:save-batch', entries),

  // Cloud Networking & Authentication Prototype (Phase 2 IPC Bridge)
  cloudPing: () => ipcRenderer.invoke('cloud:ping'),
  cloudHumanChallenge: () => ipcRenderer.invoke('cloud:human-challenge'),
  cloudForgotPassword: (params) => ipcRenderer.invoke('cloud:forgot-password', params),
  cloudRegister: (params) => ipcRenderer.invoke('cloud:register', params),
  cloudLogin: (params) => ipcRenderer.invoke('cloud:login', params),
  cloudLogout: () => ipcRenderer.invoke('cloud:logout'),
  cloudGetAccount: () => ipcRenderer.invoke('cloud:get-account'),
  cloudRestoreSession: () => ipcRenderer.invoke('cloud:restore-session'),
  cloudGetSessionStatus: () => ipcRenderer.invoke('cloud:get-session-status'),
  cloudCreateEmailVerificationOTP: (params) => ipcRenderer.invoke('cloud:create-email-verification-otp', params),
  cloudVerifyEmailOTP: (params) => ipcRenderer.invoke('cloud:verify-email-otp', params),
  cloudGetCapabilities: () => ipcRenderer.invoke('cloud:get-capabilities'),
  cloudStartPasswordlessLogin: (params) => ipcRenderer.invoke('cloud:start-passwordless-login', params),
  cloudVerifyPasswordlessLogin: (params) => ipcRenderer.invoke('cloud:verify-passwordless-login', params),
  cloudLogoutAll: () => ipcRenderer.invoke('cloud:logout-all'),

  // Cloud Synchronisation (Phase 4 Single-User Sync)
  syncGetStatus: () => ipcRenderer.invoke('sync:get-status'),
  syncToggle: (enabled: boolean) => ipcRenderer.invoke('sync:toggle', enabled),
  syncTriggerNow: () => ipcRenderer.invoke('sync:trigger-now'),
  syncGetInitialComparison: () => ipcRenderer.invoke('sync:get-initial-comparison'),
  syncPerformInitialSync: (options) => ipcRenderer.invoke('sync:perform-initial-sync', options),
  syncGetConflicts: (projectId?: string) => ipcRenderer.invoke('sync:get-conflicts', projectId),
  syncResolveConflict: (conflictId: string, choice: ConflictResolutionChoice) =>
    ipcRenderer.invoke('sync:resolve-conflict', { conflictId, choice }),
  syncGetDeviceId: () => ipcRenderer.invoke('sync:get-device-id'),
  syncNotifyNetworkStatus: (isOnline: boolean) =>
    ipcRenderer.invoke('sync:network-status-changed', isOnline),
  onSyncStatusChanged: (callback: (status: CloudSyncStatusReport) => void) => {
    const handler = (_event: any, status: CloudSyncStatusReport) => callback(status);
    ipcRenderer.on('sync:status-changed', handler);
    return () => ipcRenderer.removeListener('sync:status-changed', handler);
  },
  onSyncConflictDetected: (callback: (conflict: SyncConflict) => void) => {
    const handler = (_event: any, conflict: SyncConflict) => callback(conflict);
    ipcRenderer.on('sync:conflict-detected', handler);
    return () => ipcRenderer.removeListener('sync:conflict-detected', handler);
  },

  // Application Settings & Host Context
  getAllSettings: () => ipcRenderer.invoke('settings:get-all'),
  saveAllSettings: (settings) => ipcRenderer.invoke('settings:save-all', settings),
  getSettingsHostContext: () => ipcRenderer.invoke('settings:get-host-context'),
  revealDataFolder: () => ipcRenderer.invoke('settings:reveal-data-folder'),

  // Account Avatar Descriptor
  getAccountAvatar: () => ipcRenderer.invoke('account:get-avatar'),
  saveAccountAvatar: (descriptor) => ipcRenderer.invoke('account:save-avatar', descriptor),

  // Automatic Offline Backup & Recovery
  getBackupStatus: () => ipcRenderer.invoke('backup:get-status'),
  setBackupFrequency: (frequency) => ipcRenderer.invoke('backup:set-frequency', frequency),
  createBackupNow: () => ipcRenderer.invoke('backup:create-now'),
  openBackupFolder: () => ipcRenderer.invoke('backup:open-folder'),
  changeBackupLocation: () => ipcRenderer.invoke('backup:change-location'),
  chooseAndPreviewBackupRestore: () => ipcRenderer.invoke('backup:choose-and-preview-restore'),
  previewBackupFile: (filePath) => ipcRenderer.invoke('backup:preview-file', filePath),
  restoreBackupFile: (filePath, recoveryPassphrase) =>
    ipcRenderer.invoke('backup:restore-file', { filePath, recoveryPassphrase }),
  setBackupRecoveryPassphrase: (passphrase) =>
    ipcRenderer.invoke('backup:set-recovery-passphrase', passphrase),
  clearBackupRecoveryPassphrase: () => ipcRenderer.invoke('backup:clear-recovery-passphrase'),
  onBackupStatusChanged: (callback) => {
    const handler = (_event: any, snapshot: BackupStatusSnapshot) => callback(snapshot);
    ipcRenderer.on('backup:status-changed', handler);
    return () => ipcRenderer.removeListener('backup:status-changed', handler);
  },
};

export type {
  LocalSyncState,
  SyncQueueItem,
  SyncConflict,
  InitialSyncOverview,
  InitialSyncComparisonItem,
  CloudSyncStatusReport,
  ConflictResolutionChoice,
};

contextBridge.exposeInMainWorld('electronAPI', api);
