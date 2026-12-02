export const CURRENT_SYNC_PROTOCOL_VERSION: number;
export const MIN_SUPPORTED_SYNC_PROTOCOL_VERSION: number;
export const MAX_SUPPORTED_SYNC_PROTOCOL_VERSION: number;
export function validateSyncProtocolVersion(payload: any): {
  ok: boolean;
  version?: number;
  status?: number;
  body?: any;
};
export function commitTokenRowId(projectId: string, targetRevision: number, epoch: number): string;
export function deviceSyncRowId(deviceId: string, projectId: string): string;
export function handleCommitGatekeeper(params: {
  req: { headers?: Record<string, string>; body?: any };
  res: { json: (data: any, code?: number) => any };
  tables: any;
  databaseId?: string;
  log?: (...args: any[]) => void;
  error?: (...args: any[]) => void;
}): Promise<any>;
