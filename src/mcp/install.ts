import { writeSettings } from "../commands/settings-json.js";
import { crewEnv, leftAlone } from "../config.js";
import { hasMcp } from "../deliver/hook.js";
import { ourMarketplace } from "../commands/marketplace.js";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** How a client starts the server: this Node, this Tracehare Crew, "mcp". The same Node the hooks use. */
export function serverCommand(): { command: string; args: string[] } {
  const p = join(dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
  const cli = existsSync(p) ? realpathSync(p) : p;
  return { command: realpathSync(process.execPath), args: [cli, "mcp"] };
}
/** The Claude desktop app's MCP settings file (or the one tests point at). */
export const desktopConfig = () => crewEnv("DESKTOP_CONFIG") ?? join(homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json");
/** The claude command is never run under tests (TRACEHARE_CREW_CLAUDE_SETTINGS points them at a scratch file), so they can't touch real settings. */
const hasClaude = () => !crewEnv("CLAUDE_SETTINGS") && !crewEnv("CLAUDE_JSON") && !crewEnv("DESKTOP_CONFIG") && spawnSync("claude", ["--version"], { stdio: "ignore" }).status === 0;
/** Antigravity's global MCP settings (antigravity.google/docs/mcp), or the one tests point at. */
export const antigravityConfig = () => crewEnv("ANTIGRAVITY_MCP") ?? join(homedir(), ".gemini", "config", "mcp_config.json");
/** Cursor's global MCP settings, same shape as Antigravity's (docs.cursor.com/context/mcp), or the one tests point at. */
export const cursorConfig = () => crewEnv("CURSOR_MCP") ?? join(homedir(), ".cursor", "mcp.json");
/** Codex's settings (TOML, with [mcp_servers.<name>] tables), or the one tests point at. */
export const codexConfig = () => crewEnv("CODEX_CONFIG") ?? join(homedir(), ".codex", "config.toml");
const KEY = "tracehare-crew";
type Entry = { command: string; args: string[] };
const claudeFile = () => crewEnv("CLAUDE_JSON") ?? join(homedir(), ".claude.json");

function ours(entry?: Entry) {
  if (!entry || typeof entry.command !== "string") return false;
  if (/(^|[/\\])(muninn|crew)(\.cmd)?$/.test(entry.command)) return true;
  return [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])].some(p =>
    typeof p === "string" && (p === serverCommand().args[0] || /(?:^|[/\\])[^/\\]*(?:muninn|secondnature|crew)[^/\\]*[/\\](?:dist[/\\])?cli\.js$/.test(p)));
}

// Read only the string fields we own. Keep the rest of the TOML as original text.
function field(table: string, key: string) {
  const value = table.match(new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*("[^"\\n]*"|'[^'\\n]*')`, "m"))?.[1];
  if (!value) return "";
  return value.startsWith("'") ? value.slice(1, -1) : JSON.parse(value);
}

export function setCodexServer(file: string, entry: Entry | null): boolean {
  const raw = existsSync(file) ? readFileSync(file, "utf8") : "";
  const tables = raw.split(/(?=^[ \t]*\[\[?[^\]\n]+\]\]?[ \t]*(?:#.*)?\r?$)/m);
  const market = tables.find(t => /^\s*\[marketplaces\.muninn\]/.test(t));
  const rename = entry && market && !/^\s*\[marketplaces\.tracehare-crew\]/m.test(raw) &&
    ourMarketplace(field(market, "source") || field(market, "path") || field(market, "source_path"));
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  const server = entry ? [`[mcp_servers.${KEY}]`, `command = ${JSON.stringify(entry.command)}`, `args = [${entry.args.map(a => JSON.stringify(a)).join(", ")}]`, ""].join(newline) : "";
  let written = false;
  let next = tables.map(table => {
    if (rename) table = table.replace(/^([ \t]*)\[marketplaces\.muninn\]/, "$1[marketplaces.tracehare-crew]")
      .replace(/^([ \t]*)\[plugins\.["']muninn-panel@muninn["']\]/, '$1[plugins."crew-panel@tracehare-crew"]');
    const name = table.match(/^\s*\[mcp_servers\.["']?(muninn|tracehare-crew)["']?\]/)?.[1];
    if (!name) return table;
    const args = table.match(/^\s*args\s*=\s*\[([^\]]*)\]/m)?.[1] ?? "";
    if (name === "muninn" && !ours({ command: field(table, "command"), args: Array.from(args.matchAll(/["']([^"'\n]+)["']/g), m => m[1]!) })) return table;
    const replacement = written ? "" : server;
    written = true;
    return replacement + (table.match(/(?:[ \t]*(?:#[^\n]*)?\r?\n)*$/)?.[0] ?? "").replace(/^\r?\n/, "");
  }).join("");
  if (entry && !written) next += (raw && !raw.endsWith("\n") ? newline : "") + server;
  if (next === raw) return !!entry;
  if (raw && entry) copyFileSync(file, file + ".crew-backup");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, next);
  return true;
}

function setServer(file: string, entry: Entry | null): boolean {
  const raw = existsSync(file) ? readFileSync(file, "utf8") : "";
  let cfg;
  try { cfg = JSON.parse(raw.trim() || "{}"); }
  catch { throw new Error(`${file} isn't valid JSON, so Tracehare Crew left it alone.`); }
  const servers = cfg.mcpServers ?? {};
  const legacy = ours(servers.muninn);
  if (!legacy && JSON.stringify(servers[KEY] ?? null) === JSON.stringify(entry)) return !!entry;
  if (legacy) delete servers.muninn;
  if (entry) servers[KEY] = entry; else delete servers[KEY];
  cfg.mcpServers = servers;
  if (raw && entry) copyFileSync(file, file + ".crew-backup");
  mkdirSync(dirname(file), { recursive: true });
  writeSettings(file, cfg);
  return true;
}

export function claudeHasMuninn(): boolean | null {
  if (!existsSync(claudeFile()) && !hasClaude()) return null;
  return hasMcp();
}

export function installMcp(opts: { skipClaudeCode?: boolean; setup?: boolean } = {}): string[] {
  const entry = serverCommand();
  const done: string[] = [];
  if (!opts.skipClaudeCode && !leftAlone("claude-code") && (existsSync(claudeFile()) || (opts.setup && crewEnv("CLAUDE_JSON")) || hasClaude())) {
    setServer(claudeFile(), entry);
    done.push("Claude Code (every project)");
  }
  if (existsSync(dirname(desktopConfig())) && setServer(desktopConfig(), entry)) done.push("the Claude desktop app (restart it to pick this up)");
  if (!leftAlone("antigravity") && existsSync(dirname(antigravityConfig())) && setServer(antigravityConfig(), entry)) done.push("Antigravity");
  if (!leftAlone("cursor") && existsSync(dirname(cursorConfig())) && setServer(cursorConfig(), entry)) done.push("Cursor");
  if (!leftAlone("codex") && existsSync(dirname(codexConfig())) && setCodexServer(codexConfig(), entry)) done.push("Codex");
  return done;
}

export function uninstallMcp(): string[] {
  const done: string[] = [];
  for (const [name, file] of [["Claude Code", claudeFile()], ["the Claude desktop app", desktopConfig()], ["Antigravity", antigravityConfig()], ["Cursor", cursorConfig()], ["Codex", codexConfig()]] as const) {
    try { if ((name === "Codex" ? setCodexServer : setServer)(file, null)) done.push(name); }
    catch { /* leave unreadable files alone */ }
  }
  return done;
}

/** crew mcp                serve (Claude starts this; you don't need to)
 *  crew mcp install        add it to Claude Code and the Claude desktop app
 *  crew mcp uninstall */
export async function mcpCmd(args: string[]) {
  if (args[0] === "install") {
    const done = installMcp();
    const { command, args: a } = serverCommand();
    console.log(done.length ? `Added Tracehare Crew's MCP server to ${done.join(" and ")}. Ask Claude about your past work in any chat, for example "what did we decide about the npm name?".` : "Found neither the claude command nor the Claude desktop app.");
    console.log(`Cursor and Codex get it too when they are installed here. For another app, add an MCP server that runs:\n  ${command} ${a.join(" ")}`);
    return;
  }
  if (args[0] === "uninstall") { const d = uninstallMcp(); (await import("../commands/connect.js")).markDisconnected(); console.log(d.length ? `Removed Tracehare Crew's MCP server from ${d.join(" and ")}.` : "It wasn't added anywhere."); return; }
  if (process.stdin.isTTY) { console.error('This is the MCP server, which chat apps start themselves. To add it to Claude: crew mcp install'); process.exitCode = 1; return; }
  const { serveMcp } = await import("./server.js");
  await serveMcp();
}
