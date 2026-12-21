import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";
import { saveSettings } from "../src/config.js";
import { scanLogs } from "../src/logs/discover.js";
import { savedDir } from "../src/logs/saved.js";
import { repoIdentity } from "../src/repo/identity.js";
import { openDb } from "../src/store/db.js";
import { deleteRepoData } from "../src/store/ignore.js";
import { tmp, useHome } from "./helpers.js";

let dir = "", repo = "";
const line = (text: string) => JSON.stringify({ type: "user", cwd: repo, timestamp: "2026-11-01T10:00:00Z", message: { content: text } }) + "\n";
const log = (name: string, text: string) => { const f = join(dir, `${name}.jsonl`); writeFileSync(f, line(text)); return f; };
const typed = (save = true, ignored = new Set<string>()) => scanLogs(ignored, save).sessions.flatMap((s) => s.events.map((e) => (e.k === "typed" ? e.text : ""))).sort();
const saved = () => (existsSync(savedDir()) ? readdirSync(savedDir()) : []);

beforeEach(() => {
  useHome(); const root = tmp(); process.env.MUNINN_LOG_ROOT = root;
  dir = join(root, "claude", "projects", "p"); mkdirSync(dir, { recursive: true });
  repo = tmp(); execFileSync("git", ["init", "-q", repo]);
});
afterEach(() => { delete process.env.MUNINN_LOG_ROOT; });

it("doesn't read an unchanged log again, and reads one that changed", () => {
  const f = log("a", "use pnpm"), mtime = new Date("2026-11-01T10:00:00Z"); log("b", "use tabs");
  utimesSync(f, mtime, mtime);
  const first = JSON.stringify(scanLogs(new Set(), true).sessions);
  expect(JSON.stringify(scanLogs(new Set(), true).sessions)).toBe(first);
  // Different words, same size and time: only a saved copy still says pnpm.
  writeFileSync(f, line("use yarn")); utimesSync(f, mtime, mtime);
  expect(typed()).toEqual(["use pnpm", "use tabs"]);
  writeFileSync(f, line("use pnpm") + line("and commit often"));
  expect(typed()).toEqual(["and commit often", "use pnpm", "use tabs"]);
});

it("reads the log when a saved copy is damaged, and removes copies of logs that are gone", () => {
  log("a", "use pnpm"); const b = log("b", "use tabs"); typed();
  for (const f of saved()) writeFileSync(join(savedDir(), f), "broken");
  expect(typed()).toEqual(["use pnpm", "use tabs"]);
  rmSync(b); typed();
  expect(saved()).toHaveLength(1);
});

it("keeps nothing from stopped repos, tools left alone, or logs with private passages", () => {
  log("a", "use pnpm");
  const f = join(dir, "p.jsonl"); writeFileSync(f, line("hi") + JSON.stringify({ type: "assistant", cwd: repo, timestamp: "2026-11-01T10:00:01Z", message: { content: [{ type: "text", text: "you said <private>hunter2</private>" }] } }) + "\n");
  typed();
  expect(saved().map((n) => gunzipSync(readFileSync(join(savedDir(), n))).toString()).join()).not.toContain("hunter2");
  expect(saved()).toHaveLength(1);
  typed(true, new Set([repoIdentity(repo)!]));
  expect(saved()).toEqual([]);
  saveSettings({ leaveAlone: ["claude-code"] }); typed();
  expect(saved()).toEqual([]);
});

it("writes nothing outside a scan, and forgets everything when a repo's data is deleted", async () => {
  log("a", "use pnpm"); typed(false);
  expect(saved()).toEqual([]);
  typed(); expect(saved()).toHaveLength(1);
  const db = await openDb(); await deleteRepoData(db, repoIdentity(repo)!); db.close();
  expect(saved()).toEqual([]);
});
