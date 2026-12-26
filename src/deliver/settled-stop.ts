import type { Client } from "@libsql/client";
import { randomUUID } from "node:crypto";
import { repoIdentity } from "../repo/identity.js";
import { getDial } from "../store/dial.js";
import { ignoredRepos } from "../store/ignore.js";
import { settledStop } from "../store/settled.js";
import { fromCursor, type HookInput } from "./hook.js";

/** The hook's answer before a tool call: refuse it once with the reason, or null to let it through. */
export async function stopSettled(db: Client, client: string, input: HookInput): Promise<string | null> {
  if (fromCursor(input) || !input.cwd) return null;
  // Most repos have nothing settled: one lookup, before any git call.
  if (!(await db.execute("SELECT 1 FROM settled LIMIT 1")).rows.length) return null;
  const repo = repoIdentity(input.cwd);
  if (!repo || (await ignoredRepos(db)).has(repo)) return null;
  // Set to quiet, or to speak only when a session starts: Tracehare Crew never interrupts work.
  if (["quiet", "start"].includes(await getDial(db, repo))) return null;
  const why = await settledStop(db, repo, input);
  if (!why) return null;
  await db.execute({ sql: "INSERT INTO deliveries (id,ts,tool,session,event,source,lesson_id,outcome,tokens,repo,kind) VALUES (?,?,?,?,'PreToolUse',NULL,NULL,'sent',?,?,'settled')", args: [randomUUID(), new Date().toISOString(), client, input.session_id ?? null, Math.ceil(why.length / 4), repo] });
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
}
