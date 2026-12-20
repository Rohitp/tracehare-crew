-- The LLM's observations stay separate from the engineer's feedback.
CREATE TABLE lesson_checks (
  session TEXT NOT NULL, lesson_id TEXT NOT NULL, lesson_version TEXT,
  verdict TEXT NOT NULL CHECK(verdict IN ('followed','ignored','not relevant')),
  quote TEXT NOT NULL CHECK(length(quote) BETWEEN 1 AND 200), chunk_id TEXT NOT NULL,
  judged_at TEXT NOT NULL, by TEXT NOT NULL DEFAULT 'llm' CHECK(by='llm'),
  PRIMARY KEY(session,lesson_id)
);
CREATE INDEX checks_by_lesson ON lesson_checks(lesson_id, judged_at DESC);
-- Empty repo means a search across all repos.
CREATE TABLE resolved_searches (
  repo TEXT NOT NULL, words TEXT NOT NULL, PRIMARY KEY(repo,words)
);
-- Sessions the LLM was asked about, so a session whose lessons it skipped isn't sent again every scan.
CREATE TABLE lesson_check_tries (session TEXT PRIMARY KEY, tries INTEGER NOT NULL, at TEXT NOT NULL);
