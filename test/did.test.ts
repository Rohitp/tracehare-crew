import { expect, it } from "vitest";
import type { LogEvent, Session } from "../src/logs/types.js";
import { didOf } from "../src/ui/did.js";
import { timeline } from "../src/ui/timeline.js";
import type { Run } from "../src/workflow/runs.js";

const at = (minute: number) => new Date(minute * 60000).toISOString();
const session = (events: LogEvent[], more: Partial<Session> = {}): Session => ({ id: "s", tool: "claude-code", cwd: "", clientVersion: "1", unknown: 0, events, ...more });
const cmd = (cmd: string, minute: number, more = {}): LogEvent => ({ k: "cmd", cmd, failed: false, output: "printed secret", ts: at(minute), ...more });
const edit = (path: string, minute: number, failed = false): LogEvent => ({ k: "file", tool: "edit", path, failed, output: "", ts: at(minute) });

it("says what an agent did from its log, without anything typed, said or printed", () => {
  const did = didOf(session([
    { k: "typed", text: "typed secret", ts: at(0) }, cmd("pnpm test", 1, { failed: true }), edit("/a/one.ts", 2), edit("/a/one.ts", 3), edit("/a/two.ts", 4), edit("/a/no.ts", 5, true),
    cmd("ls", 40), { k: "agent", text: "said secret", ts: at(41) },
  ], { model: "claude-opus-5-5", usage: { input: 1e6, output: 0, cacheRead: 0 } }))!;
  expect(did).toMatchObject({ commands: 2, failed: 1, files: ["two.ts", "one.ts"], cost: 4, last: { text: "Ran ls", at: at(40) } });
  // Half an hour without a step is a break, so there are two stretches.
  expect(did.busy).toEqual([[0, 5 * 60000], [40 * 60000, 41 * 60000]]);
  expect(JSON.stringify(did)).not.toContain("secret");
});

it("uses the agent's own words for a command, and otherwise skips folder changes and variables", () => {
  const last = (e: LogEvent) => didOf(session([e]))!.last!.text;
  expect(last(cmd("cd /x && pnpm test", 1, { about: "Run the tests", failed: true }))).toBe("Run the tests, which failed");
  expect(last(cmd("S=/tmp/x; cd /repo/a && CI=1 pnpm test\nmore", 1))).toBe("Ran pnpm test");
  expect(last(cmd("cd /repo", 1))).toBe("Ran cd /repo");
});

it("shows a session that stopped and started again as one row, with its breaks", () => {
  const run = (id: string, start: number, end: number) => ({ id, repo_id: "shop", handoffs: [], sessions: [{ id: "s", role: "builder", tool: "codex", branch: "main",
    started_at: at(start), ended_at: at(end), parent_session: null, title: "Fix login", commands: 3, failed_commands: 1, cost_usd: 2 }] }) as unknown as Run;
  const { rows } = timeline([run("a", 0, 10), run("b", 60, 70)], [], [], 0, 100 * 60000, 100 * 60000);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ task: "Fix login", run: "b", did: { commands: 3, failed: 1 }, busy: [[0, 10 * 60000], [60 * 60000, 70 * 60000]] });
});
