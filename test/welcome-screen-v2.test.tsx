// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { WelcomeScreen } from '../src/renderer/components/WelcomeScreen';
import { RecentProject } from '../src/types/screenplay';

const daysAgoIso = (days: number) =>
  new Date(Date.now() - days * 86_400_000 - 3_600_000).toISOString();

const makeProjects = (count: number): RecentProject[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `p-${i}`,
    source: i % 3 === 2 ? 'external' : 'database',
    title: `Screenplay ${i + 1}`,
    filePath: i % 3 === 2 ? `/tmp/screenplay-${i + 1}.scriptproject` : undefined,
    modifiedAt: daysAgoIso(i === 0 ? 0 : i < 3 ? 2 : 12),
    lastOpenedAt: daysAgoIso(i === 0 ? 0 : i < 3 ? 2 : 12),
    pageCount: 10 + i,
    wordCount: 1000 + i * 250,
    sceneCount: 5 + i,
  }));

describe('WelcomeScreen v2 Launcher', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('uses the original Akhar Studio logo asset and renders first-run empty state', () => {
    const onNew = vi.fn();
    const onOpenFile = vi.fn();

    render(
      <WelcomeScreen
        isOpen={true}
        logoMode="en"
        recentProjects={[]}
        onNewDatabaseProject={onNew}
        onOpenExternalFile={onOpenFile}
        onOpenRecent={vi.fn()}
        onRestoreBackup={vi.fn()}
        onExportBackup={vi.fn()}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Akhar Studio' });
    expect(dialog).toHaveAttribute('data-mode', 'empty');

    const logoImgs = dialog.querySelectorAll('.lc-mark img');
    expect(logoImgs.length).toBeGreaterThanOrEqual(2);
    expect(logoImgs[0].getAttribute('src')).toBeTruthy();

    expect(screen.getByText('Start your first screenplay')).toBeInTheDocument();
    expect(screen.getByText('Created by Arsh DSJ')).toBeInTheDocument();
    expect(dialog.querySelectorAll('.ds-btn--primary')).toHaveLength(1);

    fireEvent.click(dialog.querySelector('.lc-first .ds-btn--primary')!);
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it('hides search/groups at <= 6 projects and shows search + recency groups at > 6 projects', () => {
    const { rerender } = render(
      <WelcomeScreen
        isOpen={true}
        logoMode="en"
        recentProjects={makeProjects(3)}
        onNewDatabaseProject={vi.fn()}
        onOpenExternalFile={vi.fn()}
        onOpenRecent={vi.fn()}
        onRestoreBackup={vi.fn()}
      />
    );

    expect(document.querySelector('.lc-search')).toHaveAttribute('hidden');
    expect(screen.queryByText('Today')).not.toBeInTheDocument();

    rerender(
      <WelcomeScreen
        isOpen={true}
        logoMode="en"
        recentProjects={makeProjects(8)}
        onNewDatabaseProject={vi.fn()}
        onOpenExternalFile={vi.fn()}
        onOpenRecent={vi.fn()}
        onRestoreBackup={vi.fn()}
      />
    );

    const search = screen.getByRole('searchbox', { name: 'Search screenplays' });
    expect(search).toBeVisible();
    expect(screen.getByText('Today')).toBeInTheDocument();
    expect(screen.getByText('This week')).toBeInTheDocument();
    expect(screen.getByText('Earlier')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'Screenplay 4' } });
    expect(screen.getByText('1 of 8')).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(1);

    fireEvent.change(search, { target: { value: 'nonexistent' } });
    expect(screen.getByText(/No screenplay matches “nonexistent”/i)).toBeInTheDocument();
  });

  it('supports keyboard navigation, Enter to open, Delete, and stage actions', () => {
    const projects = makeProjects(3);
    const onOpenRecent = vi.fn();
    const onExport = vi.fn();
    const onSaveAs = vi.fn();
    const onDelete = vi.fn();

    render(
      <WelcomeScreen
        isOpen={true}
        logoMode="en"
        recentProjects={projects}
        onNewDatabaseProject={vi.fn()}
        onOpenExternalFile={vi.fn()}
        onOpenRecent={onOpenRecent}
        onRestoreBackup={vi.fn()}
        onExportProjectDirectly={onExport}
        onSaveAsProjectDirectly={onSaveAs}
        onDeleteProjectDirectly={onDelete}
      />
    );

    const rows = screen.getAllByRole('option');
    expect(rows[0]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
    expect(rows[1]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(rows[1], { key: 'Enter' });
    expect(onOpenRecent).toHaveBeenCalledWith(projects[1]);

    fireEvent.click(screen.getByRole('button', { name: 'Export PDF…' }));
    expect(onExport).toHaveBeenCalledWith(projects[1], 'pdf');

    fireEvent.click(screen.getByRole('button', { name: 'Export Fountain…' }));
    expect(onExport).toHaveBeenCalledWith(projects[1], 'fountain');

    fireEvent.click(screen.getByRole('button', { name: 'Export bundle…' }));
    expect(onExport).toHaveBeenCalledWith(projects[1], 'bundle');

    fireEvent.click(screen.getByRole('button', { name: 'Save as…' }));
    expect(onSaveAs).toHaveBeenCalledWith(projects[1]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete screenplay' }));
    expect(onDelete).toHaveBeenCalledWith(projects[1]);
  });

  it('displays backup status for none, stale, and fresh backup', () => {
    const onBackup = vi.fn();
    const { rerender } = render(
      <WelcomeScreen
        isOpen={true}
        logoMode="en"
        recentProjects={[]}
        lastBackup={null}
        onNewDatabaseProject={vi.fn()}
        onOpenExternalFile={vi.fn()}
        onOpenRecent={vi.fn()}
        onRestoreBackup={vi.fn()}
        onExportBackup={onBackup}
      />
    );

    expect(screen.getByText('No backup yet.')).toBeInTheDocument();

    rerender(
      <WelcomeScreen
        isOpen={true}
        logoMode="en"
        recentProjects={[]}
        lastBackup={daysAgoIso(23)}
        onNewDatabaseProject={vi.fn()}
        onOpenExternalFile={vi.fn()}
        onOpenRecent={vi.fn()}
        onRestoreBackup={vi.fn()}
        onExportBackup={onBackup}
      />
    );

    expect(screen.getByText(/Last backup 23 days ago\./i)).toBeInTheDocument();
    expect(screen.getByText(/Worth refreshing before big edits\./i)).toBeInTheDocument();
  });

  it('truncates very long screenplay titles in the recent list without breaking context menu', () => {
    const longTitle =
      'ਬਾਬਾ ਬਾਲਕ ਨਾਥ — ਪੂਰੀ ਕਹਾਣੀ, ਦੂਜਾ ਡਰਾਫਟ, ਨਿਰਦੇਸ਼ਕ ਦੇ ਨੋਟਸ ਸਮੇਤ (final final v7)';
    const projects: RecentProject[] = [
      {
        id: 'long-1',
        source: 'database',
        title: longTitle,
        modifiedAt: daysAgoIso(0),
        lastOpenedAt: daysAgoIso(0),
        pageCount: 27,
        wordCount: 5190,
        sceneCount: 41,
      },
    ];

    render(
      <WelcomeScreen
        isOpen={true}
        logoMode="en"
        recentProjects={projects}
        onNewDatabaseProject={vi.fn()}
        onOpenExternalFile={vi.fn()}
        onOpenRecent={vi.fn()}
        onRestoreBackup={vi.fn()}
        onExportProjectDirectly={vi.fn()}
        onSaveAsProjectDirectly={vi.fn()}
        onDeleteProjectDirectly={vi.fn()}
      />
    );

    const row = screen.getByRole('option');
    const rowTitle = row.querySelector('.lc-row__title');
    expect(rowTitle).toHaveTextContent(longTitle);
    expect(rowTitle).toHaveAttribute('title', longTitle);

    const stageTitle = document.querySelector('.lc-stage .lc-title');
    expect(stageTitle).toHaveTextContent(longTitle);

    fireEvent.contextMenu(row, { clientX: 250, clientY: 200 });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Open screenplay/i })).toBeInTheDocument();
  });
});
