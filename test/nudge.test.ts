import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { deliver } from "../src/deliver/hook.js";
import { repoIdentity } from "../src/repo/identity.js";
import { openDb } from "../src/store/db.js";
import { ensureRepo } from "../src/store/lessons.js";
import { indexSessions } from "../src/store/sessions.js";
import { fakeEmbed, tmp, useHome } from "./helpers.js";

let root = ""; let repo = "";
beforeEach(async () => { useHome(); root = join(tmp(), "shop"); mkdirSync(root); execFileSync("git", ["init", "-q", root]); repo = repoIdentity(root)!; await ensureRepo(await openDb(), repo, root); });

describe("telling agents to look things up", () => {
  it("says when at the start, and again right after the conversation is compressed", async () => {
    const db = await openDb();
    const file = join(tmp(), "log.jsonl"); writeFileSync(file, "x");
    await indexSessions(db, [{ id: "s1", tool: "claude-code", cwd: root, clientVersion: "1", unknown: 0, file, events: [
      { k: "typed", text: "rename the package to Tracehare Crew", ts: "2026-11-20T13:55:00.000Z" },
      { k: "agent", text: "Renamed, because the shorter name was taken on npm.", ts: "2026-11-20T13:55:10.000Z" },
    ] }], fakeEmbed);
    const start = await deliver(db, "claude-code", { hook_event_name: "SessionStart", source: "startup", session_id: "a", cwd: root });
    expect(start).toContain('crew related "that decision or fix"');
    const after = await deliver(db, "claude-code", { hook_event_name: "SessionStart", source: "compact", session_id: "a", cwd: root });
    expect(after).toContain("This conversation was just compressed");
    expect(after).toContain('crew recall "what you\'re looking for": this repo\'s stored sessions (1)');
    expect(await deliver(db, "claude-code", { hook_event_name: "SessionStart", source: "resume", session_id: "a", cwd: root })).toBeNull();
  });
});

describe("with Tracehare Crew's MCP server set up in Claude Code", () => {
  it("names the tools first, with the commands as the fallback", async () => {
    const db = await openDb();
    const file = join(tmp(), "log.jsonl"); writeFileSync(file, "x");
    await indexSessions(db, [{ id: "s1", tool: "claude-code", cwd: root, clientVersion: "1", unknown: 0, file, events: [
      { k: "typed", text: "rename the package", ts: "2026-11-20T13:55:00.000Z" }, { k: "agent", text: "Renamed.", ts: "2026-11-20T13:55:10.000Z" },
    ] }], fakeEmbed);
    writeFileSync(process.env.MUNINN_CLAUDE_JSON!, JSON.stringify({ mcpServers: { "tracehare-crew": { command: "node" } } }));
    const start = await deliver(db, "claude-code", { hook_event_name: "SessionStart", source: "startup", session_id: "b", cwd: root });
    expect(start).toContain('the Tracehare Crew tool search_history (or run crew recall "what you\'re looking for")');
    expect(start).toContain("the Tracehare Crew tool get_runs");
    const after = await deliver(db, "claude-code", { hook_event_name: "SessionStart", source: "compact", session_id: "b", cwd: root });
    expect(after).toContain("the Tracehare Crew tools where_left_off and get_plan");
  });
});

describe("Tracehare Crew's MCP server through the crew-panel plugin", () => {
  it("counts as set up, since it survives running sessions rewriting ~/.claude.json", async () => {
    const { hasMcp } = await import("../src/deliver/hook.js");
    expect(hasMcp()).toBe(false);
    writeFileSync(process.env.MUNINN_CLAUDE_SETTINGS!, JSON.stringify({ enabledPlugins: { "crew-panel@tracehare-crew": true } }));
    expect(hasMcp()).toBe(true);
    writeFileSync(process.env.MUNINN_CLAUDE_SETTINGS!, JSON.stringify({ enabledPlugins: { "crew-panel@tracehare-crew": false } }));
    expect(hasMcp()).toBe(false);
  });
});

describe("the log of what Tracehare Crew told agents", () => {
  it("records the repo, and the reminder and plan as well as lessons", async () => {
    const db = await openDb();
    const file = join(tmp(), "log.jsonl"); writeFileSync(file, "x");
    await indexSessions(db, [{ id: "s1", tool: "claude-code", cwd: root, clientVersion: "1", unknown: 0, file, events: [
      { k: "typed", text: "rename the package", ts: "2026-11-20T13:55:00.000Z" }, { k: "agent", text: "Renamed.", ts: "2026-11-20T13:55:10.000Z" },
    ] }], fakeEmbed);
    const { addItem } = await import("../src/plan/plan.js");
    const { execFileSync } = await import("node:child_process");
    execFileSync("git", ["-C", root, "checkout", "-q", "-b", "main"]);
    await addItem(db, repo, "main", "open", "Publish 0.2.0", { person: true });
    await deliver(db, "claude-code", { hook_event_name: "SessionStart", source: "startup", session_id: "c", cwd: root });
    const rows = (await db.execute({ sql: "SELECT repo, kind FROM deliveries WHERE session='c' AND outcome='sent' ORDER BY kind", args: [] })).rows.map((r) => [r.repo, r.kind]);
    expect(rows).toEqual([[repo, "note"], [repo, "plan"]]);
  });
});
