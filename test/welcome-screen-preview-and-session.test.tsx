// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { WelcomeScreen } from '../src/renderer/components/WelcomeScreen';
import {
  buildProjectRevisionKey,
  generateFirstPageThumbnail,
  getCachedThumbnail,
  invalidateProjectThumbnailCache,
} from '../src/core/export/welcomeThumbnail';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { RecentProject, ScriptProject } from '../src/types/screenplay';

const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR42mP8z8BQz0AEYBxVSF8FABJADveWkH6oAAAAAElFTkSuQmCC';
const ALT_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjDAGACcRAv8V6S8nAAAAAElFTkSuQmCC';

function makeProjectWithTitle(
  id: string,
  opts: {
    title: string;
    author?: string;
    basedOn?: string;
    rights?: string;
    contact?: string;
    titleImageUrl?: string;
    paperSize?: 'a4' | 'letter';
  }
): ScriptProject {
  const project = createDefaultProject();
  project.id = id;
  project.title = opts.title;
  project.settings.paperSize = opts.paperSize ?? 'a4';
  project.metadata = {
    title: opts.title,
    author: opts.author ?? '',
    basedOn: opts.basedOn ?? '',
    rights: opts.rights ?? '',
    contact: opts.contact ?? '',
    titleImageUrl: opts.titleImageUrl,
  };
  project.drafts[0].modifiedAt = '2026-12-08T10:00:00.000Z';
  project.drafts[0].blocks = [
    { id: `${id}-b1`, type: 'scene_heading', text: 'INT. ਅੰਮ੍ਰਿਤਸਰ STATION - NIGHT' },
    { id: `${id}-b2`, type: 'action', text: 'First screenplay page action.' },
  ];
  return project;
}

describe('Welcome Screen Title-Page Previews & Restore Session Eligibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    invalidateProjectThumbnailCache();
  });

  afterEach(() => {
    cleanup();
  });

  describe('1. Canonical Title-Page Thumbnails & Cache', () => {
    it('renders actual title page with no custom image and does not fabricate author text', async () => {
      const proj = makeProjectWithTitle('p-noimg', {
        title: 'ਅੰਮ੍ਰਿਤਸਰ ਐਕਸਪ੍ਰੈਸ',
        author: '',
        basedOn: 'Original Story by Arsh',
        rights: 'Draft 1.0',
        contact: 'studio@akhar.local',
      });
      const recent: RecentProject = {
        id: 'p-noimg',
        source: 'database',
        title: proj.title,
        modifiedAt: proj.drafts[0].modifiedAt,
        lastOpenedAt: proj.drafts[0].modifiedAt,
        wordCount: 10,
        pageCount: 1,
      };
      const loadSpy = vi.fn().mockResolvedValue(proj);

      render(
        <WelcomeScreen
          isOpen={true}
          brandingLanguage="pa-Guru"
          recentProjects={[recent]}
          onNewDatabaseProject={vi.fn()}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={vi.fn()}
          onRestoreBackup={vi.fn()}
          onLoadProjectForPreview={loadSpy}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId('welcome-title-page-preview')).toBeInTheDocument();
      });

      const preview = screen.getByTestId('welcome-title-page-preview');
      expect(preview).toHaveTextContent('ਅੰਮ੍ਰਿਤਸਰ ਐਕਸਪ੍ਰੈਸ');
      expect(preview).toHaveTextContent('Original Story by Arsh');
      expect(preview).toHaveTextContent('Draft 1.0');
      expect(preview).toHaveTextContent('studio@akhar.local');
      expect(preview.querySelector('img')).toBeNull();
      expect(preview).not.toHaveTextContent('Your Name');
      expect(preview).not.toHaveTextContent('First screenplay page action.');
      expect(loadSpy).toHaveBeenCalledTimes(1);
    });

    it('renders custom title-page image when present and reproduces title metadata', async () => {
      const proj = makeProjectWithTitle('p-img', {
        title: 'Golden Temple Dawn',
        author: 'ਕਬੀਰ ਸਿੰਘ',
        rights: '© 2026',
        titleImageUrl: SAMPLE_PNG_DATA_URL,
      });
      const recent: RecentProject = {
        id: 'p-img',
        source: 'database',
        title: proj.title,
        modifiedAt: proj.drafts[0].modifiedAt,
        lastOpenedAt: proj.drafts[0].modifiedAt,
      };

      render(
        <WelcomeScreen
          isOpen={true}
          brandingLanguage="pa-Guru"
          recentProjects={[recent]}
          onNewDatabaseProject={vi.fn()}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={vi.fn()}
          onRestoreBackup={vi.fn()}
          onLoadProjectForPreview={vi.fn().mockResolvedValue(proj)}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId('welcome-title-page-preview')).toBeInTheDocument();
      });

      const img = screen.getByTestId('welcome-title-page-preview').querySelector('img') as HTMLImageElement;
      expect(img).not.toBeNull();
      expect(img.getAttribute('src')).toBe(SAMPLE_PNG_DATA_URL);
      expect(screen.getByTestId('welcome-title-page-preview')).toHaveTextContent('ਕਬੀਰ ਸਿੰਘ');
    });

    it('invalidates cache on title-page text, formatting, or image changes and rejects legacy v1 cache', async () => {
      const proj = makeProjectWithTitle('p-cache', {
        title: 'Initial Title',
        author: 'Author A',
        titleImageUrl: SAMPLE_PNG_DATA_URL,
        paperSize: 'a4',
      });
      const recentV1: RecentProject = {
        id: 'p-cache',
        source: 'database',
        title: proj.title,
        modifiedAt: '2026-12-08T10:00:00.000Z',
        lastOpenedAt: '2026-12-08T10:00:00.000Z',
      };

      // Legacy v1 cache in localStorage must NOT be mistaken for a v2 title-page thumbnail
      localStorage.setItem(
        'akhar_welcome_thumbnails_v1',
        JSON.stringify({
          'p-cache': { projectId: 'p-cache', slots: [{ kind: 'text', blockType: 'action', text: 'Old' }] },
        })
      );
      expect(getCachedThumbnail(recentV1)).toBeNull();

      // Generate v2 title-page thumbnail
      await generateFirstPageThumbnail(proj, { recentMeta: recentV1 });
      const rev1 = buildProjectRevisionKey(proj);

      // Changing title-page text / paperSize changes revisionKey
      const textChanged = makeProjectWithTitle('p-cache', {
        title: 'Updated Title',
        author: 'Author A',
        titleImageUrl: SAMPLE_PNG_DATA_URL,
        paperSize: 'letter',
      });
      expect(buildProjectRevisionKey(textChanged)).not.toBe(rev1);

      // Replacing or removing custom image changes revisionKey
      const imageReplaced = makeProjectWithTitle('p-cache', {
        title: 'Initial Title',
        author: 'Author A',
        titleImageUrl: ALT_PNG_DATA_URL,
        paperSize: 'a4',
      });
      expect(buildProjectRevisionKey(imageReplaced)).not.toBe(rev1);

      const imageRemoved = makeProjectWithTitle('p-cache', {
        title: 'Initial Title',
        author: 'Author A',
        titleImageUrl: undefined,
        paperSize: 'a4',
      });
      expect(buildProjectRevisionKey(imageRemoved)).not.toBe(rev1);

      // Explicit cache invalidation clears cached entry so WelcomeScreen reloads fresh unsaved state
      invalidateProjectThumbnailCache('p-cache');
      expect(getCachedThumbnail(recentV1)).toBeNull();
    });

    it('handles missing and corrupted v2 localStorage thumbnails gracefully without crashing', () => {
      const recent: RecentProject = {
        id: 'p-corrupt',
        source: 'database',
        title: 'Corrupt Cache Test',
        modifiedAt: '2026-12-08T10:00:00.000Z',
        lastOpenedAt: '2026-12-08T10:00:00.000Z',
      };

      localStorage.setItem('akhar_welcome_title_thumbnails_v2', '{invalid-json');
      expect(getCachedThumbnail(recent)).toBeNull();

      localStorage.setItem(
        'akhar_welcome_title_thumbnails_v2',
        JSON.stringify({ 'p-corrupt': { projectId: 'p-corrupt', titlePage: null } })
      );
      expect(getCachedThumbnail(recent)).toBeNull();

      render(
        <WelcomeScreen
          isOpen={true}
          brandingLanguage="pa-Guru"
          recentProjects={[recent]}
          onNewDatabaseProject={vi.fn()}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={vi.fn()}
          onRestoreBackup={vi.fn()}
          onLoadProjectForPreview={vi.fn().mockResolvedValue(null)}
        />
      );

      expect(screen.getByTestId('welcome-title-fallback')).toHaveTextContent('Corrupt Cache Test');
    });
  });

  describe('2. Restore Session Eligibility & Accessibility', () => {
    it('tests 0, 1, 2, and 5 tabs scenarios with count visibility, disabled state, and activation guards', () => {
      const onRestore = vi.fn();

      const { rerender } = render(
        <WelcomeScreen
          isOpen={true}
          brandingLanguage="pa-Guru"
          recentProjects={[]}
          onNewDatabaseProject={vi.fn()}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={vi.fn()}
          onRestoreBackup={vi.fn()}
          hasPreviousSession={false}
          previousSessionCount={0}
          onRestorePreviousSession={onRestore}
        />
      );

      let btn = screen.getByRole('button', { name: /Restore Session/i }) as HTMLButtonElement;
      expect(btn).toBeDisabled();
      expect(btn).toHaveAttribute('aria-disabled', 'true');
      expect(btn).toHaveAttribute('tabindex', '-1');
      expect(screen.queryByText(/0 tab/i)).not.toBeInTheDocument();
      fireEvent.click(btn);
      fireEvent.keyDown(btn, { key: 'Enter' });
      fireEvent.keyDown(btn, { key: ' ' });
      fireEvent.focus(btn);
      expect(onRestore).not.toHaveBeenCalled();

      rerender(
        <WelcomeScreen
          isOpen={true}
          brandingLanguage="pa-Guru"
          recentProjects={[]}
          onNewDatabaseProject={vi.fn()}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={vi.fn()}
          onRestoreBackup={vi.fn()}
          hasPreviousSession={true}
          previousSessionCount={1}
          onRestorePreviousSession={onRestore}
        />
      );

      btn = screen.getByRole('button', { name: /Restore Session/i }) as HTMLButtonElement;
      expect(btn).toBeDisabled();
      expect(btn).toHaveAttribute('aria-disabled', 'true');
      expect(btn).toHaveAttribute('tabindex', '-1');
      expect(screen.queryByText(/1 tab/i)).not.toBeInTheDocument();
      fireEvent.click(btn);
      fireEvent.keyDown(btn, { key: 'Enter' });
      fireEvent.keyDown(btn, { key: ' ' });
      fireEvent.focus(btn);
      expect(onRestore).not.toHaveBeenCalled();

      rerender(
        <WelcomeScreen
          isOpen={true}
          brandingLanguage="pa-Guru"
          recentProjects={[]}
          onNewDatabaseProject={vi.fn()}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={vi.fn()}
          onRestoreBackup={vi.fn()}
          hasPreviousSession={true}
          previousSessionCount={2}
          onRestorePreviousSession={onRestore}
        />
      );

      btn = screen.getByRole('button', { name: /Restore Session/i }) as HTMLButtonElement;
      expect(btn).toBeEnabled();
      expect(btn).toHaveAttribute('aria-disabled', 'false');
      expect(btn).not.toHaveAttribute('tabindex', '-1');
      expect(screen.getByText('2 tabs')).toBeInTheDocument();
      fireEvent.click(btn);
      expect(onRestore).toHaveBeenCalledTimes(1);

      rerender(
        <WelcomeScreen
          isOpen={true}
          brandingLanguage="pa-Guru"
          recentProjects={[]}
          onNewDatabaseProject={vi.fn()}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={vi.fn()}
          onRestoreBackup={vi.fn()}
          hasPreviousSession={true}
          previousSessionCount={5}
          onRestorePreviousSession={onRestore}
        />
      );

      btn = screen.getByRole('button', { name: /Restore Session/i }) as HTMLButtonElement;
      expect(btn).toBeEnabled();
      expect(btn).toHaveAttribute('aria-disabled', 'false');
      expect(screen.getByText('5 tabs')).toBeInTheDocument();
      fireEvent.click(btn);
      expect(onRestore).toHaveBeenCalledTimes(2);
    });
  });
});
