import type { Client } from "@libsql/client";
import { WAITING_MS } from "../plan/live.js";
import { claimMs, tasks } from "../store/board.js";
import { ignoredRepos } from "../store/ignore.js";
import type { Run } from "../workflow/runs.js";
import { noteRole, plain } from "./words.js";

// Use the same unanswered questions for the navigation count and the page.
// A session match wins if more than one author has used the same role.
export async function taskQuestions(db: Client, repo: string | null, now = Date.now()) {
  const ignored = await ignoredRepos(db);
  const {rows} = await db.execute({
    sql: `SELECT t.id,t.repo_id,n.who,n.at,n.text,n.options,n.tool FROM tasks t JOIN plan_notes n
          ON n.repo_id=t.repo_id AND n.branch=t.branch AND (n.who=t.holder COLLATE NOCASE OR n.session=t.holder_session)
          WHERE t.state='claimed' AND max(t.claimed_at,coalesce(t.last_note_at,t.claimed_at))>?
          AND (? IS NULL OR t.repo_id=?) AND n.state='waiting' AND n.at>=?
          AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.repo_id=n.repo_id AND a.branch=n.branch
            AND a.who=n.who AND a.question_at=n.at)
          ORDER BY n.session IS t.holder_session,n.at`,
    args:[new Date(now-claimMs).toISOString(),repo,repo,new Date(now-WAITING_MS).toISOString()],
  });
  return new Map(rows.filter(r => !ignored.has(String(r.repo_id))).map(r => [String(r.id),r]));
}

export async function taskPage(db: Client, q: URLSearchParams, now = Date.now()) {
  const repo = q.get("repo") || null, branch = q.get("branch"), agent = q.get("agent");
  const ignored = await ignoredRepos(db);
  const rows = (await tasks(db,repo,now)).filter(t => !ignored.has(t.repo_id));
  const questions = await taskQuestions(db,repo,now);
  const ids = [...new Set(rows.map(t => t.repo_id))];
  const scope = JSON.stringify(ids);
  const runs = (await db.execute({
    sql: "SELECT data FROM runs WHERE repo_id IN (SELECT value FROM json_each(?)) AND ended_at>=? ORDER BY ended_at DESC",
    args:[scope,new Date(now-86400000).toISOString()],
  })).rows.map(r => JSON.parse(String(r.data)) as Run);
  const seen = (await db.execute({
    sql: `SELECT repo_id,who,session,tool,branch FROM plan_notes WHERE repo_id IN (SELECT value FROM json_each(?))
          ORDER BY at DESC`, args:[scope],
  })).rows;
  const roles = new Map(ids.map(id => [id,new Set<string>()]));
  for (const n of seen) roles.get(String(n.repo_id))!.add(noteRole(String(n.who)));
  for (const r of runs) for (const s of r.sessions) roles.get(r.repo_id)!.add(noteRole(s.role));
  const agents = new Set<string>();
  const items = rows.map(t => {
    const suggestions = roles.get(t.repo_id)!;
    for (const n of t.notes) if (n.who !== "the engineer") suggestions.add(noteRole(n.who));
    const name = t.holder && noteRole(t.holder), wanted = t.for_role && noteRole(t.for_role);
    for (const role of [name,wanted]) if (role) {
      agents.add(role);
      suggestions.add(role);
    }
    const run = t.holder_session && runs.find(r => r.repo_id === t.repo_id &&
      r.sessions.some(s => s.id === t.holder_session && s.started_at <= t.claimed_at!));
    const n = questions.get(t.id);
    const tool = t.holder_tool || (run && run.sessions.find(s => s.id === t.holder_session)?.tool) || n?.tool ||
      (name && seen.find(s => s.repo_id === t.repo_id && s.branch === t.branch &&
        (s.session === t.holder_session || String(s.who).toLowerCase() === t.holder!.toLowerCase()))?.tool);
    const question = n && {repo:t.repo_id,noteBranch:t.branch,who:n.who,at:n.at,name,tool,doing:plain(String(n.text)),
      options:n.options ? (JSON.parse(String(n.options)) as string[]).map(plain) : []};
    return {id:t.id,title:plain(t.title),repo:t.repo_id,branch:t.branch,name,tool,wanted,run:run && run.id,question,
      status:question ? "waiting" : t.status,done:t.done_at,
      expires:t.claimed_at && new Date(Math.max(Date.parse(t.claimed_at),Date.parse(t.last_note_at || t.claimed_at))+claimMs).toISOString(),
      notes:t.notes.map(n => n.who === "the engineer"
        ? {engineer:true,at:n.at,text:plain(n.text).replace(/^The engineer handed this to /,"You handed this to ")}
        : {who:noteRole(n.who),at:n.at,text:plain(n.text)})};
  }).filter(t => (!branch || t.branch === branch) && (!agent || (t.name || t.wanted) === noteRole(agent)));
  const groups = ["waiting","expired","claimed","open","done"].map(status =>
    ({status,tasks:items.filter(t => t.status === status)}));
  return {groups:groups.filter(g => g.tasks.length),counts:{total:items.length,...Object.fromEntries(groups.map(g => [g.status,g.tasks.length]))},
    roles:Object.fromEntries([...roles].map(([id,names]) => [id,[...names].filter(name => name !== "agent").sort()])),
    branches:[...new Set(rows.map(t => t.branch))].sort(),agents:[...agents].sort()};
}
