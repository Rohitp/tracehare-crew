-- One dismissal per checkout pair. A later dismissal replaces the previous file state.
CREATE TABLE clash_dismissals (
  repo_id TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  pair TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  PRIMARY KEY (repo_id, pair)
);
