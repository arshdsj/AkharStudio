-- 0004_test_outbox.sql
-- TEST-ONLY email outbox table for automated integration testing of akhar-api-test.
-- NEVER apply this migration to any production database.

CREATE TABLE IF NOT EXISTS test_email_outbox (
  id TEXT PRIMARY KEY,
  recipient_email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'login')),
  otp_code TEXT NOT NULL,
  simulated_failure INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_test_outbox_email ON test_email_outbox(recipient_email, created_at DESC);

INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0004_test_outbox.sql', datetime('now'));
