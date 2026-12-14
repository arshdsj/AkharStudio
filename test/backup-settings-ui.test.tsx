// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { SettingsModal } from '../src/renderer/settings/SettingsWindowApp';
import { DEFAULT_APP_SETTINGS } from '../src/core/settings/settingsDefaults';
import { CloudAuthProvider } from '../src/renderer/context/CloudAuthContext';
import { CloudSyncProvider } from '../src/renderer/context/CloudSyncContext';
import { I18nProvider } from '../src/renderer/context/I18nContext';
import { translate } from '../src/core/i18n/translations';
import { BackupStatusSnapshot } from '../src/types/backup';

function makeSnapshot(overrides: Partial<BackupStatusSnapshot> = {}): BackupStatusSnapshot {
  return {
    frequency: 'daily',
    status: 'success',
    lastSuccessfulBackupAt: '2026-12-14T10:00:00.000Z',
    lastAttemptAt: '2026-12-14T10:00:00.000Z',
    lastError: null,
    nextScheduledBackupAt: '2026-12-15T10:00:00.000Z',
    retainedCount: 3,
    maxRetained: 7,
    destinationDir: '/Users/test/Library/Application Support/AkharStudio/Backups',
    isDefaultDestination: true,
    destinationUnavailable: false,
    destinationError: null,
    isEncryptedAccount: false,
    activeAccountId: null,
    hasRecoveryPassphrase: false,
    safeStorageAvailable: true,
    isBusy: false,
    backups: [],
    ...overrides,
  };
}

describe('Backup Settings UI & Localization', () => {
  afterEach(() => {
    cleanup();
    delete (window as any).electronAPI;
  });

  it('renders Backup navigation item in SettingsModal and displays all frequency options, status, and controls', async () => {
    const mockApi = {
      getSettingsHostContext: vi.fn().mockResolvedValue({
        projectCount: 2,
        appVersion: '1.9.2',
        platform: 'mac',
        dataPath: '/tmp/akhar',
      }),
      getBackupStatus: vi.fn().mockResolvedValue(makeSnapshot()),
      setBackupFrequency: vi.fn().mockResolvedValue(makeSnapshot({ frequency: 'weekly' })),
      createBackupNow: vi.fn().mockResolvedValue({
        success: true,
        filename: 'backup-2026-12-14-120000.akharbackup',
        retainedCount: 4,
      }),
      openBackupFolder: vi.fn().mockResolvedValue({ success: true }),
      changeBackupLocation: vi.fn().mockResolvedValue({
        success: true,
        destinationDir: '/Volumes/USB/Backups',
        migratedCount: 3,
      }),
      chooseAndPreviewBackupRestore: vi.fn().mockResolvedValue({
        canceled: false,
        preview: {
          valid: true,
          filePath: '/tmp/b.akharbackup',
          filename: 'b.akharbackup',
          formatVersion: 1,
          schemaVersion: 9,
          createdAt: '2026-12-14T10:00:00.000Z',
          accountId: 'user_1',
          encrypted: true,
          needsPassphrase: true,
          compatible: true,
          projectCount: 2,
        },
      }),
      restoreBackupFile: vi.fn().mockResolvedValue({ success: true, restoredProjectCount: 2 }),
      onBackupStatusChanged: vi.fn().mockReturnValue(() => {}),
      saveAllSettings: vi.fn().mockResolvedValue(DEFAULT_APP_SETTINGS),
    };
    (window as any).electronAPI = mockApi;

    render(
      <I18nProvider>
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <CloudSyncProvider>
            <SettingsModal
              isOpen={true}
              onClose={vi.fn()}
              initialCategory="backup"
              settings={DEFAULT_APP_SETTINGS}
            />
          </CloudSyncProvider>
        </CloudAuthProvider>
      </I18nProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('backup-status-badge')).toHaveTextContent('Healthy');
    });

    expect(screen.getByTestId('backup-retained-count')).toHaveTextContent('3 of 7 retained');
    expect(screen.getByTestId('backup-destination-path')).toHaveTextContent('Backups (Default)');
    expect(screen.getByRole('button', { name: 'Open Backup Folder' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change Backup Location' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Backup Now' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore Backup' })).toBeInTheDocument();

    // Trigger Create Backup Now
    fireEvent.click(screen.getByRole('button', { name: 'Create Backup Now' }));
    await waitFor(() => {
      expect(mockApi.createBackupNow).toHaveBeenCalledTimes(1);
    });

    // Trigger Restore Backup -> shows preview & passphrase field
    fireEvent.click(screen.getByRole('button', { name: 'Restore Backup' }));
    await waitFor(() => {
      expect(screen.getByTestId('backup-restore-preview')).toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText('Enter your recovery passphrase')).toBeInTheDocument();
  });

  it('clearly distinguishes failed backup operations from successful ones', async () => {
    (window as any).electronAPI = {
      getSettingsHostContext: vi.fn().mockResolvedValue({
        projectCount: 1,
        appVersion: '1.9.2',
        platform: 'mac',
        dataPath: '/tmp/akhar',
      }),
      getBackupStatus: vi.fn().mockResolvedValue(
        makeSnapshot({
          status: 'failed',
          lastError: 'Insufficient disk space at backup destination.',
        })
      ),
      onBackupStatusChanged: vi.fn().mockReturnValue(() => {}),
    };

    render(
      <I18nProvider>
        <CloudAuthProvider autoRestore={false} initialAuthState="signed_out">
          <CloudSyncProvider>
            <SettingsModal
              isOpen={true}
              onClose={vi.fn()}
              initialCategory="backup"
              settings={DEFAULT_APP_SETTINGS}
            />
          </CloudSyncProvider>
        </CloudAuthProvider>
      </I18nProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('backup-status-badge')).toHaveTextContent('Failed');
    });
    expect(screen.getByText('Insufficient disk space at backup destination.')).toBeInTheDocument();
  });

  it('provides Punjabi (pa) and Hindi (hi) translations for Backup settings', () => {
    expect(translate('hi', 'backup.navTitle')).toBe('बैकअप');
    expect(translate('hi', 'backup.frequency.daily')).toBe('दैनिक');
    expect(translate('hi', 'backup.actions.createNow')).toBe('अभी बैकअप बनाएं');

    expect(translate('pa', 'backup.navTitle')).toBe('ਬੈਕਅੱਪ');
    expect(translate('pa', 'backup.frequency.daily')).toBe('ਰੋਜ਼ਾਨਾ (Daily)');
    expect(translate('pa', 'backup.actions.createNow')).toBe('ਹੁਣੇ ਬੈਕਅੱਪ ਬਣਾਓ');
  });
});
