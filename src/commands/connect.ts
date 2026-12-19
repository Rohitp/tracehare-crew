import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ourMarketplace, packageRoot } from "./marketplace.js";
import { crewEnv, ensureHome, home, homePaths, leftAlone } from "../config.js";
import { install, claudeSettingsFile } from "./install.js";

/**
 * Connects Tracehare Crew to every coding tool on this machine, in one go, and can be run again to repair anything that
 * dropped off. What it does, each only where that tool is installed:
 *   hooks       Claude Code, Codex and Antigravity: lessons at the right moment, and the logs Tracehare Crew learns from
 *   plugin      Claude Code: Tracehare Crew's panel, and its MCP server in a form running sessions can't drop
 *   MCP         the Claude desktop app, Cursor, Codex and Antigravity: agents can ask Tracehare Crew questions
 *   background  macOS: a job that checks for lessons every few hours, for days without Claude Code
 * Rules files for Cursor and Antigravity turn on by themselves in each repo where those tools are used, at scans.
 * Every step is safe to repeat: it changes only what's missing.
 */
export type Step = { what: string; result: "done" | "already" | "skipped" | "failed"; note?: string };

const claude = (...a: string[]) => spawnSync("claude", a, { encoding: "utf8", timeout: 60_000 });
const hasClaudeCli = () => !crewEnv("CLAUDE_SETTINGS") && claude("--version").status === 0;

/** The crew-panel plugin in Claude Code, from this installed package (no download). It carries Tracehare Crew's MCP server. */
export function connectClaudePlugin(): Step {
  if (!hasClaudeCli()) return { what: "Claude Code plugin", result: "skipped", note: "the claude command isn't on the PATH" };
  const root = packageRoot;
  const file = claudeSettingsFile();
  if (existsSync(file)) {
    try {
      if (JSON.parse(readFileSync(file, "utf8")).enabledPlugins?.["crew-panel@tracehare-crew"] === false)
        return { what: "Claude Code plugin", result: "skipped", note: "you switched it off" };
    } catch { return { what: "Claude Code plugin", result: "failed", note: "couldn't read Claude Code settings" }; }
  }
  if (!existsSync(join(root, ".claude-plugin", "marketplace.json"))) return { what: "Claude Code plugin", result: "skipped", note: "this copy of Tracehare Crew has no plugin files" };
  const installed = claude("plugin", "list").stdout ?? "";
  if (/crew-panel@tracehare-crew/.test(installed)) return { what: "Claude Code plugin", result: "already" };
  // The panel used to be muninn-panel from a marketplace named muninn, read from this same folder. Claude Code keys a
  // folder marketplace by its path, so the old one has to go before the folder can be added under its new name.
  // Only a muninn marketplace that is this folder is removed, so nothing someone else set up is touched.
  const markets = claude("plugin", "marketplace", "list").stdout ?? "";
  const oldMarket = markets.match(/❯ muninn\s*\n\s*Source: Folder \(([^)\n]+)\)/)?.[1];
  if (oldMarket && ourMarketplace(oldMarket)) {
    if (/muninn-panel@muninn/.test(installed)) claude("plugin", "uninstall", "muninn-panel@muninn");
    claude("plugin", "marketplace", "remove", "muninn");
  }
  // A marketplace can be listed (from settings) without having been added yet, so add it whenever the plugin isn't
  // installed. Adding one that's already there only fails.
  const add = claude("plugin", "marketplace", "add", root);
  const inst = claude("plugin", "install", "crew-panel@tracehare-crew");
  const why = (r: ReturnType<typeof claude>) => (r.stderr || r.stdout || "").trim().split("\n")[0];
  if (inst.status !== 0) return { what: "Claude Code plugin", result: "failed", note: add.status !== 0 ? why(add) : why(inst) };
  return { what: "Claude Code plugin", result: "done", note: "Tracehare Crew's panel, and its MCP server (start a new session to load it)" };
}

/**
 * Everything, in order. `quiet` is for automatic repair during scans: only file changes, no calls to the claude
 * command (slow) and nothing printed.
 */
/** Written by "crew uninstall" and "crew mcp uninstall": automatic repair stops until you run "crew connect" yourself. */
export const disconnectedFile = () => join(ensureHome(), "disconnected");
export function markDisconnected() { try { writeFileSync(disconnectedFile(), new Date().toISOString()); } catch { /* best effort */ } }

export async function connectEverything(opts: { quiet?: boolean } = {}): Promise<Step[]> {
  // You took Tracehare Crew out: automatic repair leaves it out. Running "crew connect" yourself puts it back.
  if (opts.quiet && existsSync(disconnectedFile())) return [];
  if (!opts.quiet) rmSync(disconnectedFile(), { force: true });
  const steps: Step[] = [];
  const log = (s: Step) => { steps.push(s); if (!opts.quiet) console.log(`   ${s.result === "done" ? "✓" : s.result === "already" ? "·" : s.result === "failed" ? "✗" : "–"} ${s.what}${s.result === "already" ? ": already set up" : s.result === "skipped" ? `: skipped${s.note ? ` (${s.note})` : ""}` : s.note ? `: ${s.note}` : ""}`); };
  const quietly = <T>(fn: () => T): T => { if (!opts.quiet) return fn(); const orig = console.log; console.log = () => undefined; try { return fn(); } finally { console.log = orig; } };

  // Hooks: Claude Code, Codex, Antigravity.
  try { quietly(() => install()); log({ what: "Hooks (Claude Code, and Codex and Antigravity where installed)", result: "done" }); }
  catch (e) { log({ what: "Hooks", result: "failed", note: e instanceof Error ? e.message : String(e) }); }

  // Register the panel before refreshing the user settings.
  const plugin = opts.quiet || leftAlone("claude-code") ? null : connectClaudePlugin();
  if (plugin) log(plugin);

  // Quiet scans leave Claude Code's user file alone.
  try {
    const { installMcp } = await import("../mcp/install.js");
    const skipClaude = opts.quiet || leftAlone("claude-code");
    const done = quietly(() => installMcp({ skipClaudeCode: skipClaude, setup: !opts.quiet }));
    log({ what: "MCP server, so agents can ask Tracehare Crew questions", result: done.length ? "done" : "skipped", note: done.length ? done.join(", ") : "no other app with MCP found" });
  } catch (e) { log({ what: "MCP server", result: "failed", note: e instanceof Error ? e.message : String(e) }); }

  // The background job, on a Mac.
  // Turned on only when you set Tracehare Crew up or run "crew connect": never by automatic repair, so "schedule off" sticks.
  if (!opts.quiet && (process.platform === "darwin" || crewEnv("LAUNCH_AGENTS")) && !crewEnv("LAUNCH_AGENTS_SKIP")) {
    const { scheduleOn, schedule, migrateSchedule } = await import("./schedule.js");
    const what = "Background check every few hours";
    if (crewEnv("HOME") === undefined && home() === homePaths().old) {
      log({ what, result: "skipped", note: "Crew will update the job after your data moves" });
      return steps;
    }
    try {
      if (migrateSchedule()) log({ what, result: "done", note: "replaced the old background job" });
      else if (scheduleOn()) log({ what, result: "already" });
      else { schedule("on"); log({ what, result: "done", note: '"crew schedule off" removes it' }); }
    } catch (e) { log({ what, result: "failed", note: e instanceof Error ? e.message : String(e) }); }
  }
  return steps;
}
