#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crewEnv, ensureHome, home, isPaused } from "./config.js";

const [cmd, ...args] = process.argv.slice(2);
const USAGE = `Tracehare Crew keeps your coding agents' history: past sessions, lessons you keep for them,
and a plan for each branch. Run crew on its own to see what needs you.

Every day
  crew ui                     Open Tracehare Crew in your browser
  crew review                 Go through suggested lessons here in the terminal
  crew checks [--all-repos]   Notes in this repo's documents that say something still needs checking
  crew handoff [--list]       Where the last session on this branch left off (--list: earlier ones)
  crew plan [--all]           Where this branch stands: goal, next steps, decisions (--all: every step)
  crew ask "question"         An answer from your lessons, plans and past sessions
                                (--more: a follow-up, --matches: just the matches, as agents get them)
  crew recall "what" [--all-repos] [--days N] [--full]
                                Search your past sessions: what was asked, said and run

Lessons
  crew list [--all] [--added] [--status suggested|kept|fact|rejected|retired]
                                Lessons in this repo (--added: ones agents added)
  crew add "text" [--always-on] [--trigger word] [--global]
                                Add a lesson yourself: told every session, when a word comes up, or in every repo
  crew show <id>              One lesson: its words, where it came from and whether it worked
  crew edit <id> [--text "..."] [--always-on|--not-always-on] [--trigger word] [--global|--repo-scope]
                                Change a lesson's words or when it's told
  crew keep <id>              Keep a suggested lesson, told the way Tracehare Crew suggests
  crew reject <id>            Turn a suggested lesson down
  crew approve <id>           Keep a lesson an agent added, as written
  crew remove <id>            Remove a lesson an agent added that you haven't approved
  crew retire <id>            Stop telling agents a kept lesson
  crew keywords               Words that trigger lessons, and how many lessons each has
  crew learn [--all-repos] [--verbose] [--review]
                                Read new sessions now and suggest lessons (--review: decide on them here)
  crew learn --merge-waiting [--all-repos] [--dry-run]
                                Combine suggestions that repeat each other or an existing lesson

Check on it
  crew status                 What's connected, what was learned and told, and any problems
  crew report [--all]         Did kept lessons work: told to agents, and whether the problem came back
  crew report --page [file]   The same as one HTML page to send someone
  crew insights [--days 7] [--all-repos]  Your week with coding agents: what went well, what didn't
  crew runs [--all] [--all-repos]  Teams of agents that worked together, and what each one did
  crew memory [--all-repos]   Lines in CLAUDE.md that may be out of date
  crew related "what" [--all-repos]  What a decision or piece of work led to, and where it was done
  crew pr [--apply]           Write the "why" for this branch's pull request from your sessions

Share with your team
  crew share                  Write this repo's lessons into files your team gets with the repo:
                                CLAUDE.md, AGENTS.md, Copilot, Cursor and Antigravity rules, .tracehare-crew/lessons.md
  crew share pull             Add the lessons a teammate shared in .tracehare-crew/lessons.md
  crew share off              Take Tracehare Crew's part out of those files
  crew cursor on|off|sync     Kept lessons as Cursor rules in this repo (on by itself once you use Cursor here)
  crew antigravity on|off     Kept lessons as Antigravity rules in this repo (on by itself once you use it here)
  crew local-file on|off      Keep every-session lessons in this repo's CLAUDE.local.md (this machine only)

Changes it suggests
  crew changes                Changes waiting: ask-first rules for commands, skills, edits to CLAUDE.md
  crew changes check          Ask your LLM to review this repo's CLAUDE.md, AGENTS.md and skills
  crew changes apply|dismiss|undo <id>
  crew link|unlink "decision" "work"  Say a decision did (or didn't) lead to some finished work
  crew links check            Rebuild those links and check the ones Tracehare Crew guessed
  crew plan tidy [--all-repos]  Rewrite branch plans, checked against git
  crew plan history [--all-repos]  Group finished steps into outcomes, and give decisions their reasons

Setup
  crew setup [--yes]          Connect your coding tools (--yes: reconnect with your saved choices, no scan)
  crew connect                Re-check every tool's connection and fix what's missing
  crew install [--learn]      Add the Claude Code and Codex connections only (--learn: only automatic scans)
  crew uninstall              Remove those connections
  crew dial asked|start|always  When agents are told lessons in this repo: only when they ask,
                                at session start, or at the start and whenever a lesson's word comes up
  crew mcp install            Let any Claude chat ask about your work (adds Tracehare Crew's MCP server)
  crew schedule [on|off]      On a Mac, read sessions every few hours even on days without Claude Code
  crew key set|remove         Save or remove an API key for the LLM that writes lessons
  crew key provider anthropic|openai|openrouter   Choose who that key is for
  crew key model <name>       Choose the model for API calls
  crew key test               Check the key with one short request
  crew ignore-repo [name] [--undo]  Stop reading a repo: no scans or lessons, saved data stays
  crew pause | resume         Stop or restart telling agents and reading sessions
  crew export [file]          Save everything Tracehare Crew keeps to one file
  crew purge --yes            Delete everything Tracehare Crew keeps`;

const CHANGES = new Set(["learn", "review", "add", "edit", "check", "approve", "remove", "retire", "keep", "reject", "share"]);

/**
 * crew share [--only claude,agents,copilot,cursor,antigravity]   Write this repo's lessons into the repo, for the team
 * crew share pull   Keep lessons a teammate shared in .tracehare-crew/lessons.md
 * crew share off    Take Tracehare Crew's team parts out of the repo's files again
 */
async function shareCmd(args: string[]) {
  const [{ openDb }, { repoIdentity }, t, { ensureRepo }] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./deliver/team.js"), import("./store/lessons.js")]);
  const db = await openDb();
  const repo = repoIdentity(process.cwd());
  if (!repo) { console.error("Run this inside a git repo."); process.exitCode = 1; return; }
  await ensureRepo(db, repo, process.cwd());
  const sub = args[0] && !args[0].startsWith("--") ? args[0] : "";
  if (sub === "off") { const files = await t.unshare(db, repo); console.log(files.length ? `Took Tracehare Crew's team lessons out of ${files.join(", ")}. ${t.TEAM_FILE} is left for you to remove in git.` : "Nothing to take out."); return; }
  if (sub === "pull") { const n = await t.importTeam(db, repo); console.log(n ? `Kept ${n} lesson(s) from ${t.TEAM_FILE}. They're told to your agents and measured like your own.` : `No new lessons in ${t.TEAM_FILE}.`); return; }
  if (sub) { console.error("Usage: crew share [--only claude,agents,copilot,cursor,antigravity] | share pull | share off"); process.exitCode = 1; return; }
  const at = args.indexOf("--only");
  const only = at >= 0 ? String(args[at + 1] ?? "").split(",").map((x) => x.trim()).filter(Boolean) : null;
  const bad = only?.filter((x) => !(t.TARGETS as string[]).includes(x)) ?? [];
  if (bad.length) { console.error(`Unknown: ${bad.join(", ")}. Use any of ${t.TARGETS.join(", ")}.`); process.exitCode = 1; return; }
  const pulled = await t.importTeam(db, repo);
  const r = await t.share(db, repo, (only as typeof t.TARGETS | null) ?? t.TARGETS);
  if (pulled) console.log(`Kept ${pulled} lesson(s) a teammate added to ${t.TEAM_FILE} first.`);
  if (!r.lessons) { console.log("No lessons to share yet: only kept lessons for this repo that are told every session or on a keyword are shared."); return; }
  console.log(`Shared ${r.lessons} lesson(s). ${r.files.length ? `Changed ${r.files.join(", ")}.` : "The files were already up to date."}`);
  if (r.ignored) {
    const { relative } = await import("node:path");
    console.log(`\nGit ignores ${t.TEAM_FILE}, because of "${r.ignored.pattern}" on line ${r.ignored.line} of ${relative(r.root, r.ignored.file) || r.ignored.file}, so it won't be committed. Teammates' agents still read the other files, but their Tracehare Crew can't keep these lessons. To commit it, put these lines in .gitignore${t.letThrough(r.ignored.pattern).length > 1 ? ` in place of "${r.ignored.pattern}"` : ""}:\n${t.letThrough(r.ignored.pattern).map((l) => `  ${l}`).join("\n")}`);
  }
  console.log(`\nSee the changed and new files with "git status", review them with "git diff" and by opening the new ones, then commit them. A teammate's agents read the lessons from these files; if they use Tracehare Crew, "crew share pull" keeps them so they're measured too.`);
}

async function cursorCmd(sub: string) {
  const [{ openDb }, { repoIdentity }, c] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./deliver/cursor.js")]);
  const db = await openDb();
  const repo = repoIdentity(process.cwd());
  if (sub === "sync") { await c.syncCursor(db); console.log("Cursor rules rewritten for every repo that has them on."); return; }
  if (!repo) { console.error("Run this inside a git repo."); process.exitCode = 1; return; }
  if (sub === "off") { await (await import("./deliver/auto-rules.js")).setRules(db, repo, "cursor", false); console.log("Removed Tracehare Crew's Cursor rules from this repo. Tracehare Crew won't turn them back on here."); return; }
  if (sub !== "on") { console.error("Usage: crew cursor on|off|sync"); process.exitCode = 1; return; }
  const { ensureRepo } = await import("./store/lessons.js");
  await ensureRepo(db, repo, process.cwd());
  const r = await (await import("./deliver/auto-rules.js")).setRules(db, repo, "cursor", true);
  if (!r) { console.error("Couldn't find this repo's folder."); process.exitCode = 1; return; }
  console.log(`Wrote ${r.files.join(", ")} in ${r.root}/.cursor/rules. They're listed in .git/info/exclude, so git ignores them without changing any shared file. Tracehare Crew rewrites them when lessons change.`);
}

async function localFileCmd(sub: string) {
  if (sub !== "on" && sub !== "off") { console.error("Usage: crew local-file on|off"); process.exitCode = 1; return; }
  const [{ openDb }, { repoIdentity }, f, { ensureRepo }] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./deliver/local-file.js"), import("./store/lessons.js")]);
  const db = await openDb();
  const repo = repoIdentity(process.cwd());
  if (!repo) { console.error("Run this inside a git repo."); process.exitCode = 1; return; }
  await ensureRepo(db, repo, process.cwd());
  const r = await f.setLessonFile(db, repo, sub === "on" ? "local" : "off");
  if (!r) { console.error("Couldn't find this repo's folder."); process.exitCode = 1; return; }
  console.log(sub === "on"
    ? `Wrote this repo's always-on lessons into ${r.file}, between Tracehare Crew's two marker lines. Claude Code reads that file at the start of every session. git ignores it in this clone, and Tracehare Crew rewrites its part when lessons change.`
    : `Took Tracehare Crew's lessons out of ${r.file}. Anything else in the file is left as it was.`);
}

async function antigravityCmd(sub: string) {
  if (sub !== "on" && sub !== "off") { console.error("Usage: crew antigravity on|off"); process.exitCode = 1; return; }
  const [{ openDb }, { repoIdentity }, a, { ensureRepo }] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./deliver/antigravity.js"), import("./store/lessons.js")]);
  const db = await openDb();
  const repo = repoIdentity(process.cwd());
  if (!repo) { console.error("Run this inside a git repo."); process.exitCode = 1; return; }
  const { setRules } = await import("./deliver/auto-rules.js");
  if (sub === "off") { await setRules(db, repo, "antigravity", false); console.log("Removed Tracehare Crew's Antigravity rules from this repo. Tracehare Crew won't turn them back on here."); return; }
  await ensureRepo(db, repo, process.cwd());
  const r = await setRules(db, repo, "antigravity", true);
  if (!r) { console.error("Couldn't find this repo's folder."); process.exitCode = 1; return; }
  console.log(`Wrote ${r.files.join(", ")} in ${r.root}/.agents/rules. Antigravity's agent reads the always-on one every turn, and the others when they fit the task. git ignores them in this clone, and Tracehare Crew rewrites them when lessons change.`);
}

/** crew ignore-repo [repo] [--undo]: leave a repo alone (this one, or one named as the page lists it). */
async function ignoreRepoCmd(args: string[]) {
  const [{ openDb }, { repoIdentity }, ig] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./store/ignore.js")]);
  const db = await openDb();
  const named = args.find((a) => !a.startsWith("--"));
  const all = (await db.execute("SELECT id FROM repos")).rows.map((r) => String(r.id));
  const id = named ? all.find((r) => r === named || r.split("/").filter(Boolean).pop() === named) ?? named : repoIdentity(process.cwd());
  if (!id) { console.error("Run this inside the repo, or name it: crew ignore-repo <name>"); process.exitCode = 1; return; }
  if (args.includes("--undo")) { await ig.unignoreRepo(db, id); console.log(`Tracehare Crew will read ${id} again from its next scan.`); return; }
  await ig.ignoreRepo(db, id);
  console.log(`Tracehare Crew now leaves ${id} alone: it isn't scanned and agents there aren't told anything. Saved data stays in place. Undo with "crew ignore-repo ${named ?? ""} --undo".`.replace("  ", " "));
}

/** Tracehare Crew uses Node 22 features (fs.globSync among them). On older Node, say so plainly instead of crashing on an import. */
function nodeTooOld(): boolean {
  const major = Number(process.versions.node.split(".")[0]);
  if (major >= 22) return false;
  // `crew` starts on whichever Node is first on the PATH, which for an app like Claude Code may be an older one.
  // Rerun on the Node that installed the hooks, if Tracehare Crew recorded one.
  try {
    const node = readFileSync(join(home(), "node"), "utf8").trim();
    if (node && existsSync(node) && node !== process.execPath) {
      const r = spawnSync(node, [process.argv[1]!, ...process.argv.slice(2)], { stdio: "inherit" });
      process.exitCode = r.status ?? 1;
      return true;
    }
  } catch { /* nothing recorded: explain below */ }
  // A copy built from the source folder is reinstalled from there; one installed from npm, with npm.
  const pkg = join(dirname(fileURLToPath(import.meta.url)), "..");
  let again = "then run Tracehare Crew again";
  if (existsSync(join(pkg, "src"))) again = `then in ${pkg} run: pnpm install && pnpm build && npm link`;
  else { try { again = `then reinstall Tracehare Crew with it: npm install -g ${JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).name}`; } catch { /* keep the plain line */ } }
  console.error(`✗ Tracehare Crew needs Node 22 or later. This ${process.platform === "darwin" ? "Mac" : "machine"} has Node ${process.versions.node}.
  Install it from https://nodejs.org or with ${process.platform === "darwin" ? "brew install node@22" : "nvm install 22"}, open a new terminal,
  ${again}. Nothing was changed.`);
  process.exitCode = 1;
  return true;
}

async function main() {
  if (nodeTooOld() && cmd !== "hook") return;
  const background = ["hook", "mcp", "scan", "checkpoint", "panel"].includes(cmd ?? "") ||
    (cmd === "learn" && args.includes("--auto")) || (cmd === "handoff" && args.includes("--transcript")) ||
    (cmd === "plan" && args[0] === "notes") || crewEnv("UI_CHILD");
  if (!background && crewEnv("HOME") === undefined) {
    try { await (await import("./migrate-home.js")).migrateHome(); }
    catch (e) { console.error(`Tracehare Crew couldn't finish updating your installation. ${String(e)}`); }
  }
  switch (cmd) {
    case "learn": {
      const auto = args.includes("--auto");
      const { learn, mergeWaitingCommand } = await import("./commands/learn.js");
      if (args.includes("--merge-waiting")) return mergeWaitingCommand({ allRepos: args.includes("--all-repos"), dryRun: args.includes("--dry-run") });
      if (!auto) return learn({ allRepos: args.includes("--all-repos"), verbose: args.includes("--verbose"), review: args.includes("--review") });
      const { takeLock, releaseLock, stamp, scanDue } = await import("./commands/auto.js");
      // --force is the page's "Check now": run even if a scan isn't due yet.
      if ((!args.includes("--force") && !scanDue()) || !takeLock()) return;
      // Without the local model the scan stops before reading anything, so it isn't stamped and is tried again next time.
      const { modelCached } = await import("./embed/model.js");
      // Quietly put back anything that dropped off (a hook removed, an MCP entry rewritten away). Files only, no prompts.
      try { await (await import("./commands/connect.js")).connectEverything({ quiet: true }); } catch { /* repair is best effort */ }
      try { await learn({ allRepos: true, auto: true, manual: args.includes("--manual") }); if (modelCached()) stamp(); } finally { releaseLock(); }
      return;
    }
    case "review": {
      const [{ openDb }, { repoIdentity }, { review }] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./commands/review.js")]);
      return review(await openDb(), args.includes("--all") ? null : repoIdentity(process.cwd()));
    }
    case "checks": {
      const [{ openDb }, { repoIdentity }, { openChecks }] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./store/checks.js")]);
      const open = await openChecks(await openDb(), args.includes("--all-repos") ? null : repoIdentity(process.cwd()));
      for (const c of open) console.log(`${c.note}\n  ${c.repo.split("/").pop()} · ${c.file}:${c.line}${c.items.length ? ` · covers ${c.items.map((i) => i.label).join(", ")}` : ""}\n`);
      console.log(open.length ? "Close them on the Checks page: crew ui" : "No unfinished checks in this repo's documents.");
      return;
    }
    case "add": return (await import("./commands/lessons.js")).add(args);
    case "list": return (await import("./commands/lessons.js")).list(args);
    case "show": return (await import("./commands/lessons.js")).show(args);
    case "approve": case "check": case "remove": return (await import("./commands/lessons.js")).checkAdded(args, cmd === "remove" ? "remove" : "check");
    case "edit": return (await import("./commands/lessons.js")).edit(args);
    case "retire": return (await import("./commands/lessons.js")).retire(args);
    case "export": return (await import("./commands/lessons.js")).exportLessons(args);
    case "purge": return (await import("./commands/lessons.js")).purge(args);
    case "install": { const m = await import("./commands/install.js"); return args.includes("--learn") ? m.installLearnHook() : m.install(); }
    case "uninstall": { (await import("./commands/install.js")).uninstall(); (await import("./commands/connect.js")).markDisconnected(); const { mark, c } = await import("./term.js"); console.log(`${mark.ok()} Removed Tracehare Crew's hooks. Your lessons are kept, and it won't add the hooks back on its own.\nTo undo: ${c.cmd("crew connect")}`); return; }
    case "ask": return (await import("./commands/ask.js")).ask(args);
    case "mcp": return (await import("./mcp/install.js")).mcpCmd(args);
    case "related": {
      const about = args.filter((x) => !x.startsWith("--")).join(" ").trim();
      if (!about) { console.error('Usage: crew related "a decision or piece of work" [--all-repos]'); process.exitCode = 1; return; }
      const [{ openDb }, { repoIdentity }, { loadEmbedder }, { relatedText }] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./embed/model.js"), import("./links/links.js")]);
      const db = await openDb(); const repo = args.includes("--all-repos") ? null : repoIdentity(process.cwd()); const t0 = Date.now();
      const text = await relatedText(db, about, repo, await loadEmbedder());
      const [{ recordQuery, whoIsAsking }, { currentBranch }] = await Promise.all([import("./store/queries.js"), import("./handoff/handoff.js")]);
      const who = whoIsAsking(); const hit = !text.startsWith("Found no");
      await recordQuery(db, { repo, branch: repo ? currentBranch(process.cwd()) : null, session: who.session, tool: who.tool, surface: "related", query: about, results: hit ? 1 : 0, result_ids: hit ? [{ kind: "link", id: about.slice(0, 80) }] : [], ms: Date.now() - t0, answer: text });
      console.log(text);
      return;
    }
    case "links": {
      // crew links check: rebuild links and have your Claude check every one it can only guess at, now.
      if (args[0] !== "check") { console.error("Usage: crew links check"); process.exitCode = 1; return; }
      const [{ openDb }, { scanLogs }, { buildLinks }, { confirmLinks }, { pickRunner, saveUsage }] = await Promise.all([import("./store/db.js"), import("./logs/discover.js"), import("./links/links.js"), import("./links/confirm.js"), import("./learn/writer.js")]);
      const db = await openDb(); const runner = pickRunner("background");
      if (!runner) { console.error("Choose an LLM in Settings in crew ui."); process.exitCode = 1; return; }
      await buildLinks(db, scanLogs().sessions);
      const total = { motivates: 0, supersedes: 0, outside: 0 };
      for (let i = 0; i < 40; i++) { const c = await confirmLinks(db, runner); total.motivates += c.motivates; total.supersedes += c.supersedes; total.outside += c.outside; if (!c.motivates && !c.supersedes && !c.outside) break; }
      await saveUsage(db, runner, "link checks");
      const n = async (sql: string) => Number((await db.execute(sql)).rows[0]?.n ?? 0);
      console.log(`Checked ${total.motivates} led-to link(s): ${await n("SELECT count(*) n FROM links WHERE rel='motivates' AND how='confirmed'")} kept, ${await n("SELECT count(*) n FROM links WHERE rel='motivates' AND how='rejected'")} dropped as only similar.`);
      console.log(`Checked ${total.supersedes} pair(s) of decisions: ${await n("SELECT count(*) n FROM links WHERE rel='supersedes' AND how='confirmed'")} newer decision(s) replace an older one.`);
      console.log(`Checked ${total.outside} outcome(s) for changes outside the repo: ${await n("SELECT count(*) n FROM links WHERE rel='affects'")} found.`);
      console.log(`Lessons naming files no longer in their repo: ${await n("SELECT count(DISTINCT src_id) n FROM links WHERE rel='applies_to' AND how='missing'")}.`);
      return;
    }
    case "link": case "unlink": {
      const [decision, work] = args.filter((x) => !x.startsWith("--"));
      if (!decision || !work) { console.error(`Usage: crew ${cmd} "a decision" "a piece of finished work"`); process.exitCode = 1; return; }
      const [{ openDb }, { repoIdentity }, { loadEmbedder }, { linkCmd }] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./embed/model.js"), import("./links/links.js")]);
      console.log(await linkCmd(await openDb(), cmd === "link", decision, work, args.includes("--all-repos") ? null : repoIdentity(process.cwd()), await loadEmbedder()));
      return;
    }
    case "recall": return (await import("./commands/recall.js")).recall(args);
    case "cursor": return cursorCmd(args[0] ?? "");
    case "share": return shareCmd(args);
    case "local-file": return localFileCmd(args[0] ?? "");
    case "antigravity": return antigravityCmd(args[0] ?? "");
    case "ignore-repo": return ignoreRepoCmd(args);
    case "changes": return (await import("./commands/changes.js")).changes(args);
    case "pr": return (await import("./commands/pr.js")).pr(args);
    case "insights": return (await import("./commands/insights.js")).insights(args);
    case "handoff": return (await import("./commands/handoff.js")).handoff(args);
    case "scan": {
      // Starts a lesson scan in the background and returns at once: the panel's "Check my sessions now".
      const { startAutoScan, scanRunning } = await import("./commands/auto.js");
      console.log(startAutoScan({ force: true, manual: true }) ? "Checking your sessions for lessons. New ones show here when it's done." : scanRunning() ? "Already checking your sessions." : "Couldn't start a check: Tracehare Crew may be paused.");
      return;
    }
    case "memory": {
      // Lines in CLAUDE.md that may be out of date, for this repo or all of them.
      const [{ openDb }, { openFlags }, { repoIdentity }] = await Promise.all([import("./store/db.js"), import("./memory/stale.js"), import("./repo/identity.js")]);
      const db = await openDb();
      const rows = (await openFlags(db, args.includes("--all-repos") ? null : repoIdentity(process.cwd()))).filter((r) => r.status === "open");
      if (!rows.length) { console.log("No lines in CLAUDE.md look out of date. Tracehare Crew checks them on each scan."); return; }
      for (const r of rows) console.log(`${r.repo_id.split("/").pop()} ${r.file}:${r.line}  ${r.text}\n    ${r.detail}\n`);
      console.log('Remove or keep them in crew ui.');
      return;
    }
    case "plan": return (await import("./commands/plan.js")).planCmd(args);
    case "checkpoint": return (await import("./commands/handoff.js")).checkpointCmd(args);
    case "report": return (await import("./commands/report.js")).report(args);
    case "setup": return (await import("./commands/setup.js")).setup(args);
    case "panel": return (await import("./commands/panel.js")).panel(args);
    case "keep": return (await import("./commands/panel.js")).keepWithDefaults(args);
    case "reject": return (await import("./commands/panel.js")).reject(args);
    case "dial": return (await import("./commands/panel.js")).dial(args);
    case "feedback": return (await import("./commands/panel.js")).feedback(args);
    case "tell": return (await import("./commands/panel.js")).tell(args);
    case "ui": {
      if (!args.includes("--detach")) return (await import("./ui/server.js")).serve(args);
      console.log(await (await import("./ui/detach.js")).uiDetached({ open: !args.includes("--no-open") }));
      return;
    }
    case "key": return (await import("./commands/key.js")).keyCommand(args);
    case "status": return (await import("./commands/status.js")).status();
    case "runs": {
      const [{ openDb }, { repoIdentity }, w] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./workflow/runs.js")]);
      return w.runsCmd(await openDb(), args.includes("--all-repos") ? null : repoIdentity(process.cwd()), { all: args.includes("--all") });
    }
    case "connect": { console.log("Connecting Tracehare Crew to the coding tools on this machine:"); await (await import("./commands/connect.js")).connectEverything(); return; }
    case "schedule": return (await import("./commands/schedule.js")).schedule(args[0] ?? "");
    case "keywords": return (await import("./commands/status.js")).keywords();
    case "pause": { const { mark, next } = await import("./term.js"); writeFileSync(join(ensureHome(), "paused"), ""); console.log(`${mark.ok()} Paused. Agents aren't told anything, and sessions aren't read, until you resume.\nTo undo: ${next("crew resume").slice(6)}`); return; }
    case "resume": { const { mark } = await import("./term.js"); rmSync(join(ensureHome(), "paused"), { force: true }); console.log(`${mark.ok()} Resumed. Agents are told your lessons again from their next session.`); return; }
    case "hook": return runHook(args[args.indexOf("--client") + 1] ?? "unknown", args.includes("--event") ? args[args.indexOf("--event") + 1] : undefined);
    case undefined: return (await import("./commands/home.js")).homeScreen(USAGE.split("\n").filter((l) => /^  crew /.test(l)).length);
    case "help": case "--help": case "-h": console.log(USAGE); return;
    default: console.log(USAGE); process.exitCode = 1;
  }
}
/** True when the session's folder is a git repo that no scan has looked at yet. */
async function neverScanned(cwd: unknown): Promise<boolean> {
  if (typeof cwd !== "string" || !existsSync(join(home(), "muninn.db"))) return false;
  const [{ repoIdentity }, { openDb }] = await Promise.all([import("./repo/identity.js"), import("./store/db.js")]);
  const repo = repoIdentity(cwd);
  if (!repo) return false;
  const db = await openDb({ lockWaitMs: 100 });
  // A repo with lessons was scanned before this mark existed.
  return !(await db.execute({ sql: "SELECT 1 FROM meta WHERE key=? UNION ALL SELECT 1 FROM lessons WHERE repo_id=? LIMIT 1", args: [`scanned:${repo}`, repo] })).rows.length;
}

/** The end-of-work reminder to record decisions, unless Tracehare Crew is paused, quiet or left out of this repo. */
async function recordNudge(client: string, input: Record<string, unknown>): Promise<string | null> {
  // Codex rejects added context on Stop (only a "block" that forces another turn), so only Claude Code is asked.
  if (client !== "claude-code" || isPaused() || typeof input.cwd !== "string") return null;
  const [{ openDb }, { repoIdentity }, { ignoredRepos }, { getDial }, { endNudge }, { fromCursor }] = await Promise.all([import("./store/db.js"), import("./repo/identity.js"), import("./store/ignore.js"), import("./store/dial.js"), import("./deliver/record-nudge.js"), import("./deliver/hook.js")]);
  if (fromCursor(input)) return null;
  const repo = repoIdentity(input.cwd);
  if (!repo) return null;
  const db = await openDb({ lockWaitMs: 100 });
  if ((await ignoredRepos(db)).has(repo) || (await getDial(db, repo)) === "quiet") return null;
  const text = await endNudge(db, input as Parameters<typeof endNudge>[1]);
  // Logged like everything else Tracehare Crew tells an agent, so the page can show it.
  if (text) await db.execute({ sql: "INSERT INTO deliveries (id,ts,tool,session,event,source,lesson_id,outcome,tokens,repo,kind) VALUES (?,?,?,?,?,NULL,NULL,'sent',?,?,'note')", args: [randomUUID(), new Date().toISOString(), client, String(input.session_id ?? ""), String(input.hook_event_name ?? ""), Math.ceil(text.length / 4), repo] });
  return text;
}

/** The repo and branch a hook's folder is in, for tasks Tracehare Crew makes itself. */
async function taskPlace(db: import("@libsql/client").Client, cwd: unknown) {
  if (typeof cwd !== "string" || !cwd) return null;
  const [{ repoIdentity }, { currentBranch }, { ensureRepo }] = await Promise.all([import("./repo/identity.js"), import("./handoff/handoff.js"), import("./store/lessons.js")]);
  const repo = repoIdentity(cwd);
  if (!repo) return null;
  await ensureRepo(db, repo, cwd);
  return { repo, branch: currentBranch(cwd) || "main", cwd };
}

/** Hook failures must never interrupt the agent, so every path exits 0, and the client's own timeout is the hard stop. */
async function runHook(client: string, agEvent?: string) {
  const errors = (e: unknown) => { try { appendFileSync(join(ensureHome(), "hook-errors.log"), `${new Date().toISOString()} ${client} ${e instanceof Error ? e.message : String(e)}\n`); } catch { /* nothing else to do */ } };
  if (crewEnv("INTERNAL")) return;
  const timer = setTimeout(() => { errors(new Error("timed out")); process.exit(0); }, 500);
  try {
    const input = JSON.parse(readFileSync(0, "utf8") || "{}");
    // Antigravity's hooks: camelCase input, and the event named in Tracehare Crew's own command.
    if (client === "antigravity" && agEvent) {
      if (!existsSync(join(home(), "muninn.db"))) return;
      const [{ openDb }, { antigravityHook }] = await Promise.all([import("./store/db.js"), import("./deliver/antigravity-hook.js")]);
      const out = await antigravityHook(await openDb({ lockWaitMs: 100 }), agEvent, input);
      if (out) process.stdout.write(out);
      return;
    }
    const event = String(input.hook_event_name ?? "");
    if (event === "SessionEnd") {
      const auto = await import("./commands/auto.js");
      if (typeof input.transcript_path === "string") auto.startHandoff(input.transcript_path, client);
      // A repo Tracehare Crew has never scanned is scanned now, rather than waiting for the daily scan.
      auto.startAutoScan({ force: await neverScanned(input.cwd) }); return;
    }
    if (!existsSync(join(home(), "muninn.db"))) return;
    // Agent teams: record who did what, for workflow runs. Nothing is told to the agent.
    if (event === "TaskCreated" || event === "TaskCompleted" || event === "TeammateIdle") {
      const { openDb } = await import("./store/db.js");
      const db = await openDb({ lockWaitMs: 100 });
      const str = (v: unknown) => (typeof v === "string" && v ? v : null);
      await db.execute({ sql: "INSERT INTO team_events (ts,session,event,team,teammate,agent_type,task_id,subject) VALUES (?,?,?,?,?,?,?,?)", args: [new Date().toISOString(), str(input.session_id), event, str(input.team_name), str(input.teammate_name), str(input.agent_type), str(input.task_id), str(input.task_subject)?.slice(0, 300) ?? null] });
      // The team's own tasks also show on the Tasks page.
      if (event !== "TeammateIdle") {
        const where = await taskPlace(db, input.cwd);
        if (where) await (await import("./store/auto-tasks.js")).teamTask(db, where, event, str(input.task_subject), str(input.teammate_name));
      }
      return;
    }
    // A subagent is a task from when it starts until it stops, so the Tasks page fills without any agent calling claim_task.
    if (client === "claude-code" && typeof input.agent_id === "string" && input.agent_id && ["SubagentStart", "SubagentStop", "PostToolUse", "PostToolUseFailure"].includes(event)) {
      try {
        const [{ openDb }, auto] = await Promise.all([import("./store/db.js"), import("./store/auto-tasks.js")]);
        const db = await openDb({ lockWaitMs: 100 });
        if (event === "SubagentStart") { const where = await taskPlace(db, input.cwd); if (where) await auto.subagentStarted(db, where, input); }
        else if (event === "SubagentStop") await auto.subagentStopped(db, input.agent_id);
        else await auto.subagentActive(db, input.agent_id);
      } catch (e) { errors(e); }
    }
    // Claude finished a reply, or is about to compact: if the session has grown enough, update the plan in the background.
    // An agent finished its work: once, if it changed files and recorded nothing, ask whether it decided anything later agents need.
    if (event === "Stop" || event === "SubagentStop") {
      const nudge = await recordNudge(client, input).catch((e) => { errors(e); return null; });
      if (nudge) process.stdout.write((await import("./deliver/hook.js")).hookOutput(event, nudge));
      if (event === "SubagentStop") return;
    }
    if (event === "Stop" || event === "PreCompact") {
      const t = typeof input.transcript_path === "string" ? input.transcript_path : "";
      if (!t || !existsSync(t) || typeof input.session_id !== "string") return;
      const [{ openDb }, cp, auto, { statSync }] = await Promise.all([import("./store/db.js"), import("./handoff/checkpoint.js"), import("./commands/auto.js"), import("node:fs")]);
      const db = await openDb({ lockWaitMs: 100 });
      const grown = statSync(t).size - (await cp.lastCheckpointSize(db, input.session_id));
      if (grown >= (event === "PreCompact" ? cp.GROWTH.compact : cp.GROWTH.working)) auto.startCheckpoint(t, client);
      // A long session may never end, so it gets a lesson scan every few hours instead of waiting for its end.
      if (event === "Stop" && auto.longScanDue(statSync(t).size)) auto.startAutoScan({ force: true });
      return;
    }
    // Just before an agent opens a page or hands work over: stop it once if the engineer already settled that.
    if (event === "PreToolUse") {
      if (client !== "claude-code" || isPaused()) return;
      const [{ openDb }, { stopSettled }] = await Promise.all([import("./store/db.js"), import("./deliver/settled-stop.js")]);
      const out = await stopSettled(await openDb({ lockWaitMs: 100 }), client, input);
      if (out) process.stdout.write(out);
      return;
    }
    // Claude Code, after a shell command: the context watch and queued answers. Lessons go out on failures, not on every command.
    if (client === "claude-code" && event === "PostToolUse") {
      if (isPaused()) return;
      const [{ openDb }, { watchSession }, { hookOutput, hookAnswers, fromCursor }] = await Promise.all([import("./store/db.js"), import("./deliver/watch.js"), import("./deliver/hook.js")]);
      const db = await openDb({ lockWaitMs: 100 });
      const watch = await watchSession(input, async () => db).catch(() => null);
      // Most commands have no answer waiting: check that first, so they skip the git calls.
      const pending = !fromCursor(input) && await (await import("./store/board.js")).hasPendingAnswers(db).catch(() => false);
      const repo = pending && typeof input.cwd === "string" ? (await import("./repo/identity.js")).repoIdentity(input.cwd) : null;
      const ignored = repo && (await (await import("./store/ignore.js")).ignoredRepos(db)).has(repo);
      const answers = !pending || ignored ? "" : await hookAnswers(db, input, repo);
      const text = [answers, watch].filter(Boolean).join("\n");
      if (text) process.stdout.write(hookOutput(event, text));
      return;
    }
    const [{ openDb }, { deliver, hookOutput }] = await Promise.all([import("./store/db.js"), import("./deliver/hook.js")]);
    // Upgrades the database if Tracehare Crew was updated since, so new code never meets an old schema (a no-op otherwise).
    const db = await openDb({ lockWaitMs: 100 });
    // Codex doesn't document the shape of a Bash result. Keep the first one's shape (types only) to check failure detection.
    if (client === "codex" && event === "PostToolUse") {
      const r = input.tool_response;
      const shape = r && typeof r === "object" ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v])) : typeof r;
      await db.execute({ sql: "INSERT OR IGNORE INTO meta (key,value) VALUES ('codex_tool_response_shape',?)", args: [JSON.stringify(shape)] });
    }
    const text = await deliver(db, client, input);
    if (text) process.stdout.write(hookOutput(event, text));
  } catch (e) { errors(e); }
  finally { clearTimeout(timer); }
}

main().then(async () => {
  if (!CHANGES.has(cmd ?? "") || process.exitCode) return;
  try { const [{ openDb }, { syncCursor }] = await Promise.all([import("./store/db.js"), import("./deliver/cursor.js")]); await syncCursor(await openDb()); } catch { /* Cursor files are a convenience */ }
}).catch(async (e) => { console.error(await (await import("./term.js")).friendlyError(e)); process.exitCode = 1; });
