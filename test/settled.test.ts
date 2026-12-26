import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "@libsql/client";
import { beforeEach, describe, expect, it } from "vitest";
import { deliver } from "../src/deliver/hook.js";
import { stopSettled } from "../src/deliver/settled-stop.js";
import { adoptRepo } from "../src/repo/adopt.js";
import { forgetIdentities, repoIdentity } from "../src/repo/identity.js";
import { closeCheck, noteIn, openChecks } from "../src/store/checks.js";
import { openDb } from "../src/store/db.js";
import { setDial } from "../src/store/dial.js";
import { ensureRepo } from "../src/store/lessons.js";
import { coverKey, linksIn, listSettled, removeSettled, saysSettled } from "../src/store/settled.js";
import { tmp, useHome, write } from "./helpers.js";

let root = "", repo = "", db: Client;
beforeEach(async () => {
  useHome(); root = join(tmp(), "letters"); mkdirSync(root);
  execFileSync("git", ["init", "-q", root]); repo = repoIdentity(root)!;
  db = await openDb(); await ensureRepo(db, repo, root);
});
const SCREAM = "https://www.artic.edu/artworks/17229";
const asked = `All three are from the Art Institute of Chicago:\n- [The Scream](${SCREAM}), used in "plan"\n- [The headache picture](https://www.artic.edu/artworks/90045)\nSee [the PR](https://github.com/x/y/pull/64) and http://localhost:3977/a.`;
const log = (text: string) => { const f = join(tmp(), "log.jsonl"); write(f, [{ type: "user", message: { content: "hm" } }, { type: "assistant", message: { content: [{ type: "text", text }] } }, { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }] } }]); return f; };
const say = (prompt: string, text = asked, session = "a") => deliver(db, "claude-code", { hook_event_name: "UserPromptSubmit", session_id: session, cwd: root, prompt, transcript_path: log(text) });
const tool = (tool_name: string, tool_input: object, session_id = "b", more = {}) => stopSettled(db, "claude-code", { hook_event_name: "PreToolUse", session_id, cwd: root, tool_name, tool_input: tool_input as never, ...more });

describe("hearing that something is settled", () => {
  it("knows it from the engineer's own wording", () => {
    for (const t of ["dont waste tokens. i already verified it with antehr thread when generating.", "I've already checked that", "we already disucssed using differnet providers", "already confirmed", "I checked those licences already"]) expect(saysSettled(t), t).toBe(true);
    for (const t of ["have you already checked it?", "did i already verify this?", "i already checked but it looked wrong", "is it already deployed", "check it", "you already checked"]) expect(saysSettled(t), t).toBe(false);
  });
  it("saves the links the agent was asking about, and not pull requests or local pages", async () => {
    const told = await say("dont waste tokens. i already verified it");
    expect(told).toContain("saved this as settled by the engineer: The Scream, The headache picture");
    const [s] = await listSettled(db, repo);
    expect(s!.covers).toEqual(["artic.edu/artworks/17229", "artic.edu/artworks/90045"]);
    expect(s!.quote).toBe("dont waste tokens. i already verified it");
  });
  it("asks the agent to record it when it can't tell what it covers", async () => {
    expect(await say("i already checked that", "Shall I check the licences?")).toContain("in settles the links");
    expect(await listSettled(db, repo)).toEqual([]);
  });
  it("ignores another agent saying it", async () => {
    await deliver(db, "claude-code", { hook_event_name: "UserPromptSubmit", session_id: "a", agent_id: "x", cwd: root, prompt: "i already verified it", transcript_path: log(asked) });
    expect(await listSettled(db, repo)).toEqual([]);
  });
});

describe("before a check is repeated", () => {
  beforeEach(async () => { await say("i already verified it"); });
  it("stops an agent opening the page, once, with the engineer's words", async () => {
    const out = JSON.parse((await tool("WebFetch", { url: SCREAM + "/the-scream", prompt: "licence?" }))!).hookSpecificOutput;
    expect(out.permissionDecision).toBe("deny");
    expect(out.permissionDecisionReason).toContain('Their words: "i already verified it"');
    expect(await tool("WebFetch", { url: SCREAM })).toBeNull();
    expect(await tool("mcp__Claude_Browser__navigate", { url: SCREAM }, "c")).toContain("deny");
  });
  it("tells a subagent even when its parent was told", async () => {
    await tool("WebFetch", { url: SCREAM });
    expect(await tool("WebFetch", { url: SCREAM }, "b", { agent_id: "sub" })).toContain("deny");
  });
  it("stops work being handed over for a check, but not a message saying to skip it", async () => {
    expect(await tool("SendMessage", { message: `Skip the licence checks for ${SCREAM}` })).toBeNull();
    expect(await tool("SendMessage", { message: `Use ${SCREAM} as the credit link` })).toBeNull();
    expect(await tool("mcp__ccd_session_mgmt__send_message", { message: `Read ${SCREAM} and record what the museum says` })).toContain("deny");
  });
  it("leaves other pages alone, including a longer number", async () => {
    for (const url of ["https://www.artic.edu/artworks/172290", "https://www.artic.edu/", "https://example.com/artworks"]) expect(await tool("WebFetch", { url })).toBeNull();
  });
  it("stays silent when told to, and after the answer is removed", async () => {
    await setDial(db, repo, "quiet");
    expect(await tool("WebFetch", { url: SCREAM })).toBeNull();
    await setDial(db, repo, "anytime");
    await removeSettled(db, (await listSettled(db, repo))[0]!.id);
    expect(await tool("WebFetch", { url: SCREAM })).toBeNull();
  });
  it("still works after the repo moves to a new address", async () => {
    execFileSync("git", ["-C", root, "remote", "add", "origin", "https://github.com/new/letters.git"]); forgetIdentities();
    await adoptRepo(db, repoIdentity(root), root);
    expect(await tool("WebFetch", { url: SCREAM })).toContain("deny");
  });
});

describe("unfinished checks in the repo", () => {
  const line = (n: string, id: number) => `- ${n} · [${n}](https://www.artic.edu/artworks/${id}) · 3000 px · Art Institute of Chicago, public domain designation (CC0) — to confirm on the record page`;
  const save = (text: string) => { writeFileSync(join(root, "POSTERS.md"), text); execFileSync("git", ["-C", root, "add", "-A"]); };
  it("reads real notes and passes over ordinary sentences", () => {
    expect(noteIn(line("Scream", 17229))).toBe("Art Institute of Chicago, public domain designation (CC0) — to confirm on the record page");
    expect(noteIn("Stannp prints in the UK. Fold-out support is still to confirm. Gelato lists five.")).toBe("Fold-out support is still to confirm.");
    for (const t of ["## Rights to confirm", "Type it to confirm the release", "Every image is ours, so nothing needs checking.", "Treat them as context to confirm or challenge.", "Purchase membership is not verified identity."]) expect(noteIn(t), t).toBeNull();
  });
  it("groups the same note, and settling it stops later checks", async () => {
    save([line("Scream", 17229), line("Headache", 90045), line("Scream", 17229)].join("\n"));
    const [c, ...rest] = await openChecks(db, null);
    expect(rest).toEqual([]);
    expect(c).toMatchObject({ file: "POSTERS.md", line: 1, places: 3, items: [{ label: "Scream" }, { label: "Headache" }] });
    await closeCheck(db, { repo, id: c!.id, action: "settle" });
    expect(await openChecks(db, null)).toEqual([]);
    expect(await tool("WebFetch", { url: SCREAM })).toContain("Checked by the engineer");
  });
  it("shows only what's left when some of it was settled in a chat, and skipping settles nothing", async () => {
    save([line("Scream", 17229), line("Apples", 64001)].join("\n"));
    await say("i already verified it");
    const [c] = await openChecks(db, repo);
    expect(c!.items.map((i) => i.label)).toEqual(["Apples"]);
    await closeCheck(db, { repo, id: c!.id, action: "skip" });
    expect(await openChecks(db, repo)).toEqual([]);
    expect(await tool("WebFetch", { url: "https://www.artic.edu/artworks/64001" })).toBeNull();
  });
});

it("compares links without www, protocol or anchors, and refuses a whole site", () => {
  expect(coverKey("https://www.artic.edu/artworks/17229/#top")).toBe("artic.edu/artworks/17229");
  expect(coverKey("https://artic.edu/")).toBeNull();
  expect(coverKey("logo")).toBeNull();
  expect(linksIn(`${SCREAM}. and [again](${SCREAM})`)).toHaveLength(1);
});
