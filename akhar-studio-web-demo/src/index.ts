/**
 * index.ts - Main Library and Component Entry Point
 *
 * Exports all reusable React components, adapters, types, and fixtures
 * for embedding Akhar Studio into marketing websites and React applications.
 */

// Primary Demo Component
export { AkharStudioWebDemo, App, type AkharStudioWebDemoProps } from './renderer/App';

// Individual Reusable Editor UI Components
export { HeaderRow1 } from './renderer/components/HeaderRow1';
export { HeaderRow2 } from './renderer/components/HeaderRow2';
export { LeftSidebar } from './renderer/components/LeftSidebar';
export { ScreenplayCanvas } from './renderer/components/ScreenplayCanvas';
export { LeftFormattingToolbar } from './renderer/components/LeftFormattingToolbar';
export { RightFormattingToolbar, FORMATTING_TOOLBAR_OPTIONS } from './renderer/components/RightFormattingToolbar';
export { UndoRedoPill } from './renderer/components/UndoRedoPill';
export { VirtualGurmukhiKeyboard } from './renderer/components/VirtualGurmukhiKeyboard';
export { ProseMirrorEditor, type ProseMirrorEditorHandle } from './renderer/components/ProseMirrorEditor';
export { TitleCard } from './renderer/components/TitleCard';
export { FindBar } from './renderer/components/FindBar';
export { StatusChip } from './renderer/components/StatusChip';
export { Tooltip } from './renderer/components/Tooltip';
export { AkharStudioLogo } from './renderer/components/AkharStudioLogo';
export { ElementPicker } from './renderer/components/ElementPicker';
export { FloatingToolbar } from './renderer/components/FloatingToolbar';

// Modals
export { ExportModal } from './renderer/components/ExportModal';
export { HelpShortcutsModal } from './renderer/components/HelpShortcutsModal';
export { AboutModal } from './renderer/components/AboutModal';
export { CustomDictionaryModal } from './renderer/components/CustomDictionaryModal';
export { DiagnosticModal } from './renderer/components/DiagnosticModal';
export { WelcomeScreen } from './renderer/components/WelcomeScreen';
export { ProjectLibraryModal } from './renderer/components/ProjectLibraryModal';
export { CreateVersionModal } from './renderer/components/CreateVersionModal';
export { SwitchVersionModal } from './renderer/components/SwitchVersionModal';
export { RemoveVersionModal } from './renderer/components/RemoveVersionModal';
export { HighlightCharactersModal } from './renderer/components/HighlightCharactersModal';

// Adapters
export {
  createBrowserDesktopAdapter,
  setupBrowserEnvironment,
  downloadFile,
  promptOpenFile,
} from './adapters/browserDesktopAdapter';

export {
  RealTransliterationAdapter,
  DocumentedCustomEngineAdapter,
} from './adapters/transliterationAdapter';

// Sample Golden Screenplay Fixture
export {
  createSampleScreenplayProject,
  SAMPLE_SCREENPLAY_BLOCKS,
  SAMPLE_TITLE_METADATA,
} from './fixtures/sampleScreenplay';

// Core Model & Layout Utilities
export {
  createDefaultProject,
  createScriptVersion,
  getActiveDraft,
  updateProjectTitle,
  calculateScreenplayStats,
} from './core/model/ProjectModel';

export {
  extractScenes,
  renameSceneInDraft,
  duplicateSceneInDraft,
  reorderScenesInDraft,
  moveSceneUpInDraft,
  moveSceneDownInDraft,
  deleteSceneFromDraft,
  searchScenes,
} from './core/model/sceneManager';

// Theme & Pagination Utilities
export { getStoredTheme, setTheme, applyTheme, type ThemeMode } from './renderer/utils/theme';
export { getStoredPaginationEngine, setStoredPaginationEngine } from './renderer/utils/paginationSetting';

// TypeScript Types
export type {
  ScriptProject,
  ScriptDraft,
  ScreenplayBlock,
  ScreenplayBlockType,
  PaperSize,
  ContdSetting,
  HighlightCharactersSetting,
  TitleMetadata,
  SaveStatus,
  RecentProject,
} from './types/screenplay';

export type {
  ElectronAPI,
  ExportResult,
} from './types/electron';

export type {
  ITransliterationAdapter,
  TransliterationSuggestionFactor,
  TransliterationResultDetails,
} from './types/transliteration';
