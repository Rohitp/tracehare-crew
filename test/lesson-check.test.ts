import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useHome, fakeEmbed } from "./helpers.js";
import { openDb } from "../src/store/db.js";
import { createLesson } from "../src/store/lessons.js";
import { loggedCall } from "../src/mcp/server.js";
import { listQueries, recordQuery } from "../src/store/queries.js";
import { emptySearches, resolveSearch } from "../src/ui/empty-searches.js";
import { checkLessons, checkCounts, recentChecks } from "../src/learn/lesson-check.js";
import * as writer from "../src/learn/writer.js";
import type { Session } from "../src/logs/types.js";
import { routes } from "../src/ui/server.js";

let db: Awaited<ReturnType<typeof openDb>>;
beforeEach(async () => {
  useHome();
  db = await openDb();
  await db.execute("INSERT INTO repos VALUES ('shop','[]',0),('desk','[]',0)");
});
afterEach(() => { db.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("logs each empty search once with the agent, repo, time and search words", async () => {
  vi.stubEnv("CLAUDE_CODE_SESSION_ID","one");
  for (const [name,args] of [["search_history",{query:"orders"}],["list_lessons",{}],["get_related",{about:"tax"}]] as const) {
    const result = await loggedCall(db,name,{repo:"shop",...args},async () => fakeEmbed,"codex");
    expect(result.isError, result.content[0]?.text).toBeFalsy();
  }
  const rows = await listQueries(db);
  expect(rows).toHaveLength(3);
  expect(Object.fromEntries(rows.map(r => [r.surface,r.query]))).toEqual({search_history:"orders",list_lessons:"Lessons",get_related:"tax"});
  for (const row of rows) expect(row).toMatchObject({repo:"shop",session:"one",tool:"codex",results:0,ts:expect.any(String)});
});

it("groups per repo, resolves roles and closes only the chosen group on dismissal or save", async () => {
  await db.execute("INSERT INTO plan_notes(repo_id,branch,who,state,text,at,session) VALUES('shop','main','reviewer','working','Tests','2026-01-01','one')");
  for (const [repo,session,query] of [["shop","one"," Test  orders "],["shop","two","test ORDERS"],["desk","three","test orders"]] as const)
    await recordQuery(db,{repo,session,tool:"codex",surface:"search_history",query,results:0,result_ids:[],ms:0,branch:null});
  const groups = await emptySearches(db,null);
  expect(groups).toHaveLength(2);
  const shop = groups.find(g => g.repo === "shop")!;
  expect(shop.count).toBe(2);
  expect(shop.agents.sort()).toEqual(["a Codex agent","the review agent"]);
  await resolveSearch(db,{id:shop.id,action:"dismiss"});
  expect(await emptySearches(db,"shop")).toEqual([]);
  const desk = (await emptySearches(db,null))[0]!;
  for (let i=0;i<2;i++) await resolveSearch(db,{id:desk.id,action:"save",text:"Use the test shop.",route:"none"});
  expect(await emptySearches(db,null)).toEqual([]);
  expect((await db.execute("SELECT text,repo_id,status FROM lessons")).rows).toEqual([{text:"Use the test shop.",repo_id:"desk",status:"live"}]);
});

const at = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString();
async function seed(n: number, words = ["Run tests"]) {
  const ids = await Promise.all(words.map(text => createLesson(db,{repo_id:"shop",text,source:"manual",status:"live",by:"person"})));
  const sessions: Session[] = [];
  for (let i=0;i<n;i++) {
    const id = "s"+i;
    sessions.push({id,tool:"codex",clientVersion:"",cwd:"",unknown:0,events:[{k:"agent",ts:at(2+i),text:"Tested"}]});
    await db.execute({sql:"INSERT INTO chunks(id,session,tool,ts,seq,text) VALUES(?,?,'codex',?,0,?)",
      args:["chunk"+i,id,at(2+i),"AGENT: Tested the fix. sk-abcdefghijklmnopqrst"]});
    for (const [index,lesson] of ids.entries()) await db.execute({sql:"INSERT INTO deliveries(id,ts,session,tool,event,lesson_id,outcome) VALUES(?,?,?,'codex','start',?,'sent')",
      args:[id+lesson,at(3+i-index/100),id,lesson]});
  }
  return {sessions,ids};
}
const item = (lesson = 0, verdict = "followed") => ({lesson,verdict,exchange:0,quote:"Tested the fix."});
const fake = (...items: unknown[]) => ({name:"fake",run:vi.fn(() => JSON.stringify(items))});

it("uses one redacted call, links exact evidence and never checks a judged pair twice", async () => {
  const {sessions,ids} = await seed(1,["Test it","Update docs"]);
  const runner = fake(item(),item(1,"not relevant"));
  await checkLessons(db,sessions,runner);
  await checkLessons(db,sessions,runner);
  expect(runner.run).toHaveBeenCalledOnce();
  const prompt = runner.run.mock.calls.flat().join("");
  expect(prompt).toContain("Test it");
  expect(prompt).toContain("Update docs");
  expect(prompt).not.toContain("sk-");
  expect(await recentChecks(db)).toBe(1);
  expect((await checkCounts(db)).get(ids[1]!)).toMatchObject({irrelevant:1,followed:0});
  const detail = await routes["GET /api/lesson"]!(db,new URLSearchParams({id:ids[0]!}),{});
  expect(detail).toMatchObject({checks:{followed:1},moments:[{session:"s0",chunk_id:"chunk0",quote:item().quote}]});
});

it("caps sessions per scan and flags repeated ignores only when they outnumber follows", async () => {
  const {sessions,ids} = await seed(11);
  const runner = fake(item(0,"ignored"));
  await checkLessons(db,sessions,runner);
  expect(runner.run).toHaveBeenCalledTimes(10);
  expect((await checkCounts(db)).get(ids[0]!)).toMatchObject({ignored:10,often:true});
  await db.execute("UPDATE lesson_checks SET verdict='followed' WHERE session IN ('s0','s1','s2','s3','s4')");
  expect((await checkCounts(db)).get(ids[0]!)).toMatchObject({ignored:5,followed:5,often:false});
  await checkLessons(db,sessions,runner);
  expect(runner.run).toHaveBeenCalledTimes(11);
});

it("defers active, old and paused sessions, including when no LLM is chosen", async () => {
  const {sessions} = await seed(3);
  sessions[1]!.events[0]!.ts = at(0);
  sessions[2]!.events[0]!.ts = at(24*15);
  const runner = fake(item());
  await checkLessons(db,sessions,null);
  const paused = vi.spyOn(writer,"aiOut").mockReturnValue({provider:"claude",at:at(1),until:at(-1),reason:"usage"});
  await checkLessons(db,sessions,runner);
  expect(runner.run).not.toHaveBeenCalled();
  expect(await recentChecks(db)).toBe(0);
  paused.mockRestore();
  await checkLessons(db,sessions,runner);
  expect(runner.run).toHaveBeenCalledOnce();
});

it("skips malformed replies, unknown verdicts and invented evidence", async () => {
  const {sessions} = await seed(1);
  for (const reply of ["{", "null", "[null]", ...[item(0,"maybe"),item(1),{...item(),exchange:2},{...item(),quote:"invented"}].map(v => JSON.stringify([v]))])
    await checkLessons(db,sessions,{name:"fake",run:() => reply});
  expect(await recentChecks(db)).toBe(0);
});

it("bounds the excerpt and lesson batch, and accounts for a call even when the reply is unusable", async () => {
  const {sessions} = await seed(1,Array.from({length:9},(_,i) => "Lesson number "+i));
  await db.execute({sql:"UPDATE chunks SET text=?",args:["x".repeat(30000)+"Tested the fix."]});
  const runner = {...fake(),calls:[{job:"background",provider:"fake",model:"small",input:10,output:3,cacheRead:0,cacheWrite:0,costUsd:0}]};
  await checkLessons(db,sessions,runner);
  const prompt = runner.run.mock.calls.flat().join("");
  expect(prompt.match(/Lesson number/g)).toHaveLength(8);
  expect(prompt.length).toBeLessThan(5000);
  expect((await db.execute("SELECT what,job FROM llm_calls")).rows).toEqual([{what:"lesson check",job:"background"}]);
});

it("stops the batch when usage runs out", async () => {
  const {sessions} = await seed(2);
  const run = vi.fn(() => { throw new writer.AiUnavailable({provider:"claude",at:at(1),until:at(-1),reason:"usage"}); });
  await checkLessons(db,sessions,{name:"fake",run});
  expect(run).toHaveBeenCalledOnce();
  expect(await recentChecks(db)).toBe(0);
});

it("asks about a session at most twice when the LLM skips its lessons", async () => {
  const {sessions} = await seed(1);
  const run = vi.fn(() => "[]");
  for (let i = 0; i < 4; i++) await checkLessons(db,sessions,{name:"fake",run});
  expect(run).toHaveBeenCalledTimes(2);
});
