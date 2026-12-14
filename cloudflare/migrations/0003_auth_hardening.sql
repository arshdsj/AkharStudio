-- 0003_auth_hardening.sql
-- Passwordless Email OTP Authentication Schema Hardening (Test Environment: akhar-test-db)
-- Safe for both empty and populated tables via defaults, backfills, and table rebuilds.
-- Note: `users.password_hash` from 0001_initial_schema.sql is retained as nullable/unused
-- for backward compatibility with 0001 without destructive table drop on `users`.

PRAGMA foreign_keys = ON;

-- 1. Harden `users`
ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted'));
ALTER TABLE users ADD COLUMN last_login_at TEXT;

-- 2. Harden `sessions` with device tracking and idle expiry
ALTER TABLE sessions ADD COLUMN device_id TEXT;
ALTER TABLE sessions ADD COLUMN device_name TEXT;
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;
ALTER TABLE sessions ADD COLUMN idle_expires_at TEXT;

UPDATE sessions
SET last_seen_at = COALESCE(last_seen_at, created_at),
    idle_expires_at = COALESCE(idle_expires_at, expires_at)
WHERE idle_expires_at IS NULL;

CREATE TABLE IF NOT EXISTS sessions_v2 (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  device_id TEXT,
  device_name TEXT,
  last_seen_at TEXT,
  idle_expires_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

INSERT INTO sessions_v2 (id, user_id, token_hash, device_id, device_name, last_seen_at, idle_expires_at, expires_at, created_at, revoked_at)
SELECT id, user_id, token_hash, device_id, device_name, last_seen_at, idle_expires_at, expires_at, created_at, revoked_at
FROM sessions;

DROP TABLE sessions;
ALTER TABLE sessions_v2 RENAME TO sessions;

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);

-- 3. Rebuild `email_otps` for passwordless purposes ('verify_email', 'login'), fencing, and 2-OTP invariant
ALTER TABLE email_otps ADD COLUMN email TEXT;

UPDATE email_otps
SET email = COALESCE((SELECT u.email FROM users u WHERE u.id = email_otps.user_id), '')
WHERE email IS NULL;

CREATE TABLE IF NOT EXISTS email_otps_v2 (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'login')),
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  delivery_state TEXT NOT NULL DEFAULT 'pending' CHECK (delivery_state IN ('pending', 'delivered', 'ambiguous', 'failed')),
  idempotency_key TEXT,
  provider_message_id TEXT,
  delivered_at INTEGER,
  superseded_at INTEGER,
  consumed_at INTEGER,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

INSERT INTO email_otps_v2 (
  id, user_id, email, purpose, code_hash, expires_at, attempts, max_attempts,
  delivery_state, consumed_at, created_at
)
SELECT
  id, user_id, email, 'verify_email', code_hash, expires_at, attempts, 5,
  CASE WHEN consumed_at IS NOT NULL THEN 'delivered' ELSE 'pending' END,
  consumed_at, created_at
FROM email_otps;

DROP TABLE email_otps;
ALTER TABLE email_otps_v2 RENAME TO email_otps;

CREATE INDEX IF NOT EXISTS idx_email_otps_user ON email_otps(user_id);
CREATE INDEX IF NOT EXISTS idx_email_otps_lookup ON email_otps(email, purpose, consumed_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_otps_single_active
ON email_otps(user_id, purpose)
WHERE consumed_at IS NULL AND delivery_state = 'delivered' AND superseded_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_otps_single_pending_ambiguous
ON email_otps(user_id, purpose)
WHERE consumed_at IS NULL AND delivery_state IN ('pending', 'ambiguous');

-- 4. Rebuild `auth_challenges` so `consumed_at` is nullable (created on GET /auth/challenge, consumed on POST /auth/register)
CREATE TABLE IF NOT EXISTS auth_challenges_v2 (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'register',
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

INSERT INTO auth_challenges_v2 (id, challenge, purpose, expires_at, consumed_at)
SELECT id, challenge, 'register', expires_at, consumed_at
FROM auth_challenges;

DROP TABLE auth_challenges;
ALTER TABLE auth_challenges_v2 RENAME TO auth_challenges;

CREATE INDEX IF NOT EXISTS idx_auth_challenges_expires ON auth_challenges(expires_at);

-- 5. Atomic OTP send lock table with lock_token fencing
CREATE TABLE IF NOT EXISTS otp_send_locks (
  user_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'login')),
  lock_token TEXT,
  last_sent_at INTEGER NOT NULL,
  cooldown_until INTEGER NOT NULL,
  in_flight_until INTEGER NOT NULL,
  PRIMARY KEY (user_id, purpose),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0003_auth_hardening.sql', datetime('now'));
