/**
 * AppwriteSyncManager.ts - Main-Process Single-User Cloud Synchronisation Engine
 * Baseline: Phase 4 Single-User Cloud Synchronisation
 *
 * Implements:
 * - Local-first database priority (SQLite is always authoritative locally).
 * - Monotonically increasing revision tracking and stale revision conflict detection.
 * - Non-destructive conflict preservation (both local and remote snapshots are preserved).
 * - Chunked TablesDB snapshot upload/download with SHA-256 verification.
 * - Crash-resilient SQLite sync queue with bounded exponential backoff.
 * - Tombstone propagation to prevent resurrection of deleted projects.
 * - Clean multi-device simulation support via IAppwriteDatabases interface.
 */

import crypto from 'crypto';
import os from 'os';
import { Functions } from 'node-appwrite';
import type { LocalSyncState } from '../../types/sync';
import { validateScriptProject } from '../../core/model/ProjectModel';
import type { ICloudAuthProvider } from './ICloudAuthProvider';
import {
  ICloudSyncProvider,
  ListRemoteProjectsResult,
  RemoteProjectMetadata,
  SYNC_PROTOCOL_VERSION,
} from './ICloudSyncProvider';
export { SYNC_PROTOCOL_VERSION };
import { AppwriteSyncProvider } from './AppwriteSyncProvider';

export const MAX_UPLOAD_CHUNKS_PER_BATCH = 25;

/**
 * Deterministic 35-character Appwrite-compliant row ID generators (<= 36 chars).
 * Must match appwrite/functions/commit-gatekeeper/src/main.js identically.
 */
export function chunkRowId(projectId: string, cloudRevision: number, chunkIndex: number): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${String(projectId)}:r${Number(cloudRevision)}:c${Number(chunkIndex)}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `ck_${hash}`;
}

export function commitTokenRowId(projectId: string, targetRevision: number, epoch: number): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${String(projectId)}:r${Number(targetRevision)}:e${Number(epoch)}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `cm_${hash}`;
}

export function deviceSyncRowId(deviceId: string, projectId: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${String(deviceId)}:${String(projectId)}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `ds_${hash}`;
}
import { DatabaseManager } from '../database/DatabaseManager';
import { AppwriteCloudManager, SyncAuthContext } from './AppwriteCloudManager';
import {
  classifySyncError,
  computeBackoffMs,
  parseRetryAfterMs,
  SyncTimeoutError,
} from './syncErrorClassifier';

export class StaleAuthContextError extends Error {
  constructor(message: string = 'Authentication context changed or session is no longer active.') {
    super(message);
    this.name = 'StaleAuthContextError';
  }
}
import {
  ProjectSnapshot,
  ProjectChunk,
  createProjectSnapshot,
  chunkSnapshot,
  assembleSnapshotFromChunks,
  verifySnapshotIntegrity,
  DEFAULT_CHUNK_SIZE,
} from './ProjectSnapshotManager';
import {
  SyncConflict,
  InitialSyncOverview,
  InitialSyncComparisonItem,
  CloudSyncStatusReport,
  ConflictResolutionChoice,
} from '../../types/sync';
import { ScriptProject } from '../../types/screenplay';

export interface IAppwriteTablesDB {
  listRows(databaseId: string, tableId: string, queries?: string[]): Promise<{ total: number; rows: any[] }>;
  getRow(databaseId: string, tableId: string, rowId: string, queries?: string[]): Promise<any>;
  createRow(databaseId: string, tableId: string, rowId: string, data: any, permissions?: string[]): Promise<any>;
  updateRow(databaseId: string, tableId: string, rowId: string, data: any, permissions?: string[]): Promise<any>;
  deleteRow(databaseId: string, tableId: string, rowId: string): Promise<any>;
}

export interface IAppwriteDatabases {
  listDocuments(databaseId: string, collectionId: string, queries?: string[]): Promise<{ total: number; documents: any[] }>;
  getDocument(databaseId: string, collectionId: string, documentId: string, queries?: string[]): Promise<any>;
  createDocument(databaseId: string, collectionId: string, documentId: string, data: any, permissions?: string[]): Promise<any>;
  updateDocument(databaseId: string, collectionId: string, documentId: string, data: any, permissions?: string[]): Promise<any>;
  deleteDocument(databaseId: string, collectionId: string, documentId: string): Promise<any>;
}

/**
 * Universal adapter to seamlessly support both modern Appwrite TablesDB SDK
 * and legacy Databases interface / in-memory test mocks.
 */
export function adaptToTablesDB(engine: any): IAppwriteTablesDB {
  return {
    async listRows(databaseId, tableId, queries) {
      if (typeof engine.listRows === 'function') {
        const res = await engine.listRows(databaseId, tableId, queries);
        return { total: res.total, rows: res.rows || res.documents || [] };
      }
      if (typeof engine.listDocuments === 'function') {
        const res = await engine.listDocuments(databaseId, tableId, queries);
        return { total: res.total, rows: res.rows || res.documents || [] };
      }
      throw new Error('Unsupported database engine: missing listRows / listDocuments');
    },
    async getRow(databaseId, tableId, rowId, queries) {
      if (typeof engine.getRow === 'function') {
        return engine.getRow(databaseId, tableId, rowId, queries);
      }
      if (typeof engine.getDocument === 'function') {
        return engine.getDocument(databaseId, tableId, rowId, queries);
      }
      throw new Error('Unsupported database engine: missing getRow / getDocument');
    },
    async createRow(databaseId, tableId, rowId, data, permissions) {
      if (typeof engine.createRow === 'function') {
        return engine.createRow(databaseId, tableId, rowId, data, permissions);
      }
      if (typeof engine.createDocument === 'function') {
        return engine.createDocument(databaseId, tableId, rowId, data, permissions);
      }
      throw new Error('Unsupported database engine: missing createRow / createDocument');
    },
    async updateRow(databaseId, tableId, rowId, data, permissions) {
      if (typeof engine.updateRow === 'function') {
        return engine.updateRow(databaseId, tableId, rowId, data, permissions);
      }
      if (typeof engine.updateDocument === 'function') {
        return engine.updateDocument(databaseId, tableId, rowId, data, permissions);
      }
      throw new Error('Unsupported database engine: missing updateRow / updateDocument');
    },
    async deleteRow(databaseId, tableId, rowId) {
      if (typeof engine.deleteRow === 'function') {
        return engine.deleteRow(databaseId, tableId, rowId);
      }
      if (typeof engine.deleteDocument === 'function') {
        return engine.deleteDocument(databaseId, tableId, rowId);
      }
      throw new Error('Unsupported database engine: missing deleteRow / deleteDocument');
    },
  };
}

export interface ICommitGatekeeper {
  execute(payload: Record<string, any>): Promise<{ statusCode: number; body: any }>;
}

export interface AppwriteSyncManagerOptions {
  dbManager: DatabaseManager;
  cloudManager: AppwriteCloudManager;
  authProvider?: ICloudAuthProvider;
  syncProvider?: ICloudSyncProvider;
  customTablesDB?: IAppwriteTablesDB;
  customDatabases?: IAppwriteDatabases;
  customGatekeeper?: ICommitGatekeeper;
  gatekeeperFunctionId?: string;
  databaseId?: string;
  debounceMs?: number;
  reconnectDebounceMs?: number;
  probeInitialMs?: number;
  probeMaxMs?: number;
  probeTimeoutMs?: number;
  requestTimeoutMs?: number;
  jitterRandomFn?: () => number;
  onStatusChange?: (report: CloudSyncStatusReport) => void;
  onConflict?: (conflict: SyncConflict) => void;
}

export class AppwriteSyncManager {
  private dbManager: DatabaseManager;
  private cloudManager: any;
  private customSyncProvider?: ICloudSyncProvider;
  private registeredDeviceKey: string | null = null;
  private tables: IAppwriteTablesDB;
  private gatekeeper: ICommitGatekeeper;
  private hasCustomTables: boolean;
  private hasCustomGatekeeper: boolean;
  private gatekeeperFunctionId: string;
  private databaseId: string;
  private debounceMs: number;
  private reconnectDebounceMs: number;
  private probeInitialMs: number;
  private probeMaxMs: number;
  private probeTimeoutMs: number;
  private requestTimeoutMs: number;
  private jitterRandomFn?: () => number;
  private inFlightRemoteOps: Map<string, Promise<unknown>> = new Map();
  private deviceId: string;

  private isSyncing: boolean = false;
  private isOffline: boolean = false;
  private lastSyncedAt: string | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private probeTimer: NodeJS.Timeout | null = null;
  private debounceGeneration: number = 0;
  private reconnectGeneration: number = 0;
  private probeGeneration: number = 0;
  private probeInFlight: boolean = false;
  private activePingPromise: Promise<unknown> | null = null;
  private restoreInFlight: boolean = false;
  private authRecoveryAttemptedEpoch: number | null = null;
  private probeFailureCount: number = 0;
  private disposed: boolean = false;
  private resyncRequested: boolean = false;
  private resyncRequestedEpoch: number | null = null;
  private resyncRequestedUserId: string | null = null;
  private lastError: string | null = null;
  private protocolIncompatibleError: string | null = null;
  private unsubscribeAuthHook?: () => void;

  private onStatusChange?: (report: CloudSyncStatusReport) => void;
  private onConflict?: (conflict: SyncConflict) => void;

  constructor(options: AppwriteSyncManagerOptions) {
    this.dbManager = options.dbManager;
    this.cloudManager = options.authProvider || options.cloudManager;
    this.customSyncProvider = options.syncProvider;
    this.hasCustomTables = Boolean(options.customTablesDB || options.customDatabases);
    this.hasCustomGatekeeper = Boolean(options.customGatekeeper);
    if (options.customTablesDB) {
      this.tables = options.customTablesDB;
    } else if (options.customDatabases) {
      this.tables = adaptToTablesDB(options.customDatabases);
    } else if (typeof this.cloudManager.getTablesDB === 'function') {
      this.tables = adaptToTablesDB(this.cloudManager.getTablesDB());
    } else {
      this.tables = undefined as any;
    }
    this.gatekeeperFunctionId =
      options.gatekeeperFunctionId || process.env.AKHAR_GATEKEEPER_FUNCTION_ID || 'commit-gatekeeper';
    this.gatekeeper =
      options.customGatekeeper ||
      this.createGatekeeperForClient(
        typeof this.cloudManager.getClient === 'function' ? this.cloudManager.getClient() : (undefined as any)
      );
    this.databaseId = options.databaseId || 'akhar-main';
    this.debounceMs = options.debounceMs ?? 3000;
    this.reconnectDebounceMs = options.reconnectDebounceMs ?? 1000;
    this.probeInitialMs = options.probeInitialMs ?? 15000;
    this.probeMaxMs = options.probeMaxMs ?? 60000;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 5000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15000;
    this.jitterRandomFn = options.jitterRandomFn;
    this.deviceId = this.dbManager.getOrCreateDeviceId();
    this.onStatusChange = options.onStatusChange;
    this.onConflict = options.onConflict;

    // Recover any pending items that were interrupted during a crash
    this.dbManager.resetStaleProcessingSyncQueue();

    // Cancel pending debounces, retry/reconnect/probe timers, and resync flags on auth transitions
    if (typeof this.cloudManager.onBeforeAuthTransition === 'function') {
      this.unsubscribeAuthHook = this.cloudManager.onBeforeAuthTransition(() => {
        this.cancelPendingDebounce();
        this.cancelRetryAndReconnectTimers();
        this.cancelConnectivityProbe(true);
        this.resyncRequested = false;
        this.resyncRequestedEpoch = null;
        this.resyncRequestedUserId = null;
        this.protocolIncompatibleError = null;
        this.registeredDeviceKey = null;
      });
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.cancelPendingDebounce();
    this.cancelRetryAndReconnectTimers();
    this.cancelConnectivityProbe(true);
    this.resyncRequested = false;
    this.protocolIncompatibleError = null;
    if (this.unsubscribeAuthHook) {
      this.unsubscribeAuthHook();
      this.unsubscribeAuthHook = undefined;
    }
  }

  private cancelConnectivityProbe(resetBackoff: boolean = false): void {
    this.probeGeneration += 1;
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    if (resetBackoff) {
      this.probeFailureCount = 0;
    }
  }

  private cancelRetryAndReconnectTimers(): void {
    this.reconnectGeneration += 1;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private createGatekeeperForClient(client: any): ICommitGatekeeper {
    return {
      execute: async (payload: Record<string, any>) => {
        const functions = new Functions(client);
        const exec = await functions.createExecution({
          functionId: this.gatekeeperFunctionId,
          body: JSON.stringify(payload),
          async: false,
        });

        const httpStatus = Number(exec.responseStatusCode) || 0;
        const rawBody = typeof exec.responseBody === 'string' ? exec.responseBody.trim() : '';
        const execErrorText = typeof exec.errors === 'string' ? exec.errors.trim() : '';

        if (exec.status === 'failed') {
          return {
            statusCode: httpStatus >= 400 ? httpStatus : 502,
            body: {
              success: false,
              code: 'function_execution_failed',
              error: execErrorText || 'Appwrite Function execution failed.',
            },
          };
        }

        if (!rawBody) {
          return {
            statusCode: httpStatus >= 400 ? httpStatus : 502,
            body: {
              success: false,
              code: httpStatus >= 400 ? 'function_http_error' : 'empty_response_body',
              error:
                execErrorText ||
                (httpStatus >= 400
                  ? `Appwrite Function returned HTTP ${httpStatus} with empty body.`
                  : 'Appwrite Function returned an empty response body.'),
            },
          };
        }

        try {
          const parsed = JSON.parse(rawBody);
          if (!parsed || typeof parsed !== 'object') {
            return {
              statusCode: httpStatus >= 400 ? httpStatus : 502,
              body: {
                success: false,
                code: 'invalid_function_response',
                error: 'Appwrite Function returned a non-object JSON payload.',
              },
            };
          }
          return {
            statusCode: httpStatus > 0 ? httpStatus : 200,
            body: parsed,
          };
        } catch {
          return {
            statusCode: httpStatus >= 400 ? httpStatus : 502,
            body: {
              success: false,
              code: 'invalid_function_response',
              error: execErrorText || 'Appwrite Function returned malformed JSON response.',
            },
          };
        }
      },
    };
  }

  private resolveActiveSyncContext(providedCtx?: SyncAuthContext, requireEnabled: boolean = true): SyncAuthContext | null {
    if (providedCtx) {
      return this.isContextCurrent(providedCtx, requireEnabled) ? providedCtx : null;
    }
    if (typeof this.cloudManager.getSyncAuthContext === 'function') {
      const ctx = this.cloudManager.getSyncAuthContext();
      if (!ctx) return null;
      return this.isContextCurrent(ctx, requireEnabled) ? ctx : null;
    }
    const user = this.cloudManager.getCurrentUser();
    if (!user || !user.emailVerification) {
      return null;
    }
    const synthesized: SyncAuthContext = {
      authEpoch: typeof this.cloudManager.getAuthEpoch === 'function' ? this.cloudManager.getAuthEpoch() : 0,
      userId: user.id,
      emailVerification: Boolean(user.emailVerification),
      authState: 'authenticated',
      client: typeof this.cloudManager.getClient === 'function' ? this.cloudManager.getClient() : (undefined as any),
      tables: typeof this.cloudManager.getTablesDB === 'function' ? this.cloudManager.getTablesDB() : (undefined as any),
      databases: typeof this.cloudManager.getDatabases === 'function' ? this.cloudManager.getDatabases() : (undefined as any),
    };
    return this.isContextCurrent(synthesized, requireEnabled) ? synthesized : null;
  }

  private isContextCurrent(ctx: SyncAuthContext, requireEnabled: boolean = true): boolean {
    if (requireEnabled && !this.isEnabled()) {
      return false;
    }
    const currentEpoch = typeof this.cloudManager.getAuthEpoch === 'function' ? this.cloudManager.getAuthEpoch() : 0;
    if (currentEpoch !== ctx.authEpoch) {
      return false;
    }
    const currentUser = this.cloudManager.getCurrentUser();
    if (!currentUser || !currentUser.emailVerification || currentUser.id !== ctx.userId) {
      return false;
    }
    if (typeof this.cloudManager.getSyncAuthContext === 'function') {
      const liveCtx = this.cloudManager.getSyncAuthContext();
      if (!liveCtx || liveCtx.authEpoch !== ctx.authEpoch || liveCtx.userId !== ctx.userId) {
        return false;
      }
    }
    return true;
  }

  private assertContextCurrent(ctx: SyncAuthContext, stage: string, requireEnabled: boolean = true): void {
    if (!this.isContextCurrent(ctx, requireEnabled)) {
      throw new StaleAuthContextError(`Sync aborted (${stage}): authentication context is no longer active.`);
    }
  }

  private getTablesForContext(ctx: SyncAuthContext): IAppwriteTablesDB {
    if (this.hasCustomTables) {
      return this.tables;
    }
    return adaptToTablesDB(ctx.tables);
  }

  private getGatekeeperForContext(ctx: SyncAuthContext): ICommitGatekeeper {
    if (this.hasCustomGatekeeper) {
      return this.gatekeeper;
    }
    return this.createGatekeeperForClient(ctx.client);
  }

  private getSyncProviderForContext(ctx: SyncAuthContext): ICloudSyncProvider {
    if (this.customSyncProvider) {
      return this.customSyncProvider;
    }
    return new AppwriteSyncProvider({
      tables: this.getTablesForContext(ctx),
      gatekeeper: this.getGatekeeperForContext(ctx),
      databaseId: this.databaseId,
    });
  }

  private mapRemoteProjectToLegacyDoc(p: RemoteProjectMetadata): any {
    return {
      $id: p.id,
      projectId: p.id,
      ownerId: p.ownerId,
      title: p.title,
      description: p.description,
      contentUpdatedAt: p.contentUpdatedAt,
      isArchived: p.isArchived,
      cloudRevision: p.cloudRevision,
      headChecksum: p.headChecksum,
      totalChunks: p.totalChunks,
      fenceEpoch: p.fenceEpoch,
      updatedAt: p.updatedAt,
      $updatedAt: p.updatedAt,
    };
  }

  private isRemoteTombstoneDoc(doc: any): boolean {
    if (!doc) return false;
    if (doc.__isTombstone === true) return true;
    return Boolean(doc.isArchived) && String(doc.description || '').includes('[DELETED]');
  }

  private async fetchRemoteProjectDoc(
    provider: ICloudSyncProvider,
    ownerId: string,
    projectId: string
  ): Promise<any> {
    const res = await provider.getProject({ ownerId, projectId });
    if (!res.found) {
      const notFound: any = new Error(`Project ${projectId} not found.`);
      notFound.code = 404;
      notFound.status = 404;
      throw notFound;
    }
    if (res.kind === 'tombstone') {
      return {
        $id: res.tombstone.projectId,
        projectId: res.tombstone.projectId,
        ownerId,
        title: 'Deleted Project',
        description: '[DELETED]',
        isArchived: true,
        __isTombstone: true,
        cloudRevision: res.tombstone.baseRevision ?? 1,
        headChecksum: null,
        totalChunks: null,
        fenceEpoch: null,
        updatedAt: res.tombstone.deletedAt || new Date().toISOString(),
        $updatedAt: res.tombstone.deletedAt || new Date().toISOString(),
      };
    }
    return this.mapRemoteProjectToLegacyDoc(res.project);
  }

  private async ensureDeviceRegistered(ctx: SyncAuthContext, provider: ICloudSyncProvider): Promise<void> {
    const key = `${ctx.userId}:e${ctx.authEpoch}:${this.deviceId}`;
    if (this.registeredDeviceKey === key) {
      return;
    }
    let hostname = 'Desktop';
    try {
      hostname = os.hostname() || 'Desktop';
    } catch {
      // ignore
    }
    await this.executeRemoteWithTimeout(
      this.contextOpKey(ctx, `register_device:${this.deviceId}`),
      'sync:registerDevice',
      () => provider.registerDevice({ deviceId: this.deviceId, deviceName: hostname })
    );
    this.registeredDeviceKey = key;
  }

  private contextOpKey(ctx: SyncAuthContext, op: string): string {
    return `${ctx.userId}:e${ctx.authEpoch}:${op}`;
  }

  /**
   * Triggers a single-flight, loop-bounded session restoration when a cloud operation
   * reports authentication expiry (401 / auth_expired). Cancelled automatically if
   * authEpoch changes, the user logs out, sync is disabled, or the manager is disposed.
   */
  private triggerAuthRecovery(ctx: SyncAuthContext): void {
    if (this.disposed || !this.isEnabled() || !this.isContextCurrent(ctx)) {
      return;
    }
    if (this.restoreInFlight || typeof this.cloudManager.restoreSession !== 'function') {
      return;
    }
    if (this.authRecoveryAttemptedEpoch === ctx.authEpoch) {
      return;
    }

    this.authRecoveryAttemptedEpoch = ctx.authEpoch;
    this.restoreInFlight = true;

    void (async () => {
      try {
        await this.cloudManager.restoreSession();
      } catch {
        // restoreSession handles transitioning auth state on failure
      } finally {
        this.restoreInFlight = false;
      }

      if (this.disposed || !this.isEnabled()) {
        return;
      }
      const freshCtx = this.resolveActiveSyncContext();
      if (freshCtx && !this.isOffline) {
        void this.processSyncQueue().catch((err) => {
          console.warn('[AppwriteSyncManager] Auth recovery sync notice:', err);
        });
      }
    })();
  }

  /**
   * Executes a remote SDK/gatekeeper call with a finite timeout and in-flight overlap protection.
   * Never cancels an underlying SDK request via Promise.race; instead keeps the in-flight key
   * occupied until the underlying promise settles so timed-out retries cannot overlap.
   */
  private async executeRemoteWithTimeout<T>(
    opKey: string,
    label: string,
    fn: () => Promise<T>
  ): Promise<T> {
    if (this.inFlightRemoteOps.has(opKey)) {
      throw new Error(`Remote operation "${label}" already in flight for ${opKey}; deferring overlapping retry.`);
    }

    const opPromise = Promise.resolve().then(() => fn());
    // Prevent unhandled rejection if opPromise rejects after timeout wins Promise.race
    const tracked = opPromise.catch(() => undefined).finally(() => {
      if (this.inFlightRemoteOps.get(opKey) === tracked) {
        this.inFlightRemoteOps.delete(opKey);
      }
    });
    this.inFlightRemoteOps.set(opKey, tracked);

    let timeoutHandle: NodeJS.Timeout | null = null;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new SyncTimeoutError(label, this.requestTimeoutMs));
        }, this.requestTimeoutMs);
      });
      return await Promise.race([opPromise, timeoutPromise]);
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  /**
   * Cursor-paginates all project rows owned by ctx.userId (handles 100, 200, 201+ projects).
   */
  private async listAllOwnedRemoteProjects(
    _tables: IAppwriteTablesDB,
    ctx: SyncAuthContext,
    stagePrefix: string
  ): Promise<any[]> {
    const provider = this.getSyncProviderForContext(ctx);
    const allRows: any[] = [];
    let cursor: string | null = null;
    while (true) {
      this.assertContextCurrent(ctx, `${stagePrefix}:pre-listRows`, false);
      const page: ListRemoteProjectsResult = await this.executeRemoteWithTimeout(
        this.contextOpKey(ctx, `list_projects:${stagePrefix}:${cursor || 'first'}`),
        `${stagePrefix}:listRows`,
        () => provider.listProjects({ ownerId: ctx.userId, limit: 100, cursor })
      );
      this.assertContextCurrent(ctx, `${stagePrefix}:post-listRows`, false);
      if (page.projects.length > 0) {
        allRows.push(...page.projects.map((p) => this.mapRemoteProjectToLegacyDoc(p)));
      }
      if (page.tombstones && page.tombstones.length > 0) {
        for (const t of page.tombstones) {
          allRows.push({
            $id: t.projectId,
            projectId: t.projectId,
            ownerId: ctx.userId,
            title: 'Deleted Project',
            description: '[DELETED]',
            isArchived: true,
            __isTombstone: true,
            cloudRevision: t.baseRevision ?? 1,
            headChecksum: null,
            totalChunks: null,
            fenceEpoch: null,
            updatedAt: t.deletedAt || new Date().toISOString(),
            $updatedAt: t.deletedAt || new Date().toISOString(),
          });
        }
      }
      if (!page.nextCursor || page.nextCursor === cursor) {
        break;
      }
      cursor = page.nextCursor;
    }
    return allRows;
  }

  public get databases(): IAppwriteTablesDB {
    return this.tables;
  }

  public getDeviceId(): string {
    return this.deviceId;
  }

  public isEnabled(): boolean {
    return this.dbManager.isCloudSyncEnabled();
  }

  public async setEnabled(enabled: boolean): Promise<CloudSyncStatusReport> {
    this.dbManager.setCloudSyncEnabled(enabled);
    if (enabled) {
      this.scheduleDebouncedSync(500);
    } else {
      this.cancelPendingDebounce();
      this.cancelRetryAndReconnectTimers();
      this.cancelConnectivityProbe(true);
    }
    const report = this.getStatusReport();
    this.notifyStatus(report);
    return report;
  }

  public getStatusReport(): CloudSyncStatusReport {
    const user = this.cloudManager.getCurrentUser();
    const userId = user?.id ?? null;
    const queue = this.dbManager.getPendingSyncQueue(100, userId);
    const conflicts = this.dbManager.getConflicts(undefined, userId);
    const failedCount = this.dbManager.getFailedSyncQueueCount(userId);

    return {
      isEnabled: this.isEnabled(),
      isSyncing: this.isSyncing,
      isOffline: this.isOffline,
      deviceId: this.deviceId,
      lastSyncedAt: this.lastSyncedAt,
      pendingCount: queue.length,
      conflictCount: conflicts.length,
      failedCount,
      authRequired: !user || !user.emailVerification,
      protocolIncompatible: Boolean(this.protocolIncompatibleError),
      lastError: this.protocolIncompatibleError || this.lastError,
    };
  }

  public refreshStatus(): void {
    this.notifyStatus();
  }

  /**
   * Automatically triggers a single-flight sync pass on startup or after online authentication.
   * When offline_unverified, enters offline recovery mode and schedules an unauthenticated
   * reachability probe without authorizing any cloud sync.
   */
  public async triggerStartupOrAuthSync(): Promise<{ processed: number; errors: string[] }> {
    if (this.disposed || !this.isEnabled()) {
      this.notifyStatus();
      return { processed: 0, errors: [] };
    }
    const authState =
      typeof this.cloudManager.getAuthState === 'function' ? this.cloudManager.getAuthState() : undefined;
    if (authState === 'offline_unverified') {
      this.isOffline = true;
      this.notifyStatus();
      this.scheduleConnectivityProbe();
      return { processed: 0, errors: [] };
    }
    const ctx = this.resolveActiveSyncContext();
    if (!ctx) {
      this.notifyStatus();
      return { processed: 0, errors: [] };
    }
    this.isOffline = false;
    return this.processSyncQueue();
  }

  /**
   * Handles OS/renderer network connectivity transitions with debouncing and auth verification.
   */
  public handleConnectivityChange(isOnline: boolean): void {
    if (!isOnline) {
      this.cancelPendingDebounce();
      this.cancelRetryAndReconnectTimers();
      this.isOffline = true;
      this.notifyStatus();
      this.scheduleConnectivityProbe();
      return;
    }

    if (this.disposed || !this.isEnabled()) {
      return;
    }

    this.cancelConnectivityProbe(false);
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const gen = ++this.reconnectGeneration;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed || this.reconnectGeneration !== gen || !this.isEnabled()) {
        return;
      }
      void (async () => {
        if (
          typeof this.cloudManager.getAuthState === 'function' &&
          this.cloudManager.getAuthState() === 'offline_unverified' &&
          typeof this.cloudManager.restoreSession === 'function'
        ) {
          if (this.restoreInFlight) {
            return;
          }
          this.restoreInFlight = true;
          try {
            await this.cloudManager.restoreSession();
          } finally {
            this.restoreInFlight = false;
          }
        }
        if (this.disposed || this.reconnectGeneration !== gen || !this.isEnabled()) {
          return;
        }
        const ctx = this.resolveActiveSyncContext();
        if (!ctx) {
          return;
        }
        this.isOffline = false;
        this.probeFailureCount = 0;
        await this.processSyncQueue();
      })().catch((err) => {
        console.warn('[AppwriteSyncManager] Reconnect sync notice:', err);
      });
    }, this.reconnectDebounceMs);
  }

  /**
   * Determines whether background connectivity probing is permitted:
   * - Allowed when authenticated & verified (active SyncAuthContext), OR
   * - Allowed when offline_unverified (unauthenticated reachability check only, followed by restoreSession).
   * - Never allowed when signed_out, session_invalid, auth_unverified, disabled, or disposed.
   */
  private getProbeEligibility():
    | { mode: 'authenticated'; ctx: SyncAuthContext }
    | { mode: 'offline_unverified'; authEpoch: number }
    | null {
    if (this.disposed || !this.isEnabled() || !this.isOffline) {
      return null;
    }
    const ctx = this.resolveActiveSyncContext();
    if (ctx) {
      return { mode: 'authenticated', ctx };
    }
    const authState =
      typeof this.cloudManager.getAuthState === 'function' ? this.cloudManager.getAuthState() : 'signed_out';
    if (authState === 'offline_unverified') {
      const epoch = typeof this.cloudManager.getAuthEpoch === 'function' ? this.cloudManager.getAuthEpoch() : 0;
      return { mode: 'offline_unverified', authEpoch: epoch };
    }
    return null;
  }

  /**
   * Schedules a bounded background connectivity recovery probe when offline.
   * Never runs while signed_out, session_invalid, auth_unverified, or when sync is disabled/disposed.
   */
  private scheduleConnectivityProbe(): void {
    const eligibility = this.getProbeEligibility();
    if (!eligibility) {
      return;
    }
    if (this.probeTimer || this.probeInFlight) {
      return;
    }

    const delayMs = Math.min(
      this.probeMaxMs,
      this.probeInitialMs * Math.pow(2, this.probeFailureCount)
    );
    const scheduledGen = ++this.probeGeneration;
    const scheduledEpoch = eligibility.mode === 'authenticated' ? eligibility.ctx.authEpoch : eligibility.authEpoch;
    const scheduledUserId = eligibility.mode === 'authenticated' ? eligibility.ctx.userId : null;
    const scheduledMode = eligibility.mode;

    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      void this.runConnectivityProbe(scheduledGen, scheduledEpoch, scheduledUserId, scheduledMode);
    }, delayMs);
  }

  private async runConnectivityProbe(
    expectedGen: number,
    expectedEpoch: number,
    expectedUserId: string | null,
    expectedMode: 'authenticated' | 'offline_unverified'
  ): Promise<void> {
    if (
      this.disposed ||
      this.probeInFlight ||
      this.probeGeneration !== expectedGen ||
      !this.isEnabled() ||
      !this.isOffline
    ) {
      return;
    }

    const eligibility = this.getProbeEligibility();
    if (!eligibility || eligibility.mode !== expectedMode) {
      return;
    }
    if (expectedMode === 'authenticated') {
      if (
        eligibility.mode !== 'authenticated' ||
        eligibility.ctx.authEpoch !== expectedEpoch ||
        eligibility.ctx.userId !== expectedUserId
      ) {
        return;
      }
    } else if (eligibility.mode !== 'offline_unverified' || eligibility.authEpoch !== expectedEpoch) {
      return;
    }

    // Never start a second underlying ping while a previous ping has not yet settled
    if (this.activePingPromise !== null) {
      this.probeFailureCount += 1;
      this.scheduleConnectivityProbe();
      return;
    }

    this.probeInFlight = true;
    let timeoutHandle: NodeJS.Timeout | null = null;
    try {
      const pingPromise = this.cloudManager.ping();
      const trackedPing = pingPromise
        .catch(() => ({ success: false as const, durationMs: 0 }))
        .finally(() => {
          if (this.activePingPromise === trackedPing) {
            this.activePingPromise = null;
          }
        });
      this.activePingPromise = trackedPing;

      const timeoutPromise = new Promise<{ success: boolean; error?: string }>((resolve) => {
        timeoutHandle = setTimeout(() => {
          resolve({ success: false, error: 'Connectivity probe timed out' });
        }, this.probeTimeoutMs);
      });

      const pingRes = await Promise.race([pingPromise, timeoutPromise]);

      if (this.disposed || this.probeGeneration !== expectedGen || !this.isEnabled()) {
        return;
      }

      // Re-validate eligibility & auth context after await
      const postEligibility = this.getProbeEligibility();
      if (!postEligibility || postEligibility.mode !== expectedMode) {
        return;
      }
      if (expectedMode === 'authenticated') {
        if (
          postEligibility.mode !== 'authenticated' ||
          postEligibility.ctx.authEpoch !== expectedEpoch ||
          postEligibility.ctx.userId !== expectedUserId
        ) {
          return;
        }
      } else if (postEligibility.mode !== 'offline_unverified' || postEligibility.authEpoch !== expectedEpoch) {
        return;
      }

      if (!pingRes.success) {
        // Invalidate this probe generation so a late-settling pingPromise can never alter state
        this.probeGeneration += 1;
        this.probeFailureCount += 1;
        this.isOffline = true;
        this.probeInFlight = false;
        this.scheduleConnectivityProbe();
        return;
      }

      if (expectedMode === 'offline_unverified') {
        // Reachability alone NEVER starts sync: must verify online session via restoreSession() first
        if (this.restoreInFlight || typeof this.cloudManager.restoreSession !== 'function') {
          return;
        }
        this.restoreInFlight = true;
        try {
          await this.cloudManager.restoreSession();
        } finally {
          this.restoreInFlight = false;
        }

        if (this.disposed || !this.isEnabled()) {
          return;
        }
        const freshCtx = this.resolveActiveSyncContext();
        if (!freshCtx) {
          const currentAuthState =
            typeof this.cloudManager.getAuthState === 'function'
              ? this.cloudManager.getAuthState()
              : 'signed_out';
          if (currentAuthState === 'offline_unverified') {
            this.probeFailureCount += 1;
            this.isOffline = true;
            this.probeInFlight = false;
            this.scheduleConnectivityProbe();
          } else {
            // Session expired / invalid / unverified -> stop offline recovery probing
            this.cancelConnectivityProbe(true);
            this.notifyStatus();
          }
          return;
        }

        this.isOffline = false;
        this.probeFailureCount = 0;
        this.cancelConnectivityProbe(true);
        this.notifyStatus();
        void this.processSyncQueue().catch((err) => {
          console.warn('[AppwriteSyncManager] Offline startup recovery sync notice:', err);
        });
        return;
      }

      // Authenticated silent recovery
      this.isOffline = false;
      this.probeFailureCount = 0;
      this.cancelConnectivityProbe(true);
      this.notifyStatus();
      void this.processSyncQueue().catch((err) => {
        console.warn('[AppwriteSyncManager] Silent recovery sync notice:', err);
      });
    } catch {
      if (!this.disposed && this.probeGeneration === expectedGen && this.isEnabled()) {
        this.probeGeneration += 1;
        this.probeFailureCount += 1;
        this.isOffline = true;
        this.probeInFlight = false;
        this.scheduleConnectivityProbe();
      }
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
      this.probeInFlight = false;
    }
  }

  private scheduleRetryIfNeeded(ctx: SyncAuthContext): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (!this.isContextCurrent(ctx) || this.isOffline || this.protocolIncompatibleError) {
      return;
    }
    const delayMs = this.dbManager.getNextPendingRetryDelayMs(ctx.userId);
    if (delayMs === null) {
      return;
    }
    const boundedDelay = Math.max(250, Math.min(65000, delayMs));
    const scheduledEpoch = ctx.authEpoch;
    const scheduledUserId = ctx.userId;

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      const currentEpoch = typeof this.cloudManager.getAuthEpoch === 'function' ? this.cloudManager.getAuthEpoch() : 0;
      if (currentEpoch !== scheduledEpoch) return;
      if (this.cloudManager.getCurrentUser()?.id !== scheduledUserId) return;
      if (!this.isEnabled() || this.isOffline) return;

      void this.processSyncQueue().catch((err) => {
        console.warn('[AppwriteSyncManager] Scheduled retry notice:', err);
      });
    }, boundedDelay);
  }

  private notifyStatus(report?: CloudSyncStatusReport): void {
    if (this.onStatusChange) {
      try {
        this.onStatusChange(report || this.getStatusReport());
      } catch {
        // ignore callback error
      }
    }
  }

  /**
   * Cancel any pending debounced sync callback and invalidate scheduled timers.
   */
  public cancelPendingDebounce(): void {
    this.debounceGeneration += 1;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  /**
   * Schedule debounced queue processing (e.g. after local project save)
   */
  public scheduleDebouncedSync(delayMs?: number): void {
    if (!this.isEnabled() || this.protocolIncompatibleError) return;
    const ctx = this.resolveActiveSyncContext();
    if (!ctx) return;

    this.cancelPendingDebounce();
    const scheduledGeneration = this.debounceGeneration;
    const scheduledEpoch = ctx.authEpoch;
    const scheduledUserId = ctx.userId;

    const wait = typeof delayMs === 'number' ? delayMs : this.debounceMs;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.debounceGeneration !== scheduledGeneration) return;
      const currentEpoch = typeof this.cloudManager.getAuthEpoch === 'function' ? this.cloudManager.getAuthEpoch() : 0;
      if (currentEpoch !== scheduledEpoch) return;
      if (this.cloudManager.getCurrentUser()?.id !== scheduledUserId) return;

      this.processSyncQueue().catch((err) => {
        console.warn('[AppwriteSyncManager] Background sync execution notice:', err);
      });
    }, wait);
  }

  /**
   * Primary sync loop: processes queued changes and checks for remote changes
   */
  public async processSyncQueue(): Promise<{ processed: number; errors: string[] }> {
    if (!this.isEnabled()) {
      return { processed: 0, errors: [] };
    }

    const ctx = this.resolveActiveSyncContext();
    if (!ctx) {
      return { processed: 0, errors: ['Sync paused: verified account required'] };
    }

    if (this.isSyncing) {
      this.resyncRequested = true;
      this.resyncRequestedEpoch = ctx.authEpoch;
      this.resyncRequestedUserId = ctx.userId;
      return { processed: 0, errors: [] };
    }

    this.isSyncing = true;
    this.resyncRequested = false;
    this.notifyStatus();

    let processedCount = 0;
    const errors: string[] = [];

    try {
      // 1. Check network connectivity by pinging Appwrite
      try {
        const pingRes = await this.cloudManager.ping();
        if (!this.isContextCurrent(ctx)) {
          return { processed: processedCount, errors };
        }
        if (!pingRes.success) {
          this.isOffline = true;
          this.isSyncing = false;
          this.notifyStatus();
          this.scheduleConnectivityProbe();
          return { processed: 0, errors: ['Cloud sync is currently unreachable.'] };
        }
        this.isOffline = false;
        this.probeFailureCount = 0;
        this.cancelConnectivityProbe(true);
      } catch {
        if (!this.isContextCurrent(ctx)) {
          return { processed: processedCount, errors };
        }
        this.isOffline = true;
        this.isSyncing = false;
        this.notifyStatus();
        this.scheduleConnectivityProbe();
        return { processed: 0, errors: ['Cloud sync connection check failed.'] };
      }

      // 1b. Ensure device is registered with the active sync provider (no-op for Appwrite)
      const syncProvider = this.getSyncProviderForContext(ctx);
      try {
        await this.ensureDeviceRegistered(ctx, syncProvider);
        if (!this.isContextCurrent(ctx)) {
          return { processed: processedCount, errors };
        }
      } catch (regErr: any) {
        if (regErr instanceof StaleAuthContextError || !this.isContextCurrent(ctx)) {
          return { processed: processedCount, errors };
        }
        const classifiedReg = classifySyncError(regErr, { phase: 'general' });
        if (classifiedReg.disposition === 'auth_required') {
          this.triggerAuthRecovery(ctx);
        } else if (classifiedReg.disposition === 'protocol_incompatible') {
          this.protocolIncompatibleError = classifiedReg.message;
        }
        this.lastError = classifiedReg.message;
        this.isSyncing = false;
        this.notifyStatus();
        return { processed: 0, errors: [classifiedReg.message] };
      }

      // 2. Sync unsynced tombstones for the authenticated user first
      const tombstones = this.dbManager.getUnsyncedTombstones(ctx.userId);
      for (const tomb of tombstones) {
        if (!this.isContextCurrent(ctx)) {
          return { processed: processedCount, errors };
        }
        try {
          const delRes = await this.deleteRemoteProject(tomb.projectId, ctx);
          if (!this.isContextCurrent(ctx)) {
            return { processed: processedCount, errors };
          }
          if (delRes.success) {
            this.dbManager.markTombstoneSynced(tomb.projectId);
            processedCount++;
          } else if (delRes.staleConflict) {
            errors.push(delRes.error || `Stale deletion conflict for project ${tomb.projectId}`);
          } else if (!delRes.skipped && delRes.error) {
            errors.push(delRes.error);
          }
        } catch (tombErr) {
          if (tombErr instanceof StaleAuthContextError || !this.isContextCurrent(ctx)) {
            return { processed: processedCount, errors };
          }
          console.warn(`[AppwriteSyncManager] Failed to propagate tombstone for ${tomb.projectId}:`, tombErr);
        }
      }

      // 3. Process local queue items in bounded batches (25 per batch, max 10 batches per pass)
      const MAX_BATCHES_PER_PASS = 10;
      const BATCH_SIZE = 25;
      for (let batchNum = 0; batchNum < MAX_BATCHES_PER_PASS; batchNum++) {
        if (!this.isContextCurrent(ctx)) {
          return { processed: processedCount, errors };
        }
        const queue = this.dbManager.getPendingSyncQueue(BATCH_SIZE, ctx.userId);
        if (queue.length === 0) {
          break;
        }
        for (const item of queue) {
          if (!this.isContextCurrent(ctx)) {
            return { processed: processedCount, errors };
          }
          let itemPhase: 'publish' | 'lease' | 'upload_chunks' | 'download' | 'delete' | 'reconcile' | 'general' =
            item.operation === 'delete' ? 'delete' : 'publish';
          try {
            this.dbManager.updateSyncQueueItem(item.id, { status: 'processing' });

            if (item.operation === 'upload') {
              const project = this.dbManager.getProject(item.projectId);
              if (!project) {
                if (!this.isContextCurrent(ctx)) {
                  return { processed: processedCount, errors };
                }
                // Local project was deleted before upload; remove from queue
                this.dbManager.removeSyncQueueItem(item.id);
                continue;
              }

              const result = await this.uploadProjectSnapshot(project, item.editVersion, ctx);
              if (!this.isContextCurrent(ctx)) {
                // Restore item to pending for its original owner without acknowledging or failing
                this.dbManager.updateSyncQueueItem(item.id, { status: 'pending' });
                return { processed: processedCount, errors };
              }
              if (result.conflict) {
                // Conflict was recorded in DB; mark item completed to stop endless retry
                this.dbManager.updateSyncQueueItem(item.id, {
                  status: 'completed',
                  lastError: 'Revision conflict detected',
                });
              } else if (result.success) {
                this.protocolIncompatibleError = null;
                this.dbManager.removeSyncQueueItem(item.id);
                processedCount++;
              } else {
                if ((result as any).phase) {
                  itemPhase = (result as any).phase;
                }
                const errObj: any = new Error(result.error || 'Upload failed');
                if ((result as any).statusCode) errObj.statusCode = (result as any).statusCode;
                if ((result as any).code) errObj.code = (result as any).code;
                if ((result as any).retryAfterMs) errObj.retryAfterMs = (result as any).retryAfterMs;
                throw errObj;
              }
            } else if (item.operation === 'delete') {
              const delRes = await this.deleteRemoteProject(item.projectId, ctx);
              if (!this.isContextCurrent(ctx)) {
                this.dbManager.updateSyncQueueItem(item.id, { status: 'pending' });
                return { processed: processedCount, errors };
              }
              if (delRes.success) {
                this.protocolIncompatibleError = null;
                this.dbManager.markTombstoneSynced(item.projectId);
                this.dbManager.removeSyncQueueItem(item.id);
                processedCount++;
              } else if (delRes.staleConflict || delRes.alreadyBlocked) {
                // Stop infinite 409 retries while preserving the tombstone and surfacing the conflict
                this.dbManager.updateSyncQueueItem(item.id, {
                  status: 'completed',
                  lastError: delRes.error || 'Stale-base deletion conflict',
                });
                if (delRes.staleConflict) {
                  errors.push(delRes.error || `Stale deletion conflict for ${item.projectId}`);
                }
              } else if (delRes.skipped) {
                // Do NOT mark another account's or quarantined tombstone's queue item completed; leave it pending untouched
                this.dbManager.updateSyncQueueItem(item.id, {
                  status: 'pending',
                });
              } else {
                const errObj: any = new Error(delRes.error || 'Remote deletion failed');
                if ((delRes as any).statusCode) errObj.statusCode = (delRes as any).statusCode;
                if ((delRes as any).code) errObj.code = (delRes as any).code;
                if ((delRes as any).retryAfterMs) errObj.retryAfterMs = (delRes as any).retryAfterMs;
                throw errObj;
              }
            }
          } catch (itemErr: any) {
            if (this.disposed || itemErr instanceof StaleAuthContextError || !this.isContextCurrent(ctx)) {
              this.dbManager.updateSyncQueueItem(item.id, { status: 'pending' });
              return { processed: processedCount, errors };
            }
            const classified = classifySyncError(itemErr, { phase: itemPhase });
            const errMsg = classified.message;
            errors.push(`Project ${item.projectId}: ${errMsg}`);

            if (classified.disposition === 'auth_required') {
              this.dbManager.updateSyncQueueItem(item.id, { status: 'pending', lastError: errMsg });
              this.triggerAuthRecovery(ctx);
              return { processed: processedCount, errors };
            }

            if (classified.disposition === 'protocol_incompatible') {
              this.dbManager.updateSyncQueueItem(item.id, { status: 'pending', lastError: errMsg });
              this.protocolIncompatibleError = errMsg;
              this.lastError = errMsg;
              this.notifyStatus();
              return { processed: processedCount, errors };
            }

            if (classified.disposition === 'terminal') {
              this.dbManager.markQueueItemFailedTerminal(item.id, errMsg);
            } else {
              const newRetry = item.retryCount + 1;
              const backoffMs = computeBackoffMs(newRetry, {
                baseMs: 1000,
                maxMs: 60_000,
                retryAfterMs: classified.retryAfterMs,
                randomFn: this.jitterRandomFn,
              });
              const nextRetryAt = new Date(Date.now() + backoffMs).toISOString();

              this.dbManager.requeueSyncItemWithBackoff(
                item.id,
                item.projectId,
                newRetry,
                nextRetryAt,
                errMsg
              );
            }
          }
        }
        if (queue.length < BATCH_SIZE) {
          break;
        }
        if (batchNum === MAX_BATCHES_PER_PASS - 1 && this.dbManager.getPendingSyncQueue(1, ctx.userId).length > 0) {
          this.resyncRequested = true;
          this.resyncRequestedEpoch = ctx.authEpoch;
          this.resyncRequestedUserId = ctx.userId;
        }
      }

      // 4. Pull and apply remote updates from cloud
      if (!this.isContextCurrent(ctx)) {
        return { processed: processedCount, errors };
      }
      let pullSucceededWithoutErrors = false;
      try {
        const pullRes = await this.syncRemoteUpdates(ctx);
        if (!this.isContextCurrent(ctx)) {
          return { processed: processedCount, errors };
        }
        processedCount += pullRes.pulled;
        if (pullRes.errors.length > 0) {
          errors.push(...pullRes.errors);
        } else {
          pullSucceededWithoutErrors = true;
        }
      } catch (pullErr: any) {
        if (pullErr instanceof StaleAuthContextError || !this.isContextCurrent(ctx)) {
          return { processed: processedCount, errors };
        }
        const classifiedPull = classifySyncError(pullErr, { phase: 'download' });
        if (classifiedPull.disposition === 'auth_required') {
          this.triggerAuthRecovery(ctx);
        }
        errors.push(`Remote pull check: ${pullErr.message || String(pullErr)}`);
      }

      // 5. Initial sign-in reconciliation for unowned local-only projects (owner_id IS NULL)
      if (!this.isContextCurrent(ctx)) {
        return { processed: processedCount, errors };
      }
      const initialSyncKey = `initial_sync_completed:${ctx.userId}`;
      if (!this.dbManager.getPreference(initialSyncKey)) {
        const initRes = await this.reconcileInitialLocalProjects(ctx, pullSucceededWithoutErrors);
        if (!this.isContextCurrent(ctx)) {
          return { processed: processedCount, errors };
        }
        processedCount += initRes.uploaded;
        if (initRes.errors.length > 0) {
          errors.push(...initRes.errors);
        }
      }

      if (this.isContextCurrent(ctx)) {
        this.lastSyncedAt = new Date().toISOString();
        this.lastError = errors.length > 0 ? errors[0] : null;
      }
    } finally {
      this.isSyncing = false;
      this.notifyStatus();

      const followUpCtx = this.resolveActiveSyncContext();
      const shouldFollowUp =
        this.resyncRequested &&
        !this.isOffline &&
        this.isEnabled() &&
        !!followUpCtx &&
        this.resyncRequestedEpoch === followUpCtx.authEpoch &&
        this.resyncRequestedUserId === followUpCtx.userId;

      this.resyncRequested = false;
      this.resyncRequestedEpoch = null;
      this.resyncRequestedUserId = null;

      if (shouldFollowUp) {
        void this.processSyncQueue().catch((err) => {
          console.warn('[AppwriteSyncManager] Follow-up sync pass notice:', err);
        });
      } else if (!this.isOffline && this.isContextCurrent(ctx)) {
        this.scheduleRetryIfNeeded(ctx);
      }
    }

    return { processed: processedCount, errors };
  }

  private isValidOwner(ownerId: unknown, authenticatedUserId: string): boolean {
    return typeof ownerId === 'string' && ownerId.length > 0 && ownerId === authenticatedUserId;
  }

  private getConflictIdentity(
    localSnapshotJson: string,
    remoteSnapshotJson: string
  ): {
    conflictType: 'tombstone' | 'divergent' | 'snapshot';
    remoteChecksum: string | null;
    localChecksum: string | null;
  } {
    let localParsed: any = null;
    let remoteParsed: any = null;
    try {
      localParsed = JSON.parse(localSnapshotJson);
    } catch {
      // ignore
    }
    try {
      remoteParsed = JSON.parse(remoteSnapshotJson);
    } catch {
      // ignore
    }

    const conflictType: 'tombstone' | 'divergent' | 'snapshot' =
      localParsed?.tombstone || remoteParsed?.tombstone
        ? 'tombstone'
        : remoteParsed?.project
          ? 'snapshot'
          : 'divergent';

    const remoteChecksum =
      typeof remoteParsed?.checksum === 'string' && remoteParsed.checksum.length > 0
        ? remoteParsed.checksum
        : typeof remoteParsed?.remoteChecksum === 'string' && remoteParsed.remoteChecksum.length > 0
          ? remoteParsed.remoteChecksum
          : null;

    const localChecksum =
      typeof localParsed?.checksum === 'string' && localParsed.checksum.length > 0
        ? localParsed.checksum
        : null;

    return { conflictType, remoteChecksum, localChecksum };
  }

  /**
   * Records a conflict and fires onConflict only if an unresolved conflict with the
   * same identity (projectId, remoteRevision, localRevision, conflictType, checksums)
   * is not already active.
   */
  private recordAndNotifyConflict(params: {
    id?: string;
    projectId: string;
    ownerId?: string | null;
    localRevision: number;
    remoteRevision: number;
    localSnapshotJson: string;
    remoteSnapshotJson: string;
  }): string {
    const resolvedOwnerId =
      params.ownerId !== undefined
        ? params.ownerId
        : (this.cloudManager.getCurrentUser()?.id ?? undefined);
    const incoming = this.getConflictIdentity(params.localSnapshotJson, params.remoteSnapshotJson);
    const existing = this.dbManager.getConflicts(params.projectId, resolvedOwnerId).find((c) => {
      if (c.remoteRevision !== params.remoteRevision || c.localRevision !== params.localRevision) {
        return false;
      }
      const existingId = this.getConflictIdentity(c.localSnapshotJson, c.remoteSnapshotJson);
      return (
        existingId.conflictType === incoming.conflictType &&
        existingId.remoteChecksum === incoming.remoteChecksum &&
        existingId.localChecksum === incoming.localChecksum
      );
    });
    if (existing) {
      return existing.id;
    }

    const conflictId = this.dbManager.recordConflict({
      ...params,
      ...(resolvedOwnerId !== undefined ? { ownerId: resolvedOwnerId } : {}),
    });
    const conflict = this.dbManager.getConflict(conflictId);
    if (conflict && this.onConflict) {
      this.onConflict(conflict);
    }
    return conflictId;
  }

  /**
   * Classifies whether a publish error or non-200 response is potentially ambiguous
   * (publication may have committed remotely before the response was lost).
   */
  private isAmbiguousPublishFailure(
    pubRes?: { statusCode: number; body?: any; code?: string; error?: string },
    err?: any
  ): boolean {
    if (err) {
      const code = Number(err?.code ?? err?.status ?? 0);
      if (code === 401 || code === 403 || (code >= 400 && code < 500)) {
        return false;
      }
      return true;
    }

    if (!pubRes) {
      return true;
    }

    const status = Number(pubRes.statusCode) || 0;
    const bodyCode = String(pubRes.code || pubRes.body?.code || '');

    // Definitive client/auth/fencing rejections
    if (status === 401 || status === 403 || (status >= 400 && status < 500)) {
      return false;
    }

    // Explicit pre-commit server rejections are definitive
    if (
      bodyCode === 'transaction_not_committed' ||
      bodyCode === 'missing_lease' ||
      bodyCode === 'invalid_manifest' ||
      bodyCode === 'invalid_checksum'
    ) {
      return false;
    }

    // 5xx, 0, gateway timeouts, empty/malformed responses, or generic execution failures are ambiguous
    return status >= 500 || status === 0;
  }

  private isIntegrityOrMetadataErrorMessage(errMsg: string): boolean {
    return (
      errMsg.includes('headChecksum') ||
      errMsg.includes('totalChunks') ||
      errMsg.includes('Chunk count mismatch') ||
      errMsg.includes('integrity') ||
      errMsg.includes('mismatch') ||
      errMsg.includes('No snapshot chunks found')
    );
  }

  /**
   * Shared helper: verifies exact ownership, head metadata, and downloaded chunk integrity
   * for a remote document at targetRevision before acknowledging it as committed.
   */
  private async verifyAndAcknowledgeCommittedRevision(params: {
    ctx?: SyncAuthContext;
    userId: string;
    projectId: string;
    remoteDoc: any;
    targetRevision: number;
    expectedChecksum: string;
    expectedTotalChunks: number;
    capturedEditVersion: number;
    nowIso: string;
  }): Promise<{
    matched: boolean;
    ownershipInvalid?: boolean;
    incompleteMetadata?: boolean;
    divergent?: boolean;
    networkError?: boolean;
    integrityError?: boolean;
    remoteChecksum?: string;
    remoteTotalChunks?: number;
    error?: string;
  }> {
    const {
      ctx: providedCtx,
      userId,
      projectId,
      remoteDoc,
      targetRevision,
      expectedChecksum,
      expectedTotalChunks,
      capturedEditVersion,
      nowIso,
    } = params;
    const ctx = this.resolveActiveSyncContext(providedCtx, false);
    if (!ctx || ctx.userId !== userId) {
      throw new StaleAuthContextError('verifyAndAcknowledgeCommittedRevision: context invalidated or user mismatch');
    }

    if (!this.isValidOwner(remoteDoc?.ownerId, userId)) {
      return {
        matched: false,
        ownershipInvalid: true,
        error: `Access denied: Remote project ${projectId} has missing, malformed, or mismatched ownerId.`,
      };
    }

    const rawChecksum = remoteDoc.headChecksum;
    const remoteChecksum =
      typeof rawChecksum === 'string' && /^[a-f0-9]{64}$/i.test(rawChecksum.trim())
        ? rawChecksum.trim()
        : null;
    const parsedChunks = Number(remoteDoc.totalChunks);
    const remoteTotalChunks = Number.isInteger(parsedChunks) && parsedChunks >= 1 ? parsedChunks : null;

    if (!remoteChecksum) {
      return {
        matched: false,
        incompleteMetadata: true,
        error: `Remote head metadata incomplete or malformed for ${projectId} r${targetRevision}: missing or invalid headChecksum; preserving pending upload.`,
      };
    }

    if (remoteTotalChunks === null) {
      return {
        matched: false,
        incompleteMetadata: true,
        error: `Remote head metadata incomplete or malformed for ${projectId} r${targetRevision}: missing or invalid totalChunks; preserving pending upload.`,
      };
    }

    if (remoteChecksum !== expectedChecksum || remoteTotalChunks !== expectedTotalChunks) {
      return {
        matched: false,
        divergent: true,
        remoteChecksum,
        remoteTotalChunks,
        error: `Divergent state at revision ${targetRevision}: remote manifest (${remoteChecksum}, ${remoteTotalChunks} chunks) does not match uploaded snapshot (${expectedChecksum}, ${expectedTotalChunks} chunks).`,
      };
    }

    try {
      const verifiedRemote = await this.fetchRemoteSnapshot(
        projectId,
        targetRevision,
        {
          expectedChecksum,
          expectedTotalChunks,
          requireHeadMetadata: true,
        },
        ctx
      );
      const integrity = verifySnapshotIntegrity(verifiedRemote);
      if (!integrity.valid || verifiedRemote.checksum !== expectedChecksum) {
        return {
          matched: false,
          integrityError: true,
          error: `Remote chunk verification failed during reconciliation: ${integrity.error || 'checksum mismatch'}`,
        };
      }
    } catch (verifyErr: any) {
      if (verifyErr instanceof StaleAuthContextError) {
        throw verifyErr;
      }
      const errMsg = verifyErr?.message || String(verifyErr);
      if (this.isIntegrityOrMetadataErrorMessage(errMsg)) {
        return {
          matched: false,
          integrityError: true,
          error: `Remote chunk integrity mismatch during reconciliation: ${errMsg}`,
        };
      }
      return {
        matched: false,
        networkError: true,
        error: `Reconciliation deferred (unable to verify remote chunks): ${errMsg}`,
      };
    }

    this.assertContextCurrent(ctx, 'verifyAck:pre-markUploadCommitted', false);
    this.dbManager.markUploadCommitted(projectId, targetRevision, nowIso, capturedEditVersion);
    return { matched: true };
  }

  /**
   * Reconciles an ambiguous publish outcome against verified remote project head and chunks.
   */
  private async reconcileAmbiguousPublish(params: {
    ctx?: SyncAuthContext;
    userId: string;
    project: ScriptProject;
    expectedBaseRevision: number;
    targetRevision: number;
    expectedChecksum: string;
    expectedTotalChunks: number;
    capturedEditVersion: number;
    nowIso: string;
    localSyncState: LocalSyncState | null;
  }): Promise<{ success: boolean; conflict?: boolean; phase?: 'reconcile'; statusCode?: number; code?: string; retryAfterMs?: number; error?: string }> {
    const {
      ctx: providedCtx,
      userId,
      project,
      expectedBaseRevision,
      targetRevision,
      expectedChecksum,
      expectedTotalChunks,
      capturedEditVersion,
      nowIso,
      localSyncState,
    } = params;
    const projectId = project.id;
    const ctx = this.resolveActiveSyncContext(providedCtx, false);
    if (!ctx || ctx.userId !== userId) {
      throw new StaleAuthContextError('reconcileAmbiguousPublish: context invalidated or user mismatch');
    }
    const provider = this.getSyncProviderForContext(ctx);

    let remoteDoc: any = null;
    try {
      this.assertContextCurrent(ctx, 'reconcile:pre-getRow', false);
      remoteDoc = await this.executeRemoteWithTimeout(
        this.contextOpKey(ctx, `reconcile_get:${projectId}:r${targetRevision}`),
        'reconcile:getRow',
        () => this.fetchRemoteProjectDoc(provider, userId, projectId)
      );
      this.assertContextCurrent(ctx, 'reconcile:post-getRow', false);
    } catch (err: any) {
      if (err instanceof StaleAuthContextError) {
        throw err;
      }
      if (err?.code === 404 || err?.status === 404) {
        return {
          success: false,
          phase: 'reconcile',
          statusCode: 404,
          error: `Ambiguous publish reconciliation: remote project ${projectId} does not exist; preserving pending upload.`,
        };
      }
      return {
        success: false,
        phase: 'reconcile',
        statusCode: err?.code ?? err?.status ?? (err instanceof SyncTimeoutError ? 408 : undefined),
        code: err?.type ?? err?.code,
        retryAfterMs: parseRetryAfterMs(err) ?? undefined,
        error: `Ambiguous publish reconciliation deferred (network unavailable): ${err?.message || String(err)}`,
      };
    }

    if (!remoteDoc) {
      return {
        success: false,
        error: `Ambiguous publish reconciliation: remote project ${projectId} not found; preserving pending upload.`,
      };
    }

    if (!this.isValidOwner(remoteDoc.ownerId, userId)) {
      return {
        success: false,
        error: `Access denied: Remote project ${projectId} has missing, malformed, or mismatched ownerId.`,
      };
    }

    const remoteRevision = Number(remoteDoc.cloudRevision);
    if (!Number.isInteger(remoteRevision) || remoteRevision < 1) {
      return {
        success: false,
        error: `Ambiguous publish reconciliation: remote cloudRevision is missing or malformed for ${projectId}; preserving pending upload.`,
      };
    }

    // Case B: Publication genuinely failed before committing
    if (remoteRevision < targetRevision) {
      return {
        success: false,
        error: `Publish did not commit (remote head remains at revision ${remoteRevision} < ${targetRevision}); preserving pending upload.`,
      };
    }

    // Case C: Another device published a newer revision
    if (remoteRevision > targetRevision) {
      let remoteSnapshotJson = '';
      let remoteChecksum: string | null = null;
      try {
        const remoteSnap = await this.fetchRemoteSnapshot(
          projectId,
          remoteRevision,
          {
            expectedChecksum: remoteDoc.headChecksum,
            expectedTotalChunks: remoteDoc.totalChunks,
            requireHeadMetadata: true,
          },
          ctx
        );
        const integrity = verifySnapshotIntegrity(remoteSnap);
        if (!integrity.valid) {
          return {
            success: false,
            error: `Remote snapshot integrity failed during reconciliation: ${integrity.error}`,
          };
        }
        remoteSnapshotJson = JSON.stringify(remoteSnap);
        remoteChecksum = remoteSnap.checksum;
      } catch (fetchErr: any) {
        const errMsg = fetchErr?.message || String(fetchErr);
        if (this.isIntegrityOrMetadataErrorMessage(errMsg)) {
          return {
            success: false,
            error: `Ambiguous publish reconciliation aborted due to remote metadata/integrity error: ${errMsg}`,
          };
        }
        return {
          success: false,
          error: `Ambiguous publish reconciliation deferred while fetching newer revision ${remoteRevision}: ${errMsg}`,
        };
      }

      const localSnapshot = createProjectSnapshot(project);
      this.recordAndNotifyConflict({
        projectId,
        localRevision: project.revision,
        remoteRevision,
        localSnapshotJson: JSON.stringify(localSnapshot),
        remoteSnapshotJson,
      });
      this.dbManager.setSyncState({
        projectId,
        cloudRevision: localSyncState?.cloudRevision || expectedBaseRevision,
        baseRevision: expectedBaseRevision,
        lastSyncedAt: localSyncState?.lastSyncedAt || null,
        syncStatus: 'conflict',
        remoteRevision,
        remoteUpdatedAt: remoteDoc.contentUpdatedAt || null,
        remoteChecksum,
      });
      return {
        success: false,
        conflict: true,
        error: `Remote head advanced to revision ${remoteRevision} while publish response was lost.`,
      };
    }

    // remoteRevision === targetRevision
    const ack = await this.verifyAndAcknowledgeCommittedRevision({
      ctx,
      userId,
      projectId,
      remoteDoc,
      targetRevision,
      expectedChecksum,
      expectedTotalChunks,
      capturedEditVersion,
      nowIso,
    });

    if (ack.matched) {
      return { success: true };
    }

    if (ack.divergent) {
      const localSnapshot = createProjectSnapshot(project);
      let remoteSnapshotJson = JSON.stringify({
        remoteRevision,
        remoteChecksum: ack.remoteChecksum,
        expectedChecksum,
        remoteTotalChunks: ack.remoteTotalChunks,
        expectedTotalChunks,
        error: 'Remote head at target revision has a different checksum or chunk count.',
      });
      try {
        const divergentSnap = await this.fetchRemoteSnapshot(projectId, targetRevision, {
          expectedChecksum: ack.remoteChecksum,
          expectedTotalChunks: ack.remoteTotalChunks,
          requireHeadMetadata: true,
        });
        if (verifySnapshotIntegrity(divergentSnap).valid) {
          remoteSnapshotJson = JSON.stringify(divergentSnap);
        }
      } catch {
        // Keep diagnostic JSON
      }

      this.recordAndNotifyConflict({
        projectId,
        localRevision: project.revision,
        remoteRevision: targetRevision,
        localSnapshotJson: JSON.stringify(localSnapshot),
        remoteSnapshotJson,
      });
      this.dbManager.setSyncState({
        projectId,
        cloudRevision: localSyncState?.cloudRevision || expectedBaseRevision,
        baseRevision: expectedBaseRevision,
        lastSyncedAt: localSyncState?.lastSyncedAt || null,
        syncStatus: 'conflict',
        remoteRevision: targetRevision,
        remoteUpdatedAt: remoteDoc.contentUpdatedAt || null,
        remoteChecksum: ack.remoteChecksum || null,
      });
      return {
        success: false,
        conflict: true,
        error: ack.error,
      };
    }

    return {
      success: false,
      error: ack.error || 'Ambiguous publish reconciliation could not verify remote commit.',
    };
  }

  /**
   * Handles 409 manifest_mismatch by distinguishing:
   * - remoteRevision === targetRevision (reconcile against exact manifest)
   * - remoteRevision > targetRevision (genuine newer-remote conflict)
   * - remoteRevision < targetRevision (same-device abandoned lease -> explicit server-authorized supersession)
   */
  private async handleManifestMismatch(params: {
    ctx?: SyncAuthContext;
    userId: string;
    project: ScriptProject;
    expectedBaseRevision: number;
    targetRevision: number;
    expectedChecksum: string;
    expectedTotalChunks: number;
    capturedEditVersion: number;
    nowIso: string;
    localSyncState: LocalSyncState | null;
    mismatchedEpoch?: number;
    allowSupersede?: boolean;
  }): Promise<{
    success: boolean;
    conflict?: boolean;
    supersededFenceEpoch?: number;
    phase?: 'lease';
    statusCode?: number;
    code?: string;
    retryAfterMs?: number;
    error?: string;
  }> {
    const {
      ctx: providedCtx,
      userId,
      project,
      expectedBaseRevision,
      targetRevision,
      expectedChecksum,
      expectedTotalChunks,
      capturedEditVersion,
      nowIso,
      localSyncState,
      mismatchedEpoch,
      allowSupersede,
    } = params;
    const projectId = project.id;
    const ctx = this.resolveActiveSyncContext(providedCtx, false);
    if (!ctx || ctx.userId !== userId) {
      throw new StaleAuthContextError('handleManifestMismatch: context invalidated or user mismatch');
    }
    const provider = this.getSyncProviderForContext(ctx);

    let remoteDoc: any = null;
    try {
      this.assertContextCurrent(ctx, 'manifestMismatch:pre-getRow', false);
      remoteDoc = await this.executeRemoteWithTimeout(
        this.contextOpKey(ctx, `mm_get:${projectId}:r${targetRevision}`),
        'manifestMismatch:getRow',
        () => this.fetchRemoteProjectDoc(provider, userId, projectId)
      );
      this.assertContextCurrent(ctx, 'manifestMismatch:post-getRow', false);
    } catch (err: any) {
      if (err instanceof StaleAuthContextError) {
        throw err;
      }
      if (err?.code !== 404 && err?.status !== 404) {
        return {
          success: false,
          error: `Manifest mismatch recovery deferred (network unavailable): ${err?.message || String(err)}`,
        };
      }
    }

    if (remoteDoc) {
      if (!this.isValidOwner(remoteDoc.ownerId, userId)) {
        return {
          success: false,
          error: `Access denied: Remote project ${projectId} has missing, malformed, or mismatched ownerId.`,
        };
      }
      const remoteRevision = Number(remoteDoc.cloudRevision) || 0;

      if (remoteRevision === targetRevision) {
        const ack = await this.verifyAndAcknowledgeCommittedRevision({
          ctx,
          userId,
          projectId,
          remoteDoc,
          targetRevision,
          expectedChecksum,
          expectedTotalChunks,
          capturedEditVersion,
          nowIso,
        });
        if (ack.matched) {
          return { success: true };
        }
        if (ack.divergent || ack.integrityError) {
          let remoteSnapshotJson = JSON.stringify({
            remoteRevision,
            remoteChecksum: ack.remoteChecksum,
            expectedChecksum,
            remoteTotalChunks: ack.remoteTotalChunks,
            expectedTotalChunks,
            error: ack.error,
          });
          if (ack.remoteChecksum && ack.remoteTotalChunks) {
            try {
              const snap = await this.fetchRemoteSnapshot(
                projectId,
                remoteRevision,
                {
                  expectedChecksum: ack.remoteChecksum,
                  expectedTotalChunks: ack.remoteTotalChunks,
                  requireHeadMetadata: true,
                },
                ctx
              );
              if (verifySnapshotIntegrity(snap).valid) {
                remoteSnapshotJson = JSON.stringify(snap);
              }
            } catch {
              // keep diagnostic JSON
            }
          }
          this.recordAndNotifyConflict({
            projectId,
            localRevision: project.revision,
            remoteRevision,
            localSnapshotJson: JSON.stringify(createProjectSnapshot(project)),
            remoteSnapshotJson,
          });
          this.dbManager.setSyncState({
            projectId,
            cloudRevision: localSyncState?.cloudRevision || expectedBaseRevision,
            baseRevision: expectedBaseRevision,
            lastSyncedAt: localSyncState?.lastSyncedAt || null,
            syncStatus: 'conflict',
            remoteRevision,
            remoteUpdatedAt: remoteDoc.contentUpdatedAt || nowIso,
            remoteChecksum: ack.remoteChecksum || null,
          });
          return {
            success: false,
            conflict: true,
            error: ack.error,
          };
        }
        return {
          success: false,
          error: ack.error || 'Manifest mismatch reconciliation deferred; preserving pending upload.',
        };
      }

      if (remoteRevision > targetRevision) {
        let remoteSnapshotJson = JSON.stringify({
          remoteRevision,
          error: 'Remote head advanced while local lease was active.',
        });
        let remoteChecksum: string | null = null;
        try {
          const remoteSnap = await this.fetchRemoteSnapshot(projectId, remoteRevision, {
            expectedChecksum: remoteDoc.headChecksum,
            expectedTotalChunks: remoteDoc.totalChunks,
            requireHeadMetadata: true,
          }, ctx);
          if (verifySnapshotIntegrity(remoteSnap).valid) {
            remoteSnapshotJson = JSON.stringify(remoteSnap);
            remoteChecksum = remoteSnap.checksum;
          }
        } catch {
          // Keep diagnostic JSON
        }

        this.recordAndNotifyConflict({
          projectId,
          localRevision: project.revision,
          remoteRevision,
          localSnapshotJson: JSON.stringify(createProjectSnapshot(project)),
          remoteSnapshotJson,
        });
        this.dbManager.setSyncState({
          projectId,
          cloudRevision: localSyncState?.cloudRevision || expectedBaseRevision,
          baseRevision: expectedBaseRevision,
          lastSyncedAt: localSyncState?.lastSyncedAt || null,
          syncStatus: 'conflict',
          remoteRevision,
          remoteUpdatedAt: remoteDoc.contentUpdatedAt || nowIso,
          remoteChecksum,
        });
        return {
          success: false,
          conflict: true,
          error: `Remote project advanced to revision ${remoteRevision}; genuine conflict recorded.`,
        };
      }
    }

    // remoteRevision < targetRevision: same-device abandoned lease with old manifest.
    // Request explicit server-authorized manifest supersession if we have a valid epoch.
    if (allowSupersede && typeof mismatchedEpoch === 'number' && Number.isInteger(mismatchedEpoch) && mismatchedEpoch >= 1) {
      try {
        this.assertContextCurrent(ctx, 'manifestMismatch:pre-supersede', false);
        const supRes = await this.executeRemoteWithTimeout(
          this.contextOpKey(ctx, `supersede:${projectId}:r${targetRevision}:e${mismatchedEpoch}`),
          'manifestMismatch:supersedeManifest',
          () =>
            provider.acquireLease({
              ownerId: userId,
              projectId,
              deviceId: this.deviceId,
              expectedBaseRevision,
              targetRevision,
              headChecksum: expectedChecksum,
              totalChunks: expectedTotalChunks,
              supersedeManifest: true,
              expectedEpoch: mismatchedEpoch,
            })
        );
        this.assertContextCurrent(ctx, 'manifestMismatch:post-supersede', false);
        if (supRes.ok && Number.isInteger(Number(supRes.fenceEpoch))) {
          return {
            success: false,
            supersededFenceEpoch: Number(supRes.fenceEpoch),
          };
        }
        return {
          success: false,
          phase: 'lease',
          statusCode: supRes.statusCode,
          code: supRes.code,
          retryAfterMs: supRes.retryAfterMs,
          error: `Same-device manifest supersession rejected: ${supRes.error || `HTTP ${supRes.statusCode}`}`,
        };
      } catch (supErr: any) {
        if (supErr instanceof StaleAuthContextError) {
          throw supErr;
        }
        return {
          success: false,
          phase: 'lease',
          statusCode: supErr?.code ?? supErr?.status ?? (supErr instanceof SyncTimeoutError ? 408 : undefined),
          code: supErr?.type ?? supErr?.code,
          retryAfterMs: parseRetryAfterMs(supErr) ?? undefined,
          error: `Same-device manifest supersession failed: ${supErr?.message || String(supErr)}`,
        };
      }
    }

    return {
      success: false,
      error: `Same-device lease manifest mismatch for ${projectId} r${targetRevision}; preserving pending upload for retry with a fresh lease.`,
    };
  }

  /**
   * Uploads a project snapshot with revision-based optimistic concurrency control.
   */
  public async uploadProjectSnapshot(
    project: ScriptProject,
    expectedEditVersion?: number,
    providedCtx?: SyncAuthContext
  ): Promise<{ success: boolean; conflict?: boolean; error?: string }> {
    const ctx = this.resolveActiveSyncContext(providedCtx, false);
    if (!ctx) {
      return { success: false, error: 'Verified cloud account required' };
    }
    const user = { id: ctx.userId };
    const provider = this.getSyncProviderForContext(ctx);

    const projectId = project.id;
    const localSyncState = this.dbManager.getSyncState(projectId);
    const expectedBaseRevision = localSyncState?.baseRevision || 0;
    const capturedEditVersion =
      typeof expectedEditVersion === 'number'
        ? expectedEditVersion
        : (localSyncState?.localEditVersion || 0);

    // 1. Retrieve current remote document to verify expected revision
    let remoteDoc: any = null;
    try {
      this.assertContextCurrent(ctx, 'upload:pre-getRow', false);
      remoteDoc = await this.executeRemoteWithTimeout(
        this.contextOpKey(ctx, `upload_get:${projectId}`),
        'upload:getRow',
        () => this.fetchRemoteProjectDoc(provider, user.id, projectId)
      );
      this.assertContextCurrent(ctx, 'upload:post-getRow', false);
    } catch (err: any) {
      if (err instanceof StaleAuthContextError) {
        throw err;
      }
      if (err?.code !== 404 && err?.status !== 404) {
        return {
          success: false,
          statusCode: err?.code ?? err?.status ?? (err instanceof SyncTimeoutError ? 408 : 0),
          retryAfterMs: parseRetryAfterMs(err) ?? undefined,
          error: `Failed to inspect remote project: ${err.message || String(err)}`,
        } as any;
      }
    }

    // 2. Check account isolation and concurrency conflict
    if (remoteDoc) {
      if (!this.isValidOwner(remoteDoc.ownerId, user.id)) {
        return {
          success: false,
          error: `Access denied: Remote project ${projectId} has missing, malformed, or mismatched ownerId.`,
        };
      }

      const remoteRevision = Number(remoteDoc.cloudRevision) || 1;
      const remoteIsArchived = Boolean(remoteDoc.isArchived);

      // If remote has been tombstoned / deleted
      if (remoteIsArchived && String(remoteDoc.description || '').includes('[DELETED]')) {
        // Record conflict: remote was deleted while local was edited
        const localSnapshot = createProjectSnapshot(project);
        this.recordAndNotifyConflict({
          projectId,
          localRevision: project.revision,
          remoteRevision,
          localSnapshotJson: JSON.stringify(localSnapshot),
          remoteSnapshotJson: JSON.stringify({ tombstone: true, remoteDoc }),
        });
        return { success: false, conflict: true, error: 'Project was deleted remotely.' };
      }

      // If remote revision has advanced beyond our local base revision
      if (remoteRevision > expectedBaseRevision) {
        // Offline-deferred reconciliation: before classifying remoteRevision === expectedBaseRevision + 1
        // as a conflict, check if the remote head matches the exact snapshot we were trying to publish.
        const candidateRevision = expectedBaseRevision + 1;
        if (remoteRevision === candidateRevision) {
          const candidateSnapshot = createProjectSnapshot({ ...project, revision: candidateRevision });
          const candidateChunks = chunkSnapshot(candidateSnapshot, DEFAULT_CHUNK_SIZE);
          const ack = await this.verifyAndAcknowledgeCommittedRevision({
            ctx,
            userId: user.id,
            projectId,
            remoteDoc,
            targetRevision: candidateRevision,
            expectedChecksum: candidateSnapshot.checksum,
            expectedTotalChunks: candidateChunks.length,
            capturedEditVersion,
            nowIso: new Date().toISOString(),
          });
          if (ack.matched) {
            return { success: true };
          }
          if (ack.networkError || ack.incompleteMetadata) {
            return {
              success: false,
              phase: 'reconcile',
              error: ack.error || 'Offline-deferred reconciliation could not verify remote commit.',
            } as any;
          }
        }
        // Conflict detected!
        // Download remote snapshot to preserve both versions
        let remoteSnapshotJson = '';
        try {
          const remoteSnap = await this.fetchRemoteSnapshot(
            projectId,
            remoteRevision,
            {
              expectedChecksum: remoteDoc.headChecksum,
              expectedTotalChunks: remoteDoc.totalChunks,
              requireHeadMetadata: true,
            },
            ctx
          );
          remoteSnapshotJson = JSON.stringify(remoteSnap);
        } catch (fetchErr: any) {
          const errMsg = fetchErr?.message || String(fetchErr);
          const isIntegrityOrMetadataError =
            errMsg.includes('headChecksum') ||
            errMsg.includes('totalChunks') ||
            errMsg.includes('Chunk count mismatch') ||
            errMsg.includes('integrity') ||
            errMsg.includes('mismatch');
          if (isIntegrityOrMetadataError) {
            return {
              success: false,
              error: `Conflict detection aborted due to remote snapshot integrity error: ${errMsg}`,
            };
          }
          remoteSnapshotJson = JSON.stringify({ remoteRevision, error: 'Could not fetch remote content' });
        }

        const localSnapshot = createProjectSnapshot(project);
        this.recordAndNotifyConflict({
          projectId,
          localRevision: project.revision,
          remoteRevision,
          localSnapshotJson: JSON.stringify(localSnapshot),
          remoteSnapshotJson,
        });

        this.dbManager.setSyncState({
          projectId,
          cloudRevision: localSyncState?.cloudRevision || 0,
          baseRevision: expectedBaseRevision,
          lastSyncedAt: localSyncState?.lastSyncedAt || null,
          syncStatus: 'conflict',
          remoteRevision,
          remoteUpdatedAt: remoteDoc.contentUpdatedAt || null,
          remoteChecksum: remoteDoc.checksum || null,
        });

        return {
          success: false,
          conflict: true,
          error: `Remote project has newer revision (${remoteRevision} > base ${expectedBaseRevision})`,
        };
      }
    }

    // 3. Prepare and validate snapshot
    const targetRevision = remoteDoc ? Number(remoteDoc.cloudRevision) + 1 : expectedBaseRevision + 1;
    const snapshotProject: ScriptProject = {
      ...project,
      revision: targetRevision,
    };
    const snapshot = createProjectSnapshot(snapshotProject);
    const chunks = chunkSnapshot(snapshot, DEFAULT_CHUNK_SIZE);

    // 4. Acquire authoritative commit lease bound to manifest via server-side commit-gatekeeper
    // Never write directly to sync_state from the client.
    // For Cloudflare, an expired lease during chunk upload (409 stale_fence_epoch) triggers
    // remote head re-verification and at most one bounded lease reacquisition + chunk re-upload.
    const nowIso = new Date().toISOString();
    let fenceEpoch = 1;
    let leaseToken: string | undefined;
    const MAX_LEASE_REACQUISITIONS = provider.providerId === 'cloudflare' ? 1 : 0;

    for (let leaseAttempt = 0; leaseAttempt <= MAX_LEASE_REACQUISITIONS; leaseAttempt++) {
      let shouldReacquireLease = false;

      try {
        this.assertContextCurrent(ctx, 'upload:pre-acquire_lease', false);
        const leaseRes = await this.executeRemoteWithTimeout(
          this.contextOpKey(ctx, `lease:${projectId}:r${targetRevision}:a${leaseAttempt}`),
          'upload:acquire_lease',
          () =>
            provider.acquireLease({
              ownerId: user.id,
              projectId,
              deviceId: this.deviceId,
              expectedBaseRevision,
              targetRevision,
              headChecksum: snapshot.checksum,
              totalChunks: chunks.length,
            })
        );

        if (leaseRes.ok) {
          fenceEpoch = Number(leaseRes.fenceEpoch) || 1;
          leaseToken = leaseRes.leaseToken;
        } else if (leaseRes.statusCode === 409) {
          const code = leaseRes.code;
          if (code === 'manifest_mismatch') {
            const mmRes = await this.handleManifestMismatch({
              ctx,
              userId: user.id,
              project,
              expectedBaseRevision,
              targetRevision,
              expectedChecksum: snapshot.checksum,
              expectedTotalChunks: chunks.length,
              capturedEditVersion,
              nowIso,
              localSyncState,
              mismatchedEpoch: Number(leaseRes.fenceEpoch),
              allowSupersede: true,
            });
            if (mmRes.supersededFenceEpoch) {
              fenceEpoch = mmRes.supersededFenceEpoch;
            } else {
              return {
                success: mmRes.success,
                conflict: mmRes.conflict,
                phase: mmRes.phase,
                statusCode: mmRes.statusCode,
                code: mmRes.code,
                retryAfterMs: mmRes.retryAfterMs,
                error: mmRes.error,
              } as any;
            }
          } else {
            let remoteSnapshotJson = '';
            let remoteChecksum: string | null = null;
            try {
              const remoteSnap = await this.fetchRemoteSnapshot(projectId, targetRevision, undefined, ctx);
              if (verifySnapshotIntegrity(remoteSnap).valid) {
                remoteSnapshotJson = JSON.stringify(remoteSnap);
                remoteChecksum = remoteSnap.checksum;
              }
            } catch {
              remoteSnapshotJson = JSON.stringify({
                remoteRevision: targetRevision,
                error: leaseRes.error || 'Concurrent revision reserved or committed by another device',
              });
            }

            const localSnapshot = createProjectSnapshot(project);
            this.recordAndNotifyConflict({
              projectId,
              localRevision: project.revision,
              remoteRevision: targetRevision,
              localSnapshotJson: JSON.stringify(localSnapshot),
              remoteSnapshotJson,
            });

            this.dbManager.setSyncState({
              projectId,
              cloudRevision: localSyncState?.cloudRevision || expectedBaseRevision,
              baseRevision: expectedBaseRevision,
              lastSyncedAt: localSyncState?.lastSyncedAt || null,
              syncStatus: 'conflict',
              remoteRevision: targetRevision,
              remoteUpdatedAt: nowIso,
              remoteChecksum,
            });

            return {
              success: false,
              conflict: true,
              error:
                code === 'lease_held_by_other_device'
                  ? `Concurrent commit conflict: revision ${targetRevision} is already reserved by another device`
                  : `Concurrent commit conflict: ${leaseRes.error || code || 'revision conflict'}`,
            };
          }
        } else {
          return {
            success: false,
            phase: 'lease',
            statusCode: leaseRes.statusCode,
            code: leaseRes.code,
            retryAfterMs: leaseRes.retryAfterMs,
            error: `Failed to acquire commit lease: ${leaseRes.error || `HTTP ${leaseRes.statusCode}`}`,
          } as any;
        }
      } catch (leaseErr: any) {
        if (leaseErr instanceof StaleAuthContextError) {
          throw leaseErr;
        }
        return {
          success: false,
          phase: 'lease',
          statusCode: leaseErr?.code ?? leaseErr?.status ?? (leaseErr instanceof SyncTimeoutError ? 408 : undefined),
          code: leaseErr?.type ?? leaseErr?.code,
          retryAfterMs: parseRetryAfterMs(leaseErr) ?? undefined,
          error: `Failed to reserve commit slot: ${leaseErr?.message || String(leaseErr)}`,
        } as any;
      }

      // 4.5 Upload snapshot chunks sequentially via commit-gatekeeper upload_chunks (max 25 per batch)
      // Only the holder of the active manifest-bound lease reaches this step; no direct project_chunks writes.
      try {
        const totalChunks = chunks.length;
        for (let offset = 0; offset < totalChunks; offset += MAX_UPLOAD_CHUNKS_PER_BATCH) {
          const batch = chunks.slice(offset, offset + MAX_UPLOAD_CHUNKS_PER_BATCH);
          this.assertContextCurrent(ctx, 'upload:pre-upload_chunks', false);
          const batchRes = await this.executeRemoteWithTimeout(
            this.contextOpKey(ctx, `chunks:${projectId}:r${targetRevision}:f${fenceEpoch}:${offset}`),
            'upload:upload_chunks',
            () =>
              provider.uploadChunks({
                ownerId: user.id,
                projectId,
                deviceId: this.deviceId,
                expectedBaseRevision,
                targetRevision,
                fenceEpoch,
                leaseToken,
                headChecksum: snapshot.checksum,
                totalChunks,
                chunks: batch.map((chunk) => ({
                  chunkIndex: chunk.chunkIndex,
                  chunkData: chunk.chunkData,
                  checksum: chunk.checksum,
                  totalChunks: chunk.totalChunks,
                })),
              })
          );

          if (!batchRes.ok) {
            const code = batchRes.code;
            if (batchRes.statusCode === 409 && code === 'manifest_mismatch') {
              const mmRes = await this.handleManifestMismatch({
                ctx,
                userId: user.id,
                project,
                expectedBaseRevision,
                targetRevision,
                expectedChecksum: snapshot.checksum,
                expectedTotalChunks: chunks.length,
                capturedEditVersion,
                nowIso,
                localSyncState,
                allowSupersede: false,
              });
              return {
                success: mmRes.success,
                conflict: mmRes.conflict,
                phase: mmRes.phase,
                statusCode: mmRes.statusCode,
                code: mmRes.code,
                retryAfterMs: mmRes.retryAfterMs,
                error: mmRes.error,
              } as any;
            }

            if (batchRes.statusCode === 409 && code === 'stale_fence_epoch' && provider.providerId === 'cloudflare') {
              this.assertContextCurrent(ctx, 'upload:pre-lease-recheck', false);
              let latestRemoteDoc: any = null;
              try {
                latestRemoteDoc = await this.executeRemoteWithTimeout(
                  this.contextOpKey(ctx, `recheck:${projectId}:a${leaseAttempt}`),
                  'upload:recheckHead',
                  () => this.fetchRemoteProjectDoc(provider, user.id, projectId)
                );
              } catch (recheckErr: any) {
                if (recheckErr instanceof StaleAuthContextError) {
                  throw recheckErr;
                }
                if (recheckErr?.code !== 404 && recheckErr?.status !== 404) {
                  return {
                    success: false,
                    phase: 'upload_chunks',
                    statusCode: 409,
                    code: 'stale_fence_epoch',
                    retryAfterMs: batchRes.retryAfterMs,
                    error: `Failed to verify remote head after lease expiry: ${recheckErr?.message || String(recheckErr)}`,
                  } as any;
                }
              }

              if (latestRemoteDoc && this.isRemoteTombstoneDoc(latestRemoteDoc)) {
                const localSnapshot = createProjectSnapshot(project);
                this.recordAndNotifyConflict({
                  projectId,
                  localRevision: project.revision,
                  remoteRevision: Number(latestRemoteDoc.cloudRevision) || targetRevision,
                  localSnapshotJson: JSON.stringify(localSnapshot),
                  remoteSnapshotJson: JSON.stringify({
                    remoteRevision: Number(latestRemoteDoc.cloudRevision) || targetRevision,
                    error: 'Remote project was deleted while uploading snapshot chunks',
                  }),
                });
                this.dbManager.setSyncState({
                  projectId,
                  cloudRevision: localSyncState?.cloudRevision || expectedBaseRevision,
                  baseRevision: expectedBaseRevision,
                  lastSyncedAt: localSyncState?.lastSyncedAt || null,
                  syncStatus: 'conflict',
                  remoteRevision: Number(latestRemoteDoc.cloudRevision) || targetRevision,
                  remoteUpdatedAt: nowIso,
                  remoteChecksum: null,
                });
                return {
                  success: false,
                  conflict: true,
                  phase: 'upload_chunks',
                  statusCode: 409,
                  code: 'project_deleted',
                  error: 'Remote project was deleted while uploading snapshot chunks',
                } as any;
              }

              if (latestRemoteDoc && Number(latestRemoteDoc.cloudRevision) > expectedBaseRevision) {
                const actualRemoteRev = Number(latestRemoteDoc.cloudRevision);
                const localSnapshot = createProjectSnapshot(project);
                this.recordAndNotifyConflict({
                  projectId,
                  localRevision: project.revision,
                  remoteRevision: actualRemoteRev,
                  localSnapshotJson: JSON.stringify(localSnapshot),
                  remoteSnapshotJson: JSON.stringify({
                    remoteRevision: actualRemoteRev,
                    error: `Remote project advanced to revision ${actualRemoteRev} during chunk upload`,
                  }),
                });
                this.dbManager.setSyncState({
                  projectId,
                  cloudRevision: actualRemoteRev,
                  baseRevision: expectedBaseRevision,
                  lastSyncedAt: localSyncState?.lastSyncedAt || null,
                  syncStatus: 'conflict',
                  remoteRevision: actualRemoteRev,
                  remoteUpdatedAt: latestRemoteDoc.$updatedAt || nowIso,
                  remoteChecksum: latestRemoteDoc.headChecksum || null,
                });
                return {
                  success: false,
                  conflict: true,
                  phase: 'upload_chunks',
                  statusCode: 409,
                  code: 'stale_base_revision',
                  error: `Remote project has newer revision (${actualRemoteRev} > base ${expectedBaseRevision})`,
                } as any;
              }

              if (leaseAttempt < MAX_LEASE_REACQUISITIONS) {
                shouldReacquireLease = true;
                break;
              }

              return {
                success: false,
                phase: 'upload_chunks',
                statusCode: 409,
                code: 'stale_fence_epoch',
                retryAfterMs: batchRes.retryAfterMs,
                error: 'Failed to upload snapshot chunks: commit lease expired after reacquisition retry',
              } as any;
            }

            const isConflict =
              batchRes.statusCode === 409 &&
              (code === 'stale_fence_epoch' ||
                code === 'already_published' ||
                code === 'stale_base_revision');

            if (isConflict) {
              const localSnapshot = createProjectSnapshot(project);
              this.recordAndNotifyConflict({
                projectId,
                localRevision: project.revision,
                remoteRevision: targetRevision,
                localSnapshotJson: JSON.stringify(localSnapshot),
                remoteSnapshotJson: JSON.stringify({
                  remoteRevision: targetRevision,
                  error: batchRes.error || code || 'Lease superseded during chunk upload',
                }),
              });
              this.dbManager.setSyncState({
                projectId,
                cloudRevision: localSyncState?.cloudRevision || expectedBaseRevision,
                baseRevision: expectedBaseRevision,
                lastSyncedAt: localSyncState?.lastSyncedAt || null,
                syncStatus: 'conflict',
                remoteRevision: targetRevision,
                remoteUpdatedAt: nowIso,
                remoteChecksum: null,
              });
            }

            return {
              success: false,
              phase: 'upload_chunks',
              statusCode: batchRes.statusCode,
              code: batchRes.code,
              retryAfterMs: batchRes.retryAfterMs,
              conflict: isConflict || undefined,
              error: `Failed to upload snapshot chunks: ${batchRes.error || `HTTP ${batchRes.statusCode}`}`,
            } as any;
          }
        }
      } catch (chunkErr: any) {
        if (chunkErr instanceof StaleAuthContextError) {
          throw chunkErr;
        }
        return {
          success: false,
          phase: 'upload_chunks',
          statusCode: chunkErr?.code ?? chunkErr?.status ?? (chunkErr instanceof SyncTimeoutError ? 408 : undefined),
          code: chunkErr?.type ?? chunkErr?.code,
          retryAfterMs: parseRetryAfterMs(chunkErr) ?? undefined,
          error: `Failed to upload snapshot chunks: ${chunkErr.message || String(chunkErr)}`,
        } as any;
      }

      if (!shouldReacquireLease) {
        break;
      }
    }

    // 5. Authoritative fenced publication via commit-gatekeeper Function
    // Atomically seals the epoch, updates/creates projects head, and updates server sync_state.
    try {
      this.assertContextCurrent(ctx, 'upload:pre-publish_commit', false);
      const pubRes = await this.executeRemoteWithTimeout(
        this.contextOpKey(ctx, `publish:${projectId}:r${targetRevision}:f${fenceEpoch}`),
        'upload:publish',
        () =>
          provider.publishRevision({
            ownerId: user.id,
            projectId,
            deviceId: this.deviceId,
            expectedBaseRevision,
            targetRevision,
            fenceEpoch,
            leaseToken,
            headChecksum: snapshot.checksum,
            totalChunks: chunks.length,
            title: project.title,
            description: project.metadata?.basedOn || project.metadata?.author || '',
            contentUpdatedAt: nowIso,
            isArchived: false,
          })
      );

      if (!pubRes.ok) {
        const pubCode = pubRes.code;
        if (pubRes.statusCode === 409 && pubCode === 'manifest_mismatch') {
          const mmRes = await this.handleManifestMismatch({
            ctx,
            userId: user.id,
            project,
            expectedBaseRevision,
            targetRevision,
            expectedChecksum: snapshot.checksum,
            expectedTotalChunks: chunks.length,
            capturedEditVersion,
            nowIso,
            localSyncState,
            allowSupersede: false,
          });
          return {
            success: mmRes.success,
            conflict: mmRes.conflict,
            error: mmRes.error,
          };
        }

        const isConflict =
          pubRes.statusCode === 409 &&
          (pubCode === 'stale_fence_epoch' ||
            pubCode === 'stale_base_revision' ||
            pubCode === 'already_published');
        if (isConflict) {
          const localSnapshot = createProjectSnapshot(project);
          this.recordAndNotifyConflict({
            projectId,
            localRevision: project.revision,
            remoteRevision: targetRevision,
            localSnapshotJson: JSON.stringify(localSnapshot),
            remoteSnapshotJson: JSON.stringify({ remoteRevision: targetRevision, error: pubRes.error }),
          });
          this.dbManager.setSyncState({
            projectId,
            cloudRevision: localSyncState?.cloudRevision || expectedBaseRevision,
            baseRevision: expectedBaseRevision,
            lastSyncedAt: localSyncState?.lastSyncedAt || null,
            syncStatus: 'conflict',
            remoteRevision: targetRevision,
            remoteUpdatedAt: nowIso,
            remoteChecksum: null,
          });
          return {
            success: false,
            conflict: true,
            error: `Gatekeeper publication rejected: ${pubRes.error || `HTTP ${pubRes.statusCode}`}`,
          };
        }

        if (this.isAmbiguousPublishFailure(pubRes)) {
          return await this.reconcileAmbiguousPublish({
            ctx,
            userId: user.id,
            project,
            expectedBaseRevision,
            targetRevision,
            expectedChecksum: snapshot.checksum,
            expectedTotalChunks: chunks.length,
            capturedEditVersion,
            nowIso,
            localSyncState,
          });
        }

        return {
          success: false,
          phase: 'publish',
          statusCode: pubRes.statusCode,
          code: pubRes.code,
          retryAfterMs: pubRes.retryAfterMs,
          error: `Gatekeeper publication rejected: ${pubRes.error || `HTTP ${pubRes.statusCode}`}`,
        } as any;
      }
    } catch (pubErr: any) {
      if (pubErr instanceof StaleAuthContextError) {
        throw pubErr;
      }
      if (this.isAmbiguousPublishFailure(undefined, pubErr)) {
        return await this.reconcileAmbiguousPublish({
          ctx,
          userId: user.id,
          project,
          expectedBaseRevision,
          targetRevision,
          expectedChecksum: snapshot.checksum,
          expectedTotalChunks: chunks.length,
          capturedEditVersion,
          nowIso,
          localSyncState,
        });
      }
      return {
        success: false,
        phase: 'publish',
        statusCode: pubErr?.code ?? pubErr?.status ?? (pubErr instanceof SyncTimeoutError ? 408 : undefined),
        code: pubErr?.type ?? pubErr?.code,
        retryAfterMs: parseRetryAfterMs(pubErr) ?? undefined,
        error: `Gatekeeper publication failed: ${pubErr?.message || String(pubErr)}`,
      } as any;
    }

    // 6. Update local SQLite database & sync state without clobbering newer edits made during upload
    this.assertContextCurrent(ctx, 'upload:pre-markUploadCommitted', false);
    this.dbManager.markUploadCommitted(projectId, targetRevision, nowIso, capturedEditVersion);

    return { success: true };
  }

  /**
   * Downloads remote snapshot and applies it safely to local SQLite.
   */
  public async downloadProjectSnapshot(
    projectId: string,
    providedCtx?: SyncAuthContext
  ): Promise<{ success: boolean; code?: 'stale_local_version' | 'owner_mismatch'; error?: string }> {
    const ctx = this.resolveActiveSyncContext(providedCtx, false);
    if (!ctx) {
      return { success: false, error: 'Verified cloud account required' };
    }
    const provider = this.getSyncProviderForContext(ctx);

    // Capture local edit generation and sync state before starting any remote network I/O
    const capturedSyncState = this.dbManager.getSyncState(projectId);
    const capturedEditVersion = capturedSyncState?.localEditVersion ?? 0;
    if (capturedSyncState?.syncStatus === 'pending_upload') {
      return {
        success: false,
        code: 'stale_local_version',
        error: `Skipped remote download for ${projectId}: local project has pending edits.`,
      };
    }

    try {
      this.assertContextCurrent(ctx, 'download:pre-getRow', false);
      const remoteDoc = await this.executeRemoteWithTimeout(
        this.contextOpKey(ctx, `download_get:${projectId}`),
        'download:getRow',
        () => this.fetchRemoteProjectDoc(provider, ctx.userId, projectId)
      );
      this.assertContextCurrent(ctx, 'download:post-getRow', false);
      if (!this.isValidOwner(remoteDoc.ownerId, ctx.userId)) {
        return {
          success: false,
          error: `Access denied: Remote project ${projectId} has missing, malformed, or mismatched ownerId.`,
        };
      }

      const remoteRevision = Number(remoteDoc.cloudRevision) || 1;

      // Download chunks and strictly verify against remote head metadata
      const snapshot = await this.fetchRemoteSnapshot(
        projectId,
        remoteRevision,
        {
          expectedChecksum: remoteDoc.headChecksum,
          expectedTotalChunks: remoteDoc.totalChunks,
          requireHeadMetadata: true,
        },
        ctx
      );
      this.assertContextCurrent(ctx, 'download:post-fetchRemoteSnapshot', false);

      // Verify integrity before touching local database
      const integrity = verifySnapshotIntegrity(snapshot);
      if (!integrity.valid) {
        throw new Error(`Downloaded snapshot integrity failed: ${integrity.error}`);
      }

      // Atomically save project and clean sync state only if local project was not edited during fetch
      this.assertContextCurrent(ctx, 'download:pre-applyRemoteProjectSnapshot', false);
      const applyRes = this.dbManager.applyRemoteProjectSnapshot(
        snapshot.project,
        {
          projectId,
          ownerId: ctx.userId,
          cloudRevision: remoteRevision,
          baseRevision: remoteRevision,
          lastSyncedAt: new Date().toISOString(),
          syncStatus: 'clean',
          lastError: null,
        },
        {
          expectedLocalEditVersion: capturedEditVersion,
          rejectPendingUpload: true,
          expectedOwnerId: ctx.userId,
        }
      );

      if (!applyRes.applied) {
        return {
          success: false,
          code: applyRes.reason,
          error: `Remote snapshot for ${projectId} rejected as stale: local project was edited during download.`,
        };
      }

      return { success: true };
    } catch (err: any) {
      if (err instanceof StaleAuthContextError) {
        return {
          success: false,
          error: `Failed to download project ${projectId}: ${err.message || String(err)}`,
        };
      }
      const classified = classifySyncError(err, { phase: 'download' });
      if (classified.disposition === 'auth_required') {
        this.triggerAuthRecovery(ctx);
      }
      return {
        success: false,
        statusCode: classified.httpStatus || undefined,
        code: classified.code || undefined,
        error: `Failed to download project ${projectId}: ${err.message || String(err)}`,
      } as any;
    }
  }

  /**
   * Helper to fetch all chunks and assemble ProjectSnapshot
   */
  public async fetchRemoteSnapshot(
    projectId: string,
    revision: number,
    options?: {
      expectedChecksum?: unknown;
      expectedTotalChunks?: unknown;
      requireHeadMetadata?: boolean;
    },
    providedCtx?: SyncAuthContext
  ): Promise<ProjectSnapshot> {
    let validatedChecksum: string | undefined;
    let validatedTotalChunks: number | undefined;

    if (options?.requireHeadMetadata || options?.expectedChecksum !== undefined) {
      const rawChecksum = options?.expectedChecksum;
      if (typeof rawChecksum !== 'string' || !/^[a-f0-9]{64}$/i.test(rawChecksum.trim())) {
        throw new Error(
          `Remote project metadata invalid for ${projectId} r${revision}: missing or invalid headChecksum`
        );
      }
      validatedChecksum = rawChecksum.trim();
    }

    if (options?.requireHeadMetadata || options?.expectedTotalChunks !== undefined) {
      const rawTotal = options?.expectedTotalChunks;
      const parsedTotal =
        typeof rawTotal === 'number'
          ? rawTotal
          : typeof rawTotal === 'string' && rawTotal.trim().length > 0
            ? Number(rawTotal)
            : NaN;
      if (!Number.isInteger(parsedTotal) || parsedTotal < 1) {
        throw new Error(
          `Remote project metadata invalid for ${projectId} r${revision}: missing or invalid totalChunks`
        );
      }
      validatedTotalChunks = parsedTotal;
    }

    const ctx = this.resolveActiveSyncContext(providedCtx, false);
    if (!ctx) {
      throw new Error(`Security validation failed: authenticated user required to fetch chunks for ${projectId} r${revision}`);
    }
    const provider = this.getSyncProviderForContext(ctx);

    this.assertContextCurrent(ctx, 'fetchRemoteSnapshot:pre-listRows', false);
    const dlRes = await this.executeRemoteWithTimeout(
      this.contextOpKey(ctx, `chunks_list:${projectId}:${revision}`),
      'fetchRemoteSnapshot:listRows',
      () =>
        provider.downloadRevisionChunks({
          ownerId: ctx.userId,
          projectId,
          cloudRevision: revision,
          expectedTotalChunks: validatedTotalChunks,
        })
    );
    this.assertContextCurrent(ctx, 'fetchRemoteSnapshot:post-listRows', false);
    const rawChunks = dlRes.chunks;

    if (rawChunks.length === 0) {
      throw new Error(`No snapshot chunks found for project ${projectId} r${revision}`);
    }

    if (validatedTotalChunks !== undefined && rawChunks.length !== validatedTotalChunks) {
      throw new Error(
        `Chunk count mismatch for project ${projectId} r${revision}: expected ${validatedTotalChunks}, received ${rawChunks.length}`
      );
    }

    const chunks: ProjectChunk[] = rawChunks.map((doc) => {
      if (!this.isValidOwner(doc.ownerId, ctx.userId)) {
        throw new Error(`Security validation failed: chunk owner (${doc.ownerId}) is missing, invalid, or does not match authenticated user (${ctx.userId})`);
      }
      return {
        projectId: doc.projectId,
        cloudRevision: Number(doc.cloudRevision),
        chunkIndex: Number(doc.chunkIndex),
        totalChunks: Number(doc.totalChunks),
        chunkData: doc.chunkData,
        checksum: doc.checksum,
        ownerId: doc.ownerId,
      };
    });

    if (validatedTotalChunks !== undefined && chunks[0].totalChunks !== validatedTotalChunks) {
      throw new Error(
        `Chunk metadata totalChunks mismatch for project ${projectId} r${revision}: expected ${validatedTotalChunks}, got ${chunks[0].totalChunks}`
      );
    }

    const assembled = assembleSnapshotFromChunks(chunks);

    if (validatedChecksum && assembled.checksum !== validatedChecksum) {
      throw new Error(
        `Snapshot headChecksum mismatch for project ${projectId} r${revision}: expected ${validatedChecksum}, got ${assembled.checksum}`
      );
    }

    return assembled;
  }

  /**
   * Polls remote project list to pull newer revisions into local database
   */
  public async syncRemoteUpdates(providedCtx?: SyncAuthContext): Promise<{ pulled: number; conflicts: number; errors: string[] }> {
    const ctx = this.resolveActiveSyncContext(providedCtx, false);
    if (!ctx) {
      return { pulled: 0, conflicts: 0, errors: [] };
    }
    const tables = this.getTablesForContext(ctx);

    let pulled = 0;
    let conflicts = 0;
    const errors: string[] = [];

    // List all projects owned by user (cursor-paginated past 100 rows)
    const remoteDocs = await this.listAllOwnedRemoteProjects(tables, ctx, 'syncRemoteUpdates');

    for (const remoteDoc of remoteDocs) {
      const projectId = remoteDoc.$id;
      const remoteRevision = Number(remoteDoc.cloudRevision) || 1;
      const remoteIsArchived = Boolean(remoteDoc.isArchived);
      const isDeleted = remoteIsArchived && String(remoteDoc.description || '').includes('[DELETED]');

      const localProject = this.dbManager.getProject(projectId);
      const localSyncState = this.dbManager.getSyncState(projectId);
      const baseRev = localSyncState?.baseRevision || 0;

      // Case 1: Remote was deleted
      if (isDeleted) {
        if (localProject) {
          // If local has not been edited since base revision
          if (localSyncState?.syncStatus === 'clean') {
            this.assertContextCurrent(ctx, 'syncRemoteUpdates:pre-deleteProject', false);
            this.dbManager.deleteProject(projectId, ctx.userId);
            pulled++;
          } else {
            // Local has pending edits -> conflict
            this.recordAndNotifyConflict({
              projectId,
              localRevision: localProject.revision,
              remoteRevision,
              localSnapshotJson: JSON.stringify(createProjectSnapshot(localProject)),
              remoteSnapshotJson: JSON.stringify({ tombstone: true, remoteDoc }),
            });
            conflicts++;
          }
        }
        continue;
      }

      // Case 2: New remote project not present locally
      if (!localProject && !this.dbManager.isTombstoned(projectId)) {
        try {
          const downloadRes = await this.downloadProjectSnapshot(projectId, ctx);
          if (downloadRes.success) {
            pulled++;
          } else if (downloadRes.code !== 'stale_local_version') {
            errors.push(downloadRes.error || `Download failed for ${projectId}`);
          }
        } catch (dErr: any) {
          if (dErr instanceof StaleAuthContextError || !this.isContextCurrent(ctx)) {
            throw dErr;
          }
          errors.push(dErr.message || String(dErr));
        }
        continue;
      }

      // Case 3: Both exist and remote revision has advanced
      if (localProject && remoteRevision > baseRev) {
        // If local has no pending edits (status === 'clean'), pull directly
        if (localSyncState?.syncStatus === 'clean') {
          try {
            const downloadRes = await this.downloadProjectSnapshot(projectId, ctx);
            if (downloadRes.success) {
              pulled++;
            } else if (downloadRes.code !== 'stale_local_version') {
              errors.push(downloadRes.error || `Download failed for ${projectId}`);
            }
          } catch (dErr: any) {
            if (dErr instanceof StaleAuthContextError || !this.isContextCurrent(ctx)) {
              throw dErr;
            }
            errors.push(dErr.message || String(dErr));
          }
        } else {
          // Local has unsynced changes AND remote revision advanced: CONFLICT!
          try {
            const remoteSnap = await this.fetchRemoteSnapshot(
              projectId,
              remoteRevision,
              {
                expectedChecksum: remoteDoc.headChecksum,
                expectedTotalChunks: remoteDoc.totalChunks,
                requireHeadMetadata: true,
              },
              ctx
            );
            this.recordAndNotifyConflict({
              projectId,
              localRevision: localProject.revision,
              remoteRevision,
              localSnapshotJson: JSON.stringify(createProjectSnapshot(localProject)),
              remoteSnapshotJson: JSON.stringify(remoteSnap),
            });
            conflicts++;
            this.dbManager.setSyncState({
              projectId,
              cloudRevision: localSyncState?.cloudRevision || 0,
              baseRevision: baseRev,
              lastSyncedAt: localSyncState?.lastSyncedAt || null,
              syncStatus: 'conflict',
              remoteRevision,
              remoteUpdatedAt: remoteDoc.contentUpdatedAt || null,
              remoteChecksum: remoteDoc.checksum || null,
            });
          } catch (cErr: any) {
            errors.push(`Conflict detection failed for ${projectId}: ${cErr.message || String(cErr)}`);
          }
        }
      }
    }

    return { pulled, conflicts, errors };
  }

  /**
   * Deletes remote project via the authoritative commit-gatekeeper delete_project action.
   * Never mutates projects or sync_state directly from the client.
   */
  public async deleteRemoteProject(
    projectId: string,
    providedCtx?: SyncAuthContext
  ): Promise<{
    success: boolean;
    staleConflict?: boolean;
    alreadyBlocked?: boolean;
    skipped?: boolean;
    currentHeadRevision?: number;
    error?: string;
  }> {
    const ctx = this.resolveActiveSyncContext(providedCtx, false);
    if (!ctx) {
      return { success: false, error: 'Verified cloud account required' };
    }

    const tomb = this.dbManager.getTombstone(projectId);
    // Quarantine unowned legacy tombstones (ownerId === null) and never submit them automatically
    if (!tomb || !tomb.ownerId || tomb.syncStatus === 'quarantined') {
      return {
        success: false,
        skipped: true,
        error: `Quarantined unowned tombstone for ${projectId}: manual recovery required.`,
      };
    }

    if (tomb.ownerId !== ctx.userId) {
      return {
        success: false,
        skipped: true,
        error: `Skipped remote deletion for ${projectId}: tombstone belongs to another account.`,
      };
    }

    if (tomb.syncStatus === 'conflict_blocked') {
      return {
        success: false,
        alreadyBlocked: true,
        error: `Remote deletion for ${projectId} is blocked by an unresolved stale-base conflict.`,
      };
    }

    if (tomb.syncedToCloud || tomb.syncStatus === 'synced') {
      return { success: true };
    }

    const expectedBaseRevision = tomb.baseRevision ?? 0;
    const provider = this.getSyncProviderForContext(ctx);
    this.assertContextCurrent(ctx, 'deleteRemoteProject:pre-execute', false);
    const delRes = await this.executeRemoteWithTimeout(
      this.contextOpKey(ctx, `delete:${projectId}:b${expectedBaseRevision}`),
      'deleteRemoteProject:execute',
      () =>
        provider.deleteProject({
          ownerId: ctx.userId,
          projectId,
          deviceId: this.deviceId,
          expectedBaseRevision,
        })
    );
    this.assertContextCurrent(ctx, 'deleteRemoteProject:post-execute', false);

    if (delRes.ok || delRes.statusCode === 404) {
      return { success: true };
    }

    if (delRes.statusCode === 409 && delRes.code === 'stale_base_revision') {
      const currentHeadRevision = Number(delRes.currentHeadRevision) || expectedBaseRevision + 1;
      const errMsg =
        delRes.error ||
        `Cannot delete remote project ${projectId}: cloud head advanced to revision ${currentHeadRevision} (local tombstone base ${expectedBaseRevision}).`;

      this.assertContextCurrent(ctx, 'deleteRemoteProject:pre-conflictRecord', false);
      this.dbManager.markTombstoneConflictBlocked(projectId);

      const conflictId = this.dbManager.recordConflict({
        id: `del_conflict_${projectId}`,
        projectId,
        ownerId: ctx.userId,
        localRevision: expectedBaseRevision,
        remoteRevision: currentHeadRevision,
        localSnapshotJson: JSON.stringify({
          tombstone: true,
          baseRevision: expectedBaseRevision,
          deletedAt: tomb.deletedAt || new Date().toISOString(),
        }),
        remoteSnapshotJson: JSON.stringify({
          remoteRevision: currentHeadRevision,
          error: errMsg,
        }),
      });
      const conflict = this.dbManager.getConflict(conflictId);
      if (conflict && this.onConflict) {
        this.onConflict(conflict);
      }

      return {
        success: false,
        staleConflict: true,
        currentHeadRevision,
        error: errMsg,
      };
    }

    const errObj: any = new Error(delRes.error || `Gatekeeper delete_project failed with HTTP ${delRes.statusCode}`);
    errObj.statusCode = delRes.statusCode;
    if (delRes.code) errObj.code = delRes.code;
    const retryAfter = parseRetryAfterMs(delRes);
    if (retryAfter) errObj.retryAfterMs = retryAfter;
    throw errObj;
  }

  /**
   * Evaluates comparison between local SQLite projects and Appwrite cloud projects.
   */
  public async getInitialSyncComparison(): Promise<InitialSyncOverview> {
    const ctx = this.resolveActiveSyncContext(undefined, false);
    if (!ctx) {
      throw new Error('Initial sync comparison requires an active verified cloud session.');
    }
    const tables = this.getTablesForContext(ctx);

    const localProjects = this.dbManager.listProjects(ctx.userId);
    const localMap = new Map<string, any>(localProjects.map((p) => [p.id, p]));

    const remoteRows = await this.listAllOwnedRemoteProjects(tables, ctx, 'initialSync');
    const activeRemoteRows = remoteRows.filter((d: any) => !this.isRemoteTombstoneDoc(d));
    const remoteMap = new Map<string, any>(activeRemoteRows.map((d: any) => [d.$id, d]));

    const allProjectIds = new Set<string>([...localMap.keys(), ...remoteMap.keys()]);
    const items: InitialSyncComparisonItem[] = [];

    let localOnlyCount = 0;
    let cloudOnlyCount = 0;
    let inSyncCount = 0;
    let conflictedCount = 0;

    for (const id of allProjectIds) {
      const local = localMap.get(id);
      const remote = remoteMap.get(id);

      if (local && !remote) {
        localOnlyCount++;
        items.push({
          projectId: id,
          title: local.title,
          category: 'local_only',
          localRevision: local.revision,
          localUpdatedAt: local.updatedAt,
        });
      } else if (!local && remote) {
        cloudOnlyCount++;
        items.push({
          projectId: id,
          title: remote.title,
          category: 'cloud_only',
          cloudRevision: Number(remote.cloudRevision) || 1,
          cloudUpdatedAt: remote.contentUpdatedAt,
          isArchived: Boolean(remote.isArchived),
        });
      } else if (local && remote) {
        const localRev = Number(local.revision) || 1;
        const cloudRev = Number(remote.cloudRevision) || 1;
        const localSyncState = this.dbManager.getSyncState(id);
        const baseRev = localSyncState?.baseRevision || 0;

        if (localRev === cloudRev && localSyncState?.syncStatus === 'clean') {
          inSyncCount++;
          items.push({
            projectId: id,
            title: local.title,
            category: 'both_in_sync',
            localRevision: localRev,
            cloudRevision: cloudRev,
            localUpdatedAt: local.updatedAt,
            cloudUpdatedAt: remote.contentUpdatedAt,
          });
        } else if (cloudRev > baseRev && localSyncState?.syncStatus !== 'clean') {
          conflictedCount++;
          items.push({
            projectId: id,
            title: local.title,
            category: 'both_diverged',
            localRevision: localRev,
            cloudRevision: cloudRev,
            localUpdatedAt: local.updatedAt,
            cloudUpdatedAt: remote.contentUpdatedAt,
          });
        } else if (localRev > cloudRev) {
          items.push({
            projectId: id,
            title: local.title,
            category: 'both_local_ahead',
            localRevision: localRev,
            cloudRevision: cloudRev,
            localUpdatedAt: local.updatedAt,
            cloudUpdatedAt: remote.contentUpdatedAt,
          });
        } else {
          items.push({
            projectId: id,
            title: local.title,
            category: 'both_cloud_ahead',
            localRevision: localRev,
            cloudRevision: cloudRev,
            localUpdatedAt: local.updatedAt,
            cloudUpdatedAt: remote.contentUpdatedAt,
          });
        }
      }
    }

    return {
      localOnlyCount,
      cloudOnlyCount,
      inSyncCount,
      conflictedCount,
      items,
    };
  }

  /**
   * Reconciles unowned (owner_id IS NULL) local-only projects created while signed out
   * with the newly authenticated account. Uploads each unowned local project, verifies
   * transfer, and claims local ownership only after upload/reconciliation succeeds.
   */
  private async reconcileInitialLocalProjects(
    ctx: SyncAuthContext,
    pullSucceededWithoutErrors: boolean
  ): Promise<{ uploaded: number; errors: string[] }> {
    const initialSyncKey = `initial_sync_completed:${ctx.userId}`;
    const unownedSummaries = this.dbManager.listProjects(null);
    let uploaded = 0;
    const errors: string[] = [];

    for (const summary of unownedSummaries) {
      if (!this.isContextCurrent(ctx)) {
        return { uploaded, errors };
      }
      const proj = this.dbManager.getProject(summary.id, null);
      if (!proj) {
        continue;
      }
      try {
        const res = await this.uploadProjectSnapshot(proj, undefined, ctx);
        if (!this.isContextCurrent(ctx)) {
          return { uploaded, errors };
        }
        if (res.success) {
          this.dbManager.claimProjectOwnership(proj.id, ctx.userId);
          uploaded++;
        } else if (res.conflict) {
          // Cloud already has a document with this ID for this user; claim ownership so conflict is visible
          this.dbManager.claimProjectOwnership(proj.id, ctx.userId);
        } else {
          errors.push(res.error || `Failed to upload ${proj.title}`);
        }
      } catch (err: any) {
        if (err instanceof StaleAuthContextError || !this.isContextCurrent(ctx)) {
          return { uploaded, errors };
        }
        errors.push(err?.message || `Failed to upload ${proj.title}`);
      }
    }

    if (errors.length === 0 && pullSucceededWithoutErrors && this.isContextCurrent(ctx)) {
      this.dbManager.setPreference(initialSyncKey, new Date().toISOString());
    }

    return { uploaded, errors };
  }

  /**
   * Executes initial synchronization options selected by the user.
   */
  public async performInitialSync(options: {
    uploadLocalIds?: string[];
    downloadCloudIds?: string[];
  }): Promise<{ uploaded: number; downloaded: number; errors: string[] }> {
    const ctx = this.resolveActiveSyncContext(undefined, false);
    if (!ctx) {
      return { uploaded: 0, downloaded: 0, errors: ['Verified cloud account required'] };
    }

    let uploaded = 0;
    let downloaded = 0;
    const errors: string[] = [];

    if (Array.isArray(options.uploadLocalIds)) {
      for (const id of options.uploadLocalIds) {
        if (!this.isContextCurrent(ctx, false)) {
          errors.push('Authentication state changed during initial sync');
          return { uploaded, downloaded, errors };
        }
        const proj = this.dbManager.getProject(id, ctx.userId);
        if (proj) {
          const res = await this.uploadProjectSnapshot(proj, undefined, ctx);
          if (!this.isContextCurrent(ctx, false)) {
            errors.push('Authentication state changed during initial sync');
            return { uploaded, downloaded, errors };
          }
          if (res.success) {
            if (this.dbManager.getProjectOwner(id) === null) {
              this.dbManager.claimProjectOwnership(id, ctx.userId);
            }
            uploaded++;
          } else if (res.conflict) {
            if (this.dbManager.getProjectOwner(id) === null) {
              this.dbManager.claimProjectOwnership(id, ctx.userId);
            }
            errors.push(res.error || `Conflict detected for ${proj.title}`);
          } else {
            errors.push(res.error || `Failed to upload ${proj.title}`);
          }
        }
      }
    }

    if (Array.isArray(options.downloadCloudIds)) {
      for (const id of options.downloadCloudIds) {
        if (!this.isContextCurrent(ctx, false)) {
          errors.push('Authentication state changed during initial sync');
          return { uploaded, downloaded, errors };
        }
        const res = await this.downloadProjectSnapshot(id, ctx);
        if (!this.isContextCurrent(ctx, false)) {
          errors.push('Authentication state changed during initial sync');
          return { uploaded, downloaded, errors };
        }
        if (res.success) {
          downloaded++;
        } else {
          errors.push(res.error || `Failed to download project ${id}`);
        }
      }
    }

    if (errors.length === 0 && this.isContextCurrent(ctx, false)) {
      this.dbManager.setPreference(`initial_sync_completed:${ctx.userId}`, new Date().toISOString());
      this.lastSyncedAt = new Date().toISOString();
    }
    this.notifyStatus();

    return { uploaded, downloaded, errors };
  }

  /**
   * Resolves a recorded conflict according to the user's explicit choice.
   */
  public async resolveConflict(
    conflictId: string,
    choice: ConflictResolutionChoice
  ): Promise<{ success: boolean; queuedForUpload?: boolean; code?: 'stale_local_version' | 'owner_mismatch'; error?: string }> {
    const conflict = this.dbManager.getConflict(conflictId);
    if (!conflict) {
      return { success: false, error: 'Conflict record not found.' };
    }
    if (conflict.resolvedAt) {
      return { success: true };
    }
    const ctx = this.resolveActiveSyncContext(undefined, false);
    const currentUser = this.cloudManager.getCurrentUser();
    const localActorId =
      typeof this.cloudManager.getLocalActorId === 'function'
        ? this.cloudManager.getLocalActorId()
        : null;
    const currentUserId = ctx?.userId ?? currentUser?.id ?? localActorId ?? null;
    if (conflict.ownerId && currentUserId !== conflict.ownerId) {
      return {
        success: false,
        code: 'owner_mismatch',
        error: 'Cannot resolve conflict belonging to another account.',
      };
    }

    const capturedSyncState = this.dbManager.getSyncState(conflict.projectId);
    const capturedEditVersion = capturedSyncState?.localEditVersion ?? 0;

    try {
      let parsedLocal: any = null;
      try {
        parsedLocal = JSON.parse(conflict.localSnapshotJson);
      } catch {
        parsedLocal = null;
      }

      const localSnapshot: (ProjectSnapshot & { tombstone?: boolean }) | null = parsedLocal;
      let remoteSnapshot: (ProjectSnapshot & { note?: string; error?: string }) | null = null;
      try {
        remoteSnapshot = JSON.parse(conflict.remoteSnapshotJson);
      } catch {
        remoteSnapshot = null;
      }
      let resolvedRemoteRevision = conflict.remoteRevision;

      /**
       * Recovers the authoritative local ScriptProject from:
       * 1) `parsedLocal.project` (standard ProjectSnapshot wrapper)
       * 2) `parsedLocal` directly (legacy/pre-deletion `recovery_` bare ScriptProject format)
       * 3) Live SQLite `projects` + `drafts` tables if conflict snapshot JSON is missing or corrupted
       */
      const recoverLocalProject = (): ScriptProject | null => {
        if (parsedLocal && typeof parsedLocal === 'object') {
          if (parsedLocal.project && typeof parsedLocal.project === 'object') {
            try {
              return validateScriptProject(parsedLocal.project);
            } catch {
              // Fall through to authoritative DB lookup
            }
          }
          if (typeof parsedLocal.schemaVersion === 'number' && Array.isArray(parsedLocal.drafts)) {
            try {
              return validateScriptProject(parsedLocal);
            } catch {
              // Fall through to authoritative DB lookup
            }
          }
        }
        const liveProject = this.dbManager.getProject(conflict.projectId, currentUserId);
        if (liveProject) {
          try {
            return validateScriptProject(liveProject);
          } catch {
            return null;
          }
        }
        return null;
      };

      // Explicit tombstone-aware conflict resolution before normal project conflict logic
      if (localSnapshot?.tombstone) {
        const user = this.cloudManager.getCurrentUser();
        const tomb = this.dbManager.getTombstone(conflict.projectId);
        if (tomb?.ownerId && user?.id && tomb.ownerId !== user.id) {
          return {
            success: false,
            error: 'Cannot resolve tombstone conflict belonging to another account.',
          };
        }

        if (choice === 'save_duplicate') {
          return {
            success: false,
            error: 'Cannot save a duplicate copy of a deleted project.',
          };
        }

        if (choice === 'keep_remote') {
          if (!ctx || !user || !user.emailVerification) {
            return { success: false, error: 'Verified cloud account required to restore remote project.' };
          }
          this.assertContextCurrent(ctx, 'resolveConflict:tombstoneKeepRemote:pre-getRow', false);
          const provider = this.getSyncProviderForContext(ctx);
          const remoteDoc = await this.executeRemoteWithTimeout(
            this.contextOpKey(ctx, `resolve_tomb_get:${conflict.projectId}`),
            'resolveConflict:getRow',
            () => this.fetchRemoteProjectDoc(provider, user.id, conflict.projectId)
          );
          this.assertContextCurrent(ctx, 'resolveConflict:tombstoneKeepRemote:post-getRow', false);
          if (!this.isValidOwner(remoteDoc.ownerId, user.id)) {
            return { success: false, error: `Access denied: Remote project ${conflict.projectId} has missing, malformed, or mismatched ownerId.` };
          }
          const remoteRev = Number(remoteDoc.cloudRevision) || conflict.remoteRevision;
          const verifiedRemote = await this.fetchRemoteSnapshot(
            conflict.projectId,
            remoteRev,
            {
              expectedChecksum: remoteDoc.headChecksum,
              expectedTotalChunks: remoteDoc.totalChunks,
              requireHeadMetadata: true,
            },
            ctx
          );
          this.assertContextCurrent(ctx, 'resolveConflict:tombstoneKeepRemote:post-fetch', false);
          const integrity = verifySnapshotIntegrity(verifiedRemote);
          if (!integrity.valid) {
            return { success: false, error: `Remote snapshot integrity failed: ${integrity.error}` };
          }

          this.assertContextCurrent(ctx, 'resolveConflict:tombstoneKeepRemote:pre-apply', false);
          this.dbManager.resolveTombstoneKeepRemote(conflictId, verifiedRemote.project, {
            projectId: conflict.projectId,
            cloudRevision: remoteRev,
            baseRevision: remoteRev,
            lastSyncedAt: new Date().toISOString(),
            syncStatus: 'clean',
            lastError: null,
          });
          this.notifyStatus();
          return { success: true };
        }

        if (choice === 'keep_local') {
          this.dbManager.resolveTombstoneKeepLocal(
            conflictId,
            conflict.projectId,
            conflict.remoteRevision
          );
          if (this.isEnabled()) {
            this.scheduleDebouncedSync(500);
          }
          this.notifyStatus();
          return { success: true };
        }
      }

      if (choice === 'keep_local') {
        const localProject = recoverLocalProject();
        if (!localProject) {
          return {
            success: false,
            error:
              'Local project data could not be recovered from the conflict record or local database.',
          };
        }
        // Increment local edit revision and rebase cloud baseRevision to remoteRevision
        const nextRevision = Math.max(conflict.localRevision, localProject.revision || 1, conflict.remoteRevision) + 1;
        const updatedLocal = { ...localProject, revision: nextRevision };
        const { localEditVersion } = this.dbManager.resolveConflictKeepLocalAtomic({
          conflictId,
          project: updatedLocal,
          remoteRevision: conflict.remoteRevision,
          ownerId: currentUserId,
          fallbackLastSyncedAt: capturedSyncState?.lastSyncedAt || null,
        });

        if (!ctx) {
          this.notifyStatus();
          return { success: true, queuedForUpload: true };
        }

        // Attempt immediate upload using the active authenticated context; if offline or transiently failing,
        // the local resolution and pending queue entry remain safely persisted for background retry.
        try {
          const uploadRes = await this.uploadProjectSnapshot(
            updatedLocal,
            localEditVersion,
            ctx
          );
          if (!this.isContextCurrent(ctx, false)) {
            return { success: true, queuedForUpload: true };
          }
          if (uploadRes.success) {
            if (currentUserId) {
              const pendingForProject = this.dbManager
                .getPendingSyncQueue(100, currentUserId)
                .filter((q) => q.projectId === conflict.projectId && q.operation === 'upload');
              for (const q of pendingForProject) {
                this.dbManager.removeSyncQueueItem(q.id);
              }
            }
            this.notifyStatus();
            return { success: true };
          }
          if ((uploadRes as any).conflict) {
            this.notifyStatus();
            return {
              success: false,
              error:
                uploadRes.error === 'Project was deleted remotely.'
                  ? 'This project was deleted in the cloud. Use "Save Separate Duplicate Copy" to keep your local version as a new project.'
                  : uploadRes.error || 'A newer cloud conflict was detected while publishing.',
            };
          }
          this.notifyStatus();
          return { success: true, queuedForUpload: true };
        } catch (uploadErr: any) {
          if (uploadErr instanceof StaleAuthContextError || !this.isContextCurrent(ctx, false)) {
            return { success: true, queuedForUpload: true };
          }
          this.notifyStatus();
          return { success: true, queuedForUpload: true };
        }
      } else if (choice === 'keep_remote') {
        let remoteDeletedInCloud = false;
        if (!remoteSnapshot?.project) {
          // If this is a pre-deletion recovery record or cached remote-tombstone conflict,
          // we can check cloud if online, or accept the deletion if offline/tombstoned.
          const isLocalTombstone = this.dbManager.isTombstoned(conflict.projectId);
          const isCachedTombstone = Boolean((remoteSnapshot as any)?.tombstone);
          if (!ctx) {
            if ((isLocalTombstone && remoteSnapshot?.note) || isCachedTombstone) {
              remoteDeletedInCloud = true;
            } else {
              return {
                success: false,
                error: 'Verified cloud account required to download the latest cloud version.',
              };
            }
          } else {
            this.assertContextCurrent(ctx, 'resolveConflict:keepRemote:pre-getRow', false);
            const provider = this.getSyncProviderForContext(ctx);
            try {
              const remoteDoc = await this.executeRemoteWithTimeout(
                this.contextOpKey(ctx, `resolve_get:${conflict.projectId}`),
                'resolveConflict:getRow',
                () => this.fetchRemoteProjectDoc(provider, currentUserId, conflict.projectId)
              );
              this.assertContextCurrent(ctx, 'resolveConflict:keepRemote:post-getRow', false);
              if (remoteDoc.isArchived && String(remoteDoc.description || '').includes('[DELETED]')) {
                remoteDeletedInCloud = true;
              } else {
                resolvedRemoteRevision = Number(remoteDoc.cloudRevision) || conflict.remoteRevision;
                remoteSnapshot = await this.fetchRemoteSnapshot(
                  conflict.projectId,
                  resolvedRemoteRevision,
                  {
                    expectedChecksum: remoteDoc.headChecksum,
                    expectedTotalChunks: remoteDoc.totalChunks,
                    requireHeadMetadata: true,
                  },
                  ctx
                );
                this.assertContextCurrent(ctx, 'resolveConflict:keepRemote:post-fetch', false);
              }
            } catch (getErr: any) {
              if ((getErr?.code === 404 || getErr?.status === 404) && (isLocalTombstone || remoteSnapshot?.note)) {
                remoteDeletedInCloud = true;
              } else {
                throw getErr;
              }
            }
          }
        } else if (ctx) {
          this.assertContextCurrent(ctx, 'resolveConflict:keepRemote:pre-apply', false);
        } else if (!currentUserId || currentUserId !== conflict.ownerId) {
          return { success: false, error: 'Verified cloud account required' };
        }

        if (remoteDeletedInCloud) {
          if (currentUserId) {
            this.dbManager.deleteProject(conflict.projectId, currentUserId);
          }
          this.dbManager.resolveConflict(conflictId, 'keep_remote', currentUserId);
          this.notifyStatus();
          return { success: true };
        }

        if (!remoteSnapshot?.project) {
          return { success: false, error: 'Cloud snapshot is missing or unavailable.' };
        }
        const remoteIntegrity = verifySnapshotIntegrity(remoteSnapshot);
        if (!remoteIntegrity.valid) {
          return { success: false, error: `Cloud snapshot integrity check failed: ${remoteIntegrity.error}` };
        }

        // Atomically overwrite local project with remote snapshot and mark conflict resolved
        if (ctx) {
          this.assertContextCurrent(ctx, 'resolveConflict:keepRemote:pre-apply', false);
        }
        const applyRes = this.dbManager.resolveConflictKeepRemoteAtomic({
          conflictId,
          remoteProject: remoteSnapshot.project,
          syncState: {
            projectId: conflict.projectId,
            ownerId: currentUserId,
            cloudRevision: resolvedRemoteRevision,
            baseRevision: resolvedRemoteRevision,
            lastSyncedAt: new Date().toISOString(),
            syncStatus: 'clean',
            lastError: null,
          },
          expectedLocalEditVersion: capturedEditVersion,
          expectedOwnerId: currentUserId,
        });
        if (!applyRes.applied) {
          return {
            success: false,
            code: applyRes.reason,
            error:
              applyRes.reason === 'owner_mismatch'
                ? 'Cannot apply remote conflict resolution: project ownership mismatch.'
                : 'Cannot apply remote conflict resolution: local project was edited concurrently.',
          };
        }
      } else if (choice === 'save_duplicate') {
        const localProject = recoverLocalProject();
        if (!localProject) {
          return {
            success: false,
            error:
              'Local project data could not be recovered from the conflict record or local database.',
          };
        }

        let skipOriginalUpdate = false;
        if (!remoteSnapshot?.project) {
          const isLocalTombstone = this.dbManager.isTombstoned(conflict.projectId);
          const isCachedTombstone = Boolean((remoteSnapshot as any)?.tombstone);
          if (!ctx) {
            if ((isLocalTombstone && remoteSnapshot?.note) || isCachedTombstone) {
              skipOriginalUpdate = true;
            } else {
              return {
                success: false,
                error: 'Verified cloud account required to download the latest cloud version.',
              };
            }
          } else {
            this.assertContextCurrent(ctx, 'resolveConflict:saveDuplicate:pre-getRow', false);
            const provider = this.getSyncProviderForContext(ctx);
            try {
              const remoteDoc = await this.executeRemoteWithTimeout(
                this.contextOpKey(ctx, `resolve_dup_get:${conflict.projectId}`),
                'resolveConflict:getRow',
                () => this.fetchRemoteProjectDoc(provider, currentUserId, conflict.projectId)
              );
              this.assertContextCurrent(ctx, 'resolveConflict:saveDuplicate:post-getRow', false);
              if (remoteDoc.isArchived && String(remoteDoc.description || '').includes('[DELETED]')) {
                skipOriginalUpdate = true;
              } else {
                resolvedRemoteRevision = Number(remoteDoc.cloudRevision) || conflict.remoteRevision;
                remoteSnapshot = await this.fetchRemoteSnapshot(
                  conflict.projectId,
                  resolvedRemoteRevision,
                  {
                    expectedChecksum: remoteDoc.headChecksum,
                    expectedTotalChunks: remoteDoc.totalChunks,
                    requireHeadMetadata: true,
                  },
                  ctx
                );
                this.assertContextCurrent(ctx, 'resolveConflict:saveDuplicate:post-fetch', false);
              }
            } catch (getErr: any) {
              if ((getErr?.code === 404 || getErr?.status === 404) && (isLocalTombstone || remoteSnapshot?.note)) {
                skipOriginalUpdate = true;
              } else {
                throw getErr;
              }
            }
          }
        } else if (ctx) {
          this.assertContextCurrent(ctx, 'resolveConflict:saveDuplicate:pre-apply', false);
        } else if (!currentUserId || currentUserId !== conflict.ownerId) {
          return { success: false, error: 'Verified cloud account required' };
        }

        if (!skipOriginalUpdate) {
          if (!remoteSnapshot?.project) {
            return { success: false, error: 'Cloud snapshot is missing or unavailable.' };
          }
          const remoteIntegrity = verifySnapshotIntegrity(remoteSnapshot);
          if (!remoteIntegrity.valid) {
            return { success: false, error: `Cloud snapshot integrity check failed: ${remoteIntegrity.error}` };
          }
        }

        // Deterministic duplicate IDs prevent duplicate project creation on retries
        const duplicateId =
          'proj_dup_' + crypto.createHash('sha256').update(conflictId).digest('hex').slice(0, 12);
        const duplicateTitle = `${localProject.title || 'Screenplay'} (Conflict Copy)`;

        const idMap = new Map<string, string>();
        for (const d of localProject.drafts) {
          const newDraftId =
            'draft_dup_' +
            crypto
              .createHash('sha256')
              .update(`${conflictId}:${d.id}`)
              .digest('hex')
              .slice(0, 12);
          idMap.set(d.id, newDraftId);
        }

        const now = new Date().toISOString();
        const duplicateDrafts = localProject.drafts.map((d) => ({
          ...d,
          id: idMap.get(d.id)!,
          sourceDraftId: d.sourceDraftId ? idMap.get(d.sourceDraftId) ?? d.sourceDraftId : undefined,
          createdAt: d.createdAt || now,
          modifiedAt: d.modifiedAt || now,
        }));

        const forkedProject: ScriptProject = {
          ...localProject,
          id: duplicateId,
          title: duplicateTitle,
          drafts: duplicateDrafts,
          activeDraftId: idMap.get(localProject.activeDraftId) || duplicateDrafts[0]?.id || 'main',
          revision: 1,
          lastSavedRevision: 1,
        };

        if (ctx) {
          this.assertContextCurrent(ctx, 'resolveConflict:saveDuplicate:pre-apply', false);
        }
        const applyRes = this.dbManager.resolveConflictSaveDuplicateAtomic({
          conflictId,
          forkedProject,
          remoteProject: skipOriginalUpdate ? null : remoteSnapshot!.project,
          originalProjectId: conflict.projectId,
          skipOriginalUpdate,
          syncState: {
            projectId: conflict.projectId,
            ownerId: currentUserId,
            cloudRevision: resolvedRemoteRevision,
            baseRevision: resolvedRemoteRevision,
            lastSyncedAt: new Date().toISOString(),
            syncStatus: 'clean',
            lastError: null,
          },
          expectedLocalEditVersion: capturedEditVersion,
          expectedOwnerId: currentUserId,
        });

        if (!applyRes.applied) {
          return {
            success: false,
            code: applyRes.reason,
            error:
              applyRes.reason === 'owner_mismatch'
                ? 'Cannot apply duplicate conflict resolution: project ownership mismatch.'
                : 'Cannot apply duplicate conflict resolution: local project was edited concurrently.',
          };
        }

        // If sync is enabled, enqueue upload for the new duplicate project
        if (this.isEnabled() && ctx) {
          this.scheduleDebouncedSync(1000);
        }
      }

      this.notifyStatus();
      return { success: true };
    } catch (err: any) {
      const rawMsg = err?.message || String(err);
      let friendly = rawMsg;
      if (err instanceof StaleAuthContextError) {
        friendly = `Your account session changed during conflict resolution (${rawMsg}).`;
      } else if (err instanceof SyncTimeoutError) {
        friendly = `Cloud request timed out while resolving conflict (${rawMsg}). Your local project and conflict record were preserved.`;
      } else if (/network|fetch|ECONN|ETIMEDOUT/i.test(rawMsg)) {
        friendly = `Network connection interrupted while resolving conflict (${rawMsg}). Your local project and conflict record were preserved.`;
      } else if (/401|session|unauthori/i.test(rawMsg)) {
        friendly = 'Your cloud session expired. Please sign in again and retry.';
      } else if (/lease|fence/i.test(rawMsg)) {
        friendly = `Cloud publication fence or lease expired (${rawMsg}). Please retry.`;
      } else if (/chunk|checksum|integrity/i.test(rawMsg)) {
        friendly = `Cloud snapshot verification failed (${rawMsg}). Your local work was preserved.`;
      }
      return {
        success: false,
        error: friendly,
      };
    }
  }
}
