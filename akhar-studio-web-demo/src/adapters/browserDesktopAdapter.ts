/**
 * browserDesktopAdapter.ts - Full Browser-Safe Desktop API Adapter
 *
 * Implements the ElectronAPI interface entirely using web-standard APIs:
 * - Web Storage (localStorage & sessionStorage) for persistent local database & recent files
 * - HTML5 File API & Drag-and-Drop / File Pickers for importing .fountain and .scriptproject files
 * - Blob URLs & Anchor Downloads for exporting PDF, Fountain, Plain Text, and Native Project Bundles
 * - Web Print APIs with dual-profile screenplay styling for PDF generation
 * - Keyboard shortcut interception for Native Menu actions (Cmd/Ctrl + S, O, N, E, etc.)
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
} from '../types/screenplay';
import { ElectronAPI, ExportResult } from '../types/electron';
import { createSampleScreenplayProject } from '../fixtures/sampleScreenplay';
import { generateScreenplayHtml } from '../core/export/pdfExporter';
import { getActiveDraft } from '../core/model/ProjectModel';

const STORAGE_PROJECTS_KEY = 'akhar_web_projects';
const STORAGE_RECENTS_KEY = 'akhar_web_recents';
const STORAGE_RECOVERY_KEY = 'akhar_web_recovery';
const STORAGE_CHECKPOINT_KEY = 'akhar_web_session_checkpoint';

const memoryStore = new Map<string, string>();

function getStorageItem(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(key);
    }
  } catch {}
  return memoryStore.get(key) || null;
}

function setStorageItem(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
      return;
    }
  } catch {}
  memoryStore.set(key, value);
}

function removeStorageItem(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
      return;
    }
  } catch {}
  memoryStore.delete(key);
}

/**
 * Triggers a browser file download from in-memory string content.
 */
export function downloadFile(content: string, filename: string, mimeType: string = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
}

/**
 * Prompts the user to pick a local file via browser file input.
 */
export function promptOpenFile(accept: string): Promise<{ filename: string; content: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';

    input.onchange = (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        resolve({
          filename: file.name,
          content: reader.result as string,
        });
      };
      reader.onerror = () => resolve(null);
      reader.readAsText(file);
    };

    document.body.appendChild(input);
    input.click();
    setTimeout(() => {
      document.body.removeChild(input);
    }, 1000);
  });
}

/**
 * Factory creating the browser-safe ElectronAPI replacement.
 */
export function createBrowserDesktopAdapter(): ElectronAPI {
  // Initialize storage with sample project if empty
  function ensureSeededProjects(): void {
    try {
      const stored = getStorageItem(STORAGE_PROJECTS_KEY);
      if (!stored) {
        const sampleProj = createSampleScreenplayProject();
        const projectsMap: Record<string, ScriptProject> = {
          [sampleProj.id]: sampleProj,
        };
        setStorageItem(STORAGE_PROJECTS_KEY, JSON.stringify(projectsMap));

        const recents: RecentProject[] = [
          {
            id: sampleProj.id,
            title: sampleProj.title,
            filePath: `Browser Storage: ${sampleProj.title}`,
            modifiedAt: new Date().toISOString(),
            lastOpenedAt: new Date().toISOString(),
            source: 'database',
          },
        ];
        setStorageItem(STORAGE_RECENTS_KEY, JSON.stringify(recents));
      }
    } catch (e) {
      console.warn('[BrowserDesktopAdapter] Unable to access storage:', e);
    }
  }

  ensureSeededProjects();

  function getStoredProjects(): Record<string, ScriptProject> {
    try {
      const raw = getStorageItem(STORAGE_PROJECTS_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveStoredProjects(projects: Record<string, ScriptProject>): void {
    try {
      setStorageItem(STORAGE_PROJECTS_KEY, JSON.stringify(projects));
    } catch (e) {
      console.error('[BrowserDesktopAdapter] Failed to save projects:', e);
    }
  }

  function getStoredRecents(): RecentProject[] {
    try {
      const raw = getStorageItem(STORAGE_RECENTS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  function updateRecents(project: ScriptProject, customFilePath?: string): void {
    try {
      const recents = getStoredRecents().filter((r) => r.id !== project.id);
      recents.unshift({
        id: project.id,
        title: project.title,
        filePath: customFilePath || `Browser Storage: ${project.title}`,
        modifiedAt: new Date().toISOString(),
        lastOpenedAt: new Date().toISOString(),
        source: 'database',
      });
      setStorageItem(STORAGE_RECENTS_KEY, JSON.stringify(recents.slice(0, 15)));
    } catch (e) {
      console.warn('[BrowserDesktopAdapter] Failed to update recents:', e);
    }
  }

  return {
    async newProject(): Promise<ScriptProject> {
      const proj = createSampleScreenplayProject();
      proj.id = 'proj_' + Math.random().toString(36).substring(2, 9);
      proj.title = 'ਨਵਾਂ ਸਕ੍ਰਿਪਟ ਪ੍ਰੋਜੈਕਟ (New Screenplay)';
      if (proj.metadata) proj.metadata.title = proj.title;
      await this.dbSaveProject(proj);
      return proj;
    },

    async openFileDialog(): Promise<{ filePath: string; project: ScriptProject } | null> {
      const result = await promptOpenFile('.scriptproject,.fountain,.json,.txt');
      if (!result) return null;

      try {
        if (result.filename.endsWith('.fountain') || result.filename.endsWith('.txt')) {
          // Dynamic import for fountain parser
          const { importFromFountain } = await import('../core/export/fountainImporter');
          const importResult = importFromFountain(result.content);
          const parsedDraft = importResult.draft;
          const proj = createSampleScreenplayProject();
          proj.id = 'imported_' + Date.now();
          proj.title = result.filename.replace(/\.[^/.]+$/, '');
          if (proj.metadata) proj.metadata.title = proj.title;
          proj.drafts = [parsedDraft];
          proj.activeDraftId = parsedDraft.id;
          await this.dbSaveProject(proj);
          return { filePath: result.filename, project: proj };
        } else {
          const parsed = JSON.parse(result.content);
          await this.dbSaveProject(parsed);
          return { filePath: result.filename, project: parsed };
        }
      } catch (err) {
        console.error('Failed to parse opened file:', err);
        return null;
      }
    },

    async openRecentFile(filePathOrItem: string | RecentProject): Promise<{ filePath: string; project: ScriptProject }> {
      const targetId = typeof filePathOrItem === 'string' ? filePathOrItem : filePathOrItem.id;
      const projects = getStoredProjects();
      const proj = projects[targetId] || (typeof filePathOrItem === 'object' && projects[filePathOrItem.id]);
      if (proj) {
        return {
          filePath: typeof filePathOrItem === 'string' ? filePathOrItem : filePathOrItem.filePath,
          project: proj,
        };
      }
      const fallback = createSampleScreenplayProject();
      return { filePath: fallback.title, project: fallback };
    },

    async saveProject(filePath: string, project: ScriptProject): Promise<boolean> {
      const projects = getStoredProjects();
      projects[project.id] = project;
      saveStoredProjects(projects);
      updateRecents(project, filePath);
      return true;
    },

    async saveProjectDialog(defaultTitle: string, project: ScriptProject): Promise<string | null> {
      const filename = `${(defaultTitle || project.title || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}.scriptproject`;
      downloadFile(JSON.stringify(project, null, 2), filename, 'application/json');
      await this.saveProject(filename, project);
      return filename;
    },

    async autosaveSnapshot(project: ScriptProject): Promise<boolean> {
      try {
        const snapshot: RecoverySnapshot = {
          project,
          timestamp: new Date().toISOString(),
        };
        setStorageItem(STORAGE_RECOVERY_KEY, JSON.stringify(snapshot));
        return true;
      } catch {
        return false;
      }
    },

    async checkRecovery(): Promise<RecoverySnapshot | null> {
      try {
        const raw = getStorageItem(STORAGE_RECOVERY_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },

    async clearRecovery(): Promise<boolean> {
      try {
        removeStorageItem(STORAGE_RECOVERY_KEY);
        return true;
      } catch {
        return false;
      }
    },

    async getRecentProjects(): Promise<RecentProject[]> {
      return getStoredRecents();
    },

    setWindowTitle(title: string): void {
      if (typeof document !== 'undefined') {
        document.title = title ? `${title} — AkharStudio` : 'AkharStudio — Punjabi Screenplay Studio';
      }
    },

    onMenuAction(callback: (action: string) => void): () => void {
      const handleKeyDown = (e: KeyboardEvent) => {
        const isMod = e.metaKey || e.ctrlKey;
        if (!isMod) return;

        if (e.key === 's' && !e.shiftKey) {
          e.preventDefault();
          callback('save-project');
        } else if (e.key === 's' && e.shiftKey) {
          e.preventDefault();
          callback('save-project-as');
        } else if (e.key === 'o') {
          e.preventDefault();
          callback('open-project');
        } else if (e.key === 'n') {
          e.preventDefault();
          callback('new-project');
        } else if (e.key === 'e') {
          e.preventDefault();
          callback('export-pdf');
        }
      };

      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    },

    async dbCreateProject(project?: ScriptProject): Promise<ScriptProject> {
      const newProj = project || createSampleScreenplayProject();
      if (!project) {
        newProj.id = 'proj_' + Math.random().toString(36).substring(2, 9);
      }
      await this.dbSaveProject(newProj);
      return newProj;
    },

    async dbSaveProject(project: ScriptProject): Promise<boolean> {
      const projects = getStoredProjects();
      projects[project.id] = project;
      saveStoredProjects(projects);
      updateRecents(project);
      return true;
    },

    async dbGetProject(id: string): Promise<ScriptProject | null> {
      const projects = getStoredProjects();
      return projects[id] || null;
    },

    async dbListProjects(): Promise<DatabaseProjectSummary[]> {
      const projects = getStoredProjects();
      return Object.values(projects).map((p) => {
        const active = getActiveDraft(p);
        const blocks = active?.blocks || [];
        return {
          id: p.id,
          title: p.title,
          author: p.metadata?.author || '',
          schemaVersion: p.schemaVersion || 1,
          activeDraftId: p.activeDraftId,
          draftCount: p.drafts.length,
          wordCount: blocks.reduce((acc, b) => acc + (b.text ? b.text.trim().split(/\s+/).length : 0), 0),
          pageCount: Math.max(1, Math.ceil(blocks.length / 10)),
          sceneCount: blocks.filter((b) => b.type === 'scene_heading').length,
          characterCount: blocks.filter((b) => b.type === 'character').length,
          revision: p.revision || 1,
          createdAt: active?.createdAt || new Date().toISOString(),
          updatedAt: active?.modifiedAt || new Date().toISOString(),
          isArchived: false,
        };
      });
    },

    async dbDeleteProject(id: string): Promise<boolean> {
      const projects = getStoredProjects();
      delete projects[id];
      saveStoredProjects(projects);
      const recents = getStoredRecents().filter((r) => r.id !== id);
      try {
        setStorageItem(STORAGE_RECENTS_KEY, JSON.stringify(recents));
      } catch {}
      return true;
    },

    async getLaunchLogoMode(): Promise<'en' | 'pa'> {
      return 'pa';
    },

    async exportDatabaseBackupDialog(): Promise<BackupExportResult> {
      const projects = getStoredProjects();
      const backupJson = JSON.stringify(
        {
          version: 1,
          exportedAt: new Date().toISOString(),
          projects: Object.values(projects),
        },
        null,
        2
      );
      downloadFile(backupJson, `AkharStudio_Database_Backup_${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
      return { success: true };
    },

    async importDatabaseBackupDialog(): Promise<BackupImportResult> {
      const result = await promptOpenFile('.json');
      if (!result) return { success: false, restoredProjectCount: 0 };
      try {
        const parsed = JSON.parse(result.content);
        const projects = getStoredProjects();
        let count = 0;
        if (Array.isArray(parsed.projects)) {
          for (const p of parsed.projects) {
            if (p && p.id) {
              projects[p.id] = p;
              count++;
            }
          }
        }
        saveStoredProjects(projects);
        return { success: true, restoredProjectCount: count };
      } catch {
        return { success: false, restoredProjectCount: 0 };
      }
    },

    async exportPdf(options): Promise<ExportResult> {
      try {
        const activeDraft = options.customDraft || getActiveDraft(options.project);
        const html = generateScreenplayHtml(activeDraft, options.project.metadata, {
          paperSize: options.paperSize,
          includeTitlePage: options.includeTitlePage,
          highlightCharacters: options.project.settings?.highlightCharacters,
          preserveCharacterHighlights: options.preserveCharacterHighlights,
          contdSetting: options.project.settings?.contdSetting || 'none',
        });

        const printWindow = window.open('', '_blank');
        if (printWindow) {
          printWindow.document.open();
          printWindow.document.write(html);
          printWindow.document.close();
          // Give fonts and styles a moment to parse, then prompt print
          setTimeout(() => {
            printWindow.focus();
            printWindow.print();
          }, 350);
          return { success: true, filePath: 'Browser Print Preview' };
        } else {
          // If popup blocked, download HTML file
          downloadFile(html, `${options.project.title || 'Screenplay'}.html`, 'text/html');
          return { success: true, filePath: 'Downloaded HTML Document' };
        }
      } catch (err) {
        console.error('PDF export error:', err);
        return { success: false };
      }
    },

    async exportTextFile(defaultTitle: string, content: string): Promise<ExportResult> {
      const filename = `${(defaultTitle || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}.txt`;
      downloadFile(content, filename, 'text/plain;charset=utf-8');
      return { success: true, filePath: filename };
    },

    async exportFountainFile(defaultTitle: string, content: string): Promise<ExportResult> {
      const filename = `${(defaultTitle || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}.fountain`;
      downloadFile(content, filename, 'text/plain;charset=utf-8');
      return { success: true, filePath: filename };
    },

    async importFountainDialog(): Promise<{ filePath: string; content: string } | null> {
      const result = await promptOpenFile('.fountain,.txt');
      if (!result) return null;
      return { filePath: result.filename, content: result.content };
    },

    async exportProjectBundleDialog(defaultTitle: string, project: ScriptProject): Promise<ExportResult> {
      const filename = `${(defaultTitle || project.title || 'Screenplay').replace(/[\\/:*?"<>|]/g, '_')}.scriptproject`;
      downloadFile(JSON.stringify(project, null, 2), filename, 'application/json');
      return { success: true, filePath: filename };
    },

    async importProjectBundleDialog(): Promise<{ filePath: string; content: string } | null> {
      const result = await promptOpenFile('.scriptproject,.json');
      if (!result) return null;
      return { filePath: result.filename, content: result.content };
    },

    async saveSessionCheckpoint(checkpoint: SessionRecoveryCheckpoint): Promise<boolean> {
      try {
        sessionStorage.setItem(STORAGE_CHECKPOINT_KEY, JSON.stringify(checkpoint));
        return true;
      } catch {
        return false;
      }
    },

    async checkInterruptedSession(): Promise<SessionRecoveryCheckpoint | null> {
      try {
        const raw = sessionStorage.getItem(STORAGE_CHECKPOINT_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },

    async clearSessionCheckpoint(): Promise<boolean> {
      try {
        sessionStorage.removeItem(STORAGE_CHECKPOINT_KEY);
        return true;
      } catch {
        return false;
      }
    },

    async confirmQuit(): Promise<boolean> {
      return true;
    },

    onRequestClose(callback: () => void): () => void {
      const handler = (e: BeforeUnloadEvent) => {
        callback();
      };
      window.addEventListener('beforeunload', handler);
      return () => window.removeEventListener('beforeunload', handler);
    },

    async removeRecentFile(filePath: string): Promise<boolean> {
      const recents = getStoredRecents().filter((r) => r.filePath !== filePath && r.id !== filePath);
      try {
        setStorageItem(STORAGE_RECENTS_KEY, JSON.stringify(recents));
        return true;
      } catch {
        return false;
      }
    },

    async getProjectData(id: string): Promise<ScriptProject | null> {
      return this.dbGetProject(id);
    },

    async deleteProject(id: string): Promise<boolean> {
      return this.dbDeleteProject(id);
    },

    onFileOpened(): () => void {
      return () => {};
    },
  };
}

/**
 * Initializes the global window.electronAPI adapter in browser contexts.
 */
export function setupBrowserEnvironment(): ElectronAPI {
  if (typeof window !== 'undefined' && !(window as any).electronAPI) {
    const adapter = createBrowserDesktopAdapter();
    (window as any).electronAPI = adapter;
    return adapter;
  }
  return (window as any).electronAPI as ElectronAPI;
}
