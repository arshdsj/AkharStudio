/**
 * sync.ts - Types for Phase 4 Single-User Cloud Synchronisation
 * Baseline: Optimistic Concurrency Control, Revision Tracking, & Conflict Management
 */

export type SyncStatus =
  | 'idle'
  | 'clean'
  | 'pending_upload'
  | 'syncing'
  | 'pending_download'
  | 'conflict'
  | 'offline'
  | 'error';

export interface LocalSyncState {
  projectId: string;
  ownerId?: string | null;
  cloudRevision: number;
  baseRevision: number;
  lastSyncedAt: string | null;
  syncStatus: SyncStatus;
  lastError?: string | null;
  remoteRevision?: number | null;
  remoteUpdatedAt?: string | null;
  remoteChecksum?: string | null;
  localEditVersion?: number;
}

export interface SyncQueueItem {
  id: string;
  projectId: string;
  ownerId?: string | null;
  operation: 'upload' | 'delete' | 'archive';
  status: 'pending' | 'processing' | 'failed' | 'completed' | 'quarantined';
  retryCount: number;
  nextRetryAt?: string | null;
  lastError?: string | null;
  editVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SyncConflict {
  id: string;
  projectId: string;
  ownerId?: string | null;
  localRevision: number;
  remoteRevision: number;
  localSnapshotJson: string;
  remoteSnapshotJson: string;
  detectedAt: string;
  resolvedAt?: string | null;
  resolution?: 'keep_local' | 'keep_remote' | 'save_duplicate' | null;
}

export type InitialSyncCategory =
  | 'local_only'
  | 'cloud_only'
  | 'both_in_sync'
  | 'both_local_ahead'
  | 'both_cloud_ahead'
  | 'both_diverged';

export interface InitialSyncComparisonItem {
  projectId: string;
  title: string;
  category: InitialSyncCategory;
  localRevision?: number;
  cloudRevision?: number;
  localUpdatedAt?: string;
  cloudUpdatedAt?: string;
  isArchived?: boolean;
}

export interface InitialSyncOverview {
  localOnlyCount: number;
  cloudOnlyCount: number;
  inSyncCount: number;
  conflictedCount: number;
  items: InitialSyncComparisonItem[];
}

export interface CloudSyncStatusReport {
  isEnabled: boolean;
  isSyncing: boolean;
  isOffline: boolean;
  deviceId: string;
  lastSyncedAt: string | null;
  pendingCount: number;
  conflictCount: number;
  failedCount?: number;
  authRequired?: boolean;
  protocolIncompatible?: boolean;
  lastError?: string | null;
}

export type ConflictResolutionChoice = 'keep_local' | 'keep_remote' | 'save_duplicate';
