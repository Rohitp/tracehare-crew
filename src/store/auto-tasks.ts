import type { Client } from "@libsql/client";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";

/**
 * Tasks Tracehare Crew makes on its own, so the Tasks page fills without any agent calling claim_task:
 * a Claude Code subagent is a task from when it starts until it stops, and an agent team's own tasks
 * (TaskCreated, TaskCompleted) are copied in. The agent never has to remember a tool call.
 */

/** The short description the parent agent gave the subagent, read from the end of the parent's transcript. */
export function subagentTitle(transcript: string | null, agentType: string | null, tailBytes = 256 * 1024): string | null {
  if (!transcript) return null;
  let text = "";
  try {
    const size = statSync(transcript).size, start = Math.max(0, size - tailBytes);
    const fd = openSync(transcript, "r");
    try {
      const buf = Buffer.alloc(size - start);
      readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf8");
    } finally { closeSync(fd); }
  } catch { return null; }
  // The newest call that started an agent of this type.
  for (const line of text.split("\n").reverse()) {
    if (!line.includes('"tool_use"')) continue;
    let entry: any;
    try { entry = JSON.parse(line); } catch { continue; }
    const calls = Array.isArray(entry?.message?.content) ? entry.message.content : [];
    for (const c of [...calls].reverse()) {
      if (c?.type !== "tool_use" || !["Agent", "Task"].includes(c.name)) continue;
      const type = c.input?.subagent_type || "general-purpose";
      if (agentType && type !== agentType) continue;
      const d = typeof c.input?.description === "string" ? c.input.description.trim() : "";
      if (d) return d.slice(0, 120);
    }
  }
  return null;
}

type Where = { repo: string; branch: string; cwd: string };
const now = () => new Date().toISOString();
const holderKey = (agentId: string) => "subagent:" + agentId;

/** A subagent started: it holds a task named after its job until it stops. */
export async function subagentStarted(db: Client, where: Where, input: { agent_id?: unknown; agent_type?: unknown; transcript_path?: unknown }) {
  const agentId = typeof input.agent_id === "string" && input.agent_id ? input.agent_id : null;
  if (!agentId) return null;
  const type = typeof input.agent_type === "string" && input.agent_type ? input.agent_type : null;
  const described = subagentTitle(typeof input.transcript_path === "string" ? input.transcript_path : null, type);
  const title = described || `${type && type !== "general-purpose" ? type : "Subagent"} job`;
  const at = now();
  // A title used before on this branch is taken over, unless another agent is still on it; then the new one gets its own row.
  const insert = (t: string) => db.execute({
    sql: `INSERT INTO tasks(id,repo_id,branch,title,state,holder,holder_session,holder_tool,worktree,claimed_at,created_at)
          VALUES(?,?,?,?,'claimed',?,?,'claude-code',?,?,?)
          ON CONFLICT(repo_id,branch,title) DO UPDATE SET state='claimed',holder=excluded.holder,holder_session=excluded.holder_session,
          holder_tool='claude-code',worktree=excluded.worktree,claimed_at=excluded.claimed_at,last_note_at=NULL,done_at=NULL,for_role=NULL
          WHERE tasks.state<>'claimed' RETURNING id`,
    args: [randomUUID(), where.repo, where.branch, t, type || "subagent", holderKey(agentId), basename(where.cwd), at, at],
  });
  let { rows } = await insert(title);
  if (!rows.length) ({ rows } = await insert(`${title} (${agentId.slice(0, 6)})`));
  return rows[0]?.id ? String(rows[0].id) : null;
}

/** The subagent's own commands keep its task current, so a long job isn't shown as abandoned. */
export async function subagentActive(db: Client, agentId: string) {
  await db.execute({ sql: "UPDATE tasks SET last_note_at=? WHERE holder_session=? AND state='claimed'", args: [now(), holderKey(agentId)] });
}

/** The subagent stopped: its task is done. */
export async function subagentStopped(db: Client, agentId: string) {
  const at = now();
  const { rows } = await db.execute({
    sql: "UPDATE tasks SET state='done',done_at=?,last_note_at=? WHERE holder_session=? AND state='claimed' RETURNING id,holder",
    args: [at, at, holderKey(agentId)],
  });
  for (const r of rows) await db.execute({ sql: "INSERT INTO task_notes VALUES (?,?,?,?)", args: [r.id!, String(r.holder ?? "subagent"), "Finished.", at] });
  return rows.length;
}

/** An agent team's own task list: a created task is open until a teammate completes it. */
export async function teamTask(db: Client, where: Where, event: "TaskCreated" | "TaskCompleted", subject: string | null, teammate: string | null) {
  const title = subject?.trim().slice(0, 120);
  if (!title) return;
  const at = now();
  if (event === "TaskCreated") {
    await db.execute({
      sql: `INSERT INTO tasks(id,repo_id,branch,title,state,created_at) VALUES(?,?,?,?,'open',?)
            ON CONFLICT(repo_id,branch,title) DO NOTHING`,
      args: [randomUUID(), where.repo, where.branch, title, at],
    });
    return;
  }
  await db.execute({
    sql: `INSERT INTO tasks(id,repo_id,branch,title,state,holder,done_at,last_note_at,created_at) VALUES(?,?,?,?,'done',?,?,?,?)
          ON CONFLICT(repo_id,branch,title) DO UPDATE SET state='done',done_at=excluded.done_at,last_note_at=excluded.last_note_at,
          holder=coalesce(excluded.holder,tasks.holder)`,
    args: [randomUUID(), where.repo, where.branch, title, teammate, at, at, at],
  });
}
