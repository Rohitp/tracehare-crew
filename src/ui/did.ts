import { basename } from "node:path";
import type { LogEvent, Session } from "../logs/types.js";
import { costOf } from "../workflow/prices.js";
import type { RunSession } from "../workflow/runs.js";
import { plain } from "./words.js";

/** What an agent did, from its log: actions only. What was typed, said or printed never goes to the page. */
export type Did = {
  commands: number; failed: number;
  /** Names of the files it changed, newest first. Null when only a saved run is left, which doesn't list them. */
  files: string[] | null;
  last?: { text: string; at: string };
  /** Estimated dollars at list price, or null when the model or its price isn't known. */
  cost: number | null;
  /** When it was really doing something: a stretch ends after 10 minutes without a step. */
  busy: [number, number][];
};
const IDLE_MS = 10 * 60_000;
const changes = (e: LogEvent) => e.k === "file" && !e.failed && /edit|write|patch/i.test(e.tool);

function action(e: LogEvent): string | undefined {
  if (e.k === "cmd") {
    const failed = e.failed ? ", which failed" : "";
    if (e.about) return plain(e.about).replace(/[.\s]+$/, "") + failed;
    // The first line without folder changes and variables, cut short: what ran, not the whole script.
    const line = plain(e.cmd).split("\n").find(l => l.trim())?.trim() ?? "";
    const first = line.replace(/^(?:(?:cd|export)\s[^;&]*(?:;|&&)\s*|\w+=[^\s;&]*(?:;|&&)?\s+)+/, "") || line;
    return `Ran ${first.length > 80 ? first.slice(0, 79) + "…" : first}${failed}`;
  }
  if (e.k === "file") {
    const verb = /edit|patch|write/i.test(e.tool) ? "Edited" : /grep|glob|search/i.test(e.tool) ? "Searched" : e.tool === "skill" ? "Used the skill" : "Read";
    return `${verb} ${plain(basename(e.path) || e.path)}${e.failed ? ", which failed" : ""}`;
  }
}

const known = new WeakMap<Session, Did>();
export function didOf(s?: Session, saved?: RunSession): Did | undefined {
  if (!s) return saved && { commands: saved.commands, failed: saved.failed_commands, files: null, cost: saved.cost_usd, busy: [] };
  const have = known.get(s);
  if (have) return have;
  const files = new Set<string>();
  let commands = 0, failed = 0, last: Did["last"];
  for (let i = s.events.length - 1; i >= 0; i--) {
    const e = s.events[i]!;
    if (e.k === "cmd") { commands++; if (e.failed) failed++; }
    if (e.k === "file" && changes(e)) files.add(e.path);
    if (!last && e.ts) { const text = action(e); if (text) last = { text, at: e.ts }; }
  }
  const times = [...s.events.map(e => e.ts), ...(s.turns ?? []).map(t => t.ts)].map(t => Date.parse(t)).filter(Number.isFinite).sort((a, b) => a - b);
  const busy: [number, number][] = [];
  for (const t of times) {
    const now = busy.at(-1);
    if (now && t - now[1] <= IDLE_MS) now[1] = t;
    else busy.push([t, t]);
  }
  const used = s.usage && (s.usage.input || s.usage.output);
  const did: Did = { commands, failed, files: [...files].map(f => plain(basename(f))), last, cost: used ? costOf(s.model, s.usage!) : null, busy };
  known.set(s, did);
  return did;
}
