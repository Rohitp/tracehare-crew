import { createClient } from "@libsql/client";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { crewEnv, home } from "../src/config.js";
import { migrateHome } from "../src/migrate-home.js";
import { withBlock } from "../src/deliver/local-file.js";
import { syncRules } from "../src/deliver/rule-files.js";
import { tmp } from "./helpers.js";

let root: string, old: string, current: string, agents: string;
const legacyJob = "dev.secondnature.muninn.scan.plist";
const job = "dev.tracehare.crew.scan.plist";
const cli = resolve("dist/cli.js");
const read = (f: string) => readFileSync(f, "utf8");
const json = (f: string) => JSON.parse(read(f));
const put = (f: string, value: unknown) => {
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, typeof value === "string" ? value : JSON.stringify(value));
};
beforeEach(() => {
  root = tmp();
  old = join(root, ".muninn");
  current = join(root, ".tracehare-crew");
  agents = join(root, "LaunchAgents");
  for (const k of Object.keys(process.env)) if (/^(MUNINN|TRACEHARE_CREW)_/.test(k)) vi.stubEnv(k, undefined);
  vi.stubEnv("HOME", root);
  vi.stubEnv("TRACEHARE_CREW_LAUNCH_AGENTS", agents);
  vi.stubEnv("TRACEHARE_CREW_CLAUDE_SETTINGS", join(root, ".claude", "settings.json"));
  vi.stubEnv("TRACEHARE_CREW_CODEX_HOOKS", join(root, ".codex", "hooks.json"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});
function run(args: string[], bin = cli) {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd: root, input: "", encoding: "utf8", timeout: 10000 });
  expect(r.status, r.stderr).toBe(0);
  return { out: r.stdout, err: r.stderr };
}

it("backs up committed WAL data before moving, without closing another reader or replacing any backup", async () => {
  mkdirSync(old);
  const db = createClient({ url: "file:" + join(old, "muninn.db") });
  await db.execute("PRAGMA journal_mode=WAL");
  await db.execute("CREATE TABLE notes (text)");
  await db.execute("INSERT INTO notes VALUES ('kept')");
  const base = "muninn.db.bak-before-crew-rename";
  const prior = ["muninn.db.bak-before-rename", base, base + "-2"];
  for (const name of prior) put(join(old, name), name);
  put(join(agents, legacyJob), "installed");
  expect(home()).toBe(old);
  const { err } = run(["help"]);
  expect(err).toContain(base + "-3");
  expect(home()).toBe(current);
  expect(readlinkSync(old)).toBe(current);
  for (const name of prior) expect(read(join(current, name))).toBe(name);
  const copy = createClient({ url: "file:" + join(current, base + "-3") });
  try {
    for (const client of [db, copy]) expect((await client.execute("SELECT * FROM notes")).rows[0]?.text).toBe("kept");
  } finally { db.close(); copy.close(); }
  expect(existsSync(join(agents, legacyJob))).toBe(false);
  expect(read(join(agents, job))).toContain(join(current, "background.log"));
  expect(run(["help"]).err).toBe("");
});

it("repairs a missing link after an interrupted move without enabling a job", async () => {
  expect(home()).toBe(current);
  mkdirSync(current);
  await migrateHome();
  expect(readlinkSync(old)).toBe(current);
  expect(existsSync(join(agents, job))).toBe(false);
});
it("keeps both real folders separate and says which one is used", async () => {
  put(join(old, "x"), "old"); put(join(current, "x"), "current");
  const warn = vi.spyOn(console, "error").mockImplementation(() => {});
  await migrateHome();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]?.[0]).toContain("uses ~/.tracehare-crew");
  expect(home()).toBe(current);
  expect(read(join(old, "x"))).toBe("old");
  expect(read(join(current, "x"))).toBe("current");
});
it.each(["cleared", "stale"])("defers until a live scan lock is %s", async state => {
  const lock = join(old, "auto.lock");
  put(lock, "");
  await migrateHome();
  expect(home()).toBe(old);
  expect(existsSync(lock)).toBe(true);
  if (state === "cleared") rmSync(lock); else utimesSync(lock, 0, 0);
  await migrateHome();
  expect(readlinkSync(old)).toBe(current);
  expect(existsSync(lock)).toBe(false);
});
it("keeps a running job until setup can use the new data folder", () => {
  put(join(old, "auto.lock"), "");
  put(join(agents, legacyJob), "installed");
  run(["setup", "--yes"]);
  expect(read(join(agents, legacyJob))).toBe("installed");
  expect(existsSync(join(agents, job))).toBe(false);
  rmSync(join(old, "auto.lock"));
  run(["setup", "--yes"]);
  expect(read(join(agents, job))).toContain(join(current, "background.log"));
  expect(existsSync(join(agents, legacyJob))).toBe(false);
});
it("leaves the old folder intact when SQLite cannot make the backup", () => {
  put(join(old, "muninn.db"), "not a database");
  expect(run(["help"]).err).toContain("couldn't finish");
  expect(home()).toBe(old);
  expect(existsSync(current)).toBe(false);
  expect(read(join(old, "muninn.db"))).toBe("not a database");
});
it("resolves either environment prefix without migrating and prefers the new value", async () => {
  mkdirSync(old);
  for (const prefix of ["MUNINN", "TRACEHARE_CREW"]) {
    vi.stubEnv(prefix + "_HOME", join(root, prefix));
    vi.stubEnv(prefix + "_WRITER", prefix);
    expect(home()).toBe(join(root, prefix));
    expect(crewEnv("WRITER")).toBe(prefix);
    await migrateHome();
    expect(lstatSync(old).isDirectory()).toBe(true);
    expect(existsSync(current)).toBe(false);
  }
});
it("leaves migration to a normal command", () => {
  put(join(old, "config.json"), { autoLearn: false });
  for (const args of [["hook", "--client", "codex"], ["mcp"], ["learn", "--auto", "--all-repos"]]) {
    run(args);
    expect(home()).toBe(old);
  }
  run(["pause"]);
  expect(readlinkSync(old)).toBe(current);
});
it("runs both bin names with identical output", () => {
  const { bin } = json(resolve("package.json"));
  expect(bin).toEqual({ crew: "dist/cli.js", muninn: "dist/cli.js" });
  for (const name of Object.keys(bin)) symlinkSync(resolve(bin[name]), join(root, name));
  const result = run(["help"], join(root, "crew"));
  expect(result.out).toContain("Tracehare Crew");
  expect(result.err).toBe("");
  expect(run(["help"], join(root, "muninn"))).toEqual(result);
});

it.each([true, false])("reconnects twice and only renames registrations that belong to this install (owned %s)", owned => {
  const source = owned ? process.cwd() : root;
  const settings = process.env.TRACEHARE_CREW_CLAUDE_SETTINGS!;
  const hooks = process.env.TRACEHARE_CREW_CODEX_HOOKS!;
  const toml = join(root, ".codex", "config.toml");
  const clientFiles = [join(root, ".claude.json"), join(root, ".cursor", "mcp.json")];
  const other = { command: "other", args: ["mcp"] };
  const legacy = owned ? { command: "node", args: ["/old/muninn/dist/cli.js", "mcp"] } : other;
  const hook = { command: '"node" "/old/cli.js" hook --client codex' };
  const events = { SessionStart: [{ hooks: [other, hook] }, { hooks: [hook] }] };
  put(settings, { hooks: events, extraKnownMarketplaces: { muninn: { source: { source: "directory", path: source } } }, enabledPlugins: { "muninn-panel@muninn": false, another: true } });
  put(hooks, { hooks: events });
  for (const f of clientFiles) put(f, `{"mcpServers":${JSON.stringify({ muninn: legacy, other })}, "theme"  :  "dark", "misc": ["x,:{}", {"a":3}]}`);
  const untouched = '# other settings\n[other]\n  value = "same"   # comment\n\n\n';
  put(toml, untouched + `[marketplaces.muninn]\nsource = "${source}"\n[plugins."muninn-panel@muninn"]\nenabled = false\n[mcp_servers.muninn]\ncommand = "${owned ? "muninn" : "other"}"\nargs = ["mcp"]\n[tools]\nx = 2\n`);
  put(join(agents, legacyJob), "old");
  vi.stubEnv("MUNINN_HOME", current);
  put(join(current, "config.json"), { writer: "none", leaveAlone: ["antigravity"] });
  expect(run(["setup", "--yes"]).out).toContain("/hooks");
  const snapshot = () => [settings, hooks, ...clientFiles, toml, join(agents, job)].map(read);
  const first = snapshot();
  run(["setup", "--yes"]);
  expect(snapshot()).toEqual(first);
  expect(json(join(current, "config.json"))).toEqual({ writer: "none", leaveAlone: ["antigravity"] });
  for (const f of [settings, hooks]) {
    const all = json(f).hooks.SessionStart.flatMap((group: any) => group.hooks);
    expect(all).toEqual([other, { command: expect.stringContaining(cli + '" hook --client ' + (f === hooks ? "codex" : "claude-code")) }]);
    expect(json(f + ".crew-backup").hooks).toEqual(events);
  }
  const market = owned ? "tracehare-crew" : "muninn";
  const plugin = owned ? "crew-panel@tracehare-crew" : "muninn-panel@muninn";
  expect(Object.keys(json(settings).extraKnownMarketplaces)).toEqual([market]);
  expect(json(settings).enabledPlugins).toEqual({ [plugin]: false, another: true });
  for (const f of clientFiles) {
    const cfg = json(f);
    expect(read(f)).toContain(' "theme"  :  "dark", "misc": ["x,:{}", {"a":3}]');
    expect(cfg.mcpServers.other).toEqual(other);
    expect(cfg.mcpServers.muninn).toEqual(owned ? undefined : other);
    expect(cfg.mcpServers["tracehare-crew"].args).toEqual([cli, "mcp"]);
  }
  expect(read(toml)).toContain(untouched);
  expect(read(toml)).toContain(`[marketplaces.${market}]`);
  expect(read(toml)).toContain(`[plugins."${plugin}"]\nenabled = false`);
  expect(read(toml).includes("[mcp_servers.muninn]")).toBe(!owned);
  expect(read(toml).match(/\[mcp_servers\.tracehare-crew\]/g)).toHaveLength(1);
  expect(read(toml)).toContain("[tools]\nx = 2\n");
  expect(existsSync(join(agents, legacyJob))).toBe(false);
  expect(read(join(agents, job))).toContain("dev.tracehare.crew.scan");
});
it("replaces marked rules and blocks without removing personal files", () => {
  for (const ext of [".md", ".mdc"] as const) {
    put(join(root, "muninn" + ext), "---\n---\nWritten by muninn from earlier coding sessions");
    put(join(root, "muninn-mine" + ext), "mine");
    syncRules(root, ext, [{ name: "crew" + ext, body: "---\n---\nWritten by Tracehare Crew from earlier coding sessions" }]);
    expect(existsSync(join(root, "muninn" + ext))).toBe(false);
    expect(read(join(root, "muninn-mine" + ext))).toBe("mine");
  }
  expect(withBlock("mine\n<!-- muninn:lessons:start -->\nold\n<!-- muninn:lessons:end -->", "updated")).toBe("mine\nupdated\n");
});
