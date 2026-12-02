/**
 * database-ui-welcome.test.tsx - Verification test suite for Welcome Screen & Database-First Flow
 * @vitest-environment jsdom
 */

import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import { WelcomeScreen } from '../src/renderer/components/WelcomeScreen';
import { AkharStudioLogo } from '../src/renderer/components/AkharStudioLogo';
import { RecentProject } from '../src/types/screenplay';

describe('Database-First Project Management & Welcome Screen', () => {
  afterEach(() => {
    cleanup();
  });
  const mockRecentProjects: RecentProject[] = [
    {
      id: 'db_proj_1',
      source: 'database',
      title: 'ਅੰਮ੍ਰਿਤ ਵੇਲਾ (Amrit Vela)',
      modifiedAt: '2026-10-31T10:00:00.000Z',
      lastOpenedAt: '2026-10-31T10:00:00.000Z',
      wordCount: 15400,
      pageCount: 92,
      sceneCount: 45,
    },
    {
      id: 'ext_file_1',
      source: 'external',
      title: 'Legacy Exported Script',
      filePath: '/Users/writer/Documents/LegacyExport.scriptproject',
      modifiedAt: '2026-10-25T14:30:00.000Z',
      lastOpenedAt: '2026-10-25T14:30:00.000Z',
    },
  ];

  describe('Welcome Screen Rendering & Actions', () => {
    it('renders Welcome Screen with primary actions: New Screenplay, Open File, Restore Backup, Export Backup', () => {
      const onNewDatabaseProject = vi.fn();
      const onOpenExternalFile = vi.fn();
      const onOpenRecent = vi.fn();
      const onRestoreBackup = vi.fn();
      const onExportBackup = vi.fn();

      render(
        <WelcomeScreen
          logoMode="pa"
          recentProjects={mockRecentProjects}
          onNewDatabaseProject={onNewDatabaseProject}
          onOpenExternalFile={onOpenExternalFile}
          onOpenRecent={onOpenRecent}
          onRestoreBackup={onRestoreBackup}
          onExportBackup={onExportBackup}
        />
      );

      // Verify New Screenplay in rail
      const newBtn = screen.getByRole('button', { name: /New screenplay/i });
      expect(newBtn).toBeInTheDocument();

      // Verify Open File, Restore, and Back up now exist
      const openBtn = screen.getByRole('button', { name: /Open file…/i });
      const restoreBtn = screen.getByRole('button', { name: /Restore…/i });
      const exportBtn = screen.getByRole('button', { name: /Back up now/i });

      expect(newBtn).toBeInTheDocument();
      expect(openBtn).toBeInTheDocument();
      expect(restoreBtn).toBeInTheDocument();
      expect(exportBtn).toBeInTheDocument();

      // Click New Screenplay
      fireEvent.click(newBtn);
      expect(onNewDatabaseProject).toHaveBeenCalledTimes(1);

      // Click Open File
      fireEvent.click(openBtn);
      expect(onOpenExternalFile).toHaveBeenCalledTimes(1);

      // Click Restore Backup
      fireEvent.click(restoreBtn);
      expect(onRestoreBackup).toHaveBeenCalledTimes(1);

      // Click Export Backup
      fireEvent.click(exportBtn);
      expect(onExportBackup).toHaveBeenCalledTimes(1);
    });

    it('visually distinguishes internal database projects from external files (Requirement 7)', () => {
      const onOpenRecent = vi.fn();

      render(
        <WelcomeScreen
          logoMode="en"
          recentProjects={mockRecentProjects}
          onNewDatabaseProject={vi.fn()}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={onOpenRecent}
          onRestoreBackup={vi.fn()}
        />
      );

      // Both projects rendered in list
      const rows = screen.getAllByRole('option');
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent('ਅੰਮ੍ਰਿਤ ਵੇਲਾ (Amrit Vela)');
      expect(rows[1]).toHaveTextContent('Legacy Exported Script');

      // First project is selected by default and its stage shows Database + stats
      expect(screen.getByText(/Database · Edited/i)).toBeInTheDocument();
      expect(screen.getByText('92')).toBeInTheDocument();
      expect(screen.getByText('15,400')).toBeInTheDocument();

      // Selecting second project updates stage to show File source
      fireEvent.click(rows[1]);
      expect(screen.getByText(/File · Edited/i)).toBeInTheDocument();

      // Double-click or click Open button opens the selected screenplay
      fireEvent.doubleClick(rows[0]);
      expect(onOpenRecent).toHaveBeenCalledWith(mockRecentProjects[0]);
    });
  });

  describe('Official Alternating Brand Logo (Requirement 8)', () => {
    it('renders the Gurmukhi variant (ਅੱਖਰStudio) when logoMode is "pa"', () => {
      render(<AkharStudioLogo mode="pa" size="lg" />);
      expect(screen.getByText('ਅੱਖਰ')).toBeInTheDocument();
      expect(screen.getByText('Studio')).toBeInTheDocument();
    });

    it('renders the English variant (AkharStudio) when logoMode is "en"', () => {
      render(<AkharStudioLogo mode="en" size="lg" />);
      expect(screen.getByText('Akhar')).toBeInTheDocument();
      expect(screen.getByText('Studio')).toBeInTheDocument();
    });
  });
});
