import { afterEach, describe, expect, it, vi } from "vitest";
import { c, mark, next } from "../src/term.js";
import { useHome } from "./helpers.js";

const tty = (on: boolean) => Object.defineProperty(process.stdout, "isTTY", { value: on, configurable: true });
afterEach(() => { tty(false); delete process.env.NO_COLOR; vi.restoreAllMocks(); });

describe("terminal output", () => {
  it("uses colour only in a terminal, and never with NO_COLOR", () => {
    tty(false); expect(c.cmd("crew ui")).toBe("crew ui");
    tty(true); expect(c.cmd("crew ui")).toContain("\x1b[");
    process.env.NO_COLOR = "1"; expect(c.cmd("crew ui")).toBe("crew ui");
  });
  it("keeps the words beside every mark, so it reads the same without colour", () => {
    tty(false);
    expect([mark.ok(), mark.need(), mark.fail(), mark.skip()]).toEqual(["✓", "!", "✗", "–"]);
    expect(next("crew ui")).toBe("Next: crew ui");
  });
});

describe("Tracehare Crew with nothing after it", () => {
  it("on a new machine, leads with what needs you and the one command to run", async () => {
    useHome(); tty(false);
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((s: string) => { lines.push(String(s)); });
    const { homeScreen } = await import("../src/commands/home.js");
    await homeScreen(40);
    const out = lines.join("\n").split("\n");
    expect(out[0]).toMatch(/^Tracehare Crew · /);
    expect(out).toContain("! Tracehare Crew isn't set up on this machine, so agents aren't told anything.");
    expect(out).toContain("  Next: crew setup");
    expect(out.at(-1)).toBe("All 40 commands: crew help");
  });
});

describe("crew status", () => {
  it("puts one part on each line and ends with what to run", async () => {
    useHome(); tty(false); process.env.MUNINN_WRITER = "none";
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((s: string) => { lines.push(String(s)); });
    const { status } = await import("../src/commands/status.js");
    await status();
    const out = lines.join("\n").split("\n");
    delete process.env.MUNINN_WRITER;
    expect(out).toContain("! Claude Code     not connected");
    expect(out.some((l) => /LLM +turned off/.test(l))).toBe(true);
    expect(out.at(-1)).toMatch(/^\d+ things need you\. Next: crew setup$/);
  });
});

describe("errors in plain words", () => {
  it("says another command is using the data, and what to run if it stays stuck", async () => {
    useHome(); tty(false);
    const { friendlyError } = await import("../src/term.js");
    const out = await friendlyError(new Error("SQLITE_BUSY: database is locked"));
    expect(out.split("\n")[0]).toBe("✗ Couldn't open Tracehare Crew's data.");
    expect(out).toContain("Wait for it to finish");
    expect(out).toContain("crew status");
  });
});

describe("crew ask", () => {
  it("gives agents the matches, not a written answer", async () => {
    const { whoIsAsking } = await import("../src/store/queries.js");
    expect(whoIsAsking({ CLAUDECODE: "1" }, true).tool).toBe("claude-code");
    expect(whoIsAsking({}, false).tool).toBe("agent");
    expect(whoIsAsking({}, true).tool).toBe("terminal");
  });
});
