import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { openDb } from "../src/store/db.js";
import { useHome } from "./helpers.js";
import { repoIdentity } from "../src/repo/identity.js";
import { tasks } from "../src/store/board.js";
import { subagentActive, subagentStarted, subagentStopped, subagentTitle, teamTask } from "../src/store/auto-tasks.js";

let db: Awaited<ReturnType<typeof openDb>>, root: string, where: { repo: string; branch: string; cwd: string };
beforeEach(async () => {
  root = useHome();
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  where = { repo: repoIdentity(root)!, branch: "main", cwd: root };
  db = await openDb();
  await db.execute({ sql: "INSERT INTO repos VALUES (?, '[]', 0)", args: [where.repo] });
});
afterEach(() => { db.close(); vi.useRealTimers(); });

const transcript = (...calls: Record<string, unknown>[]) => {
  const file = join(root, "parent.jsonl");
  writeFileSync(file, calls.map(input => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Agent", id: "x", input }] } })).join("\n") + "\n");
  return file;
};

it("names the task after the newest description the parent gave that kind of subagent", () => {
  const file = transcript({ description: "Review the README", subagent_type: "Explore" }, { description: "Fix the login form" }, { description: "Old explore job", subagent_type: "Explore" });
  expect(subagentTitle(file, "general-purpose")).toBe("Fix the login form");
  expect(subagentTitle(file, "Explore")).toBe("Old explore job");
  expect(subagentTitle(join(root, "missing.jsonl"), "Explore")).toBeNull();
});

it("holds a task while a subagent runs and finishes it when it stops", async () => {
  const file = transcript({ description: "Fix the login form" });
  await subagentStarted(db, where, { agent_id: "agent-1", agent_type: "general-purpose", transcript_path: file });
  let [t] = await tasks(db, where.repo);
  expect(t).toMatchObject({ title: "Fix the login form", status: "claimed", holder: "general-purpose", holder_tool: "claude-code" });
  await subagentActive(db, "agent-1");
  expect(await subagentStopped(db, "agent-1")).toBe(1);
  [t] = await tasks(db, where.repo);
  expect(t).toMatchObject({ status: "done" });
  expect(t!.notes[0]?.text).toBe("Finished.");
});

it("gives two subagents doing the same job a row each, and reuses a finished title", async () => {
  const file = transcript({ description: "Run the tests" });
  await subagentStarted(db, where, { agent_id: "aaaaaa1", agent_type: "general-purpose", transcript_path: file });
  await subagentStarted(db, where, { agent_id: "bbbbbb2", agent_type: "general-purpose", transcript_path: file });
  expect((await tasks(db, where.repo)).map(t => t.title).sort()).toEqual(["Run the tests", "Run the tests (bbbbbb)"]);
  await subagentStopped(db, "aaaaaa1");
  await subagentStarted(db, where, { agent_id: "cccccc3", agent_type: "general-purpose", transcript_path: file });
  expect((await tasks(db, where.repo)).filter(t => t.status === "claimed")).toHaveLength(2);
});

it("falls back to the agent's type when the parent's call can't be read", async () => {
  await subagentStarted(db, where, { agent_id: "a", agent_type: "Explore", transcript_path: null });
  expect((await tasks(db, where.repo))[0]?.title).toBe("Explore job");
});

it("copies an agent team's own tasks", async () => {
  await teamTask(db, where, "TaskCreated", "Write the migration", null);
  expect((await tasks(db, where.repo))[0]).toMatchObject({ title: "Write the migration", status: "open" });
  await teamTask(db, where, "TaskCompleted", "Write the migration", "builder");
  expect((await tasks(db, where.repo))[0]).toMatchObject({ status: "done", holder: "builder" });
});
