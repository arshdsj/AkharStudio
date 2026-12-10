// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';

import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import { I18nProvider } from '../src/renderer/context/I18nContext';
import { createDefaultProject, getActiveDraft } from '../src/core/model/ProjectModel';
import {
  DEFAULT_APP_SETTINGS,
  normalizeAppSettings,
  buildTitlePageMetadataFromWriter,
} from '../src/core/settings/settingsDefaults';
import {
  AKHAR_SHORTCUT_REGISTRY,
  findShortcutConflict,
  resolveShortcut,
} from '../src/core/shortcuts/shortcutRegistry';
import { TransliterationPopup } from '../src/renderer/components/TransliterationPopup';
import { SuggestionPopup } from '../src/renderer/components/SuggestionPopup';
import { VirtualGurmukhiKeyboard } from '../src/renderer/components/VirtualGurmukhiKeyboard';
import { Tooltip } from '../src/renderer/components/Tooltip';
import { applyHidePersistentHints } from '../src/renderer/hooks/useHidePersistentHints';
import { GeneralSection } from '../src/renderer/settings/GeneralSection';
import { WriterDetailsSection } from '../src/renderer/settings/WriterDetailsSection';
import { ShortcutsSection } from '../src/renderer/settings/ShortcutsSection';
import { AboutSection } from '../src/renderer/settings/AboutSection';
import { DiagnosticsSection } from '../src/renderer/settings/DiagnosticsSection';
import { SettingsModal } from '../src/renderer/settings/SettingsWindowApp';
import { CloudAuthProvider } from '../src/renderer/context/CloudAuthContext';
import { CloudSyncProvider } from '../src/renderer/context/CloudSyncContext';
import { DatabaseManager } from '../src/main/database/DatabaseManager';
import { APP_VERSION, APP_AUTHOR } from '../src/core/version';

describe('Standalone Settings Window Redesign & Sidebar Consolidation', () => {
  afterEach(() => {
    applyHidePersistentHints(false);
  });

  describe('1. LeftSidebar Consolidation', () => {
    it('renders ONLY Scenes and Tools tabs, removes Settings tab and 4 utility icons, and renders full-width Settings entry', () => {
      const proj = createDefaultProject();
      const onOpenSettings = vi.fn();

      render(
        <I18nProvider>
          <LeftSidebar
            isOpen={true}
            onClose={vi.fn()}
            inputMode="pa"
            onToggleInputMode={vi.fn()}
            paperSize="a4"
            onPaperSizeChange={vi.fn()}
            contdSetting="none"
            onContdSettingChange={vi.fn()}
            onOpenHelp={vi.fn()}
            onOpenDiagnostics={vi.fn()}
            onOpenLibrary={vi.fn()}
            onOpenSettings={onOpenSettings}
            draft={getActiveDraft(proj)}
          />
        </I18nProvider>
      );

      const tabs = screen.getAllByRole('tab');
      expect(tabs).toHaveLength(2);
      expect(tabs[0]).toHaveTextContent(/Scenes/i);
      expect(tabs[1]).toHaveTextContent(/Tools/i);

      expect(screen.queryByRole('tab', { name: /Settings/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Keyboard Shortcuts & Help/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /About Akhar Studio/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Account & Cloud/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Diagnostics Console/i })).not.toBeInTheDocument();

      const settingsBtn = screen.getByTestId('sidebar-settings-entry');
      expect(settingsBtn).toHaveTextContent('Settings');
      fireEvent.click(settingsBtn);
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
    });
  });

  describe('2. In-App Native-Style Settings Dialog', () => {
    it('renders as an in-app modal dialog with ds-scrim, ds-dialog, close button, and Escape handling', () => {
      const onClose = vi.fn();
      render(
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <CloudSyncProvider>
            <SettingsModal
              isOpen={true}
              onClose={onClose}
              settings={DEFAULT_APP_SETTINGS}
            />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      expect(screen.getByTestId('settings-modal-scrim')).toHaveClass('ds-scrim');
      const dialog = screen.getByTestId('settings-modal-dialog');
      expect(dialog).toHaveClass('ds-dialog', 'st-dialog');
      expect(dialog).toHaveAttribute('role', 'dialog');
      expect(dialog).toHaveAttribute('aria-modal', 'true');

      // Escape clears search first, then closes on next Escape
      const searchInput = screen.getByLabelText('Search settings');
      fireEvent.change(searchInput, { target: { value: 'backup' } });
      expect(screen.getByText('Search results')).toBeInTheDocument();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('3. Design Corrections: Writer Details, Motion, Roman Toggle, Persistent Hints', () => {
    it('has NO reduceMotion and NO romanSuggest in defaults, normalization, or GeneralSection UI', () => {
      const normalized = normalizeAppSettings({
        general: { reduceMotion: 'on', romanSuggest: false, theme: 'darker' },
        writer: { fullName: 'Arsh DSJ', fullNameGurmukhi: 'ਅਰਸ਼' },
      });

      expect((normalized.general as any).reduceMotion).toBeUndefined();
      expect((normalized.general as any).romanSuggest).toBeUndefined();
      expect((normalized.writer as any).fullNameGurmukhi).toBeUndefined();
      expect(normalized.general.theme).toBe('darker');
      expect(normalized.writer.fullName).toBe('Arsh DSJ');

      render(
        <GeneralSection
          settings={DEFAULT_APP_SETTINGS}
          onUpdateGeneral={vi.fn()}
        />
      );

      expect(screen.queryByText(/Reduce motion/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Roman to Gurmukhi/i)).not.toBeInTheDocument();
      expect(screen.getByLabelText(/Hide persistent interface hints/i)).toBeInTheDocument();
    });

    it('has exactly ONE Full name field in WriterDetailsSection and preserves Punjabi, Hindi, English, and mixed names verbatim', () => {
      const onUpdateWriter = vi.fn();
      render(
        <WriterDetailsSection
          settings={DEFAULT_APP_SETTINGS}
          onUpdateWriter={onUpdateWriter}
        />
      );

      expect(screen.getByLabelText('Full name')).toBeInTheDocument();
      expect(screen.queryByLabelText(/Name in Gurmukhi/i)).not.toBeInTheDocument();

      for (const sampleName of [
        'Harpreet Singh',
        'ਹਰਪ੍ਰੀਤ ਸਿੰਘ ਗਿੱਲ',
        'हरप्रीत सिंह गिल',
        'Harpreet ਸਿੰਘ ਗਿੱਲ',
      ]) {
        const meta = buildTitlePageMetadataFromWriter(
          { ...DEFAULT_APP_SETTINGS.writer, fullName: sampleName },
          2026
        );
        expect(meta.author).toBe(sampleName);
        expect(meta.rights).toBe(`© 2026 ${sampleName}`);
      }
    });

    it('applies Writer Details snapshot only to NEW projects in DatabaseManager and never overwrites existing projects', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akhar-settings-test-'));
      const db = new DatabaseManager(tmpDir);
      try {
        const existing = db.createProject();
        expect(existing.metadata.author).toBe('');

        db.setAppSettings({
          ...DEFAULT_APP_SETTINGS,
          writer: {
            ...DEFAULT_APP_SETTINGS.writer,
            autoFill: true,
            fullName: 'ਗੁਰਪ੍ਰੀਤ ਸਿੰਘ',
            email: 'writer@example.com',
          },
        });

        // Existing project remains untouched
        const reloadedExisting = db.getProject(existing.id);
        expect(reloadedExisting?.metadata.author).toBe('');

        // New project gets snapshot
        const created = db.createProject();
        expect(created.metadata.author).toBe('ਗੁਰਪ੍ਰੀਤ ਸਿੰਘ');
        expect(created.metadata.contact).toContain('writer@example.com');
      } finally {
        db.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('Hide persistent interface hints removes instructional strips from DOM while keeping suggestions and hover Tooltip functional', () => {
      // 1. TransliterationPopup
      const { rerender } = render(
        <TransliterationPopup
          isOpen={true}
          romanBuffer="punjab"
          candidates={['ਪੰਜਾਬ']}
          selectedIndex={0}
          onSelectCandidate={vi.fn()}
          coords={{ top: 100, left: 100 }}
          hidePersistentHints={false}
        />
      );
      expect(screen.getByText('Roman:')).toBeInTheDocument();
      expect(screen.getByText('↑↓ to navigate')).toBeInTheDocument();

      rerender(
        <TransliterationPopup
          isOpen={true}
          romanBuffer="punjab"
          candidates={['ਪੰਜਾਬ']}
          selectedIndex={0}
          onSelectCandidate={vi.fn()}
          coords={{ top: 100, left: 100 }}
          hidePersistentHints={true}
        />
      );
      expect(screen.queryByText('Roman:')).not.toBeInTheDocument();
      expect(screen.queryByText('↑↓ to navigate')).not.toBeInTheDocument();
      expect(screen.getByText('ਪੰਜਾਬ')).toBeInTheDocument();

      // 2. SuggestionPopup
      const { rerender: rerenderSug } = render(
        <SuggestionPopup
          isOpen={true}
          type="character"
          items={[{ id: '1', label: 'RAJVIR', value: 'RAJVIR' }]}
          selectedIndex={0}
          onSelect={vi.fn()}
          onClose={vi.fn()}
          coords={{ top: 100, left: 100 }}
          hidePersistentHints={false}
        />
      );
      expect(screen.getByText('Character Suggestions')).toBeInTheDocument();

      rerenderSug(
        <SuggestionPopup
          isOpen={true}
          type="character"
          items={[{ id: '1', label: 'RAJVIR', value: 'RAJVIR' }]}
          selectedIndex={0}
          onSelect={vi.fn()}
          onClose={vi.fn()}
          coords={{ top: 100, left: 100 }}
          hidePersistentHints={true}
        />
      );
      expect(screen.queryByText('Character Suggestions')).not.toBeInTheDocument();
      expect(screen.getByText('RAJVIR')).toBeInTheDocument();

      // 3. VirtualGurmukhiKeyboard
      const { rerender: rerenderKb } = render(
        <VirtualGurmukhiKeyboard
          isOpen={true}
          onClose={vi.fn()}
          onInsertOutput={vi.fn()}
          onBackspace={vi.fn()}
          hidePersistentHints={false}
        />
      );
      expect(screen.getByText(/Esc: Close/i)).toBeInTheDocument();

      rerenderKb(
        <VirtualGurmukhiKeyboard
          isOpen={true}
          onClose={vi.fn()}
          onInsertOutput={vi.fn()}
          onBackspace={vi.fn()}
          hidePersistentHints={true}
        />
      );
      expect(screen.queryByText(/Esc: Close/i)).not.toBeInTheDocument();

      // 4. Normal hover Tooltip remains functional
      applyHidePersistentHints(true);
      render(
        <Tooltip content="Bold (Cmd+B)" delay={0}>
          <button type="button">B</button>
        </Tooltip>
      );
      fireEvent.mouseEnter(screen.getByText('B').parentElement!);
      expect(screen.getByRole('tooltip')).toHaveTextContent('Bold (Cmd+B)');
    });
  });

  describe('4. Shortcuts, Diagnostics, and About Sections', () => {
    it('ShortcutsSection renders real registry and detects conflicts', () => {
      expect(AKHAR_SHORTCUT_REGISTRY.length).toBeGreaterThanOrEqual(4);
      const conflict = findShortcutConflict('Mod+S', 'file.new', {});
      expect(conflict?.id).toBe('file.save');
      expect(resolveShortcut('edit.copy', {})).toBe('Mod+C');

      render(
        <ShortcutsSection
          overrides={{}}
          isMac={true}
          onUpdateOverrides={vi.fn()}
        />
      );
      expect(screen.getByText('Scene Heading')).toBeInTheDocument();
      expect(screen.getByText('Save')).toBeInTheDocument();
    });

    it('AboutSection renders real version, author, and tabbed typing/flow/mark guide', () => {
      render(
        <AboutSection
          hostContext={{
            projectCount: 2,
            appVersion: APP_VERSION,
            platform: 'mac',
            dataPath: '/tmp/akhar',
          }}
        />
      );
      expect(screen.getByText(APP_VERSION)).toBeInTheDocument();
      expect(screen.getByText(APP_AUTHOR)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Show in Finder/i })).toBeInTheDocument();
      expect(screen.getByText('kitthe')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: /Screenplay flow/i }));
      expect(screen.getByText(/At the end of a Character line/i)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: /Mark tokens/i }));
      expect(screen.getByText('Addak')).toBeInTheDocument();
    });

    it('DiagnosticsSection renders diagnostic recorder controls', () => {
      render(<DiagnosticsSection />);
      expect(screen.getByRole('button', { name: /Start Recording/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Mark Issue/i })).toBeInTheDocument();
    });
  });
});
