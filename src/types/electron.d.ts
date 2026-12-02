import {
  ElectronAPI,
  CloudUser,
  CloudPingResult,
  CloudAuthResult,
  CloudSessionStatus,
  CloudOtpResult,
  CloudAuthState,
  LocalSyncState,
  SyncQueueItem,
  SyncConflict,
  InitialSyncOverview,
  InitialSyncComparisonItem,
  CloudSyncStatusReport,
  ConflictResolutionChoice,
} from '../preload/preload';

export type {
  ElectronAPI,
  CloudUser,
  CloudPingResult,
  CloudAuthResult,
  CloudSessionStatus,
  CloudOtpResult,
  CloudAuthState,
  LocalSyncState,
  SyncQueueItem,
  SyncConflict,
  InitialSyncOverview,
  InitialSyncComparisonItem,
  CloudSyncStatusReport,
  ConflictResolutionChoice,
};

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
