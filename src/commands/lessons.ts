import { agentName } from "../actor.js";
import { rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { home, ensureHome } from "../config.js";
import { repoIdentity } from "../repo/identity.js";
import { openDb } from "../store/db.js";
import { createLesson, decide, ensureRepo, getLesson, listLessons, routeOf } from "../store/lessons.js";
import { removeLearnHook } from "./install.js";

function flags(args: string[]) {
  const f: Record<string, string | boolean> = {}; const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--added" || a === "--all" || a === "--always-on" || a === "--global" || a === "--repo-scope" || a === "--not-always-on" || a === "--yes" || a === "--json") f[a.slice(2)] = true;
    else if (a.startsWith("--")) f[a.slice(2)] = args[++i] ?? "";
    else rest.push(a);
  }
  return { f, rest };
}
const need = async (id: string | undefined) => {
  const db = await openDb();
  const l = id ? await getLesson(db, id) : null;
  if (!l) { console.error("No lesson with that id."); process.exit(1); }
  return { db, l };
};

export async function add(args: string[]) {
  const { f, rest } = flags(args);
  const text = rest.join(" ").trim();
  if (!text) { console.error('Usage: crew add "lesson text" [--always-on] [--trigger word] [--global]'); process.exitCode = 1; return; }
  const db = await openDb();
  const repo = f.global ? null : repoIdentity(process.cwd());
  if (repo) await ensureRepo(db, repo, process.cwd());
  const id = await createLesson(db, { repo_id: repo, text, source: "manual", status: "live", by: "person", reviewed: true });
  await decide(db, id, { alwaysOn: !!f["always-on"], ...(typeof f.trigger === "string" ? { triggers: [f.trigger] } : {}) });
  const l = (await getLesson(db, id))!;
  console.log(`Added ${id.slice(0, 8)}.`);
  if (!(await routeOf(db, l))) console.log("It's searchable, but it won't be delivered automatically. Add --always-on or --trigger.");
}
/** Plain words for a lesson's state, and the reverse for --status. */
const STATUS: Record<string, string> = { proposed: "suggested", live: "kept", fact: "fact", rejected: "rejected", retired: "retired" };
const STATUS_IN: Record<string, string> = { suggested: "proposed", kept: "live", ...Object.fromEntries(Object.keys(STATUS).map(k => [k, k])) };
/** Why Tracehare Crew suggested a lesson, from the kind of thing it noticed. */
const WHY: Record<string, string> = {
  skimmed: "you skimmed long answers", confused: "you asked again", friction: "you corrected the agent", correction: "you corrected the agent",
  engineer_correction: "you corrected the agent", stated: "you said it", explained: "you explained it", repeat: "you repeated it",
  wait_loop: "agent kept re-checking", loop: "a command kept failing", refetch: "agent re-read output", reread: "agent re-read files",
  stopped: "you stopped a command", big_output: "huge command output", big_file: "agent read huge files", big_session_ask: "long sessions",
  wrong_path: "agent used a wrong path", unanswered: "a question went unanswered", promised: "agent didn't do what it said",
  one_by_one: "agent did things one by one", mistake_returned: "a mistake came back", missed: "agent missed something",
  sent_back: "work was sent back", failure_then_fix: "a failure, then a fix", manual: "you added it", own_words: "your own words",
};
export async function list(args: string[]) {
  const { f } = flags(args);
  const db = await openDb();
  const repo = f.all ? null : repoIdentity(process.cwd());
  if (f.added) {
    const { uncheckedLessons } = await import("../store/agent-lessons.js");
    const rows = await uncheckedLessons(db, repo);
    if (!rows.length) { console.log("No lessons added by agents are waiting for you."); return; }
    console.log("Added by agents, waiting for you (crew approve <id> or crew remove <id>):");
    for (const l of rows) console.log(`${l.id.slice(0, 8)}  ${agentName(l.agent_name)}  ${l.text}`);
    return;
  }
  const want = typeof f.status === "string" ? STATUS_IN[f.status] : undefined;
  if (typeof f.status === "string" && !want) { console.error("Usage: crew list --status suggested|kept|fact|rejected|retired"); process.exitCode = 1; return; }
  const rows = await listLessons(db, { repo, ...(want ? { status: want } : {}) });
  if (!rows.length) { console.log("No lessons match."); return; }
  const cut = (t: string, n: number) => t.length > n ? t.slice(0, n - 1) + "…" : t;
  console.log(`${"ID".padEnd(10)}${"STATE".padEnd(11)}${"WHY".padEnd(28)}LESSON`);
  for (const l of rows) {
    const why = WHY[String(l.signal ?? "")] ?? WHY[String(l.source ?? "")] ?? "";
    console.log(`${l.id.slice(0, 8)}  ${(STATUS[l.status] ?? l.status).padEnd(11)}${cut(why, 26).padEnd(28)}${cut(l.text, 90)}`);
  }
}
export async function show(args: string[]) {
  const { f, rest } = flags(args);
  const { db, l } = await need(rest[0]);
  const t = await db.execute({ sql: "SELECT pattern FROM triggers WHERE lesson_id=?", args: [l.id] });
  const e = await db.execute({ sql: "SELECT tool,seen_at,quote FROM evidence WHERE lesson_id=?", args: [l.id] });
  if (f.json) { console.log(JSON.stringify({ ...l, triggers: t.rows.map((r) => r.pattern), evidence: e.rows }, null, 2)); return; }
  const triggers = t.rows.map((r) => `"${r.pattern}"`);
  const when = l.always_on ? "every session" : triggers.length ? `when ${triggers.join(", ")} comes up` : "only when an agent searches";
  console.log(`${l.text}\n`);
  console.log(`State:  ${STATUS[l.status] ?? l.status}${l.scope === "global" ? ", every repo" : ""}`);
  console.log(`Told:   ${when}`);
  if (l.why) console.log(`Why:    ${l.why}`);
  if (e.rows.length) {
    console.log("From:");
    for (const r of e.rows.slice(0, 5)) console.log(`  ${String(r.seen_at ?? "").slice(0, 10)}  ${String(r.tool ?? "")}  ${cut100(String(r.quote ?? ""))}`);
  }
  console.log(`\nId ${l.id}. Add --json for every field.`);
}
const cut100 = (t: string) => { const one = t.replace(/\s+/g, " "); return one.length > 100 ? one.slice(0, 99) + "…" : one; };
export async function checkAdded(args: string[], action: "check" | "remove") {
  const { db, l } = await need(args[0]);
  const { reviewAdded } = await import("../store/agent-lessons.js");
  await reviewAdded(db, l.id, action);
  console.log(`${action === "check" ? "Kept" : "Removed"} ${l.id.slice(0, 8)}.`);
}
export async function edit(args: string[]) {
  const { f, rest } = flags(args);
  const { db, l } = await need(rest[0]);
  const text = typeof f.text === "string" ? f.text : undefined;
  await decide(db, l.id, {
    ...(text ? { text } : {}),
    ...(f["always-on"] ? { alwaysOn: true } : f["not-always-on"] ? { alwaysOn: false } : {}),
    ...(f.global ? { global: true } : f["repo-scope"] ? { global: false } : {}),
    ...(typeof f.trigger === "string" ? { triggers: f.trigger ? [f.trigger] : [] } : {}),
    ...(typeof f.status === "string" && f.status === "live" ? { status: "live" as const } : {}),
  });
  console.log(`Updated ${l.id.slice(0, 8)}.`);
}
export async function retire(args: string[]) {
  const { db, l } = await need(args[0]);
  await decide(db, l.id, { status: "retired" });
  console.log(`Retired ${l.id.slice(0, 8)}. It won't be proposed again.`);
}
export async function exportLessons(args: string[]) {
  const db = await openDb();
  const out = args[0] ?? join(ensureHome(), "export.jsonl");
  const rows = await listLessons(db);
  writeFileSync(out, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""), { mode: 0o600 });
  console.log(`Wrote ${rows.length} lesson(s) to ${out}.`);
}
export async function purge(args: string[]) {
  if (!args.includes("--yes")) { console.error(`This removes Tracehare Crew's hooks and deletes ${home()}, including all lessons, the model and backups. Run again with --yes.`); process.exitCode = 1; return; }
  removeLearnHook();
  try { const { disableCursor } = await import("../deliver/cursor.js"); await disableCursor(await openDb(), null); } catch { /* the store may already be gone */ }
  if (existsSync(home())) rmSync(home(), { recursive: true, force: true });
  console.log("Removed Tracehare Crew's hooks and data.");
}
