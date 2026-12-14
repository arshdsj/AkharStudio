import { createHash } from 'crypto';
import { AppwriteChunkRow, AppwriteProject } from './types';

export interface RevisionPayloadVerification {
  projectId: string;
  cloudRevision: number;
  chunkCount: number;
  chunkBytes: number;
  reconstructedProjectBytes: number;
  expectedChecksum: string;
  computedProjectChecksum: string;
  valid: boolean;
  error?: string;
}

export interface SnapshotPayloadVerificationReport {
  verifiedRevisionsCount: number;
  failedRevisionsCount: number;
  actualTotalChunkBytes: number;
  actualReconstructedProjectBytes: number;
  maxChunksInRevision: number;
  revisions: RevisionPayloadVerification[];
}

/**
 * Verifies every revision's chunkData payloads in bounded per-revision memory
 * using the exact D1ChunkStorage.ts contract: sha256(JSON.stringify(parsed.project)).
 * Never persists or logs chunkData or screenplay content.
 */
export function verifySnapshotPayloads(
  projects: AppwriteProject[],
  chunks: AppwriteChunkRow[]
): SnapshotPayloadVerificationReport {
  const grouped = new Map<string, AppwriteChunkRow[]>();
  let actualTotalChunkBytes = 0;

  for (const c of chunks) {
    actualTotalChunkBytes += Buffer.byteLength(c.chunkData || '', 'utf8');
    const key = `${c.projectId}:${c.cloudRevision}`;
    const arr = grouped.get(key) || [];
    arr.push(c);
    grouped.set(key, arr);
  }

  const projectMap = new Map(projects.map((p) => [p.$id, p]));
  const revisions: RevisionPayloadVerification[] = [];
  let actualReconstructedProjectBytes = 0;
  let maxChunksInRevision = 0;

  for (const [, list] of grouped.entries()) {
    list.sort((a, b) => a.chunkIndex - b.chunkIndex);
    const first = list[0];
    const projectId = first.projectId;
    const cloudRevision = first.cloudRevision;
    const expectedTotal = first.totalChunks;
    const expectedChecksum = (first.checksum || '').toLowerCase();
    const chunkBytes = list.reduce((acc, c) => acc + Buffer.byteLength(c.chunkData || '', 'utf8'), 0);

    if (list.length > maxChunksInRevision) {
      maxChunksInRevision = list.length;
    }

    let orderOk = list.length === expectedTotal && /^[0-9a-f]{64}$/.test(expectedChecksum);
    for (let i = 0; i < list.length; i++) {
      if (
        list[i].chunkIndex !== i ||
        list[i].totalChunks !== expectedTotal ||
        (list[i].checksum || '').toLowerCase() !== expectedChecksum
      ) {
        orderOk = false;
        break;
      }
    }

    if (!orderOk) {
      revisions.push({
        projectId,
        cloudRevision,
        chunkCount: list.length,
        chunkBytes,
        reconstructedProjectBytes: 0,
        expectedChecksum,
        computedProjectChecksum: '',
        valid: false,
        error: `Chunk ordering/count/checksum inconsistency (found ${list.length}, expected ${expectedTotal}).`,
      });
      continue;
    }

    let parsed: { projectId?: unknown; revision?: unknown; checksum?: unknown; project?: unknown };
    try {
      const assembled = list.map((c) => c.chunkData).join('');
      parsed = JSON.parse(assembled);
    } catch {
      revisions.push({
        projectId,
        cloudRevision,
        chunkCount: list.length,
        chunkBytes,
        reconstructedProjectBytes: 0,
        expectedChecksum,
        computedProjectChecksum: '',
        valid: false,
        error: 'Assembled chunks do not form valid JSON.',
      });
      continue;
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.projectId !== projectId ||
      Number(parsed.revision) !== cloudRevision ||
      typeof parsed.checksum !== 'string' ||
      parsed.checksum.toLowerCase() !== expectedChecksum ||
      !parsed.project ||
      typeof parsed.project !== 'object'
    ) {
      revisions.push({
        projectId,
        cloudRevision,
        chunkCount: list.length,
        chunkBytes,
        reconstructedProjectBytes: 0,
        expectedChecksum,
        computedProjectChecksum: '',
        valid: false,
        error: 'Assembled snapshot metadata does not match projectId, revision, or checksum.',
      });
      continue;
    }

    const projectJson = JSON.stringify(parsed.project);
    const reconstructedProjectBytes = Buffer.byteLength(projectJson, 'utf8');
    actualReconstructedProjectBytes += reconstructedProjectBytes;
    const computedProjectChecksum = createHash('sha256').update(projectJson).digest('hex');

    const parent = projectMap.get(projectId);
    const headMismatch =
      parent &&
      parent.cloudRevision === cloudRevision &&
      parent.headChecksum &&
      parent.headChecksum.toLowerCase() !== computedProjectChecksum;

    const valid = computedProjectChecksum === expectedChecksum && !headMismatch;
    revisions.push({
      projectId,
      cloudRevision,
      chunkCount: list.length,
      chunkBytes,
      reconstructedProjectBytes,
      expectedChecksum,
      computedProjectChecksum,
      valid,
      error: valid
        ? undefined
        : headMismatch
          ? 'Reconstructed head checksum mismatches projects.headChecksum.'
          : 'Reconstructed sha256(JSON.stringify(parsed.project)) mismatches chunk checksum.',
    });
  }

  return {
    verifiedRevisionsCount: revisions.filter((r) => r.valid).length,
    failedRevisionsCount: revisions.filter((r) => !r.valid).length,
    actualTotalChunkBytes,
    actualReconstructedProjectBytes,
    maxChunksInRevision,
    revisions,
  };
}
