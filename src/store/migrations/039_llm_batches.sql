ALTER TABLE llm_calls ADD COLUMN batched INTEGER NOT NULL DEFAULT 0;
ALTER TABLE llm_calls ADD COLUMN saved_usd REAL;
CREATE TABLE lesson_batches (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL,
  created_at TEXT NOT NULL, status TEXT NOT NULL
);
CREATE TABLE lesson_requests (
  custom_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, repo_id TEXT NOT NULL,
  input TEXT NOT NULL, claimed_at INTEGER, logged INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX requests_by_batch ON lesson_requests(batch_id);
-- Reserve moments before the network call, including across overlapping scans.
CREATE TABLE pending_moments (
  repo TEXT NOT NULL, key TEXT NOT NULL, custom_id TEXT NOT NULL,
  PRIMARY KEY (repo,key)
);
CREATE INDEX moments_by_request ON pending_moments(custom_id);
