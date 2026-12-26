import type { Client } from "@libsql/client";
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { stripPrivate } from "../logs/types.js";
import { redact } from "../privacy/redact.js";
import { insertRecord } from "./records.js";

/**
 * Things the engineer has already checked or decided, and what each one covers. Agents rarely search before they
 * check something, so Tracehare Crew brings the answer up itself, just before the check is repeated.
 */
export type Settled = { id: string; repo: string; text: string; quote: string | null; at: string; covers: string[] };

const DONE = "(?:verif\\w+|check(?:ed|d)?|confirm\\w*|clear(?:ed)|approv\\w+|review(?:ed)|test(?:ed)|decid\\w+|dis\\w*ss?ed|agree(?:d)|settled|answered|told|said|did|done)";
const SUBJECT = "\\b(?:i|we)(?:\\s?['’]?ve|\\s+have)?\\s+";
const ALREADY = new RegExp(`${SUBJECT}already\\s+${DONE}\\b|${SUBJECT}${DONE}\\b[^.?!\\n]{0,40}\\balready\\b|^already\\s+${DONE}\\b`, "i");

/** Whether the engineer's message says something is dealt with: "i already verified it", "we already decided that". */
export function saysSettled(prompt: string): boolean {
  const t = prompt.trim();
  if (t.length > 600) return false;
  // Judged a sentence at a time, so a question elsewhere in the message doesn't hide it.
  return (t.match(/[^.?!\n]+[.?!]*/g) ?? []).some((s) => ALREADY.test(s.trim()) && !s.trim().endsWith("?") && !/\b(but|still|although|not sure)\b/i.test(s));
}

/** A link or name in the form it is compared in, or null when it's too broad to compare (a whole site, a short word). */
export function coverKey(raw: string): string | null {
  const t = raw.trim().toLowerCase().replace(/[.,;:!?]+$/, "");
  const url = t.match(/^https?:\/\/(?:www\.)?([^#]+)/)?.[1]?.replace(/\/+$/, "");
  if (/^https?:/.test(t)) return url && url.includes("/") ? url : null;
  return t.length >= 5 ? t : null;
}
const isLink = (key: string) => /^[\w.-]+\.[a-z]{2,}(?::\d+)?\//.test(key);

/** Links in some text with the words they were shown as. */
export function linksIn(text: string): { label: string | null; url: string }[] {
  const out = new Map<string, { label: string | null; url: string }>();
  for (const m of text.matchAll(/\[([^\]]+)\]\(<?(https?:\/\/[^\s)>]+)>?\)|(https?:\/\/[^\s)>\]"'`]+)/g)) {
    const url = (m[2] ?? m[3]!).replace(/[.,;:!?]+$/, ""), key = coverKey(url);
    if (key && !out.has(key)) out.set(key, { label: m[1] ?? null, url });
  }
  return [...out.values()];
}
/** Links to work in progress and local pages change all the time: having looked at one settles nothing. */
const passing = (url: string) => /^https?:\/\/(?:localhost|127\.|\[::1\]|(?:www\.)?github\.com|(?:www\.)?claude\.ai)/i.test(url);

/** The last thing the agent wrote in a session's log, which is what "I already checked that" answers. */
export function lastAgentText(transcript: string | null | undefined): string {
  if (!transcript || !existsSync(transcript)) return "";
  const fd = openSync(transcript, "r");
  try {
    const size = fstatSync(fd).size, len = Math.min(size, 1_000_000), buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    for (const line of buf.toString("utf8").split("\n").reverse()) {
      if (!line.includes('"assistant"')) continue;
      try {
        const d = JSON.parse(line);
        // Claude Code keeps the reply under message; Codex under payload.
        const m = d.type === "assistant" && !d.isSidechain ? d.message : d.payload?.role === "assistant" ? d.payload : null;
        const text = Array.isArray(m?.content) ? m.content.filter((c: { type?: string }) => c.type === "text" || c.type === "output_text").map((c: { text?: string }) => c.text ?? "").join("\n").trim() : "";
        if (text) return text;
      } catch { /* the first line is usually cut short */ }
    }
    return "";
  } finally { closeSync(fd); }
}

export async function saveSettled(db: Client, repo: string, branch: string, s: { text: string; why: string; quote?: string; covers: string[]; source: "typed" | "agent" | "page"; tool: string; session: string | null }) {
  const covers = [...new Set(s.covers.map(coverKey).filter((k): k is string => !!k))].slice(0, 200);
  if (!covers.length) return null;
  const { id } = await insertRecord(db, repo, branch, { kind: "answer", text: s.text.slice(0, 1000), why: s.why.slice(0, 1000), quote: s.quote, who: "the engineer", scope: "repo" }, s.tool, s.session);
  await db.execute({ sql: "INSERT INTO settled (record_id,repo_id,covers,source) VALUES (?,?,?,?)", args: [id, repo, JSON.stringify(covers), s.source] });
  return id;
}

/**
 * The engineer typed that something is already dealt with. When the agent's last message linked to what it was about
 * to check, those links are saved as settled. Without links Tracehare Crew can't tell what "it" is, so the agent,
 * which knows, is asked to record it. Returns the line to tell the agent, or null.
 */
export async function catchSettled(db: Client, repo: string, branch: string, tool: string, session: string, typed: string, transcript: string | null | undefined): Promise<string | null> {
  if (!saysSettled(typed)) return null;
  const quote = redact(typed).slice(0, 300), said = redact(stripPrivate(lastAgentText(transcript)));
  const links = linksIn(said).filter((l) => !passing(l.url));
  if (!links.length)
    return "Tracehare Crew: the engineer says this is already settled, so don't check it again. So later agents don't either, call record_decision with kind \"answer\", their exact words in quote, and in settles the links, file names or ids it covers.";
  if ((await db.execute({ sql: "SELECT 1 FROM records r JOIN settled s ON s.record_id=r.id WHERE r.session=? AND r.quote=?", args: [session, quote] })).rows.length) return null;
  const names = links.map((l) => l.label ?? l.url);
  await saveSettled(db, repo, branch, { text: `Already settled by the engineer: ${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}`, why: `They said so after the agent wrote: ${said.replace(/\s+/g, " ").slice(0, 300)}`, quote, covers: links.map((l) => l.url), source: "typed", tool, session });
  return `Tracehare Crew saved this as settled by the engineer: ${names.slice(0, 8).join(", ")}. Don't check it again. Later agents will be told before they do.`;
}

export async function listSettled(db: Client, repo: string): Promise<Settled[]> {
  return (await db.execute({ sql: "SELECT r.id,r.text,r.quote,r.created_at,s.covers FROM settled s JOIN records r ON r.id=s.record_id WHERE s.repo_id=? AND r.removed_at IS NULL ORDER BY r.created_at DESC", args: [repo] })).rows
    .map((r) => ({ id: String(r.id), repo, text: String(r.text), quote: r.quote ? String(r.quote) : null, at: String(r.created_at), covers: JSON.parse(String(r.covers)) as string[] }));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whole links and names only: artworks/17229 isn't in artworks/172290. */
const mentions = (text: string, key: string) => new RegExp(`(?<![\\w-])${escape(key)}(?![\\w-])`).test(text);

/** Tools that hand work to another agent, by the last part of their name. */
const HANDS_OVER = /(?:^|__)(?:Agent|Task|SendMessage|send_message|start_session)$/;
const ASKS_TO_CHECK = /\b(?:check|verif|confirm|validat|review|read|open|fetch|look|research|find out|make sure)/i;
const SAYS_SKIP = /\b(?:skip|don['’]?t|do not|no need|already\s+(?:been\s+)?(?:confirmed|checked|verified|settled|cleared|decided))\b/i;

/**
 * Just before an agent opens a page or hands work to another agent: if that covers something the engineer settled,
 * the reason to stop, once per agent and answer. Asking again goes through, since the agent may want the page for
 * something else.
 */
export async function settledStop(db: Client, repo: string, input: { tool_name?: string; tool_input?: unknown; session_id?: string; agent_id?: unknown }): Promise<string | null> {
  if (!input.session_id) return null;
  const all = await listSettled(db, repo);
  if (!all.length) return null;
  const raw = JSON.stringify(input.tool_input ?? {}), text = raw.toLowerCase();
  const handsOver = HANDS_OVER.test(input.tool_name ?? "");
  if (handsOver && (!ASKS_TO_CHECK.test(raw) || SAYS_SKIP.test(raw))) return null;
  const agent = typeof input.agent_id === "string" && input.agent_id ? input.agent_id : "main";
  const lines: string[] = [];
  for (const s of all) {
    const hit = s.covers.filter((k) => (handsOver || isLink(k)) && mentions(text, k));
    if (!hit.length) continue;
    // Claimed before it's sent, so two calls at once can't both be stopped.
    const first = await db.execute({ sql: "INSERT OR IGNORE INTO settled_told (session,agent,record_id,at) VALUES (?,?,?,?)", args: [input.session_id, agent, s.id, new Date().toISOString()] });
    if (first.rowsAffected) lines.push(`- ${s.at.slice(0, 10)}: ${s.text.replace(/[.!?]?$/, ".")}${s.quote ? ` Their words: "${s.quote}"` : ""} (matches ${hit.slice(0, 5).join(", ")})`);
  }
  if (!lines.length) return null;
  return ["Tracehare Crew stopped this once, because the engineer has already settled it:", ...lines.slice(0, 5),
    "Use that answer instead of checking again. If you need this for another reason, such as downloading a file or because the engineer asked for a new check, run it again and it will go through."].join("\n");
}

export async function removeSettled(db: Client, id: string) {
  const r = await db.execute({ sql: "UPDATE records SET removed_at=? WHERE id=? AND id IN (SELECT record_id FROM settled) AND removed_at IS NULL", args: [new Date().toISOString(), id] });
  if (!r.rowsAffected) throw new Error("That answer isn't there any more.");
}
