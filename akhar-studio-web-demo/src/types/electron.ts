/**
 * electron.ts - Browser-safe desktop interface definition
 * Replaces Electron IPC bridge types without requiring electron package.
 */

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
} from './screenplay';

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
  dbSaveProject: (project: ScriptProject) => Promise<boolean>;
  dbGetProject: (id: string) => Promise<ScriptProject | null>;
  dbListProjects: () => Promise<DatabaseProjectSummary[]>;
  dbDeleteProject: (id: string) => Promise<boolean>;
  getLaunchLogoMode: () => Promise<'en' | 'pa'>;
  exportDatabaseBackupDialog: () => Promise<BackupExportResult>;
  importDatabaseBackupDialog: () => Promise<BackupImportResult>;

  // Export & Interchange
  exportPdf: (options: {
    project: ScriptProject;
    paperSize: PaperSize;
    includeTitlePage: boolean;
    exportArea?: 'entire_script' | 'selected_pages' | 'highlighted_text' | 'character_sheet';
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

  // Session Recovery & Lifecycle
  saveSessionCheckpoint: (checkpoint: SessionRecoveryCheckpoint) => Promise<boolean>;
  checkInterruptedSession: () => Promise<SessionRecoveryCheckpoint | null>;
  clearSessionCheckpoint: () => Promise<boolean>;
  confirmQuit: (options?: { forceQuit?: boolean }) => Promise<boolean>;
  onRequestClose: (callback: () => void) => () => void;
  removeRecentFile: (filePath: string) => Promise<boolean>;
  getProjectData: (id: string, filePath?: string) => Promise<ScriptProject | null>;
  deleteProject: (id: string, filePath?: string) => Promise<boolean>;
  onFileOpened: (callback: (data: { filePath: string; project: ScriptProject }) => void) => () => void;
}
