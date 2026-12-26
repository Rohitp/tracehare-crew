import type { Client } from "@libsql/client";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { redact } from "../privacy/redact.js";
import { repoIdentity } from "../repo/identity.js";
import { ignoredRepos } from "./ignore.js";
import { coverKey, linksIn, listSettled, saveSettled } from "./settled.js";

/**
 * Notes agents left in a repo's documents saying something still has to be checked ("to confirm on the record page").
 * Nobody closes them, so the next agent to read one starts the check again. Notes that say the same thing are one
 * check, with the things it covers listed. A plain "not confirmed" is left out: in real repos it was nearly always prose.
 */
export type OpenCheck = { id: string; repo: string; file: string; line: number; places: number; note: string; items: { label: string; url: string }[] };

/** Wide enough for git to find every candidate; NOTE decides. */
const CANDIDATE = "to confirm|to be confirmed|tbc|not yet (been )?(confirmed|verified)|needs? (to be )?(confirm|verif|check)(ing|ed)";
const NOTE = /(?:[—–]\s*|\s-\s|\b(?:still|yet)\s+)to confirm\b|\bto be confirmed\b|\bTBC\b|\bnot yet (?:been )?(?:confirmed|verified)\b|\bneeds? (?:to be )?(?:confirm|verif|check)(?:ing|ed)\b/i;
const NEGATED = /\b(?:nothing|none|no \w+|never)\b[^.]{0,30}\bneeds?\b/i;

/** The part of a line the note is in: one cell or bullet part, then one sentence, without link addresses. */
export function noteIn(line: string): string | null {
  if (/^\s*#/.test(line)) return null;
  const part = line.split(/\s+[·|]\s+/).find((p) => NOTE.test(p));
  if (!part) return null;
  const words = part.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^[\s>*|+-]+/, "").replace(/[*`]/g, "");
  const say = words.split(/(?<=[.!?])\s+/).find((s) => NOTE.test(s)) ?? words;
  return NEGATED.test(say) ? null : redact(say.replace(/[\s|]+$/, "")).slice(0, 240);
}

export function findChecks(repo: string, folder: string): OpenCheck[] {
  if (!existsSync(folder)) return [];
  let out = "";
  try { out = execFileSync("git", ["-C", folder, "grep", "-n", "-I", "-i", "-E", CANDIDATE, "--", "*.md", ":!*archive/*", ":!*vendor/*"], { encoding: "utf8", timeout: 4000, maxBuffer: 8e6, stdio: ["ignore", "pipe", "ignore"] }); }
  catch { return []; /* nothing found, or not a git folder */ }
  const found = new Map<string, OpenCheck>();
  for (const l of out.split("\n")) {
    const m = l.match(/^(.+?):(\d+):(.*)$/), note = m && noteIn(m[3]!);
    if (!m || !note) continue;
    const id = createHash("sha1").update(`${repo}\n${note.toLowerCase()}`).digest("hex").slice(0, 16);
    const c = found.get(id) ?? { id, repo, file: m[1]!, line: Number(m[2]), places: 0, note, items: [] };
    c.places++;
    // The first link on a line is the thing itself; later ones are copies and references.
    const link = linksIn(m[3]!)[0];
    if (link && !c.items.some((i) => coverKey(i.url) === coverKey(link.url))) c.items.push({ label: link.label ?? link.url, url: link.url });
    found.set(id, c);
  }
  return [...found.values()];
}

/** Every repo's open checks, without the ones the engineer closed or already settled another way. */
export async function openChecks(db: Client, repo: string | null): Promise<OpenCheck[]> {
  const ignored = await ignoredRepos(db), out: OpenCheck[] = [];
  for (const r of (await db.execute({ sql: "SELECT id,paths FROM repos WHERE ? IS NULL OR id=?", args: [repo, repo] })).rows) {
    const id = String(r.id);
    if (ignored.has(id)) continue;
    const folder = (JSON.parse(String(r.paths ?? "[]")) as string[])[0];
    // A renamed repo can still be listed under its old address: its notes belong to the new one.
    const checks = folder && repoIdentity(folder) === id ? findChecks(id, folder) : [];
    if (!checks.length) continue;
    const closed = new Set((await db.execute({ sql: "SELECT id FROM checks_closed WHERE repo_id=?", args: [id] })).rows.map((x) => String(x.id)));
    const covered = new Set((await listSettled(db, id)).flatMap((s) => s.covers));
    for (const c of checks) {
      if (closed.has(c.id)) continue;
      const items = c.items.filter((i) => !covered.has(coverKey(i.url)!));
      if (c.items.length && !items.length) continue;
      out.push({ ...c, items });
    }
  }
  return out.sort((a, b) => b.items.length - a.items.length || a.repo.localeCompare(b.repo) || a.file.localeCompare(b.file));
}

/** "I've checked this": agents are told before they check it again. "Not a check": it just leaves the list. */
export async function closeCheck(db: Client, b: { repo?: unknown; id?: unknown; action?: unknown }) {
  const repo = String(b.repo ?? "");
  if (b.action !== "settle" && b.action !== "skip") throw new Error("Choose what to do with this check.");
  const c = repo ? (await openChecks(db, repo)).find((x) => x.id === b.id) : null;
  if (!c) throw new Error("That note isn't in the repo any more.");
  if (b.action === "settle")
    await saveSettled(db, repo, "main", { text: `Checked by the engineer: ${c.note}`, why: `Marked as checked on Tracehare Crew's Checks page. The note is in ${c.file}.`,
      covers: c.items.length ? c.items.map((i) => i.url) : [`${c.file}:${c.line}`], source: "page", tool: "page", session: null });
  await db.execute({ sql: "INSERT OR IGNORE INTO checks_closed (repo_id,id,at) VALUES (?,?,?)", args: [repo, c.id, new Date().toISOString()] });
  return { ok: true };
}
