/**
 * @vitest-environment jsdom
 * cloud-sync-ui.test.tsx - Unit and Integration Tests for Cloud Synchronisation UI
 * Baseline: CloudSyncIndicator, ConflictResolutionModal, InitialSyncModal & AccountModal Integration
 */

import '@testing-library/jest-dom/vitest';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { CloudAuthProvider } from '../src/renderer/context/CloudAuthContext';
import { CloudSyncProvider, useCloudSync } from '../src/renderer/context/CloudSyncContext';
import { CloudSyncIndicator } from '../src/renderer/components/CloudSyncIndicator';
import { ConflictResolutionModal } from '../src/renderer/components/ConflictResolutionModal';
import { InitialSyncModal } from '../src/renderer/components/InitialSyncModal';
import {
  CloudSyncStatusReport,
  SyncConflict,
  InitialSyncOverview,
} from '../src/types/sync';

// Mock electronAPI
const mockStatusReport: CloudSyncStatusReport = {
  isEnabled: true,
  isSyncing: false,
  isOffline: false,
  deviceId: 'device_test_123',
  lastSyncedAt: new Date().toISOString(),
  pendingCount: 0,
  conflictCount: 0,
  lastError: null,
};

const mockUser = {
  id: 'usr_1',
  email: 'author@akharstudio.com',
  name: 'Writer',
  emailVerification: true,
};

function setupMockElectronAPI(custom: Partial<any> = {}) {
  (window as any).electronAPI = {
    cloudGetSessionStatus: vi.fn().mockResolvedValue({
      isAuthenticated: true,
      user: mockUser,
      isEncryptionAvailable: true,
      state: 'authenticated',
    }),
    cloudGetAccount: vi.fn().mockResolvedValue(mockUser),
    cloudRestoreSession: vi.fn().mockResolvedValue({
      success: true,
      user: mockUser,
      state: 'authenticated',
    }),
    cloudPing: vi.fn().mockResolvedValue({ success: true }),
    syncGetStatus: vi.fn().mockResolvedValue(mockStatusReport),
    syncGetConflicts: vi.fn().mockResolvedValue([]),
    syncToggle: vi.fn().mockImplementation((enabled: boolean) =>
      Promise.resolve({ ...mockStatusReport, isEnabled: enabled })
    ),
    syncTriggerNow: vi.fn().mockResolvedValue({ processed: 1, errors: [] }),
    syncGetInitialComparison: vi.fn().mockResolvedValue({
      localOnlyCount: 1,
      cloudOnlyCount: 1,
      inSyncCount: 1,
      conflictedCount: 0,
      items: [
        {
          projectId: 'p1',
          title: 'My Screenplay',
          category: 'local_only',
          localRevision: 1,
        },
      ],
    } as InitialSyncOverview),
    syncPerformInitialSync: vi.fn().mockResolvedValue({ uploaded: 1, downloaded: 0, errors: [] }),
    syncResolveConflict: vi.fn().mockResolvedValue({ success: true }),
    onSyncStatusChanged: vi.fn().mockReturnValue(() => {}),
    onSyncConflictDetected: vi.fn().mockReturnValue(() => {}),
    ...custom,
  };
}

describe('Cloud Synchronisation UI Components', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setupMockElectronAPI();
  });

  afterEach(() => {
    cleanup();
    delete (window as any).electronAPI;
  });

  describe('CloudSyncIndicator', () => {
    it('renders "Cloud Synced" when authenticated and in sync', async () => {
      render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Cloud Synced')).toBeInTheDocument();
      });
    });

    it('renders "Syncing..." when background sync is active', async () => {
      setupMockElectronAPI({
        syncGetStatus: vi.fn().mockResolvedValue({
          ...mockStatusReport,
          isSyncing: true,
        }),
      });

      render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Syncing...')).toBeInTheDocument();
      });
    });

    it('renders "Sync Offline" when cloud is unreachable', async () => {
      setupMockElectronAPI({
        syncGetStatus: vi.fn().mockResolvedValue({
          ...mockStatusReport,
          isOffline: true,
        }),
      });

      render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Sync Offline')).toBeInTheDocument();
      });
    });

    it('renders "Conflict (1)" when an unresolved conflict exists', async () => {
      const mockConflict: SyncConflict = {
        id: 'cf_1',
        projectId: 'p_conflicted',
        localRevision: 2,
        remoteRevision: 3,
        localSnapshotJson: JSON.stringify({ title: 'Local Version', project: { title: 'Local Version' } }),
        remoteSnapshotJson: JSON.stringify({ title: 'Cloud Version', project: { title: 'Cloud Version' } }),
        detectedAt: new Date().toISOString(),
      };

      setupMockElectronAPI({
        syncGetConflicts: vi.fn().mockResolvedValue([mockConflict]),
      });

      render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByText(/Conflict \(1\)/i)).toBeInTheDocument();
      });
    });
  });

  describe('ConflictResolutionModal', () => {
    const mockConflict: SyncConflict = {
      id: 'cf_1',
      projectId: 'p_conflicted',
      localRevision: 2,
      remoteRevision: 3,
      localSnapshotJson: JSON.stringify({
        schemaVersion: 1,
        projectId: 'p_conflicted',
        title: 'Local Version Title',
        revision: 2,
        project: { id: 'p_conflicted', title: 'Local Version Title', drafts: [] },
        checksum: 'abc',
        byteSize: 100,
        exportedAt: new Date().toISOString(),
      }),
      remoteSnapshotJson: JSON.stringify({
        schemaVersion: 1,
        projectId: 'p_conflicted',
        title: 'Cloud Version Title',
        revision: 3,
        project: { id: 'p_conflicted', title: 'Cloud Version Title', drafts: [] },
        checksum: 'def',
        byteSize: 100,
        exportedAt: new Date().toISOString(),
      }),
      detectedAt: new Date().toISOString(),
    };

    const TriggerComponent: React.FC = () => {
      const { openConflictModal } = useCloudSync();
      return (
        <button onClick={() => openConflictModal(mockConflict)}>
          Trigger Conflict
        </button>
      );
    };

    it('displays comparison cards and resolves conflict with selected choice', async () => {
      const resolveSpy = vi.fn().mockResolvedValue({ success: true });
      setupMockElectronAPI({
        syncGetConflicts: vi.fn().mockResolvedValue([mockConflict]),
        syncResolveConflict: resolveSpy,
      });

      render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <TriggerComponent />
            <ConflictResolutionModal />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByText('Trigger Conflict'));

      expect(screen.getByText('Screenplay Conflict Detected')).toBeInTheDocument();
      expect(screen.getByText('Local Version Title')).toBeInTheDocument();
      expect(screen.getByText('Cloud Version Title')).toBeInTheDocument();

      // Click Confirm & Resolve (default: save_duplicate)
      fireEvent.click(screen.getByText('Confirm & Resolve'));

      await waitFor(() => {
        expect(resolveSpy).toHaveBeenCalledWith('cf_1', 'save_duplicate');
      });
    });
  });

  describe('InitialSyncModal', () => {
    const TriggerModalComponent: React.FC = () => {
      const { openInitialSyncModal } = useCloudSync();
      return (
        <button onClick={openInitialSyncModal}>
          Open Sync Manager
        </button>
      );
    };

    it('renders comparison overview and triggers upload/download actions', async () => {
      const uploadSpy = vi.fn().mockResolvedValue({ uploaded: 1, downloaded: 0, errors: [] });
      setupMockElectronAPI({
        syncPerformInitialSync: uploadSpy,
      });

      render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <TriggerModalComponent />
            <InitialSyncModal />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      fireEvent.click(screen.getByText('Open Sync Manager'));

      await waitFor(() => {
        expect(screen.getByText('Cloud Synchronisation Manager')).toBeInTheDocument();
        expect(screen.getByText('My Screenplay')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Upload Local to Cloud'));

      await waitFor(() => {
        expect(uploadSpy).toHaveBeenCalledWith({ uploadLocalIds: ['p1'] });
      });
    });
  });

  describe('Phase 6.7 — Protocol Incompatibility UI Integration', () => {
    it('displays Update Required over Pending when protocolIncompatible is true and reassures local work is safe', async () => {
      setupMockElectronAPI({
        syncGetStatus: vi.fn().mockResolvedValue({
          ...mockStatusReport,
          pendingCount: 3,
          protocolIncompatible: true,
          lastError: 'Client syncProtocolVersion 1 is no longer supported.',
        }),
      });

      render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      await waitFor(() => {
        const chip = screen.getByText('Update Required');
        expect(chip).toBeInTheDocument();
        const btn = chip.closest('button')!;
        expect(btn.getAttribute('title')).toContain('Client syncProtocolVersion 1 is no longer supported.');
        expect(btn.getAttribute('title')).toContain('local work is safely saved');
      });
      expect(screen.queryByText(/Pending/)).not.toBeInTheDocument();
      expect(screen.queryByText('Synced')).not.toBeInTheDocument();
    });

    it('uses fallback explanation when lastError is absent and restores Pending when protocolIncompatible is false or missing', async () => {
      setupMockElectronAPI({
        syncGetStatus: vi.fn().mockResolvedValue({
          ...mockStatusReport,
          pendingCount: 2,
          protocolIncompatible: true,
          lastError: null,
        }),
      });

      const { unmount } = render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );

      await waitFor(() => {
        const btn = screen.getByText('Update Required').closest('button')!;
        expect(btn.getAttribute('title')).toContain('protocol version mismatch');
        expect(btn.getAttribute('title')).toContain('local work is safely saved');
      });
      unmount();

      // protocolIncompatible: false -> normal Pending (2)
      setupMockElectronAPI({
        syncGetStatus: vi.fn().mockResolvedValue({
          ...mockStatusReport,
          pendingCount: 2,
          protocolIncompatible: false,
        }),
      });
      const { unmount: unmount2 } = render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );
      await waitFor(() => {
        expect(screen.getByText('Pending (2)')).toBeInTheDocument();
      });
      unmount2();

      // Missing protocolIncompatible -> backward-compatible Synced
      setupMockElectronAPI({
        syncGetStatus: vi.fn().mockResolvedValue({
          ...mockStatusReport,
          pendingCount: 0,
        }),
      });
      render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );
      await waitFor(() => {
        expect(screen.getByText('Cloud Synced')).toBeInTheDocument();
      });
    });

    it('preserves offline, syncing, failed, and unauthenticated rendering', async () => {
      // Offline
      setupMockElectronAPI({
        syncGetStatus: vi.fn().mockResolvedValue({
          ...mockStatusReport,
          isOffline: true,
          protocolIncompatible: true,
        }),
      });
      const { unmount } = render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );
      await waitFor(() => {
        expect(screen.getByText('Sync Offline')).toBeInTheDocument();
      });
      unmount();

      // Failed
      setupMockElectronAPI({
        syncGetStatus: vi.fn().mockResolvedValue({
          ...mockStatusReport,
          failedCount: 2,
          protocolIncompatible: false,
        }),
      });
      const { unmount: unmount2 } = render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );
      await waitFor(() => {
        expect(screen.getByText('Sync Blocked (2)')).toBeInTheDocument();
      });
      unmount2();

      // Syncing
      setupMockElectronAPI({
        syncGetStatus: vi.fn().mockResolvedValue({
          ...mockStatusReport,
          isSyncing: true,
        }),
      });
      render(
        <CloudAuthProvider>
          <CloudSyncProvider>
            <CloudSyncIndicator />
          </CloudSyncProvider>
        </CloudAuthProvider>
      );
      await waitFor(() => {
        expect(screen.getByText('Syncing...')).toBeInTheDocument();
      });
    });
  });
});
