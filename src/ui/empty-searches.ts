import type { Client } from "@libsql/client";
import { agentName } from "../actor.js";
import { redactKeys } from "../learn/keys.js";
import { redact } from "../privacy/redact.js";
import { stripPrivate } from "../logs/types.js";
import { createLesson, decide } from "../store/lessons.js";
import { checkBudget } from "./review.js";
import { noteRole, plain, roleName } from "./words.js";

const empty = `results=0 AND tool!='terminal' AND surface IN ('search_history','list_lessons','get_related','ask','recall','related')
  AND coalesce(answer,'') NOT LIKE 'Error:%'`;
const words = (row: { [key: string]: unknown }) =>
  String(row.query).trim().replace(/\s+/g, " ") || (row.surface === "list_lessons" ? "Lessons" : "");
const key = (repo: string, query: string) => JSON.stringify([repo, query.toLowerCase()]);

export async function emptySearches(db: Client, repo: string | null) {
  const rows = (await db.execute({
    sql: `SELECT id,repo,session,tool,surface,query,ts FROM agent_queries WHERE ${empty}
          AND (? IS NULL OR repo=?) ORDER BY ts DESC`, args: [repo, repo],
  })).rows;
  if (!rows.length) return [];
  const resolved = new Set((await db.execute("SELECT repo,words FROM resolved_searches")).rows.map(r => key(String(r.repo), String(r.words))));
  const sessions = [...new Set(rows.map(r => r.session).filter(Boolean))];
  const roles = new Map<string, string>();
  if (sessions.length) {
    const known = (await db.execute({
      sql: `WITH wanted AS (SELECT value FROM json_each(?))
        SELECT s.value->>'id' session,s.value->>'role' role,0 note,r.ended_at at
        FROM runs r,json_each(r.data,'$.sessions') s WHERE s.value->>'id' IN wanted
        UNION ALL SELECT session,who,1,at FROM plan_notes WHERE session IN wanted ORDER BY note,at`,
      args: [JSON.stringify(sessions)],
    })).rows;
    for (const r of known) roles.set(String(r.session), r.note ? noteRole(String(r.role)) : roleName(String(r.role || "")));
  }
  const groups = new Map<string, { id: string; repo: string; query: string; count: number; last: string; agents: string[] }>();
  for (const r of rows) {
    const scope = String(r.repo ?? ""), query = words(r), k = key(scope, query);
    if (!query || resolved.has(k)) continue;
    const group = groups.get(k) ?? { id: String(r.id), repo: scope, query: plain(query), count: 0, last: String(r.ts), agents: [] as string[] };
    const agent = agentName(roles.get(String(r.session)), String(r.tool));
    if (!group.agents.includes(agent)) group.agents.push(agent);
    group.count++;
    groups.set(k, group);
  }
  return [...groups.values()].sort((a,b) => b.last.localeCompare(a.last) || b.count - a.count).slice(0, 100);
}

// Take scope and original search words from the log. Saving and closing the group succeed together.
export async function resolveSearch(db: Client, body: { id: string; action: string; text?: string; route?: string; keywords?: string }) {
  const row = (await db.execute({ sql: `SELECT repo,query,surface FROM agent_queries WHERE id=? AND ${empty}`, args: [body.id] })).rows[0];
  if (!row || !words(row)) throw new Error("This search is no longer available.");
  const repo = String(row.repo ?? ""), save = body.action === "save";
  const text = redact(redactKeys(stripPrivate(String(body.text ?? "").trim())));
  const triggers = body.route === "keyword" ? redactKeys(String(body.keywords ?? "")).toLowerCase().split(",").map(k => k.trim()).filter(Boolean) : [];
  if (!save && body.action !== "dismiss") throw new Error("Choose what to do with this search.");
  if (save && (!text || text.length > 1000)) throw new Error("Enter between 1 and 1,000 characters for the lesson.");
  if (save && body.route === "keyword" && !triggers.length) throw new Error("Enter the words that should bring up this lesson.");
  if (save && body.route === "always") await checkBudget(db, !repo, repo || null, "");
  const tx = await db.transaction("write");
  try {
    const result = await tx.execute({ sql: "INSERT OR IGNORE INTO resolved_searches VALUES (?,?)", args: [repo, words(row).toLowerCase()] });
    if (save && result.rowsAffected) {
      if (repo) await tx.execute({ sql: "INSERT OR IGNORE INTO repos(id,paths) VALUES (?,'[]')", args: [repo] });
      const id = await createLesson(tx, { repo_id: repo || null, text, source: "manual", status: "live", reviewed: true, by: "person" });
      await decide(tx, id, { alwaysOn: body.route === "always", triggers });
    }
    await tx.commit();
    return { done: true };
  } finally { tx.close(); }
}
