export type SyntheticAccountPolicy = 'all' | 'allowlist' | 'exclude-synthetic';
export type TargetEnvironment = 'local' | 'test' | 'production';
export type MigrationStageName =
  | 'users'
  | 'projects'
  | 'tombstones'
  | 'revisions'
  | 'devices'
  | 'syncStates';

export interface AppwriteUser {
  $id: string;
  email: string;
  name?: string | null;
  emailVerification: boolean;
  status: boolean;
  registration: string;
  $updatedAt?: string;
}

export interface AppwriteProject {
  $id: string;
  ownerId: string;
  title: string;
  description?: string | null;
  contentUpdatedAt?: string | null;
  isArchived: boolean;
  cloudRevision: number;
  headChecksum?: string | null;
  totalChunks?: number | null;
  fenceEpoch?: number | null;
  $createdAt: string;
  $updatedAt: string;
}

export interface AppwriteSyncStateRow {
  $id: string;
  projectId: string;
  userId: string;
  deviceId: string;
  lastSyncedRevision: number;
  lastSyncedAt?: string | null;
  fenceEpoch?: number | null;
  headChecksum?: string | null;
  totalChunks?: number | null;
  $createdAt?: string;
  $updatedAt?: string;
}

export interface AppwriteChunkRow {
  $id: string;
  ownerId: string;
  projectId: string;
  cloudRevision: number;
  chunkIndex: number;
  totalChunks: number;
  chunkData: string;
  checksum: string;
  createdAt: string;
}

export interface AppwriteSnapshot {
  sourceProjectId: string;
  sourceDatabaseId: string;
  capturedAt: string;
  users: AppwriteUser[];
  projects: AppwriteProject[];
  syncState: AppwriteSyncStateRow[];
  chunks: AppwriteChunkRow[];
}

export interface D1UserRecord {
  id: string;
  email: string;
  name: string | null;
  emailVerification: 0 | 1;
  status: 'active' | 'disabled';
  createdAt: string;
  updatedAt: string;
}

export interface D1ProjectRecord {
  id: string;
  ownerId: string;
  title: string;
  description: string | null;
  contentUpdatedAt: string | null;
  isArchived: 0 | 1;
  cloudRevision: number;
  headChecksum: string | null;
  totalChunks: number | null;
  fenceEpoch: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface D1TombstoneRecord {
  projectId: string;
  ownerId: string;
  deletedByDevice: string;
  baseRevision: number | null;
  deletedAt: string;
  status: 'deleted';
}

export interface D1ProjectRevisionRecord {
  projectId: string;
  ownerId: string;
  cloudRevision: number;
  headChecksum: string;
  totalChunks: number;
  deviceId: string;
  fenceEpoch: number;
  status: 'committed';
  publishId: string;
  publishedAt: string;
}

export interface D1SyncDeviceRecord {
  id: string;
  userId: string;
  deviceName: string | null;
  lastSeenAt: string;
  createdAt: string;
}

export interface D1SyncStateRecord {
  id: string;
  projectId: string;
  userId: string;
  deviceId: string;
  lastSyncedRevision: number;
  lastSyncedAt: string | null;
  fenceEpoch: number | null;
  headChecksum: string | null;
  totalChunks: number | null;
}

export interface D1ChunkRecord {
  id: string;
  ownerId: string;
  projectId: string;
  cloudRevision: number;
  chunkIndex: number;
  totalChunks: number;
  chunkData: string;
  checksum: string;
  createdAt: string;
}

export interface MigrationIssue {
  severity: 'blocker' | 'warning';
  entity: 'user' | 'project' | 'tombstone' | 'revision' | 'sync_state' | 'chunk';
  sourceId: string;
  code: string;
  message: string;
}

export interface SkippedRecord {
  entity: 'user' | 'revision';
  sourceId: string;
  projectId?: string;
  reason: string;
}

export interface UserPolicyDecision {
  userId: string;
  normalizedEmail: string;
  included: boolean;
  reason: string;
}

export interface ProjectRevisionMappingSummary {
  projectId: string;
  isTombstone: boolean;
  cloudRevision: number;
  commitMarkerCount: number;
  mappedRevisionsCount: number;
  skippedDeletedRevisionsCount: number;
  chunkCount: number;
  chunkBytes: number;
}

export interface MigrationPlan {
  snapshotHash: string;
  policy: SyntheticAccountPolicy;
  userDecisions: UserPolicyDecision[];
  users: D1UserRecord[];
  projects: D1ProjectRecord[];
  tombstones: D1TombstoneRecord[];
  revisions: D1ProjectRevisionRecord[];
  devices: D1SyncDeviceRecord[];
  syncStates: D1SyncStateRecord[];
  chunks: D1ChunkRecord[];
  projectSummaries: ProjectRevisionMappingSummary[];
  skippedRecords: SkippedRecord[];
  issues: MigrationIssue[];
  counts: {
    sourceUsers: number;
    sourceProjects: number;
    sourceSyncStateDs: number;
    sourceSyncStateCm: number;
    sourceChunks: number;
    targetUsers: number;
    excludedUsers: number;
    targetProjects: number;
    targetTombstones: number;
    targetRevisions: number;
    targetDevices: number;
    targetSyncStates: number;
    targetChunks: number;
    totalChunkBytes: number;
    estimatedD1RowWrites: number;
    estimatedStorageBytes: number;
  };
}

export interface MigrationCheckpoint {
  snapshotHash: string;
  policy: SyntheticAccountPolicy;
  completedStages: Record<MigrationStageName, boolean>;
  committedChunkBatches: number;
  totalChunkBatches: number;
  updatedAt: string;
}

export interface CheckpointStore {
  load(): Promise<MigrationCheckpoint | null>;
  save(checkpoint: MigrationCheckpoint): Promise<void>;
}

export interface TargetIdentity {
  targetName: string;
  environment: TargetEnvironment;
  databaseId?: string;
  accountId?: string;
  wranglerEnv?: string;
}

export interface MigrationTargetDb {
  readonly identity: TargetIdentity;
  readonly targetName: string;
  readonly isProduction: boolean;
  executeBatch(statements: Array<{ sql: string; params: unknown[] }>): Promise<void>;
  queryAll<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface MigrationRunOptions {
  policy: SyntheticAccountPolicy;
  allowlistUserIds?: string[];
  syntheticDomains?: string[];
  dryRun?: boolean;
  confirmExecute?: boolean;
  allowProductionTarget?: boolean;
  expectedProdDatabaseId?: string;
  expectedProdAccountId?: string;
  batchSize?: number;
  checkpointStore?: CheckpointStore;
  interruptAfterStage?: MigrationStageName;
  interruptAfterChunkBatches?: number;
  onProgress?: (stage: string, detail: string) => void;
}

export interface ReconciliationSummary {
  usersCount: number;
  projectsCount: number;
  tombstonesCount: number;
  revisionsCount: number;
  devicesCount: number;
  syncStatesCount: number;
  chunksCount: number;
  foreignKeyErrors: number;
  mismatches: string[];
}

export interface MigrationRunResult {
  dryRun: boolean;
  aborted: boolean;
  interrupted: boolean;
  resumedFromCheckpoint: boolean;
  plan: MigrationPlan;
  checkpoint: MigrationCheckpoint | null;
  reconciliation: ReconciliationSummary | null;
}
