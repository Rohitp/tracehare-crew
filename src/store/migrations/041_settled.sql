-- What an answer from the engineer covers (links, file names, ids), so an agent about to check one of them again is told first.
CREATE TABLE settled (record_id TEXT PRIMARY KEY, repo_id TEXT NOT NULL, covers TEXT NOT NULL, source TEXT NOT NULL);
CREATE INDEX settled_by_repo ON settled(repo_id);
-- Each agent is stopped once per answer, then left to carry on.
CREATE TABLE settled_told (session TEXT NOT NULL, agent TEXT NOT NULL, record_id TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (session, agent, record_id));
-- Notes in the repo ("to confirm") the engineer has dealt with on the Checks page.
CREATE TABLE checks_closed (repo_id TEXT NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (repo_id, id));
