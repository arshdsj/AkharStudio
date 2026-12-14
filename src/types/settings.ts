/**
 * settings.ts - Strict types for Akhar Studio Standalone Settings & Preferences
 */

import { PaperSize, ProjectLanguage } from './screenplay';
import { ThemeMode } from '../renderer/utils/theme';
import { BackupFrequency } from './backup';

export type SettingsCategory =
  | 'account'
  | 'general'
  | 'writer'
  | 'library'
  | 'backup'
  | 'shortcuts'
  | 'diagnostics'
  | 'about';

export interface WriterAddress {
  street: string;
  city: string;
  state: string;
  postal: string;
  country: string;
}

export interface WriterTitlePageToggles {
  writtenBy: boolean;
  professionalTitle: boolean;
  email: boolean;
  phone: boolean;
  address: boolean;
  company: boolean;
  registration: boolean;
  copyright: boolean;
}

export interface WriterDetails {
  autoFill: boolean;
  /** Single Full name field supporting English (Latin), Punjabi (Gurmukhi), Hindi (Devanagari), and mixed-script input. */
  fullName: string;
  professionalTitle: string;
  company: string;
  email: string;
  phone: string;
  website: string;
  address: WriterAddress;
  registration: string;
  representedBy: string;
  titlePage: WriterTitlePageToggles;
}

export interface GeneralSettings {
  theme: ThemeMode;
  matchSystem: boolean;
  paperSize: PaperSize;
  defaultLanguage: ProjectLanguage;
  showWordCount: boolean;
  /** Hide instructional labels and shortcut hints that are always visible in the editor. Hover tooltips remain active. */
  hidePersistentHints: boolean;
  autosaveEnabled: boolean;
}

export interface ShortcutOverrides {
  [commandId: string]: string | null;
}

export interface BackupSettings {
  frequency: BackupFrequency;
}

export interface AppSettings {
  general: GeneralSettings;
  writer: WriterDetails;
  backup: BackupSettings;
  shortcuts: {
    overrides: ShortcutOverrides;
  };
  lastVisitedCategory: SettingsCategory;
}

export interface SettingsHostContext {
  projectCount: number;
  lastBackupDate?: string;
  lastSavedAt?: number;
  currentProjectTitle?: string;
  appVersion: string;
  platform: 'mac' | 'win' | 'linux';
  dataPath: string;
}

export interface SettingsWindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}
