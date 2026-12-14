import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { CheckpointStore, MigrationCheckpoint, MigrationTargetDb, TargetIdentity } from './types';

export class SqliteMigrationTarget implements MigrationTargetDb {
  public readonly identity: TargetIdentity;
  public readonly targetName: string;
  public readonly isProduction: boolean;
  private readonly db: Database.Database;

  constructor(
    db: Database.Database,
    identity: string | TargetIdentity = { targetName: 'local-sqlite-d1', environment: 'local' },
    isProductionFlag?: boolean
  ) {
    this.db = db;
    if (typeof identity === 'string') {
      this.identity = {
        targetName: identity,
        environment: isProductionFlag ? 'production' : 'local',
      };
    } else {
      this.identity = identity;
    }
    this.targetName = this.identity.targetName;
    this.isProduction = Boolean(isProductionFlag ?? this.identity.environment === 'production');
    this.db.pragma('foreign_keys = ON');
  }

  async executeBatch(statements: Array<{ sql: string; params: unknown[] }>): Promise<void> {
    const tx = this.db.transaction((stmts: Array<{ sql: string; params: unknown[] }>) => {
      for (const s of stmts) {
        this.db.prepare(s.sql).run(...s.params);
      }
    });
    tx(statements);
  }

  async queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.db.prepare(sql).all(...params) as T[];
  }
}

export class FileCheckpointStore implements CheckpointStore {
  constructor(private readonly filePath: string) {}

  async load(): Promise<MigrationCheckpoint | null> {
    if (!fs.existsSync(this.filePath)) return null;
    const raw = fs.readFileSync(this.filePath, 'utf8');
    let parsed: MigrationCheckpoint;
    try {
      parsed = JSON.parse(raw) as MigrationCheckpoint;
    } catch {
      throw new Error(`Corrupted checkpoint file at ${this.filePath}: invalid JSON.`);
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.snapshotHash !== 'string' ||
      parsed.snapshotHash.length !== 64 ||
      !parsed.completedStages ||
      typeof parsed.completedStages.users !== 'boolean' ||
      typeof parsed.committedChunkBatches !== 'number'
    ) {
      throw new Error(`Corrupted checkpoint file at ${this.filePath}: invalid checkpoint schema.`);
    }
    return parsed;
  }

  async save(checkpoint: MigrationCheckpoint): Promise<void> {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(checkpoint, null, 2), 'utf8');
  }
}

export class MemoryCheckpointStore implements CheckpointStore {
  public current: MigrationCheckpoint | null = null;

  async load(): Promise<MigrationCheckpoint | null> {
    return this.current ? JSON.parse(JSON.stringify(this.current)) : null;
  }

  async save(checkpoint: MigrationCheckpoint): Promise<void> {
    this.current = JSON.parse(JSON.stringify(checkpoint));
  }
}
