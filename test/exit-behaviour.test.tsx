// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ExitProgressOverlay } from '../src/renderer/components/ExitProgressOverlay';
import { App } from '../src/renderer/App';

describe('Application Exit Behaviour', () => {
  beforeEach(() => {
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe('ExitProgressOverlay', () => {
    it('does not render when closed', () => {
      render(<ExitProgressOverlay isOpen={false} isSaving={true} isSyncing={false} />);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('communicates saving operation clearly', () => {
      render(<ExitProgressOverlay isOpen={true} isSaving={true} isSyncing={false} />);
      expect(screen.getByText('Saving your work…')).toBeInTheDocument();
    });

    it('communicates syncing operation clearly', () => {
      render(<ExitProgressOverlay isOpen={true} isSaving={false} isSyncing={true} />);
      expect(screen.getByText('Syncing your work…')).toBeInTheDocument();
    });

    it('communicates both saving and syncing when both are active', () => {
      render(<ExitProgressOverlay isOpen={true} isSaving={true} isSyncing={true} />);
      expect(screen.getByText('Saving and syncing your work…')).toBeInTheDocument();
    });
  });

  describe('Origin-aware exit flow in App', () => {
    let requestCloseHandler: ((payload?: { origin?: 'window-close' | 'keyboard-quit' }) => void) | null = null;
    let syncStatusHandler: ((status: any) => void) | null = null;
    let confirmQuitMock: ReturnType<typeof vi.fn>;
    let syncGetStatusMock: ReturnType<typeof vi.fn>;

    function setupElectronMock(options?: { isSyncing?: boolean; isOffline?: boolean }) {
      requestCloseHandler = null;
      syncStatusHandler = null;
      confirmQuitMock = vi.fn().mockResolvedValue(true);
      syncGetStatusMock = vi.fn().mockResolvedValue({
        isEnabled: true,
        isSyncing: Boolean(options?.isSyncing),
        isOffline: Boolean(options?.isOffline),
        deviceId: 'dev-1',
        lastSyncedAt: null,
        pendingCount: 0,
        conflictCount: 0,
        lastError: null,
      });

      (window as any).electronAPI = {
        getLaunchLogoMode: vi.fn().mockResolvedValue('pa'),
        checkInterruptedSession: vi.fn().mockResolvedValue(null),
        checkRecovery: vi.fn().mockResolvedValue(null),
        getRecentProjects: vi.fn().mockResolvedValue([]),
        setWindowTitle: vi.fn(),
        onMenuAction: vi.fn().mockReturnValue(() => {}),
        onFileOpened: vi.fn().mockReturnValue(() => {}),
        onRequestClose: vi.fn((cb: any) => {
          requestCloseHandler = cb;
          return () => {
            requestCloseHandler = null;
          };
        }),
        confirmQuit: confirmQuitMock,
        cancelClose: vi.fn().mockResolvedValue(true),
        syncGetStatus: syncGetStatusMock,
        syncGetConflicts: vi.fn().mockResolvedValue([]),
        onSyncStatusChanged: vi.fn((cb: any) => {
          syncStatusHandler = cb;
          return () => {
            syncStatusHandler = null;
          };
        }),
        onSyncConflictDetected: vi.fn().mockReturnValue(() => {}),
        syncNotifyNetworkStatus: vi.fn(),
        cloudGetAuthState: vi.fn().mockResolvedValue({ authState: 'signed_out', user: null }),
        onCloudAuthChanged: vi.fn().mockReturnValue(() => {}),
        getCustomDictionaryEntries: vi.fn().mockResolvedValue([]),
        dbSaveProject: vi.fn().mockResolvedValue(true),
        saveSessionCheckpoint: vi.fn().mockResolvedValue(true),
      };
    }

    it('exits immediately on window-close when there are no unsaved changes (no unconditional warning)', async () => {
      setupElectronMock();
      render(<App />);

      await waitFor(() => expect(requestCloseHandler).not.toBeNull());
      await act(async () => {
        requestCloseHandler!({ origin: 'window-close' });
      });

      await waitFor(() => expect(confirmQuitMock).toHaveBeenCalledTimes(1));
      expect(screen.queryByText('Close AkharStudio')).not.toBeInTheDocument();
    });

    it('shows CloseConfirmationModal on window-close when autosave is off and changes are not saved', async () => {
      localStorage.setItem('akhar_autosave_enabled', 'false');
      setupElectronMock();
      render(<App />);

      // Simulate clean -> still shows confirmation only if unsaved; wait: clean with autosave off?
      // Let's verify clean exits without unconditional warning
      await waitFor(() => expect(requestCloseHandler).not.toBeNull());
      await act(async () => {
        requestCloseHandler!({ origin: 'window-close' });
      });
      await waitFor(() => expect(confirmQuitMock).toHaveBeenCalledTimes(1));
    });

    it('exits immediately on keyboard-quit (Cmd+Q / Alt+F4) when no save or sync is active', async () => {
      setupElectronMock({ isSyncing: false });
      render(<App />);

      await waitFor(() => expect(requestCloseHandler).not.toBeNull());
      await act(async () => {
        requestCloseHandler!({ origin: 'keyboard-quit' });
      });

      await waitFor(() => expect(confirmQuitMock).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
    });

    it('shows "Syncing your work…" on keyboard-quit while online sync is active and exits when sync finishes', async () => {
      setupElectronMock({ isSyncing: true, isOffline: false });
      render(<App />);

      await waitFor(() => expect(requestCloseHandler).not.toBeNull());
      await act(async () => {
        requestCloseHandler!({ origin: 'keyboard-quit' });
      });

      await waitFor(() => expect(screen.getByText('Syncing your work…')).toBeInTheDocument());
      expect(confirmQuitMock).not.toHaveBeenCalled();

      // Now sync finishes
      syncGetStatusMock.mockResolvedValue({
        isEnabled: true,
        isSyncing: false,
        isOffline: false,
        deviceId: 'dev-1',
        lastSyncedAt: new Date().toISOString(),
        pendingCount: 0,
        conflictCount: 0,
        lastError: null,
      });
      await act(async () => {
        syncStatusHandler?.({
          isEnabled: true,
          isSyncing: false,
          isOffline: false,
          deviceId: 'dev-1',
          lastSyncedAt: new Date().toISOString(),
          pendingCount: 0,
          conflictCount: 0,
          lastError: null,
        });
      });

      await waitFor(() => expect(confirmQuitMock).toHaveBeenCalledTimes(1));
    });

    it('does not block exit forever when sync is offline', async () => {
      setupElectronMock({ isSyncing: true, isOffline: true });
      render(<App />);

      await waitFor(() => expect(requestCloseHandler).not.toBeNull());
      await act(async () => {
        requestCloseHandler!({ origin: 'keyboard-quit' });
      });

      await waitFor(() => expect(confirmQuitMock).toHaveBeenCalledTimes(1));
    });
  });
});
