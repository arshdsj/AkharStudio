/**
 * @vitest-environment jsdom
 * settings-panel-redesign.test.tsx
 * Comprehensive verification for Phase 4: Settings Redesign in LeftSidebar
 */

import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import { ScriptDraft } from '../src/types/screenplay';

describe('Phase 4: Settings Panel Redesign in LeftSidebar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const mockDraft: ScriptDraft = {
    id: 'draft-settings-test',
    name: 'Settings Test Script',
    isMain: true,
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    blocks: [
      { id: 's1', type: 'scene_heading', text: 'EXT. VILLAGE ROAD - DAY' },
      { id: 'a1', type: 'action', text: 'Tractor passes by slowly.' },
    ],
  };

  const createProps = (overrides = {}) => {
    return {
      isOpen: true,
      onClose: vi.fn(),
      inputMode: 'pa' as const,
      onToggleInputMode: vi.fn(),
      paperSize: 'a4' as const,
      onPaperSizeChange: vi.fn(),
      contdSetting: 'none' as const,
      onContdSettingChange: vi.fn(),
      onOpenCustomDictionary: vi.fn(),
      onOpenHelp: vi.fn(),
      onOpenDiagnostics: vi.fn(),
      onOpenLibrary: vi.fn(),
      draft: mockDraft,
      theme: 'dark' as const,
      onThemeChange: vi.fn(),
      showWordCount: true,
      onToggleWordCount: vi.fn(),
      autosaveEnabled: true,
      onToggleAutosave: vi.fn(),
      saveStatus: 'clean' as const,
      lastSavedAt: Date.now(),
      projectTitle: 'Chardi Kala',
      onSaveNow: vi.fn(),
      onBackupNow: vi.fn(),
      onOpenExport: vi.fn(),
      projectCount: 3,
      lastBackupDate: '2 hours ago',
      ...overrides,
    };
  };

  const openSettingsTab = () => {
    const settingsTab = screen.getByRole('tab', { name: /Settings/i });
    fireEvent.click(settingsTab);
  };

  describe('Section 1: Redesigned Layout & 5 Sections Presence', () => {
    it('renders all 5 primary sections with correct titles and hierarchy', () => {
      const props = createProps();
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      expect(screen.getByRole('heading', { name: /APPEARANCE/i })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /PAPER FORMAT/i })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /EDITOR/i })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /SAVING/i })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /PROJECT LIBRARY & BACKUPS/i })).toBeInTheDocument();
    });
  });

  describe('Section 2: Appearance — Theme Selection & Mini Previews', () => {
    it('renders 3 themes (Dark, Darker, Light) with radio role and active selection', () => {
      const props = createProps({ theme: 'dark' });
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      const darkBtn = screen.getByRole('radio', { name: /^Dark$/i });
      const darkerBtn = screen.getByRole('radio', { name: /^Darker$/i });
      const lightBtn = screen.getByRole('radio', { name: /^Light$/i });

      expect(darkBtn).toBeInTheDocument();
      expect(darkerBtn).toBeInTheDocument();
      expect(lightBtn).toBeInTheDocument();

      expect(darkBtn).toHaveAttribute('aria-checked', 'true');
      expect(darkerBtn).toHaveAttribute('aria-checked', 'false');
      expect(lightBtn).toHaveAttribute('aria-checked', 'false');

      expect(screen.getByText('The default studio look.')).toBeInTheDocument();
    });

    it('triggers onThemeChange when theme cards are clicked', () => {
      const onThemeChange = vi.fn();
      const props = createProps({ theme: 'dark', onThemeChange });
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      const darkerBtn = screen.getByRole('radio', { name: /Darker/i });
      fireEvent.click(darkerBtn);
      expect(onThemeChange).toHaveBeenCalledWith('darker');

      const lightBtn = screen.getByRole('radio', { name: /Light/i });
      fireEvent.click(lightBtn);
      expect(onThemeChange).toHaveBeenCalledWith('light');
    });

    it('displays dynamic captioning matching the selected theme', () => {
      const { rerender } = render(<LeftSidebar {...createProps({ theme: 'darker' })} />);
      openSettingsTab();
      expect(screen.getByText('Dark, with deeper blacks. Easier in a dim room.')).toBeInTheDocument();

      rerender(<LeftSidebar {...createProps({ theme: 'light' })} />);
      expect(screen.getByText('A white page with black text, for daylight.')).toBeInTheDocument();
    });
  });

  describe('Section 3: Paper Format — A4 and US Letter Cards', () => {
    it('renders A4 and US Letter cards with dimensions and checkmark badge on active selection', () => {
      const props = createProps({ paperSize: 'a4' });
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      const a4Btn = screen.getByRole('radio', { name: /A4/i });
      const letterBtn = screen.getByRole('radio', { name: /US Letter/i });

      expect(a4Btn).toBeInTheDocument();
      expect(letterBtn).toBeInTheDocument();

      expect(a4Btn).toHaveAttribute('aria-checked', 'true');
      expect(letterBtn).toHaveAttribute('aria-checked', 'false');

      expect(screen.getByText('210 × 297 mm')).toBeInTheDocument();
      expect(screen.getByText('8.5 × 11 in')).toBeInTheDocument();

      expect(
        screen.getByText(/A4 is the default\. Changing size re-flows pagination, so page numbers may shift\./i)
      ).toBeInTheDocument();
    });

    it('triggers onPaperSizeChange when format card is clicked', () => {
      const onPaperSizeChange = vi.fn();
      const props = createProps({ paperSize: 'a4', onPaperSizeChange });
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      const letterBtn = screen.getByRole('radio', { name: /US Letter/i });
      fireEvent.click(letterBtn);
      expect(onPaperSizeChange).toHaveBeenCalledWith('letter');
    });
  });

  describe('Section 4: Editor — Relocated Word Count Setting', () => {
    it('renders "Show word count" switch in Editor section and invokes callback', () => {
      const onToggleWordCount = vi.fn();
      const props = createProps({ showWordCount: true, onToggleWordCount });
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      expect(screen.getByText('Show word count')).toBeInTheDocument();
      expect(screen.getByText('In the bottom-right status bar.')).toBeInTheDocument();

      const switchInput = screen.getByRole('switch', { name: /Show word count/i });
      expect(switchInput).toBeChecked();

      fireEvent.click(switchInput);
      expect(onToggleWordCount).toHaveBeenCalledWith(false);
    });

    it('preserves contdSetting under Tools tab and does not duplicate word count in Tools', () => {
      const props = createProps({ contdSetting: 'both' });
      render(<LeftSidebar {...props} />);

      // Switch to Tools tab
      const toolsTab = screen.getByRole('tab', { name: /Tools/i });
      fireEvent.click(toolsTab);

      // Verify Formatting section exists with dialogue split markers
      expect(screen.getByText(/Dialogue split markers/i)).toBeInTheDocument();
      const select = screen.getByRole('combobox', { name: /Dialogue split markers/i });
      expect(select).toHaveValue('both');

      // Verify "Show word count" is NOT present in the Tools tab
      expect(screen.queryByRole('switch', { name: /Show word count/i })).not.toBeInTheDocument();
    });
  });

  describe('Section 5: Saving — Autosave & Dynamic Sub-Bar', () => {
    it('renders autosave switch and active green status when autosave is enabled', () => {
      const onToggleAutosave = vi.fn();
      const props = createProps({
        autosaveEnabled: true,
        lastSavedAt: Date.now() - 3000,
        onToggleAutosave,
      });
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      expect(screen.getByText('Autosave')).toBeInTheDocument();
      expect(screen.getByText('Saves as you write, locally.')).toBeInTheDocument();

      const switchInput = screen.getByRole('switch', { name: /^Autosave$/i });
      expect(switchInput).toBeChecked();

      // Green status sub-bar
      expect(screen.getByText(/just now · stored locally/i)).toBeInTheDocument();
      expect(screen.queryByText(/Changes aren't being saved/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Save now/i })).not.toBeInTheDocument();

      // Toggle off
      fireEvent.click(switchInput);
      expect(onToggleAutosave).toHaveBeenCalledWith(false);
    });

    it('renders amber warning sub-bar and "Save now" button when autosave is disabled', () => {
      const onSaveNow = vi.fn();
      const props = createProps({
        autosaveEnabled: false,
        onSaveNow,
      });
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      const switchInput = screen.getByRole('switch', { name: /^Autosave$/i });
      expect(switchInput).not.toBeChecked();

      // Amber warning container
      expect(screen.getByText(/Changes aren't being saved/i)).toBeInTheDocument();
      const saveNowBtn = screen.getByRole('button', { name: /Save now/i });
      expect(saveNowBtn).toBeInTheDocument();

      fireEvent.click(saveNowBtn);
      expect(onSaveNow).toHaveBeenCalledTimes(1);
    });
  });

  describe('Section 6: Project Library & Backups', () => {
    it('renders project count and backup age in navigation row', () => {
      const onOpenLibrary = vi.fn();
      const props = createProps({
        projectCount: 5,
        lastBackupDate: '3 days ago',
        onOpenLibrary,
      });
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      expect(screen.getByText(/5 screenplays · backup 3 days ago/i)).toBeInTheDocument();

      const navBtn = screen.getByRole('button', { name: /Library & backups/i });
      fireEvent.click(navBtn);
      expect(onOpenLibrary).toHaveBeenCalledTimes(1);
    });

    it('handles singular screenplay count correctly', () => {
      const props = createProps({ projectCount: 1, lastBackupDate: undefined });
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      expect(screen.getByText(/1 screenplay · backup recent/i)).toBeInTheDocument();
    });

    it('triggers "Back up now" and "Export..." action buttons', () => {
      const onBackupNow = vi.fn();
      const onOpenExport = vi.fn();
      const props = createProps({ onBackupNow, onOpenExport });
      render(<LeftSidebar {...props} />);

      openSettingsTab();

      const backupBtn = screen.getByRole('button', { name: /Back up now/i });
      const exportBtn = screen.getByRole('button', { name: /Export…/i });

      expect(backupBtn).toBeInTheDocument();
      expect(exportBtn).toBeInTheDocument();

      fireEvent.click(backupBtn);
      expect(onBackupNow).toHaveBeenCalledTimes(1);

      fireEvent.click(exportBtn);
      expect(onOpenExport).toHaveBeenCalledTimes(1);
    });
  });

  describe('Section 7: Panel Header Dynamic Status Display', () => {
    it('displays project title and saved status when autosave is on and document is clean', () => {
      const props = createProps({
        projectTitle: 'Shaheed Udham Singh',
        autosaveEnabled: true,
        saveStatus: 'clean',
        lastSavedAt: Date.now() - 5000,
      });
      render(<LeftSidebar {...props} />);

      expect(screen.getByText('Shaheed Udham Singh')).toBeInTheDocument();
      expect(screen.getByText('Saved · just now')).toBeInTheDocument();
    });

    it('displays "Saving..." during in-flight save', () => {
      const props = createProps({
        saveStatus: 'saving',
      });
      render(<LeftSidebar {...props} />);

      expect(screen.getByText('Saving...')).toBeInTheDocument();
    });

    it('displays "Save failed" when error occurs', () => {
      const props = createProps({
        saveStatus: 'error',
      });
      render(<LeftSidebar {...props} />);

      expect(screen.getByText('Save failed')).toBeInTheDocument();
    });

    it('displays "Autosave off · saved" when autosave is disabled and clean', () => {
      const props = createProps({
        autosaveEnabled: false,
        saveStatus: 'clean',
      });
      render(<LeftSidebar {...props} />);

      expect(screen.getByText('Autosave off · saved')).toBeInTheDocument();
    });

    it('displays "Autosave off · unsaved changes" when autosave is disabled and dirty', () => {
      const props = createProps({
        autosaveEnabled: false,
        saveStatus: 'dirty',
      });
      render(<LeftSidebar {...props} />);

      expect(screen.getByText('Autosave off · unsaved changes')).toBeInTheDocument();
    });
  });
});
