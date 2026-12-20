import { ignoredRepos } from "../store/ignore.js";
import { agentName } from "../actor.js";
import type { Client } from "@libsql/client";
import { basename, join, sep } from "node:path";
import { lstat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { liveAgents, ACTIVE_MS, NOTE_MS, rootsOf } from "../plan/live.js";
import { spanOf } from "../logs/types.js";
import { changedSince, compare, listWorktrees, onBranch, removeCommand, type Worktree } from "../repo/worktrees.js";
import { insertRecord } from "../store/records.js";
import { roleOf, type Run } from "../workflow/runs.js";
import { plain, roleName } from "./board.js";

type Activity = { at: string; role: string; tool: string; active?: boolean };
type Split = { ahead: number; behind: number };
type Tree = Worktree & { repo: string; off: string | null; split: Split | null; loose: boolean; agent: Activity | null; command: string | null };
type Change = { tree: Tree; dirty: boolean };

function warning(a: Change, b: Change, file: string) {
  if (a.dirty && !b.dirty) [a,b] = [b,a];
  const { repo, off, branch, base } = a.tree;
  const target = off || b.tree.off || branch || b.tree.branch || base;
  const name = (t: Tree) => t.agent && !["agent","side session"].includes(t.agent.role) ? t.agent.role : t.main ? "main checkout" : plain(basename(t.path));
  const first = name(a.tree), second = name(b.tree);
  const label = (t: Tree) => t.agent && !["agent","side session"].includes(t.agent.role)
    ? agentName(t.agent.role, t.agent.tool) : t.main ? "the main checkout" : "the " + name(t) + " worktree";
  return { repo, branch: target, file: plain(file), first: label(a.tree), second: label(b.tree), previousOrder: orderText({first: "the " + first, second: "the " + second}), firstDirty: a.dirty, secondDirty: b.dirty, paths: [a.tree.path, b.tree.path] };
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function clashes(trees: Tree[], onlyPair?: string) {
  // Shared files can occur in many pairs. Read their metadata once per scan.
  const states = new Map<string, Promise<string | null>>();
  function state(path: string) {
    if (!states.has(path)) states.set(path, lstat(path, {bigint:true})
      .then(s => String(s.mtimeNs) + ":" + s.size).catch(() => null));
    return states.get(path)!;
  }
  // Keep recent activity for the checkout list, but only compare active agents.
  const live = trees.filter(t => t.agent && t.agent.active !== false);
  // The default branch moving on isn't a clash: that's "behind main". Only its uncommitted changes count.
  const own = (t: Tree, other: Tree) => (t.branch && t.branch === t.base) || (t.sha && t.sha === other.sha) ? Promise.resolve([] as string[])
    : t.sha && other.sha ? changedSince(t.path, t.sha, other.sha) : Promise.resolve(null);
  // Submit independent comparisons together. The Git queue caps the process count.
  const pairs = live.flatMap((a, i) => live.slice(i + 1).filter(b => a.repo === b.repo).map(b => ({ a, b })));
  const result = await Promise.all(pairs.map(async ({ a, b }) => {
    const sides = [a,b].sort((x,y) => x.path.localeCompare(y.path));
    const pair = digest([a.repo,...sides.map(t => [t.path,t.branch])]);
    if (onlyPair && onlyPair !== pair) return null;
    // Compare each side from where the two split, so history both share (the work branch they started from) isn't a clash.
    const [ac, bc] = await Promise.all([own(a, b), own(b, a)]);
    const aDirty = new Set(a.uncommitted), bDirty = new Set(b.uncommitted);
    const aFiles = new Set([...aDirty, ...(ac ?? a.committed ?? [])]);
    const common = [...new Set([...bDirty, ...(bc ?? b.committed ?? [])])].filter(f => aFiles.has(f)).sort();
    if (!common.length) return null;
    // One decision covers the pair even when they share many files.
    const file = common[0]!;
    const files = await Promise.all(common.map(async file => {
      const metadata = await Promise.all(sides.map(t => state(join(t.path,file))));
      return [file,...metadata];
    }));
    const id = digest([pair,files]);
    return { id, pair, ...warning({ tree: a, dirty: aDirty.has(file) }, { tree: b, dirty: bDirty.has(file) }, file), count: common.length };
  }));
  return result.filter(c => c !== null);
}

async function forRepo(db: Client, repo: string, fresh: boolean): Promise<Tree[]> {
  const roots = await rootsOf(db, repo);
  const trees = [...new Map((await Promise.all(roots.map(root => listWorktrees(root,fresh)))).flat().map(t => [t.path,t])).values()];
  if (!trees.length) return [];
  const now = Date.now(), since = new Date(now - NOTE_MS).toISOString();
  const agents = new Map<string, Activity>();
  const assign = (tree: Worktree | undefined, at: string, role: string, tool: string, active = false) => {
    if (!tree || !at || at < since) return;
    const prev = agents.get(tree.path);
    if (!prev || (active && !prev.active) || (active === prev.active && prev.at < at))
      agents.set(tree.path, { at, role: roleName(role), tool, active });
  };
  const notes = (await db.execute({sql: "SELECT * FROM plan_notes WHERE repo_id=? AND at>=? ORDER BY at DESC",args:[repo,since]})).rows;
  const match = (folder: string | null, branch: string | null) =>
    trees.find(t => folder && (t.path === folder || basename(t.path) === folder)) ||
    trees.find(t => branch && t.branch === branch);
  const folders = [...new Set([...roots,...trees.map(t => t.path)])];
  const { live, recent } = liveAgents(repo, folders, now);
  const byDepth = [...trees].sort((a,b) => b.path.length - a.path.length);
  const locations = new Map<string, Worktree>();
  for (const s of recent.values()) {
    const t = byDepth.find(t => s.cwd === t.path || s.cwd.startsWith(t.path + sep));
    if (t) locations.set(s.id,t);
    const n = notes.find(n => n.session === s.id);
    const current = live.find(l => l.session.id === s.id);
    assign(t, current?.last || spanOf(s).end, n ? String(n.who) : roleOf(s), s.tool, !!current);
  }
  // A stored run describes past work. Its last session activity supersedes older
  // working notes, but a live log or a later note can start work again.
  const runs = await db.execute({sql:"SELECT data FROM runs WHERE repo_id=? AND ended_at>=?",args:[repo,since]});
  const ended = new Map<string,string>();
  for (const r of runs.rows) for (const s of (JSON.parse(String(r.data)) as Run).sessions) {
    if (s.ended_at > (ended.get(s.id) ?? "")) ended.set(s.id,s.ended_at);
    if (!s.parent_session) assign(locations.get(s.id) ?? match(s.worktree,s.branch),s.ended_at,s.role,s.tool);
  }
  for (const n of notes) {
    const tree = locations.get(String(n.session)) ?? match(n.worktree as string, n.branch as string);
    const at = String(n.at);
    const active = n.state === "waiting" || n.state === "blocked" ||
      (n.state === "working" && now - Date.parse(at) <= ACTIVE_MS && at > (ended.get(String(n.session)) ?? ""));
    assign(tree, at, String(n.who), String(n.tool || ""), active);
  }
  return Promise.all(trees.map(async t => {
    const agent = agents.get(t.path) ?? null;
    if (t.main) return { ...t, repo, agent, off: null, split: null, loose: false, command: null };
    // Git lists checkouts, not branch ancestry. Prefer the shared branch named in an agent note,
    // else the main folder's branch when the worktree is closer to it than to the default branch.
    const shared = notes.find(n => n.branch !== t.branch && (locations.get(String(n.session)) === t || n.worktree === basename(t.path)));
    const guess = shared ? String(shared.branch) : trees.find(x => x.path === t.checkout)?.branch;
    const fromBase = t.base && t.base !== t.branch && t.ahead != null && t.behind != null ? { ahead: t.ahead, behind: t.behind } : null;
    let off = t.base && t.base !== t.branch ? t.base : null, split = fromBase;
    if (guess && guess !== t.branch && guess !== t.base) {
      const counts = await compare(t.path, t.sha, guess);
      if (shared || (counts && (t.ahead == null || counts.ahead < t.ahead))) { off = guess; split = counts; }
    }
    // A worktree with no branch keeps its commits only if some branch holds them.
    const loose = !t.branch && !!t.ahead && (await onBranch(t.path, t.sha)) === false;
    // No agent in the last day: offer the command. The page says whether removing it loses anything.
    return { ...t, repo, agent, off, split, loose, command: agent ? null : removeCommand(t.path, t.checkout) };
  }));
}

export async function worktrees(db: Client, repo: string | null, fresh = false, onlyPair?: string) {
  const ids = (await db.execute({sql:"SELECT id FROM repos WHERE excluded=0 AND (? IS NULL OR id=?) ORDER BY id",args:[repo,repo]})).rows;
  const ignored = await ignoredRepos(db);
  const trees = (await Promise.all(ids.filter(r => !ignored.has(String(r.id))).map(r => forRepo(db,String(r.id),fresh)))).flat();
  const dismissed = new Set((await db.execute({
    sql:"SELECT fingerprint FROM clash_dismissals WHERE ? IS NULL OR repo_id=?", args:[repo,repo],
  })).rows.map(r => r.fingerprint));
  const found = (await clashes(trees,onlyPair)).filter(c => !dismissed.has(c.id));
  // A merge order already sent stays sent after a reload.
  const sent = (await db.execute("SELECT repo_id,branch,text FROM records WHERE kind='decision' AND removed_at IS NULL AND text LIKE 'Merge %'")).rows;
  return { trees, clashes: found.map(({previousOrder, ...c}) => ({ ...c,
    sent: sent.some(r => r.repo_id === c.repo && r.branch === c.branch && (r.text === orderText(c) || r.text === previousOrder)) })) };
}

const orderText = (c: { first: string; second: string }) => `Merge ${c.first}'s change first, then ${c.second}'s.`;

export async function mergeOrder(db: Client, repo: string, id: string) {
  if (!repo || !id) throw new Error("Choose a clash.");
  const c = (await worktrees(db,repo)).clashes.find(c => c.id === id);
  if (!c?.branch) throw new Error("That clash has changed. Reload the page.");
  await insertRecord(db,repo,c.branch,{
    kind:"decision", who:"the engineer", roles:["coordinator"],
    text:orderText(c),
    why:`Both changed ${c.file.slice(0,900)}. Merging both may clash.`,
  },"crew",null);
  return { sent: true, branch: c.branch };
}

export async function checkClash(db: Client, repo: string, pair: string, id: string, dismiss: boolean) {
  if (!repo || !pair || !id) throw new Error("Choose a clash.");
  const result = await worktrees(db,repo,true,pair);
  const current = result.clashes.find(c => c.pair === pair);
  if (!current) return {resolved:true};
  // A click on a stale card must never dismiss a later change.
  if (!dismiss || current.id !== id) return {clash:current};
  await db.execute({
    sql:"INSERT OR REPLACE INTO clash_dismissals (repo_id,pair,fingerprint) VALUES (?,?,?)",
    args:[repo,pair,id],
  });
  return {dismissed:true};
}
