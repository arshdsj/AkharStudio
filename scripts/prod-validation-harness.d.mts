export const PROD_PROJECT_ID: string;
export const PROD_DATABASE_ID: string;
export const PROD_TEST_NAMESPACE_PREFIX: string;
export const MAX_APPWRITE_ID_LENGTH: number;
export const DEFAULT_LOCK_PATH: string;

export type ExecutionMode = 'read-only' | 'smoke-readonly' | 'mutating';

export interface RunLedgerResourceEntry {
  tableId: string;
  rowId: string;
  projectId: string;
  ownerId: string;
  runId: string;
  status: 'registered' | 'cleaned';
  registeredAt?: string;
  cleanedAt?: string;
}

export interface RunLedger {
  version: number;
  runId: string;
  databaseId: string;
  allowedOwnerIds: string[];
  createdAt: string;
  resources: RunLedgerResourceEntry[];
}

export interface CleanupReportEntry {
  tableId: string;
  rowId: string;
  projectId: string;
  outcome: 'already_cleaned' | 'refused' | 'already_404' | 'deleted' | 'error';
  reason?: string;
}

export interface CleanupReport {
  runId: string;
  databaseId: string;
  totalRegistered: number;
  deletedCount: number;
  already404Count: number;
  refusedCount: number;
  errorCount: number;
  incomplete: boolean;
  generatedAt: string;
  entries: CleanupReportEntry[];
}

export function resolveExecutionMode(env?: Record<string, string | undefined>): ExecutionMode;
export function generateRunId(now?: Date, randomHex?: string): string;
export function computeRunTag(runId: string): string;
export function buildTestProjectId(runId: string, caseSlug: string): string;
export function assertTestProjectNamespace(projectId: string, expectedRunId?: string): boolean;
export function acquireRunLock(
  lockPath: string | undefined,
  runId: string
): { lockPath: string; runId: string; pid: number };
export function releaseRunLock(
  lockPath: string | undefined,
  runId: string
): { released: boolean; reason?: string };
export function createRunLedger(options: {
  ledgerDir: string;
  runId: string;
  databaseId?: string;
  allowedOwnerIds?: string[];
}): { ledger: RunLedger; ledgerPath: string };
export function loadRunLedger(ledgerPath: string): RunLedger;
export function registerResource(
  ledger: RunLedger,
  ledgerPath: string,
  entry: {
    tableId: string;
    rowId: string;
    projectId: string;
    ownerId: string;
  }
): { ledger: RunLedger; duplicate: boolean; entry: RunLedgerResourceEntry };
export function validateSequentialRevisionPayload(payload: {
  expectedBaseRevision: number;
  targetRevision: number;
}): boolean;
export function validateLeaseRequestPayload(payload: Record<string, any>): boolean;
export function buildSnapshotEnvelope(options: {
  projectId: string;
  revision: number;
  project: Record<string, any>;
}): {
  headChecksum: string;
  envelope: {
    projectId: string;
    revision: number;
    project: Record<string, any>;
    checksum: string;
  };
  chunkData: string;
};
export function redactSecrets(input: unknown, extraSecrets?: Array<string | undefined>): string;
export function cleanupRegisteredResources(options: {
  tables: {
    getRow: (params: { databaseId: string; tableId: string; rowId: string }) => Promise<any>;
    deleteRow: (params: { databaseId: string; tableId: string; rowId: string }) => Promise<any>;
  };
  databaseId?: string;
  ledger: RunLedger;
  ledgerPath?: string;
  extraSecrets?: Array<string | undefined>;
}): Promise<CleanupReport>;
