import type { Client } from "@libsql/client";

/**
 * Repos you told Tracehare Crew to leave alone: not scanned, and agents there aren't told anything.
 * A list rather than just deleting, because the repo's sessions are still in the logs and would bring it back.
 */
export async function ignoredRepos(db: Client): Promise<Set<string>> {
  const v = (await db.execute("SELECT value FROM meta WHERE key='ignored_repos'")).rows[0]?.value;
  try { return new Set(v ? (JSON.parse(String(v)) as string[]) : []); } catch { return new Set(); }
}
const save = (db: Client, s: Set<string>) => db.execute({ sql: "INSERT OR REPLACE INTO meta (key,value) VALUES ('ignored_repos',?)", args: [JSON.stringify([...s].sort())] });

export async function ignoreRepo(db: Client, id: string) {
  const s = await ignoredRepos(db); s.add(id); await save(db, s);
}

export async function unignoreRepo(db: Client, id: string) {
  const s = await ignoredRepos(db); s.delete(id); await save(db, s);
}

export async function repoDataCounts(db: Client, id: string) {
  return (await db.execute({ sql: `SELECT
    (SELECT count(*) FROM lessons WHERE repo_id=?1) lessons,
    (SELECT count(*) FROM posted_notes WHERE repo_id=?1) planNotes,
    (SELECT count(*) FROM plan_items WHERE repo_id=?1) planItems,
    (SELECT count(DISTINCT session) FROM chunks WHERE repo_id=?1 AND tool!='plan') sessions,
    (SELECT count(*) FROM records WHERE repo_id=?1) records,
    (SELECT count(*) FROM tasks WHERE repo_id=?1) tasks,
    (SELECT count(*) FROM ask_threads WHERE repo_id=?1) threads`, args: [id] })).rows[0];
}

/** Remove dependants and search indexes before their parents, in one transaction. */
export async function deleteRepoData(db: Client, id: string) {
  const remove = (table: string, where = "repo_id=?") => ({ sql: `DELETE FROM ${table} WHERE ${where}`, args: [id] });
  const sessionFiles = `(tool,session) IN (SELECT tool,session FROM chunks WHERE repo_id=?1 AND tool!='plan')
    AND NOT EXISTS (SELECT 1 FROM chunks c WHERE c.session=session_files.session AND c.tool=session_files.tool AND c.repo_id IS NOT ?1)`;
  const [copies] = await db.batch([
    { sql: `SELECT archive FROM session_files WHERE archive IS NOT NULL AND ${sessionFiles}`, args: [id] },
    remove("session_files",sessionFiles),
    remove("resolved_searches","repo=?"),
    remove("pending_moments","repo=?"),
    remove("lesson_requests"),
    "DELETE FROM lesson_batches WHERE NOT EXISTS (SELECT 1 FROM lesson_requests WHERE batch_id=lesson_batches.id)",
    remove("lesson_checks","chunk_id IN (SELECT id FROM chunks WHERE repo_id=?)"),
    remove("lesson_check_tries","session IN (SELECT session FROM chunks WHERE repo_id=?)"),
    ...["lesson_checks","triggers","evidence","lesson_versions","deliveries","feedback","lesson_questions","lesson_edits","baselines","lessons_fts"]
      .map(table => remove(table,"lesson_id IN (SELECT id FROM lessons WHERE repo_id=?)")),
    ...["feedback","plan_applied"].map(table => remove(table,"handoff_id IN (SELECT id FROM handoffs WHERE repo_id=?)")),
    remove("chunks_fts","chunk_id IN (SELECT id FROM chunks WHERE repo_id=?)"),
    remove("task_notes","task_id IN (SELECT id FROM tasks WHERE repo_id=?)"),
    remove("ask_turns","thread_id IN (SELECT id FROM ask_threads WHERE repo_id=?)"),
    remove("search_log","from_repo=?1 OR result_repo=?1"),
    remove("deliveries","repo=?"), remove("agent_queries","repo=?"),
    remove("settled_told","record_id IN (SELECT record_id FROM settled WHERE repo_id=?)"),
    ...["settled","checks_closed","earlier_notes","plan_notes","records","lessons","handoffs","plan_items","plan_outcomes","judged","scan_counts",
      "memory_lines","proposals","checkpoints","chunks","links","commands_fts","commands","tasks","answers","runs",
      "live_loops","ask_threads"].map(table => remove(table)),
    remove("meta",`(instr(key, ':')>0 AND substr(key,instr(key, ':')+1)=?1)
      OR key IN ('rules_off:cursor:'||?1,'rules_auto:cursor:'||?1,'rules_off:antigravity:'||?1,'rules_auto:antigravity:'||?1)
      OR instr(key,'plan_status:'||?1||'@')=1 OR instr(key,'plan_caught_up:'||?1||'@')=1
      OR instr(key,'plan_notes_folded:'||?1||'@')=1 OR instr(key,'pr_why:'||?1||':')=1`),
    remove("repos","id=?"),
  ], "write");
  // What scans saved from every log: the next scan saves the other repos' again.
  const { rmSync } = await import("node:fs");
  rmSync((await import("../logs/saved.js")).savedDir(), { recursive: true, force: true });
  // Only Crew's own compressed copies. Never remove an original session log.
  if (copies?.rows.length) {
    const { realpathSync, unlinkSync, existsSync } = await import("node:fs");
    const { sep } = await import("node:path");
    const { archiveDir } = await import("./sessions.js");
    for (const { archive } of copies.rows) {
      const path = String(archive);
      if (path.endsWith(".jsonl.gz") && existsSync(path) && realpathSync(path).startsWith(realpathSync(archiveDir()) + sep)) unlinkSync(path);
    }
  }
}
