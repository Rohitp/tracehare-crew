import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { ensureHome, leftAlone } from "../config.js";
import { repoIdentity } from "../repo/identity.js";
import type { Session } from "./types.js";

/** What scans kept from each log they have read, so a log that hasn't changed isn't read again. */
export const savedDir = () => join(ensureHome(), "read-logs");

/** Changes whenever the code that reads logs does, so a session saved by an older reader is read again. */
let readers = "";
function readersVersion() {
  if (!readers) {
    const ext = extname(fileURLToPath(import.meta.url)), h = createHash("sha1");
    for (const f of ["claude-code", "codex", "types"]) h.update(readFileSync(fileURLToPath(new URL(`./${f}${ext}`, import.meta.url))));
    readers = h.digest("hex");
  }
  return readers;
}

const stamp = (file: string) => { try { const s = statSync(file); return `${s.size}:${s.mtimeMs}`; } catch { return "-"; } };

/**
 * Reads logs through the saved copies. Only for readers whose result depends on nothing but the log (and, for a
 * subagent, the .meta.json beside it): Claude Code's and Codex's.
 *
 * Only a scan saves, since it knows which repos you've stopped. Everything else just reads what's there.
 */
export function savedLogs(save: boolean, stopped: Set<string>) {
  const mayKeep = (s: Session) => !leftAlone(s.tool) && !(stopped.size && s.cwd && stopped.has(repoIdentity(s.cwd) ?? ""));
  const dir = savedDir(), used = new Set<string>();
  let have = new Set<string>();
  if (save) mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { have = new Set(readdirSync(dir)); } catch { /* no scan yet */ }
  return {
    read(file: string, reader: (file: string) => Session): Session {
      const name = `${createHash("sha1").update(file).digest("hex")}.gz`, at = join(dir, name);
      // Taken before reading: a log that grows meanwhile won't match next time, and is read again.
      const key = [readersVersion(), stamp(file), stamp(file.replace(/\.jsonl$/, ".meta.json"))].join(" ");
      if (have.has(name)) {
        try {
          const text = gunzipSync(readFileSync(at)).toString("utf8"), nl = text.indexOf("\n");
          if (text.slice(0, nl) === key) { const s: Session = JSON.parse(text.slice(nl + 1)); if (mayKeep(s)) used.add(name); return s; }
        } catch { /* a damaged copy: read the log */ }
      }
      const s = reader(file);
      if (!save || !mayKeep(s)) return s;
      const text = JSON.stringify(s);
      // Passages marked private are never stored, and the readers only strip them from what you typed.
      if (/<private>/i.test(text)) return s;
      try {
        const part = `${at}.${process.pid}`;
        writeFileSync(part, gzipSync(`${key}\n${text}`, { level: 1 }), { mode: 0o600 });
        renameSync(part, at);
        used.add(name);
      } catch { /* a full disk: the log is read again next time */ }
      return s;
    },
    /** Removes copies of logs that are gone, changed, or belong to a repo you've stopped. */
    tidy() {
      if (save) for (const name of have) if (!used.has(name)) rmSync(join(dir, name), { force: true });
    },
  };
}
