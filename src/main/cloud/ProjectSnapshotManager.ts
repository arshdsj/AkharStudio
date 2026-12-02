/**
 * ProjectSnapshotManager.ts - Screenplay Project Snapshot Serialization, Chunking, & Verification
 * Baseline: Phase 4 Single-User Cloud Synchronisation
 *
 * Implements canonical JSON serialization with strict NFC Gurmukhi normalization,
 * SHA-256 integrity validation, byte-bounded chunking for Appwrite TablesDB,
 * and deterministic reassembly with atomic verification.
 */

import crypto from 'crypto';
import { ScriptProject } from '../../types/screenplay';
import { validateScriptProject } from '../../core/model/ProjectModel';

export interface ProjectSnapshot {
  schemaVersion: number;
  projectId: string;
  title: string;
  revision: number;
  project: ScriptProject;
  checksum: string; // SHA-256 of canonical JSON payload
  byteSize: number;
  exportedAt: string;
}

export interface ProjectChunk {
  projectId: string;
  cloudRevision: number;
  chunkIndex: number;
  totalChunks: number;
  chunkData: string;
  checksum: string; // SHA-256 of complete reconstructed snapshot
  ownerId?: string;
}

/**
 * Standard chunk size for Appwrite string attributes.
 * 32 KB (32,768 characters) is well within MariaDB/Appwrite row limits (65,535 bytes).
 */
export const DEFAULT_CHUNK_SIZE = 32768;

/**
 * Recursively normalizes all strings in an object tree to Unicode NFC.
 * Critical for Gurmukhi screenplay text and cross-platform consistency.
 */
function normalizeNFC(obj: any): any {
  if (typeof obj === 'string') {
    return obj.normalize('NFC');
  }
  if (Array.isArray(obj)) {
    return obj.map(normalizeNFC);
  }
  if (obj !== null && typeof obj === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = normalizeNFC(v);
    }
    return out;
  }
  return obj;
}

/**
 * Serializes a ScriptProject into a validated ProjectSnapshot with SHA-256 checksum.
 */
export function createProjectSnapshot(project: ScriptProject): ProjectSnapshot {
  const validated = validateScriptProject(project);
  const normalized = normalizeNFC(validated) as ScriptProject;

  const jsonPayload = JSON.stringify(normalized);
  const checksum = crypto.createHash('sha256').update(jsonPayload, 'utf8').digest('hex');
  const byteSize = Buffer.byteLength(jsonPayload, 'utf8');

  return {
    schemaVersion: normalized.schemaVersion || 1,
    projectId: normalized.id,
    title: normalized.title,
    revision: normalized.revision || 1,
    project: normalized,
    checksum,
    byteSize,
    exportedAt: new Date().toISOString(),
  };
}

/**
 * Verifies that a ProjectSnapshot is structurally valid and its SHA-256 checksum matches its payload.
 */
export function verifySnapshotIntegrity(snapshot: ProjectSnapshot): { valid: boolean; error?: string } {
  if (!snapshot || typeof snapshot !== 'object') {
    return { valid: false, error: 'Snapshot must be a non-null object.' };
  }
  if (!snapshot.projectId || typeof snapshot.projectId !== 'string') {
    return { valid: false, error: 'Snapshot missing or invalid projectId.' };
  }
  if (typeof snapshot.revision !== 'number' || snapshot.revision < 1) {
    return { valid: false, error: 'Snapshot missing or invalid revision.' };
  }
  if (!snapshot.project || typeof snapshot.project !== 'object') {
    return { valid: false, error: 'Snapshot missing project payload.' };
  }
  if (!snapshot.checksum || typeof snapshot.checksum !== 'string' || snapshot.checksum.length !== 64) {
    return { valid: false, error: 'Snapshot missing or invalid SHA-256 checksum.' };
  }

  try {
    const jsonPayload = JSON.stringify(snapshot.project);
    const computedHash = crypto.createHash('sha256').update(jsonPayload, 'utf8').digest('hex');

    if (computedHash !== snapshot.checksum) {
      return {
        valid: false,
        error: `Snapshot integrity check failed: expected checksum ${snapshot.checksum}, computed ${computedHash}`,
      };
    }

    validateScriptProject(snapshot.project);
    return { valid: true };
  } catch (err) {
    return {
      valid: false,
      error: `Snapshot validation failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Splits a ProjectSnapshot into ordered chunks suitable for Appwrite TablesDB storage.
 * Chunk size is strictly measured in UTF-8 bytes (not JavaScript string characters)
 * and split along Unicode code point boundaries to prevent corruption of multi-byte Gurmukhi characters.
 */
export function chunkSnapshot(
  snapshot: ProjectSnapshot,
  maxChunkBytes: number = DEFAULT_CHUNK_SIZE,
  ownerId?: string
): ProjectChunk[] {
  const integrity = verifySnapshotIntegrity(snapshot);
  if (!integrity.valid) {
    throw new Error(`Cannot chunk invalid snapshot: ${integrity.error}`);
  }

  const rawJson = JSON.stringify(snapshot);
  const totalBytes = Buffer.byteLength(rawJson, 'utf8');

  // If payload is empty or single chunk fits
  if (totalBytes <= maxChunkBytes) {
    return [
      {
        projectId: snapshot.projectId,
        cloudRevision: snapshot.revision,
        chunkIndex: 0,
        totalChunks: 1,
        chunkData: rawJson,
        checksum: snapshot.checksum,
        ownerId,
      },
    ];
  }

  // Iterate through characters, grouping them into chunks whose UTF-8 byte length <= maxChunkBytes
  // Slicing code points ensures surrogate pairs and multi-byte sequences are never split
  const chunkStrings: string[] = [];
  let currentChunk = '';
  let currentByteLen = 0;

  for (let i = 0; i < rawJson.length; ) {
    const codePoint = rawJson.codePointAt(i);
    if (codePoint === undefined) break;

    // Code points > 0xffff use 2 UTF-16 code units (surrogate pair)
    const charLen = codePoint > 0xffff ? 2 : 1;
    const charStr = rawJson.slice(i, i + charLen);
    const charByteLen = Buffer.byteLength(charStr, 'utf8');

    if (currentByteLen + charByteLen > maxChunkBytes && currentChunk.length > 0) {
      chunkStrings.push(currentChunk);
      currentChunk = '';
      currentByteLen = 0;
    }

    currentChunk += charStr;
    currentByteLen += charByteLen;
    i += charLen;
  }

  if (currentChunk.length > 0) {
    chunkStrings.push(currentChunk);
  }

  const totalChunks = chunkStrings.length;
  return chunkStrings.map((chunkData, index) => ({
    projectId: snapshot.projectId,
    cloudRevision: snapshot.revision,
    chunkIndex: index,
    totalChunks,
    chunkData,
    checksum: snapshot.checksum,
    ownerId,
  }));
}

/**
 * Reassembles ordered chunks into a verified ProjectSnapshot.
 * Throws an error if any chunk is missing, duplicated, out-of-order, or if the reassembled SHA-256 does not match.
 */
export function assembleSnapshotFromChunks(chunks: ProjectChunk[]): ProjectSnapshot {
  if (!chunks || !Array.isArray(chunks) || chunks.length === 0) {
    throw new Error('Cannot assemble snapshot: No chunks provided.');
  }

  // Detect duplicate chunks
  const seenIndices = new Set<number>();
  for (const chunk of chunks) {
    if (seenIndices.has(chunk.chunkIndex)) {
      throw new Error(`Duplicate snapshot chunk at index ${chunk.chunkIndex} for project ${chunk.projectId}`);
    }
    seenIndices.add(chunk.chunkIndex);
  }

  // Group and sort by chunkIndex
  const sorted = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const totalExpected = sorted[0].totalChunks;
  const expectedChecksum = sorted[0].checksum;
  const projectId = sorted[0].projectId;
  const cloudRevision = sorted[0].cloudRevision;

  if (sorted.length !== totalExpected) {
    throw new Error(
      `Snapshot chunk count mismatch for project ${projectId} r${cloudRevision}: received ${sorted.length} chunks, expected ${totalExpected}`
    );
  }

  // Verify contiguous indices 0 .. totalExpected - 1
  for (let i = 0; i < totalExpected; i++) {
    const chunk = sorted[i];
    if (chunk.chunkIndex !== i) {
      throw new Error(`Missing snapshot chunk at index ${i} for project ${projectId} r${cloudRevision}`);
    }
    if (chunk.checksum !== expectedChecksum) {
      throw new Error(`Chunk checksum mismatch at index ${i} for project ${projectId} r${cloudRevision}`);
    }
    if (chunk.projectId !== projectId) {
      throw new Error(`Chunk projectId mismatch at index ${i}: expected ${projectId}, got ${chunk.projectId}`);
    }
    if (chunk.cloudRevision !== cloudRevision) {
      throw new Error(`Chunk revision mismatch at index ${i}: expected ${cloudRevision}, got ${chunk.cloudRevision}`);
    }
  }

  // Concatenate chunk payloads
  const fullJson = sorted.map((c) => c.chunkData).join('');

  let parsedSnapshot: ProjectSnapshot;
  try {
    parsedSnapshot = JSON.parse(fullJson);
  } catch (err) {
    throw new Error(`Failed to parse assembled snapshot JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  const integrity = verifySnapshotIntegrity(parsedSnapshot);
  if (!integrity.valid) {
    throw new Error(`Assembled snapshot integrity verification failed: ${integrity.error}`);
  }

  if (parsedSnapshot.projectId !== projectId) {
    throw new Error(`Assembled snapshot projectId mismatch: expected ${projectId}, got ${parsedSnapshot.projectId}`);
  }
  if (parsedSnapshot.revision !== cloudRevision) {
    throw new Error(`Assembled snapshot revision mismatch: expected ${cloudRevision}, got ${parsedSnapshot.revision}`);
  }

  return parsedSnapshot;
}
