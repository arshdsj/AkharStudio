/**
 * @vitest-environment jsdom
 * ui-ux-enhancements-themes.test.tsx
 * Comprehensive verification for UI/UX improvements and design enhancements:
 * 1. Popup Design Consistency (RemoveVersionModal)
 * 2. Improve Tooltip Responsiveness (Instant / Fast Tooltip component)
 * 3. Welcome Screen Visual Transformation & Animations
 * 4. Light, Dark, and Darker Appearance Modes (Theming architecture)
 * 5. Dedicated Settings Section in LeftSidebar
 * 6. Redesigned Bottom Section of Sidebar with hover expansion
 */

import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

import { RemoveVersionModal } from '../src/renderer/components/RemoveVersionModal';
import { Tooltip } from '../src/renderer/components/Tooltip';
import { WelcomeScreen } from '../src/renderer/components/WelcomeScreen';
import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import {
  getStoredTheme,
  setTheme,
  applyTheme,
  STORAGE_KEY,
} from '../src/renderer/utils/theme';
import { ScriptDraft } from '../src/types/screenplay';

describe('Akhar Studio — UI/UX Enhancements & Design Refinements', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.className = '';
  });

  afterEach(() => {
    cleanup();
  });

  const dummyDraft: ScriptDraft = {
    id: 'd-test-1',
    name: 'Version 2',
    isMain: false,
    createdAt: '2026-11-04T10:00:00Z',
    modifiedAt: '2026-11-04T10:30:00Z',
    blocks: [
      { id: 'b1', type: 'scene_heading', text: 'EXT. VILLAGE ROAD - DAY' },
      { id: 'b2', type: 'action', text: 'A tractor passes by.' },
    ],
  };

  /* -----------------------------------------------------------------------
   * 1. POPUP DESIGN CONSISTENCY: Close and Remove Version Modal
   * ----------------------------------------------------------------------- */
  describe('1. Popup Design Consistency (RemoveVersionModal)', () => {
    it('renders the RemoveVersionModal adhering to the design system', () => {
      const onConfirm = vi.fn();
      const onCancel = vi.fn();

      render(
        <RemoveVersionModal
          isOpen={true}
          versionName="Version 2"
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      );

      // Verify title and version name matching design language
      expect(screen.getByText('Close and Remove Version')).toBeInTheDocument();
      expect(
        screen.getByText(/Are you sure you want to close and remove/i)
      ).toBeInTheDocument();
      expect(screen.getByText(/Version 2/i)).toBeInTheDocument();

      // Verify Cancel and Remove buttons exist
      const cancelBtn = screen.getByRole('button', { name: /Cancel/i });
      const removeBtn = screen.getByRole('button', { name: /Remove Version/i });
      expect(cancelBtn).toBeInTheDocument();
      expect(removeBtn).toBeInTheDocument();

      // Test cancel action
      fireEvent.click(cancelBtn);
      expect(onCancel).toHaveBeenCalledTimes(1);

      // Test confirm action
      fireEvent.click(removeBtn);
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });

    it('supports keyboard dismissal with Escape and confirmation with Enter', () => {
      const onConfirm = vi.fn();
      const onCancel = vi.fn();

      render(
        <RemoveVersionModal
          isOpen={true}
          versionName="Draft Alternate"
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      );

      // Press Escape
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onCancel).toHaveBeenCalledTimes(1);

      // Press Enter
      fireEvent.keyDown(window, { key: 'Enter' });
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });
  });

  /* -----------------------------------------------------------------------
   * 2. TOOLTIP RESPONSIVENESS
   * ----------------------------------------------------------------------- */
  describe('2. Tooltip Responsiveness', () => {
    it('renders custom responsive tooltip on hover without long delays', async () => {
      render(
        <Tooltip content="Restore Database Backup..." delay={0}>
          <button type="button" aria-label="Restore">
            Icon
          </button>
        </Tooltip>
      );

      const trigger = screen.getByRole('button', { name: 'Restore' });

      // Hover over trigger
      fireEvent.mouseEnter(trigger);

      await waitFor(() => {
        expect(screen.getByRole('tooltip')).toBeInTheDocument();
        expect(screen.getByText('Restore Database Backup...')).toBeInTheDocument();
      });

      // Mouse leave collapses tooltip smoothly
      fireEvent.mouseLeave(trigger);

      await waitFor(() => {
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      });
    });
  });

  /* -----------------------------------------------------------------------
   * 3. TRANSFORM THE WELCOME SCREEN
   * ----------------------------------------------------------------------- */
  describe('3. Welcome Screen Visual Transformation & Tooltip Integration', () => {
    it('renders the transformed welcome screen with ambient aura and fast tooltips on backup icons', async () => {
      const onExportBackup = vi.fn();
      const onRestoreBackup = vi.fn();
      const onNewDatabaseProject = vi.fn();

      render(
        <WelcomeScreen
          isOpen={true}
          logoMode="pa"
          recentProjects={[]}
          onNewDatabaseProject={onNewDatabaseProject}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={vi.fn()}
          onRestoreBackup={onRestoreBackup}
          onExportBackup={onExportBackup}
        />
      );

      // Verify Welcome title
      expect(screen.getByText(/Studio/i)).toBeInTheDocument();

      // Verify backup buttons exist
      const exportBtn = screen.getByRole('button', { name: /Back up now/i });
      const restoreBtn = screen.getByRole('button', { name: /Restore…/i });

      expect(exportBtn).toBeInTheDocument();
      expect(restoreBtn).toBeInTheDocument();

      // Verify close tooltip appears on hover
      const closeBtn = screen.getByRole('button', { name: 'Close' });
      fireEvent.mouseEnter(closeBtn);
      await waitFor(() => {
        expect(screen.getByText('Close (Esc)')).toBeInTheDocument();
      });
      fireEvent.mouseLeave(closeBtn);

      // Verify exactly ONE primary solid accent button (.ds-btn--primary)
      const primaryBtns = document.querySelectorAll('.lc .ds-btn--primary');
      expect(primaryBtns).toHaveLength(1);
    });
  });

  /* -----------------------------------------------------------------------
   * 4. LIGHT, DARK, AND DARKER APPEARANCE MODES
   * ----------------------------------------------------------------------- */
  describe('4. Appearance Theming Architecture (Dark, Darker, Light)', () => {
    it('defaults to Dark mode when no preference is saved', () => {
      expect(getStoredTheme()).toBe('dark');
      applyTheme(getStoredTheme());
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(document.documentElement.classList.contains('light')).toBe(false);
    });

    it('applies and saves Darker mode correctly', () => {
      setTheme('darker');
      expect(localStorage.getItem(STORAGE_KEY)).toBe('darker');
      expect(document.documentElement.getAttribute('data-theme')).toBe('darker');
      expect(document.documentElement.classList.contains('darker')).toBe(true);
    });

    it('applies and saves Light mode correctly', () => {
      setTheme('light');
      expect(localStorage.getItem(STORAGE_KEY)).toBe('light');
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(document.documentElement.classList.contains('dark')).toBe(false);
    });

    it('dispatches themechange event on theme switch', () => {
      const listener = vi.fn();
      document.addEventListener('themechange', listener);

      setTheme('light');
      expect(listener).toHaveBeenCalled();

      const eventDetail = listener.mock.calls[0][0].detail;
      expect(eventDetail.theme).toBe('light');

      document.removeEventListener('themechange', listener);
    });
  });

  /* -----------------------------------------------------------------------
   * 5. DEDICATED SETTINGS SECTION IN SIDEBAR
   * ----------------------------------------------------------------------- */
  describe('5. Consolidated Settings Entry in LeftSidebar', () => {
    it('renders only Scenes and Tools tabs and provides a full-width Settings entry at bottom', () => {
      const onOpenSettings = vi.fn();

      render(
        <LeftSidebar
          isOpen={true}
          onClose={vi.fn()}
          inputMode="pa"
          onToggleInputMode={vi.fn()}
          paperSize="letter"
          onPaperSizeChange={vi.fn()}
          contdSetting="unasked"
          onContdSettingChange={vi.fn()}
          autosaveEnabled={true}
          onToggleAutosave={vi.fn()}
          onOpenCustomDictionary={vi.fn()}
          onOpenHelp={vi.fn()}
          onOpenDiagnostics={vi.fn()}
          onOpenLibrary={vi.fn()}
          onOpenSettings={onOpenSettings}
          draft={dummyDraft}
          theme="dark"
          onThemeChange={vi.fn()}
        />
      );

      const tabs = screen.getAllByRole('tab');
      expect(tabs).toHaveLength(2);
      expect(screen.queryByRole('tab', { name: /Settings/i })).not.toBeInTheDocument();

      const settingsEntry = screen.getByTestId('sidebar-settings-entry');
      expect(settingsEntry).toBeInTheDocument();
      expect(settingsEntry).toHaveTextContent('Settings');
      fireEvent.click(settingsEntry);
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
    });
  });

  describe('6. Removal of Old Bottom Utility Icons', () => {
    it('removes Keyboard Shortcuts & Help, About, Account, and Diagnostics icons from sidebar bottom', () => {
      render(
        <LeftSidebar
          isOpen={true}
          onClose={vi.fn()}
          inputMode="pa"
          onToggleInputMode={vi.fn()}
          paperSize="letter"
          onPaperSizeChange={vi.fn()}
          contdSetting="unasked"
          onContdSettingChange={vi.fn()}
          onOpenCustomDictionary={vi.fn()}
          onOpenHelp={vi.fn()}
          onOpenAbout={vi.fn()}
          onOpenDiagnostics={vi.fn()}
          onOpenLibrary={vi.fn()}
          draft={dummyDraft}
        />
      );

      expect(screen.queryByRole('button', { name: 'Keyboard Shortcuts & Help' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'About Akhar Studio' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Diagnostics Console' })).not.toBeInTheDocument();
    });
  });
});
