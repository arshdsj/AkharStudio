// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import { I18nProvider } from '../src/renderer/context/I18nContext';
import { GeneralSection } from '../src/renderer/settings/GeneralSection';
import { LibraryBackupsSection } from '../src/renderer/settings/LibraryBackupsSection';
import { DEFAULT_APP_SETTINGS } from '../src/core/settings/settingsDefaults';
import { ScriptDraft } from '../src/types/screenplay';

const mockDraft: ScriptDraft = {
  id: 'draft-1',
  name: 'Master Draft',
  isMain: true,
  createdAt: new Date().toISOString(),
  modifiedAt: new Date().toISOString(),
  blocks: [{ id: 'b1', type: 'scene_heading', text: 'INT. ROOM - DAY' }],
};

describe('Standalone Settings Sections & Sidebar Consolidation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('LeftSidebar renders only Scenes & Tools tabs and a Settings entry', () => {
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
          contdSetting="both"
          onContdSettingChange={vi.fn()}
          onOpenHelp={vi.fn()}
          onOpenDiagnostics={vi.fn()}
          onOpenLibrary={vi.fn()}
          onOpenSettings={onOpenSettings}
          draft={mockDraft}
        />
      </I18nProvider>
    );

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    expect(screen.queryByRole('tab', { name: /Settings/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('sidebar-settings-entry'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('GeneralSection renders Appearance, Paper Format, Default Language, Editor, Interface, and Saving', () => {
    const onUpdateGeneral = vi.fn();
    render(
      <GeneralSection
        settings={DEFAULT_APP_SETTINGS}
        onUpdateGeneral={onUpdateGeneral}
      />
    );

    expect(screen.getByRole('radio', { name: /^Dark\b/i })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Darker/i })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Light/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /Darker/i }));
    expect(onUpdateGeneral).toHaveBeenCalledWith('theme', 'darker');

    fireEvent.click(screen.getByRole('radio', { name: /US Letter/i }));
    expect(onUpdateGeneral).toHaveBeenCalledWith('paperSize', 'letter');

    fireEvent.click(screen.getByRole('switch', { name: /Show word count/i }));
    expect(onUpdateGeneral).toHaveBeenCalledWith('showWordCount', false);

    fireEvent.click(screen.getByRole('switch', { name: /Hide persistent interface hints/i }));
    expect(onUpdateGeneral).toHaveBeenCalledWith('hidePersistentHints', true);

    fireEvent.click(screen.getByRole('switch', { name: /Autosave/i }));
    expect(onUpdateGeneral).toHaveBeenCalledWith('autosaveEnabled', false);
  });

  it('LibraryBackupsSection displays project count and triggers library, backup, and export actions', () => {
    const onOpenLibrary = vi.fn();
    const onOpenExport = vi.fn();
    const exportDatabaseBackupDialog = vi.fn().mockResolvedValue({ success: true, filePath: '/tmp/test.akharbackup' });
    (window as any).electronAPI = {
      exportDatabaseBackupDialog,
    };

    render(
      <LibraryBackupsSection
        hostContext={{
          projectCount: 1,
          appVersion: '1.9.2',
          platform: 'mac',
          dataPath: '/tmp/akhar',
        }}
        onRefreshContext={vi.fn()}
        onOpenLibrary={onOpenLibrary}
        onOpenExport={onOpenExport}
      />
    );

    expect(screen.getByText(/1 screenplay stored locally/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open library' }));
    expect(onOpenLibrary).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Export…' }));
    expect(onOpenExport).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Back up now' }));
    expect(exportDatabaseBackupDialog).toHaveBeenCalledTimes(1);
  });
});
