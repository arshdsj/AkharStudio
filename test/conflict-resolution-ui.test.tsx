// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { CloudAuthProvider } from '../src/renderer/context/CloudAuthContext';
import { CloudSyncProvider } from '../src/renderer/context/CloudSyncContext';
import { CloudSyncIndicator } from '../src/renderer/components/CloudSyncIndicator';
import { ConflictResolutionModal } from '../src/renderer/components/ConflictResolutionModal';
import { SyncConflict } from '../src/types/sync';

function makeConflict(id = 'recovery_proj1_123'): SyncConflict {
  return {
    id,
    projectId: 'proj1',
    ownerId: 'user_1',
    localRevision: 20,
    remoteRevision: 6,
    localSnapshotJson: JSON.stringify({
      schemaVersion: 1,
      id: 'proj1',
      title: 'Template Script',
      metadata: { title: 'Template Script', author: '', basedOn: '', contact: '', rights: '' },
      settings: { paperSize: 'a4', contdSetting: 'none', language: 'hi-Deva', spellcheck: false },
      activeDraftId: 'd1',
      drafts: [{ id: 'd1', name: 'Master Draft', isMain: true, blocks: [] }],
      revision: 20,
      lastSavedRevision: 20,
    }),
    remoteSnapshotJson: JSON.stringify({ note: 'Pre-deletion local edit recovery snapshot' }),
    detectedAt: '2026-12-14T10:00:00.000Z',
    resolvedAt: null,
    resolution: null,
  };
}

describe('Conflict Resolution Modal & Top-Right Indicator UI Lifecycle', () => {
  afterEach(() => {
    cleanup();
    delete (window as any).electronAPI;
  });

  it('closes modal and clears top-right Conflict warning only after confirmed resolution & refresh', async () => {
    let activeConflicts: SyncConflict[] = [makeConflict()];
    const mockApi = {
      getCloudCapabilities: vi.fn().mockResolvedValue({
        providerId: 'cloudflare',
        authMode: 'passwordless_otp',
        supportsPasswordRecovery: false,
        supportsHumanChallenge: true,
        supportsCloudSync: true,
      }),
      syncGetStatus: vi.fn().mockImplementation(async () => ({
        isEnabled: true,
        isSyncing: false,
        isOffline: false,
        lastSyncedAt: null,
        pendingCount: 0,
        conflictCount: activeConflicts.length,
        lastError: null,
      })),
      syncGetConflicts: vi.fn().mockImplementation(async () => [...activeConflicts]),
      syncResolveConflict: vi.fn().mockImplementation(async (id: string) => {
        activeConflicts = activeConflicts.filter((c) => c.id !== id);
        return { success: true };
      }),
      onSyncStatusChanged: vi.fn().mockReturnValue(() => {}),
      onSyncConflictDetected: vi.fn().mockReturnValue(() => {}),
    };
    (window as any).electronAPI = mockApi;

    render(
      <CloudAuthProvider
        autoRestore={false}
        initialAuthState="authenticated"
        initialUser={{ id: 'user_1', email: 'u@test.com', name: 'User', emailVerification: true }}
      >
        <CloudSyncProvider>
          <CloudSyncIndicator />
          <ConflictResolutionModal />
        </CloudSyncProvider>
      </CloudAuthProvider>
    );

    // Top-right Conflict (1) badge appears
    const badge = await screen.findByText('Conflict (1)');
    expect(badge).toBeInTheDocument();

    // Open modal
    fireEvent.click(badge);
    expect(await screen.findByText('Screenplay Conflict Detected')).toBeInTheDocument();
    expect(screen.getByText('Template Script')).toBeInTheDocument();

    // Click Confirm & Resolve (Save Separate Duplicate Copy is default)
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Resolve/i }));

    await waitFor(() => {
      expect(mockApi.syncResolveConflict).toHaveBeenCalledWith('recovery_proj1_123', 'save_duplicate');
    });

    // Both modal AND top-right warning disappear after authoritative refresh
    await waitFor(() => {
      expect(screen.queryByText('Screenplay Conflict Detected')).not.toBeInTheDocument();
      expect(screen.queryByText(/Conflict \(/)).not.toBeInTheDocument();
    });
  });

  it('keeps modal open, displays exact error, and preserves top-right warning when resolution fails', async () => {
    const activeConflicts: SyncConflict[] = [makeConflict()];
    const mockApi = {
      getCloudCapabilities: vi.fn().mockResolvedValue({
        providerId: 'cloudflare',
        authMode: 'passwordless_otp',
        supportsPasswordRecovery: false,
        supportsHumanChallenge: true,
        supportsCloudSync: true,
      }),
      syncGetStatus: vi.fn().mockResolvedValue({
        isEnabled: true,
        isSyncing: false,
        isOffline: false,
        lastSyncedAt: null,
        pendingCount: 0,
        conflictCount: 1,
        lastError: null,
      }),
      syncGetConflicts: vi.fn().mockResolvedValue([...activeConflicts]),
      syncResolveConflict: vi.fn().mockResolvedValue({
        success: false,
        error: 'This project was deleted in the cloud. Use "Save Separate Duplicate Copy" to keep your local version as a new project.',
      }),
      onSyncStatusChanged: vi.fn().mockReturnValue(() => {}),
      onSyncConflictDetected: vi.fn().mockReturnValue(() => {}),
    };
    (window as any).electronAPI = mockApi;

    render(
      <CloudAuthProvider
        autoRestore={false}
        initialAuthState="authenticated"
        initialUser={{ id: 'user_1', email: 'u@test.com', name: 'User', emailVerification: true }}
      >
        <CloudSyncProvider>
          <CloudSyncIndicator />
          <ConflictResolutionModal />
        </CloudSyncProvider>
      </CloudAuthProvider>
    );

    const badge = await screen.findByText('Conflict (1)');
    fireEvent.click(badge);
    expect(await screen.findByText('Screenplay Conflict Detected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Confirm & Resolve/i }));

    // Modal stays open and displays exact error; top-right warning remains
    await waitFor(() => {
      expect(
        screen.getByText(/This project was deleted in the cloud\./i)
      ).toBeInTheDocument();
    });
    expect(screen.getByText('Screenplay Conflict Detected')).toBeInTheDocument();
    expect(screen.getByText('Conflict (1)')).toBeInTheDocument();
  });

  it('supports keyboard radio navigation, does not confirm on Enter, and blocks Esc while resolving', async () => {
    let resolvePromise: (v: { success: boolean }) => void;
    const pendingResolution = new Promise<{ success: boolean }>((r) => {
      resolvePromise = r;
    });

    const conflict: SyncConflict = {
      ...makeConflict('cf_kbd'),
      remoteSnapshotJson: JSON.stringify({
        schemaVersion: 1,
        id: 'proj1',
        title: 'Screenplay',
        activeDraftId: 'd1',
        drafts: [{ id: 'd1', name: 'Master Draft', isMain: true, blocks: [] }],
      }),
    };

    const mockApi = {
      getCloudCapabilities: vi.fn().mockResolvedValue({
        providerId: 'cloudflare',
        authMode: 'passwordless_otp',
        supportsPasswordRecovery: false,
        supportsHumanChallenge: true,
        supportsCloudSync: true,
      }),
      syncGetStatus: vi.fn().mockResolvedValue({
        isEnabled: true,
        isSyncing: false,
        isOffline: false,
        lastSyncedAt: null,
        pendingCount: 0,
        conflictCount: 1,
        lastError: null,
      }),
      syncGetConflicts: vi.fn().mockResolvedValue([conflict]),
      syncResolveConflict: vi.fn().mockReturnValue(pendingResolution),
      onSyncStatusChanged: vi.fn().mockReturnValue(() => {}),
      onSyncConflictDetected: vi.fn().mockReturnValue(() => {}),
    };
    (window as any).electronAPI = mockApi;

    render(
      <CloudAuthProvider
        autoRestore={false}
        initialAuthState="authenticated"
        initialUser={{ id: 'user_1', email: 'u@test.com', name: 'User', emailVerification: true }}
      >
        <CloudSyncProvider>
          <CloudSyncIndicator />
          <ConflictResolutionModal />
        </CloudSyncProvider>
      </CloudAuthProvider>
    );

    const badge = await screen.findByText('Conflict (1)');
    fireEvent.click(badge);
    expect(await screen.findByText('Screenplay Conflict Detected')).toBeInTheDocument();

    // No double brackets around Conflict Copy
    expect(screen.queryByText(/\(\(Conflict Copy\)\)/)).not.toBeInTheDocument();

    // Name differs (Template Script vs Screenplay) -> data-diff; Drafts (1 vs 1) -> no data-diff
    const localNameEl = screen.getByText('Template Script').closest('.cf-v');
    const localDraftsEl = screen.getAllByText('1')[0].closest('.cf-v');
    expect(localNameEl).toHaveAttribute('data-diff');
    expect(localDraftsEl).not.toHaveAttribute('data-diff');

    // ArrowDown moves selection from Save Separate Duplicate Copy -> Keep This Device's Version
    const radios = screen.getAllByRole('radio');
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(radios[0], { key: 'ArrowDown' });
    expect(radios[1]).toHaveAttribute('aria-checked', 'true');

    // Enter on a radio must NOT confirm
    fireEvent.keyDown(radios[1], { key: 'Enter' });
    expect(mockApi.syncResolveConflict).not.toHaveBeenCalled();

    // End moves to Use Cloud Version; Home moves back to Save Separate Duplicate Copy
    fireEvent.keyDown(radios[1], { key: 'End' });
    expect(radios[2]).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(radios[2], { key: 'Home' });
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');

    // Confirm enters busy state ("Resolving…") and Esc does NOT close while busy
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Resolve/i }));
    expect(await screen.findByText('Resolving…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Decide Later/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Close/i })).toBeDisabled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByText('Screenplay Conflict Detected')).toBeInTheDocument();

    // Resolve and finish
    resolvePromise!({ success: true });
    await waitFor(() => {
      expect(screen.queryByText('Screenplay Conflict Detected')).not.toBeInTheDocument();
    });
  });
});
