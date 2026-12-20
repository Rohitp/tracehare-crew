import { sourceSnippet } from "../src/commands/ask.js";
import { describe, expect, it } from "vitest";
import { useHome } from "./helpers.js";
import { openDb } from "../src/store/db.js";
import { routes } from "../src/ui/server.js";
import { githubUrl, refsIn, withLinks } from "../src/commands/source-links.js";

describe("source links", () => {
  it("turns a GitHub repo id into its page", () => {
    expect(githubUrl("github.com/rohitp/tracehare-crew")).toBe("https://github.com/rohitp/tracehare-crew");
    expect(githubUrl("github.com/rohitp/tracehare-crew.git")).toBe("https://github.com/rohitp/tracehare-crew");
    expect(githubUrl("/Users/me/scratch")).toBeNull();
    expect(githubUrl(null)).toBeNull();
  });
  it("finds commit hashes and pull requests, not words or plain numbers", () => {
    const r = refsIn("Merged PR #1 into main as 7e75f33; added a facade, 1234567 tests, see pull request 12");
    expect(r.shas).toEqual(["7e75f33"]);
    expect(r.prs).toEqual([1, 12]);
  });
});

it("centres a short source on the question and only marks cut ends", () => {
  const snippet = sourceSnippet("early ".repeat(100)+"Refund\n   limit "+"late ".repeat(90),"refund limit?");
  expect(snippet.length).toBeLessThanOrEqual(240);
  expect(snippet.indexOf("Refund limit")).toBeGreaterThan(105);
  expect(snippet.indexOf("Refund limit")).toBeLessThan(125);
  expect(snippet).toMatch(/^….*…$/);
  expect(sourceSnippet(" short\n   text ","text")).toBe("short text");
  expect(sourceSnippet("foo ".repeat(100)+"END","end")).toMatch(/^….*END$/);
});

it("opens the cited exchange, even if the session continued later", async () => {
  useHome();
  const db = await openDb();
  const text = "ENGINEER: " + "words ".repeat(100) + "refunds " + "more ".repeat(100);
  for (const [i,id] of ["first","second"].entries())
    await db.execute({sql:"INSERT INTO chunks (id,session,tool,ts,seq,text) VALUES (?,'s','codex','2026-12-18',?,?)",args:[id,i,i ? "later" : text]});
  const fields = {where:"shop",date:null,text};
  const sources = await withLinks(db,[
    {...fields,n:1,kind:"session",session:"s",id:"first"},
    {...fields,n:2,kind:"lesson",id:"lesson-id"},
  ],"refunds");
  expect(sources.map(s => s.destination)).toEqual([["session","s","first"],["lesson","lesson-id"]]);
  expect(sources.every(s => s.text.length <= 240 && s.text.includes("refunds"))).toBe(true);
  expect(await routes["GET /api/session"]!(db,new URLSearchParams({id:"s",source:"first"}),{}))
    .toMatchObject({exchange:{text}});
  db.close();
});
