import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { saveSettings } from "../src/config.js";
import { openDb } from "../src/store/db.js";
import { createLesson, ensureRepo } from "../src/store/lessons.js";
import { pickRunner, pickWriter, pausedWriters } from "../src/learn/writer.js";
import { lessonBatches } from "../src/learn/batches.js";
import { learnRepo } from "../src/learn/pipeline.js";
import { askInThread } from "../src/commands/answer.js";
import { withLinks } from "../src/commands/source-links.js";
import { day, fakeEmbed, useHome } from "./helpers.js";
import type { Moment } from "../src/learn/signals.js";

const mock = vi.hoisted(() => ({
  batches: { create: vi.fn(), retrieve: vi.fn(), results: vi.fn() },
  files: { create: vi.fn(), content: vi.fn() }, create: vi.fn(), chat: vi.fn(),
  errors: { AuthenticationError: class extends Error {}, PermissionDeniedError: class extends Error {},
    RateLimitError: class extends Error {}, APIError: class extends Error {} }
}));
vi.mock("@anthropic-ai/sdk", () => ({ default: Object.assign(class {
  messages = { create: mock.create, batches: mock.batches };
  beta = { messages: { create: mock.create } };
}, mock.errors) }));
vi.mock("openai", () => ({ toFile: (b: Buffer) => b.toString(), default: Object.assign(class {
  batches = mock.batches;
  files = mock.files;
  chat = { completions: { create: mock.chat } };
}, mock.errors) }));

const secret = "fake-private-value";
let db: Awaited<ReturnType<typeof openDb>>;
beforeEach(async () => {
  vi.resetAllMocks();
  const home = useHome();
  vi.stubEnv("ANTHROPIC_API_KEY", secret);
  vi.stubEnv("OPENAI_API_KEY", secret);
  vi.stubEnv("OPENROUTER_API_KEY", secret);
  vi.stubEnv("TRACEHARE_CREW_WRITER", "");
  vi.stubEnv("MUNINN_WRITER", "");
  saveSettings({ writers: ["api"], judgeModel: "opus", backgroundModel: "sonnet" });
  db = await openDb();
  await ensureRepo(db, "shop", home);
  mock.batches.create.mockResolvedValue({ id: "remote" });
  mock.batches.retrieve.mockResolvedValue({ processing_status: "in_progress" });
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });
const moment = (n: number): Moment => ({
  text: "Check " + n, signal: "correction", last: day(1), tools: ["codex"], sessions: 1, days: 1, wordings: 1,
  quotes: [{ quote: "Check " + n, session: "session-" + n, ts: day(1), tool: "codex" }]
});
const message = (text: string) => ({ model: "claude-sonnet-5-5", stop_reason: "end_turn",
  usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 },
  content: [{ type: "text", text }] });
const lesson = (text: string) => message(JSON.stringify([{ i: 0, lesson: text }]));
const scan = async (auto = true, count = 1) => {
  const writer = pickWriter()!;
  const queue = await lessonBatches(db, writer, auto, fakeEmbed, .95);
  await learnRepo(db, "shop", [], { writer, embed: fakeEmbed, cutoff: .95, minSessions: 1,
    enqueue: queue?.enqueue, extra: Array.from({length: count}, (_, i) => moment(i)) });
  await queue?.submit();
};
const submitted = () => mock.batches.create.mock.calls[0]![0].requests;
const collect = () => lessonBatches(db, pickWriter(), true, fakeEmbed, .95);

it("keeps instructions identical, reserves moments, and imports shuffled replies once", async () => {
  await scan(true,16);
  const [a,b] = submitted();
  expect(a.params.system).toEqual(b.params.system);
  expect(a.params.messages).not.toEqual(b.params.messages);
  expect(a.params.system[1].cache_control).toEqual({type:"ephemeral",ttl:"1h"});
  for (const k of ["fallbacks","stream","speed","thinking"]) expect(a.params).not.toHaveProperty(k);
  expect(a.custom_id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  await scan(true,16);
  expect(mock.batches.create).toHaveBeenCalledOnce();
  mock.batches.retrieve.mockResolvedValue({ processing_status:"ended" });
  mock.batches.results.mockResolvedValue([b,a].map((item,i) => ({
    custom_id: item.custom_id, result:{type:"succeeded",message:lesson(i ? "First" : "Last")}
  })));
  await scan(true,16);
  expect((await db.execute("SELECT text,session FROM lessons JOIN evidence ON lessons.id=evidence.lesson_id ORDER BY text")).rows)
    .toEqual([{text:"First",session:"session-0"},{text:"Last",session:"session-15"}]);
  expect(mock.create).not.toHaveBeenCalled();
  expect(mock.batches.create).toHaveBeenCalledOnce();
  const rows = (await db.execute("SELECT * FROM llm_calls")).rows;
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({batched:1,cache_read:100,cache_write:20});
  expect(rows[0]!.cost_usd).toBeCloseTo(.000195,9);
  expect(rows[0]!.saved_usd).toBeCloseTo(.000345,9);
});
it.each(["expired","errored","canceled","stale"])("retries %s work normally", async type => {
  await scan();
  if (type === "stale") await db.execute("UPDATE lesson_batches SET created_at='2001-01-01'");
  mock.batches.retrieve.mockResolvedValue({processing_status:"ended"});
  mock.batches.results.mockResolvedValue([{custom_id:submitted()[0].custom_id,result:{type}}]);
  mock.create.mockResolvedValue(lesson("Retry"));
  await collect();
  expect(mock.create).toHaveBeenCalledOnce();
  expect((await db.execute("SELECT text FROM lessons")).rows).toEqual([{text:"Retry"}]);
  expect((await db.execute("SELECT * FROM lesson_batches")).rows).toHaveLength(0);
});
it("writes immediately for manual scans and leaves CLI writers out of batches", async () => {
  mock.create.mockResolvedValue(lesson("Now"));
  await scan(false);
  expect(mock.create.mock.calls[0]![0].system[1].cache_control).toEqual({type:"ephemeral"});
  expect(await lessonBatches(db, {name:"codex",runner:{name:"codex",run:vi.fn()},write:vi.fn()},true,fakeEmbed,.95)).toBeUndefined();
  expect(mock.batches.create).not.toHaveBeenCalled();
});
it("waits while paused and hides authentication errors", async () => {
  await scan();
  mock.batches.retrieve.mockRejectedValue(new mock.errors.AuthenticationError(secret));
  await collect();
  expect(pausedWriters().api?.kind).toBe("auth");
  expect(JSON.stringify(pausedWriters())).not.toContain(secret);
  await collect();
  expect(mock.batches.retrieve).toHaveBeenCalledOnce();
  expect((await db.execute("SELECT * FROM pending_moments")).rows).toHaveLength(1);
});
it("uses OpenAI JSONL and separates cached tokens from full-price input", async () => {
  saveSettings({apiProvider:"openai",apiModel:"example",prices:{example:{input:2,output:10}}});
  mock.files.create.mockResolvedValue({id:"input"});
  await scan();
  const row = JSON.parse(mock.files.create.mock.calls[0]![0].file);
  expect(row).toMatchObject({method:"POST",url:"/v1/chat/completions",body:{model:"example"}});
  expect(mock.batches.create).toHaveBeenCalledWith({input_file_id:"input",endpoint:row.url,completion_window:"24h"});
  mock.batches.retrieve.mockResolvedValue({status:"completed",output_file_id:"output"});
  mock.files.content.mockResolvedValue({text:async () => JSON.stringify({custom_id:row.custom_id,response:{status_code:200,body:{
    model:"example",choices:[{finish_reason:"stop",message:{content:'[{"i":0,"lesson":"Keep this"}]'}}],
    usage:{prompt_tokens:2000,prompt_tokens_details:{cached_tokens:1500},completion_tokens:10}
  }}})});
  await collect();
  expect((await db.execute("SELECT * FROM llm_calls")).rows[0]).toMatchObject({batched:1,cache_read:1500,input_tokens:500});
  expect(mock.chat).not.toHaveBeenCalled();
});
const tool = (name: string, input = {}) => ({...message(""),stop_reason:"tool_use",content:[{id:"call",type:"tool_use",name,input}]});
const ask = (stage = vi.fn()) => askInThread(db,"What should I check?", "shop",pickRunner()!,fakeEmbed,null,stage);
it("exposes only six strict reads, rejects writes, redacts results and links citations",async () => {
  const id = await createLesson(db,{repo_id:"shop",text:"Check " + secret,status:"live",source:"manual",by:"test"});
  mock.create.mockResolvedValueOnce(tool("list_lessons")).mockResolvedValueOnce(tool("add_lesson")).mockResolvedValueOnce(message("Check it [1]."));
  const stage = vi.fn();
  const {answer} = await ask(stage);
  const calls = mock.create.mock.calls.map(c => c[0]);
  expect(calls[0].tools.map((t: {name:string}) => t.name).sort()).toEqual(["get_plan","get_related","get_runs","list_lessons","open_results","search_history"]);
  for (const t of calls[0].tools) expect(t).toMatchObject({strict:true,input_schema:{additionalProperties:false,required:expect.any(Array)}});
  expect(JSON.stringify(calls)).not.toContain(secret);
  expect(calls[1].messages.at(-1).content[0].content).toContain("[1]");
  expect(calls[2].messages.at(-1).content[0].is_error).toBe(true);
  expect(stage).toHaveBeenCalledWith({stage:"lookup",words:"Reading your lessons…"});
  expect((await withLinks(db,answer.sources))[0]?.destination).toEqual(["lesson",id]);
  expect((await db.execute("SELECT what FROM llm_calls WHERE what='answer'")).rows).toHaveLength(3);
});
it.each([false,true])("makes the final turn answer without calling tools, high cost %s", async expensive => {
  const response = tool("get_runs");
  if (expensive) response.usage.input_tokens = 100000;
  mock.create.mockImplementation(async p => p.tool_choice?.type === "none" ? message("Done") : response);
  expect((await ask()).answer.answer).toBe("Done");
  expect(mock.create).toHaveBeenCalledTimes(expensive ? 2 : 6);
  // The history holds tool calls, so the tools stay defined and tool_choice "none" stops new calls.
  expect(mock.create.mock.lastCall![0]).toMatchObject({tool_choice:{type:"none"}, tools:expect.any(Array)});
});
it("reports a refused key without echoing it",async () => {
  mock.create.mockRejectedValue(new mock.errors.AuthenticationError(secret));
  await expect(ask()).rejects.toThrow(/^Your Anthropic key was refused\. Check it in Settings → LLM\.$/);
  expect(JSON.stringify(pausedWriters())).not.toContain(secret);
});
it.each(["openai","openrouter"])("looks up branch plans with %s",async apiProvider => {
  saveSettings({apiProvider,apiModel:"example"});
  mock.chat.mockResolvedValueOnce({choices:[{message:{tool_calls:[{type:"function",id:"read",function:{name:"get_plan",arguments:"{}"}}]}}]})
    .mockResolvedValueOnce({choices:[{message:{content:"The plan [1]."}}]});
  const {answer} = await ask();
  expect(mock.chat.mock.lastCall![0].messages.at(-1)).toMatchObject({role:"tool",tool_call_id:"read"});
  expect((await withLinks(db,answer.sources))[0]?.destination).toEqual(["branches","shop","main"]);
});
it("uses the original search and writing path without a key",async () => {
  vi.stubEnv("ANTHROPIC_API_KEY","");
  const run = vi.fn(() => "Use the plan [1].");
  await createLesson(db,{repo_id:"shop",text:"Check the plan",source:"manual",status:"live",by:"test"});
  await askInThread(db,"Check the plan","shop",{name:"codex",run},fakeEmbed);
  expect(run).toHaveBeenCalledOnce();
  expect(mock.create).not.toHaveBeenCalled();
});

it("reserves a moment once across overlapping scans and forgets pending inputs with the repo",async () => {
  const a = await collect(), b = await collect();
  for (const q of [a,b]) q!.enqueue("shop",[moment(1)],[[]]);
  await Promise.all([a!.submit(),b!.submit()]);
  expect(mock.batches.create).toHaveBeenCalledOnce();
  const {deleteRepoData} = await import("../src/store/ignore.js");
  await deleteRepoData(db,"shop");
  for (const table of ["lesson_batches","lesson_requests","pending_moments"])
    expect((await db.execute("SELECT * FROM " + table)).rows).toHaveLength(0);
});
it("keeps a successful request when another request needs a normal call", async () => {
  await scan(true,16);
  const [a,b] = submitted();
  mock.batches.retrieve.mockResolvedValue({processing_status:"ended"});
  mock.batches.results.mockResolvedValue([{custom_id:b.custom_id,result:{type:"expired"}},
    {custom_id:a.custom_id,result:{type:"succeeded",message:lesson("Keep")}}]);
  mock.create.mockResolvedValue(lesson("Retry"));
  await collect();
  expect(mock.create).toHaveBeenCalledOnce();
  expect(mock.create.mock.calls[0]![0].messages[0].content).toContain("Check 15");
  expect((await db.execute("SELECT text FROM lessons ORDER BY text")).rows).toEqual([{text:"Keep"},{text:"Retry"}]);
});
it("keeps session identifiers and known lessons after the cache breakpoint",async () => {
  const {reviewPrompt} = await import("../src/learn/session-review.js");
  const {session} = await import("./helpers.js");
  mock.create.mockResolvedValue(message("[]"));
  for (const id of ["one","two"]) {
    const chunk = {session:session(id,1,[]),lines:[],from:0,to:0};
    await pickRunner()!.runAsync!(reviewPrompt(chunk,[id]),"KNOWN LESSONS:",reviewPrompt(chunk,[id],true));
  }
  const [a,b] = mock.create.mock.calls.map(c => c[0]);
  expect(a.system).toEqual(b.system);
  expect(a.messages[0].content).toContain('["one"]');
  expect(b.messages[0].content).toContain('["two"]');
});
it("reopens a match by its question-wide number and links a run and a lesson",async () => {
  const {buildRuns,saveRuns} = await import("../src/workflow/runs.js");
  const {session} = await import("./helpers.js");
  const runs = buildRuns("shop",[session("s",1,["Check the plan","Fix it"])]);
  await saveRuns(db,runs);
  const id = await createLesson(db,{repo_id:"shop",text:"Check the plan",source:"manual",status:"live",by:"test"});
  mock.create.mockResolvedValueOnce(tool("get_runs",{include_single:true}))
    .mockResolvedValueOnce(tool("search_history",{query:"Check the plan"}))
    .mockResolvedValueOnce(tool("open_results",{ids:["2"]}))
    .mockResolvedValueOnce(message("It ran [1]. Check the plan [2]."));
  const {answer} = await ask();
  expect(mock.create.mock.lastCall![0].messages.at(-1).content[0].content).toContain("[2] LESSON");
  expect((await withLinks(db,answer.sources)).map(s => s.destination)).toEqual([["run",runs[0]!.id,"shop"],["lesson",id]]);
});

it.each([false,true])("routes a background scan through the right path when started by you is %s",async manual => {
  const discovery = await import("../src/logs/discover.js");
  const model = await import("../src/embed/model.js");
  const signals = await import("../src/learn/signals.js");
  const api = await import("../src/learn/api.js");
  const store = await import("../src/store/sessions.js");
  const {session} = await import("./helpers.js");
  const {home} = await import("../src/config.js");
  const {learn} = await import("../src/commands/learn.js");
  const sessions = [{...session("sample",1,["Check the plan"]),cwd:home()}];
  vi.spyOn(discovery,"scanLogs").mockReturnValue({sessions,byRepo:new Map([["shop",sessions]]),
    missingFolder:0,ownRuns:0,files:{claude:1,codex:0,cursor:0,antigravity:0}});
  vi.spyOn(model,"modelCached").mockReturnValue(true);
  vi.spyOn(model,"loadEmbedder").mockResolvedValue(fakeEmbed);
  vi.spyOn(store,"archiveLogs").mockResolvedValue(0);
  vi.spyOn(signals,"findMoments").mockResolvedValue([moment(1)]);
  vi.spyOn(api,"callApiSync").mockImplementation(r => ({text:"[]",usage:api.apiUsage(r,r.model)}));
  mock.create.mockResolvedValue(message("[]"));
  try {
    await learn({allRepos:true,auto:true,manual});
    expect(mock.batches.create).toHaveBeenCalledTimes(manual ? 0 : 1);
    expect((await db.execute("SELECT * FROM judged")).rows).toHaveLength(manual ? 1 : 0);
  } finally { vi.restoreAllMocks(); }
});

it("uses normal calls for scheduled OpenRouter lessons",async () => {
  saveSettings({apiProvider:"openrouter",apiModel:"example"});
  mock.chat.mockResolvedValue({choices:[{message:{content:"[]"}}]});
  await scan();
  expect(mock.chat).toHaveBeenCalledOnce();
  expect(mock.batches.create).not.toHaveBeenCalled();
});
it("retries a rejected batch submission through the immediate path",async () => {
  mock.batches.create.mockRejectedValue(new Error("Batch unavailable"));
  mock.create.mockResolvedValue(lesson("Try again"));
  await scan();
  expect(mock.create).toHaveBeenCalledOnce();
  expect((await db.execute("SELECT * FROM pending_moments")).rows).toHaveLength(0);
});

it("applies the current note limit to delayed retries across scans", async () => {
  const queue = await collect();
  queue!.enqueue("shop",[1,2].map(i => ({...moment(i),signal:"explained"})),[[],[]]);
  await queue!.submit();
  saveSettings({notesPerRun:1});
  mock.batches.retrieve.mockResolvedValue({processing_status:"ended"});
  mock.batches.results.mockResolvedValue([]);
  mock.create.mockResolvedValue(message("[]"));
  await collect();
  expect((await db.execute("SELECT * FROM judged")).rows).toHaveLength(1);
  await collect();
  expect((await db.execute("SELECT * FROM judged")).rows).toHaveLength(2);
  expect((await db.execute("SELECT * FROM pending_moments")).rows).toHaveLength(0);
});
