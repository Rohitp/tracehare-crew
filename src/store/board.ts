import type { Client } from "@libsql/client";
import { randomUUID } from "node:crypto";

export async function answer(db: Client, body: Record<string, unknown>) {
  const field = (key: string) => typeof body?.[key] === "string" ? body[key].trim() : "";
  const text = field("text");
  if (!text || text.length > 8000) throw Error("Choose between 1 and 8,000 characters for the answer.");
  // Copy the recipient and question from the exact note the engineer saw.
  const result = await db.execute({
    sql: `INSERT OR IGNORE INTO answers(id,repo_id,branch,who,session,question,question_at,text,created_at)
          SELECT ?,repo_id,branch,who,session,text,at,?,? FROM plan_notes
          WHERE repo_id=? AND branch=? AND who=? AND state='waiting' AND at=?
          RETURNING id,created_at`,
    args: [randomUUID(), text, new Date().toISOString(), field("repo"), field("branch"), field("who"), field("at")],
  });
  if (!result.rows.length) throw Error("That question changed or already has an answer. Reload the board.");
  return result.rows[0];
}

/** Cheap check hooks run first, so a hook with nothing queued skips the git calls. */
export async function hasPendingAnswers(db: Client) {
  return (await db.execute("SELECT 1 FROM answers WHERE delivered_at IS NULL LIMIT 1")).rows.length > 0;
}

export async function takeAnswers(db: Client, session: string | null, repo: string | null,
  branch: string | null, who: string | null, via: string) {
  const { rows } = await db.execute({
    sql: `UPDATE answers SET delivered_at=?, delivered_via=? WHERE delivered_at IS NULL AND rowid IN (
            SELECT rowid FROM answers WHERE delivered_at IS NULL AND session=?
            UNION ALL
            SELECT rowid FROM answers WHERE delivered_at IS NULL AND session IS NULL
              AND repo_id=? AND branch=? AND who=coalesce(
                ?, (SELECT coalesce(teammate,agent_type) FROM team_events
                    WHERE session=? AND event='TeammateIdle' ORDER BY ts DESC LIMIT 1), ?
              ) COLLATE NOCASE
          ) RETURNING text`,
    args: [new Date().toISOString(), via, session, repo, branch, who === "main" ? null : who, session, who],
  });
  return rows.map(r => "The engineer answered your question: " + r.text).join("\n");
}

export const claimMs = 30 * 60_000;
const cutoff = (at: number) => new Date(at - claimMs).toISOString();
const renewed = "max(claimed_at,coalesce(last_note_at,claimed_at))";

export async function taskAction(db: Client, action: string, repo: string, branch: string,
  session: string, worktree: string | null, args: Record<string, unknown>, now = Date.now(), tool: string | null = null) {
  const field = (key: string) => typeof args[key] === "string" ? args[key].trim() : "";
  const at = new Date(now).toISOString();
  if (action === "claim_task") {
    const title = field("title"), who = field("who");
    if (!title || !who) throw Error("Give the task title and your name or role.");
    const tx = await db.transaction("write");
    try {
      const prior = (await tx.execute({
        sql: "SELECT for_role FROM tasks WHERE repo_id=? AND branch=? AND title=?", args: [repo,branch,title],
      })).rows[0];
      const { rows } = await tx.execute({
        sql: `INSERT INTO tasks(id,repo_id,branch,title,state,holder,holder_session,holder_tool,worktree,claimed_at,created_at)
              VALUES(?,?,?,?,'claimed',?,?,?,?,?,?)
              ON CONFLICT(repo_id,branch,title) DO UPDATE SET state='claimed',holder=excluded.holder,
              holder_session=excluded.holder_session,holder_tool=excluded.holder_tool,
              worktree=excluded.worktree,claimed_at=excluded.claimed_at,last_note_at=NULL,for_role=NULL
              WHERE state='open' OR (state='claimed' AND (${renewed}<=? OR (holder_session=excluded.holder_session AND holder=excluded.holder)))
              RETURNING id`,
        args: [randomUUID(), repo, branch, title, who, session, tool, worktree, at, at, cutoff(now)],
      });
      if (!rows.length) throw Error("That task is already held by another agent or finished.");
      const notes = await tx.execute({
        sql: "SELECT who,text FROM task_notes WHERE task_id=? ORDER BY at DESC,rowid DESC LIMIT 5",
        args: [rows[0]!.id!],
      });
      await tx.commit();
      return [`Claimed ${title} (id ${rows[0]!.id}). Post a note within 30 min to keep it.`,
        ...(prior?.for_role ? [`The engineer requested the ${prior.for_role} agent.`] : []),
        ...notes.rows.reverse().map(n => `${n.who}: ${n.text}`)].join("\n");
    } finally { tx.close(); }
  }
  const task = field("task"), note = field(action === "task_note" ? "text" : action === "finish_task" ? "note" : "why");
  if (!task || (action === "task_note" && !note)) throw Error("Give the task id or title and a note when posting progress.");
  const tx = await db.transaction("write");
  try {
    const { rows } = await tx.execute({
      sql: `SELECT id,holder,title FROM tasks WHERE repo_id=? AND (id=? OR (title=? AND branch=?))
            AND holder_session=? AND state='claimed' AND ${renewed}>? ORDER BY id=? DESC LIMIT 1`,
      args: [repo, task, task, branch, session, cutoff(now), task],
    });
    const row = rows[0];
    if (!row) throw Error("You have no current claim on that task. Claim it before changing it.");
    if (note) await tx.execute({ sql: "INSERT INTO task_notes VALUES (?,?,?,?)", args: [row.id!, row.holder!, note, at] });
    const release = action === "release_task", done = action === "finish_task";
    const changes = release ? "state='open',holder=NULL,holder_session=NULL,holder_tool=NULL,worktree=NULL,claimed_at=NULL"
      : done ? "state='done',done_at=?" : "state='claimed'";
    await tx.execute({ sql: `UPDATE tasks SET ${changes},last_note_at=coalesce(?,last_note_at) WHERE id=?`,
      args: [...(done ? [at] : []), note ? at : null, row.id!] });
    await tx.commit();
    return `${release ? "Released" : done ? "Finished" : "Updated"} ${row.title}.`;
  } finally { tx.close(); }
}

export async function engineerTask(db: Client, action: "release" | "hand" | "done", body: Record<string, unknown>) {
  if (typeof body?.id !== "string" || !body.id.trim()) throw Error("Choose a task.");
  if (body.role !== undefined && typeof body.role !== "string") throw Error("Give the role as text.");
  if (body.note !== undefined && typeof body.note !== "string") throw Error("Give the note as text.");
  const id = body.id.trim(), role = body.role?.trim(), note = body.note?.trim();
  if (!["release","hand","done"].includes(action)) throw Error("Choose a task action.");
  if (action === "hand" && !role) throw Error("Enter a role.");
  const tx = await db.transaction("write");
  try {
    const task = (await tx.execute({sql:"SELECT title,state,holder FROM tasks WHERE id=?",args:[id]})).rows[0];
    if (!task) throw Error("That task doesn't exist.");
    if (task.state === "done") throw Error("That task is already done.");
    if (action === "release" && task.state !== "claimed") throw Error("No agent holds that task.");
    const at = new Date().toISOString();
    const text = action === "hand" ? `The engineer handed this to the ${role} agent${note ? ": " + note : "."}`
      : action === "release" ? "The engineer released the claim." : "The engineer marked this task done.";
    await tx.execute(action === "done" ? {
      sql: "UPDATE tasks SET state='done',done_at=?,last_note_at=?,for_role=NULL WHERE id=?", args:[at,at,id],
    } : {
      sql: `UPDATE tasks SET state='open',holder=NULL,holder_session=NULL,holder_tool=NULL,worktree=NULL,claimed_at=NULL,
            last_note_at=?,for_role=? WHERE id=?`, args:[at,action === "hand" ? role! : null,id],
    });
    await tx.execute({sql:"INSERT INTO task_notes VALUES (?,'the engineer',?,?)",args:[id,text,at]});
    await tx.commit();
    return {id,title:task.title,holder:task.holder,at};
  } finally { tx.close(); }
}

type TaskRow = {
  id: string; holder_tool: string | null; for_role: string | null; last_note_at: string | null;
  repo_id: string; branch: string; title: string; holder: string | null; holder_session: string | null;
  done_at: string | null; claimed_at: string | null; worktree: string | null; status: "claimed" | "expired" | "open" | "done"; thread: string;
};
export async function tasks(db: Client, repo: string | null, now = Date.now()) {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const { rows } = await db.execute({
    sql: `SELECT *, CASE WHEN state='claimed' AND ${renewed}<=? THEN 'expired' ELSE state END status,
          (SELECT json_group_array(json_object('who',who,'text',text,'at',at) ORDER BY at,rowid)
           FROM task_notes WHERE task_id=tasks.id) thread
          FROM tasks WHERE (? IS NULL OR repo_id=?) AND (done_at IS NULL OR done_at>=?) ORDER BY created_at`,
    args: [cutoff(now), repo, repo, midnight.toISOString()],
  });
  return (rows as unknown as TaskRow[]).map(({ thread, ...row }) => ({
    ...row, notes: JSON.parse(thread) as { who: string; text: string; at: string }[],
  }));
}
