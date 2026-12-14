-- 0005_sync_hardening.sql
-- Akhar Studio Cloudflare Sync Schema Hardening (Test Environment: akhar-test-db)
-- Implements Phase 3C.5A.1–A.4 approved schema:
--   - projects: UNIQUE(id, owner_id) + ON DELETE RESTRICT
--   - sync_state: rebuilt with UNIQUE(project_id, user_id, device_id) + composite FK
--   - project_revisions: staged/committed immutable revision manifests
--   - sync_leases: fenced commit leases with publishing state & publish_id
--   - tombstones: status ('deleted'|'restored') + composite FK to projects(id, owner_id)
--   - sync_devices: device metadata registry (non-auth)
--   - sync_rate_limits: independent from auth_rate_limits

PRAGMA foreign_keys = ON;

-- 1. Rebuild `projects` with UNIQUE(id, owner_id) and ON DELETE RESTRICT
CREATE TABLE IF NOT EXISTS projects_v2 (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  content_updated_at TEXT,
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  cloud_revision INTEGER NOT NULL DEFAULT 1 CHECK (cloud_revision >= 1),
  head_checksum TEXT,
  total_chunks INTEGER,
  fence_epoch INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id, owner_id),
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE RESTRICT
);

INSERT INTO projects_v2 (
  id, owner_id, title, description, content_updated_at, is_archived,
  cloud_revision, head_checksum, total_chunks, fence_epoch, created_at, updated_at
)
SELECT
  id, owner_id, title, description, content_updated_at, is_archived,
  cloud_revision, head_checksum, total_chunks, fence_epoch, created_at, updated_at
FROM projects;

DROP TABLE projects;
ALTER TABLE projects_v2 RENAME TO projects;

CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_id);

-- 2. Rebuild `sync_state` with UNIQUE(project_id, user_id, device_id) and composite FK
CREATE TABLE IF NOT EXISTS sync_state_v2 (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  last_synced_revision INTEGER NOT NULL,
  last_synced_at TEXT,
  fence_epoch INTEGER,
  head_checksum TEXT,
  total_chunks INTEGER,
  UNIQUE(project_id, user_id, device_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, user_id) REFERENCES projects(id, owner_id) ON DELETE CASCADE
);

INSERT INTO sync_state_v2 (
  id, project_id, user_id, device_id, last_synced_revision,
  last_synced_at, fence_epoch, head_checksum, total_chunks
)
SELECT
  id, project_id, user_id, device_id, last_synced_revision,
  last_synced_at, fence_epoch, head_checksum, total_chunks
FROM sync_state;

DROP TABLE sync_state;
ALTER TABLE sync_state_v2 RENAME TO sync_state;

CREATE INDEX IF NOT EXISTS idx_sync_state_user_device ON sync_state(user_id, device_id);
CREATE INDEX IF NOT EXISTS idx_sync_state_project_user_device ON sync_state(project_id, user_id, device_id);

-- 3. Immutable revision manifests (staged -> committed)
CREATE TABLE IF NOT EXISTS project_revisions (
  project_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  cloud_revision INTEGER NOT NULL CHECK (cloud_revision >= 1),
  head_checksum TEXT NOT NULL CHECK (length(head_checksum) = 64),
  total_chunks INTEGER NOT NULL CHECK (total_chunks >= 1),
  device_id TEXT NOT NULL,
  fence_epoch INTEGER NOT NULL CHECK (fence_epoch >= 1),
  status TEXT NOT NULL CHECK (status IN ('staged', 'committed')),
  publish_id TEXT NOT NULL,
  published_at TEXT NOT NULL,
  PRIMARY KEY (project_id, cloud_revision),
  UNIQUE (project_id, owner_id, cloud_revision),
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_revisions_owner_project
  ON project_revisions(owner_id, project_id, cloud_revision);

-- 4. Fenced commit leases
CREATE TABLE IF NOT EXISTS sync_leases (
  project_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  expected_base_revision INTEGER NOT NULL CHECK (expected_base_revision >= 0),
  target_revision INTEGER NOT NULL CHECK (target_revision >= 1),
  fence_epoch INTEGER NOT NULL CHECK (fence_epoch >= 1),
  lease_token TEXT NOT NULL,
  head_checksum TEXT NOT NULL CHECK (length(head_checksum) = 64),
  total_chunks INTEGER NOT NULL CHECK (total_chunks >= 1),
  status TEXT NOT NULL CHECK (status IN ('active', 'publishing', 'committed', 'aborted')),
  publish_id TEXT,
  expires_at INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_sync_leases_owner ON sync_leases(owner_id);

-- 5. Rebuild `tombstones` with status/restore metadata and composite FK to projects(id, owner_id)
CREATE TABLE IF NOT EXISTS tombstones_v2 (
  project_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  deleted_by_device TEXT NOT NULL,
  base_revision INTEGER,
  deleted_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'deleted' CHECK (status IN ('deleted', 'restored')),
  restored_at TEXT,
  restored_by_device TEXT,
  FOREIGN KEY (project_id, owner_id) REFERENCES projects(id, owner_id) ON DELETE CASCADE
);

INSERT INTO tombstones_v2 (
  project_id, owner_id, deleted_by_device, base_revision, deleted_at, status
)
SELECT
  project_id, owner_id, deleted_by_device, base_revision, deleted_at, 'deleted'
FROM tombstones;

DROP TABLE tombstones;
ALTER TABLE tombstones_v2 RENAME TO tombstones;

CREATE INDEX IF NOT EXISTS idx_tombstones_owner ON tombstones(owner_id);

-- 6. Device metadata registry (not authentication)
CREATE TABLE IF NOT EXISTS sync_devices (
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_name TEXT,
  last_seen_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 7. Independent sync rate limits
CREATE TABLE IF NOT EXISTS sync_rate_limits (
  id TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

-- 8. Owner-scoped chunk lookup index
CREATE INDEX IF NOT EXISTS idx_chunks_owner_project_rev
  ON project_chunks(owner_id, project_id, cloud_revision);

INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0005_sync_hardening.sql', datetime('now'));
