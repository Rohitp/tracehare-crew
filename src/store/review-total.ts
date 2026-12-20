import type { Client } from "@libsql/client";
import { listProposals } from "../propose/store.js";
import { uncheckedLessons } from "./agent-lessons.js";
import { listLessons, waitingEdits } from "./lessons.js";

/**
 * Everything waiting in Review for one repo (or all): suggested lessons, new wording for kept lessons, proposed
 * changes, and lessons agents added that the engineer hasn't checked. The page and `crew` both show this number,
 * so they agree.
 */
export async function reviewTotal(db: Client, repo: string | null) {
  const [suggested, edits, changes, added] = await Promise.all([
    listLessons(db, { repo, status: "proposed" }), waitingEdits(db, repo), listProposals(db, repo, "proposed"), uncheckedLessons(db, repo),
  ]);
  return { suggestions: suggested.length + edits.length + changes.length, added: added.length, total: suggested.length + edits.length + changes.length + added.length };
}
