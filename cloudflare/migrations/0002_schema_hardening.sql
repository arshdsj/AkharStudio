-- 0002_schema_hardening.sql
-- Adds CHECK constraints to project_chunks to prevent malformed revision/chunk metadata
-- at the database layer. Rebuilds empty table safely (akhar-test-db has 0 rows).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS project_chunks_v2 (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  cloud_revision INTEGER NOT NULL CHECK (cloud_revision >= 1),
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  total_chunks INTEGER NOT NULL CHECK (total_chunks >= 1 AND chunk_index < total_chunks),
  chunk_data TEXT NOT NULL CHECK (length(chunk_data) > 0),
  checksum TEXT NOT NULL CHECK (length(checksum) = 64),
  created_at TEXT NOT NULL,
  UNIQUE(project_id, cloud_revision, chunk_index)
);

INSERT INTO project_chunks_v2
SELECT id, owner_id, project_id, cloud_revision, chunk_index, total_chunks, chunk_data, checksum, created_at
FROM project_chunks;

DROP TABLE project_chunks;
ALTER TABLE project_chunks_v2 RENAME TO project_chunks;

CREATE INDEX IF NOT EXISTS idx_chunks_owner ON project_chunks(owner_id);
CREATE INDEX IF NOT EXISTS idx_chunks_project_rev ON project_chunks(project_id, cloud_revision, chunk_index);

INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0002_schema_hardening.sql', datetime('now'));
