import { wordDiff } from "../src/ui/word-diff.js";
import { agentName } from "../src/actor.js";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { afterEach, expect, it, vi } from "vitest";
import { routes, routeResponse } from "../src/ui/server.js";
import { openDb } from "../src/store/db.js";
import { createLesson } from "../src/store/lessons.js";
import { useHome } from "./helpers.js";

const html = readFileSync("src/ui/public/index.html","utf8");
const source = html.replace("/* agentName */", () => agentName.toString()+"\n"+wordDiff.toString()).split("<script>")[1]!.split("onhashchange =")[0]!;
const artwork = readFileSync("src/ui/public/hare.js","utf8");
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

function browser(hash: string, override: Record<string, unknown> = {}) {
  const { document } = parseHTML(html);
  const location = { hash: "#" + hash, search:"" };
  const lesson = { id:"a", text:"Check the tests", evidence:[], sessionsTold:[], history:[], triggers:[], tools:[] };
  const replies: Record<string,unknown> = {
    settings:{who:"Test",ignored:[],writerStates:[],lastTold:[],key:{},kept:{},usage:[]},
    scan:{}, proposals:{waiting:[]}, impact:{counts:{worked:0,came_back:0,too_early:1},lessons:[]},
    board:{agents:[],waiting:[],last:[],tasks:[],asks:[]}, worktrees:{trees:[],clashes:[]},
    lesson, lessons:[lesson], plan:{branch:"main",plan:{open:[],decisions:[]},notes:[],runs:[]},
    run:{start:"2026-01-01",end:"2026-01-02",agents:1,subs:0,problems:[],lanes:[],records:[],told:[],asks:[]},
    thread:{turns:[]}, ...override,
  };
  const fetch = vi.fn(async (path:string, init:RequestInit) => {
    const url = new URL(path,"http://localhost");
    const key = url.pathname.slice(5);
    if (key === "decide") lesson.text = JSON.parse(String(init.body)).text;
    const result = url.searchParams.has("batch") ? replies.batch ?? [] : key === "proposals" && url.searchParams.has("all") ? [] : replies[key] ?? [];
    return {ok:true,json:async () => typeof result === "function" ? result(init) : result};
  });
  const scrollTo = vi.fn();
  const ui = runInNewContext(artwork + source + "\n({ load, askNow, api, act, refresh, perform, localStorage, sessionStorage, dark, contrast })", {
    document, location, fetch, TextDecoderStream, AbortController, setTimeout, clearTimeout, URLSearchParams, scrollTo,
    matchMedia: () => ({matches:true}), localStorage:{}, sessionStorage:{}, performance,
    requestAnimationFrame:vi.fn(),
  });
  return { ...ui, document, location, fetch, scrollTo, replies, main:document.querySelector("main")! };
}
it.each(["home","agents","run/a","review","lessons","lesson/a","branches","branches/shop/main","worktrees","connections","settings","ask","ask/a"])("finishes %s",async hash => {
  const b = browser(hash);
  await b.load();
  expect(b.main.textContent!.trim()).not.toBe("");
  expect(b.main.textContent).not.toMatch(/Still loading|Couldn't load|could not load/);
  expect(b.main.querySelector('.sn-skel,[aria-busy="true"]')).toBeNull();
});
it("aborts a hung response body and explains the delay",async () => {
  vi.useFakeTimers();
  const b = browser("lessons",{impact:({signal}:RequestInit) => new Promise((_,fail) => signal!.addEventListener("abort",fail))});
  const result = expect(b.api("impact")).rejects.toThrow("Tracehare Crew took too long to answer.");
  await vi.advanceTimersByTimeAsync(20000);
  await result;
});
it("shows lessons while results are slow and ignores a reply after navigation",async () => {
  vi.useFakeTimers();
  let finish!: (value:unknown) => void;
  const b = browser("lessons",{impact:new Promise(resolve => finish = resolve)});
  const done = b.load();
  await vi.advanceTimersByTimeAsync(149);
  expect(b.main.textContent).toContain("Check the tests");
  expect(b.main.querySelector(".sn-skel")).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(b.main.querySelector(".sn-skel")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(850);
  expect(b.main.textContent).toContain("Still loading lesson results");
  expect(b.main.querySelector('[data-pose="run"]')).toBeTruthy();
  b.location.hash = "#settings";
  await b.load();
  const before = b.main.innerHTML;
  finish({});
  await done;
  expect(b.main.innerHTML).toEqual(before);
});
it("retries only the failed part and preserves the list",async () => {
  const b = browser("lessons",{impact:() => { throw Error(); }});
  await b.load();
  const list = b.main.querySelector(".sn-lesson");
  expect(b.main.textContent).toContain("Couldn't load lesson results.");
  b.replies.impact = {counts:{},lessons:[]};
  b.fetch.mockClear();
  await b.act("retry-part","impact");
  expect(b.fetch).toHaveBeenCalledTimes(1);
  expect(b.main.querySelector(".sn-lesson")).toBe(list);
  expect(b.main.textContent).not.toContain("Couldn't load");
});
it("saves in place without replacing the evidence, scrolling or reloading the shell",async () => {
  const b = browser("lesson/a");
  await b.load();
  const table = b.main.querySelector("table");
  b.fetch.mockClear();
  await b.act("edit");
  b.main.querySelector("#words").value = "Check the build";
  await b.act("save");
  expect(b.main.textContent).toContain("Check the build");
  expect(b.main.querySelector("table")).toBe(table);
  expect(b.main.querySelector(".sn-skel")).toBeNull();
  expect(b.scrollTo).toHaveBeenCalledTimes(1);
  expect(b.fetch.mock.calls.map(([url]:string[]) => url.split("?")[0])).toEqual(["/api/decide","/api/impact","/api/lesson"]);
});
it("bounds response time without stopping a late write",async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const work = new Promise<void>(resolve => finish = resolve);
  const get = routeResponse(work,"GET"), post = routeResponse(work,"POST");
  await vi.advanceTimersByTimeAsync(15000);
  expect(await get).toEqual({code:503,body:{error:"That took too long. Nothing was changed."}});
  expect(await post).toMatchObject({code:503,body:{error:expect.stringContaining("still finish")}});
  finish();
  await work;
});
it("shares warm results and invalidates them on a decision and a completed scan",async () => {
  useHome();
  vi.stubEnv("MUNINN_LOG_ROOT",process.env.MUNINN_HOME!);
  const db = await openDb();
  try {
    const id = await createLesson(db,{repo_id:null,text:"First words",status:"live",source:"manual",by:"person"});
    const q = new URLSearchParams();
    const impact = () => routes["GET /api/impact"]!(db,q,{});
    const first = await impact();
    expect(await impact()).toBe(first);
    await routes["POST /api/decide"]!(db,q,{id,action:"save",text:"Edited words"});
    expect(await impact()).toMatchObject({lessons:[{text:"Edited words"}]});
    await db.execute("INSERT OR REPLACE INTO meta VALUES ('last_learn','later')");
    await db.execute("UPDATE lessons SET status='retired'");
    const retired = await impact();
    expect(retired).toMatchObject({lessons:[]});
    // A scan alone keeps giving the last result while the logs are read again, then swaps in the new one.
    await db.execute("INSERT OR REPLACE INTO meta VALUES ('last_learn','even later')");
    expect(await impact()).toBe(retired);
    await vi.waitFor(async () => expect(await impact()).not.toBe(retired));
  } finally { db.close(); }
});

it("shows a cached page immediately and keeps it on a failed refresh",async () => {
  const b = browser("lessons");
  await b.load();
  b.location.hash = "#settings";
  await b.load();
  b.replies.lessons = () => { throw Error(); };
  b.location.hash = "#lessons";
  const done = b.load();
  expect(b.main.textContent).toContain("Check the tests");
  expect(b.main.querySelector('[data-part="lessons"]').classList.contains("sn-progress")).toBe(true);
  await done;
  expect(b.main.textContent).toContain("Check the tests");
  expect(b.main.textContent).toContain("Couldn't load lessons.");
});

it("delays the working label, then leaves the key test result beside the same input",async () => {
  vi.useFakeTimers();
  let finish!: (r:unknown) => void;
  const b = browser("settings",{"key-test":new Promise(resolve => finish = resolve)});
  await b.load();
  const button = b.main.querySelector('[data-action="key-test"]');
  const input = b.main.querySelector("#api-key");
  b.fetch.mockClear();
  const done = b.perform(() => b.act("key-test"),button);
  expect(button.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(149);
  expect(button.dataset.working).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(button.dataset.working).toBe("Testing…");
  finish({words:"The key works."});
  await done;
  expect(button.disabled).toBe(false);
  expect(b.fetch).toHaveBeenCalledTimes(1);
  await b.refresh(["base"]);
  expect(b.main.querySelector("#api-key")).toBe(input);
  expect(b.main.querySelector("#key-result").textContent).toBe("The key works.");
});

it("keeps a draft when a late clash check arrives",async () => {
  vi.useFakeTimers();
  let finish!: (r:unknown) => void;
  const a = {name:"builder",repo:"shop",doing:"Ready?",state:"waiting",at:"2026-12-18"};
  const b = browser("agents",{board:{agents:[a],waiting:[a],tasks:[],last:[],asks:[]},
    worktrees:new Promise(resolve => finish = resolve)});
  const done = b.load();
  await vi.advanceTimersByTimeAsync(1100);
  const field = b.main.querySelector("textarea");
  field.value = "Wait for me";
  finish({clashes:[]});
  await done;
  expect(b.main.querySelector("textarea")).toBe(field);
  expect(field.value).toBe("Wait for me");
  expect(b.main.textContent).not.toContain("Still loading");
});

it("shows the accessible timeline on Agents and uses the Alert hare only for the question",async () => {
  const now = Date.now(), from = now-10800000;
  const a = {name:"testing",repo:"shop",doing:"Ship?",state:"waiting",at:new Date(now).toISOString(),question:0};
  const marks = [{kind:"decision",at:from+1000,text:"the testing agent chose <staging>"},
    {kind:"waiting",at:now,text:"the testing agent asks — Ship?",question:0}];
  const timeline = {now,from,to:now,rows:[{start:from-3000,end:now,startsBefore:true,name:"testing",depth:0,marks}]};
  const b = browser("agents",{board:{agents:[a],waiting:[a],tasks:[],last:[],asks:[],timeline,done:{count:1,items:[{title:"Built",at:now,who:"the builder agent"}]}}});
  await b.load();
  expect(b.main.querySelectorAll('.sn-time [data-pose="alert"]')).toHaveLength(1);
  expect(b.main.querySelector('.sn-event--waiting')?.dataset.action).toBe("above");
  expect(b.main.querySelector('.sn-seg.cut-left')).toBeTruthy();
  const mark = b.main.querySelector("button.sn-event--decision")!;
  mark.dispatchEvent(new b.document.defaultView!.Event("focusin", { bubbles: true }));
  expect(b.main.querySelector(".sn-readout")?.textContent).toContain("The testing agent chose <staging>");
  expect(b.main.querySelector('a[href="#tasks"]')?.textContent).toBe("See all tasks");
  expect(b.main.querySelectorAll(".sn-time button.sn-event")).toHaveLength(2);
  expect(b.main.textContent).not.toMatch(/Done today|By task|By agent|Last day/);
  await b.act("earlier");
  expect(b.fetch.mock.calls.at(-1)?.[0]).toContain("to="+from);
});

it("starts the clash check after the board arrives",async () => {
  let finish!: (r:unknown) => void;
  const b = browser("agents",{board:new Promise(resolve => finish = resolve)});
  const done = b.load();
  expect(b.fetch.mock.calls.some(([url]) => url.includes("worktrees"))).toBe(false);
  finish({agents:[],waiting:[],tasks:[],last:[],asks:[]});
  await done;
  expect(b.fetch.mock.calls.some(([url]) => url.includes("clashes=1"))).toBe(true);
});

it("keeps one settings section open and stores and applies theme choices immediately",async () => {
  const b = browser("settings/appearance");
  await b.load();
  expect(b.document.querySelector('header [data-control="theme"]')).toBeNull();
  expect(b.main.querySelectorAll('[data-action="theme"]')).toHaveLength(4);
  expect(b.main.querySelector("#api-key")).toBeNull();
  const menu = b.main.querySelector(".th-snav");
  await b.act("theme","dark");
  expect(b.localStorage.theme).toBe("dark");
  expect(b.document.documentElement.dataset.theme).toBe("dark");
  b.contrast.matches = b.dark.matches = false;
  b.dark.onchange();
  expect(b.document.documentElement.dataset.theme).toBe("dark");
  await b.act("theme","system");
  expect(b.document.documentElement.dataset.theme).toBe("light");
  b.dark.matches = true;
  b.dark.onchange();
  expect(b.document.documentElement.dataset.theme).toBe("dark");
  b.location.hash = "#settings/llm";
  await b.load();
  expect(b.main.querySelector(".th-snav")).toBe(menu);
  expect(b.main.querySelector(".is-on").textContent).toBe("LLM");
  expect(b.main.querySelector('[data-action="theme"]')).toBeNull();
});

it("saves the lesson timing for the repo shown in the row even when the side picker changes",async () => {
  const b = browser("settings/lessons",{repos:[{id:"shop"},{id:"docs"}]});
  const change = (control:string,value:string) => b.document.onchange({target:{dataset:{control},value}});
  await change("repo","shop");
  b.location.hash = "#settings/lessons";
  await b.load();
  expect(b.main.textContent).toContain("In shop.");
  await change("dial-repo","docs");
  await change("repo","");
  expect(b.main.textContent).toContain("In docs.");
  const dial = b.main.querySelector('[data-control="dial"]');
  dial.querySelector('[value="quiet"]').selected = true;
  await b.document.onchange({target:dial});
  const call = b.fetch.mock.calls.find(([url]:string[]) => url.startsWith("/api/dial?"));
  expect(JSON.parse(call[1].body)).toEqual({repo:"docs",dial:"quiet"});
});

it("keeps ignored repos visible and requires a separate action to delete data",async () => {
  const b = browser("settings/repos");
  b.replies.settings.ignored = ["junk"];
  await b.load();
  expect(b.main.textContent).toContain("Not reading");
  expect(b.main.textContent).toContain("Start reading again");
  expect(b.main.querySelector('[data-action="forget"]').dataset.value).toBe("junk");
  expect(b.main.querySelector('[data-action="delete-data"]')).toBeNull();
  b.location.hash = "#settings/privacy";
  await b.load();
  expect(b.main.querySelector('.th-danger [data-action="delete-data"]').dataset.value).toBe("junk");
});

it.each(["home","agents"])("removes waiting labels and shows the answer immediately on %s",async page => {
  const a = {repo:"shop",name:"fixer",who:"fixer",noteBranch:"main",state:"waiting",at:new Date().toISOString(),doing:"Ship?"};
  const b = browser(page,{board:{agents:[{...a}],waiting:[{...a}],tasks:[],last:[],asks:[]},answers:{created_at:a.at}});
  await b.load();
  expect(b.document.querySelector(".sn-nav").textContent).toContain("1 waiting for you");
  b.main.querySelector("textarea").value = "Wait for <tests>";
  await b.act("send-answer","",b.main.querySelector('[data-action="send-answer"]'));
  expect(b.document.querySelector(".sn-root").textContent).not.toMatch(/waiting for you/i);
  expect(b.main.textContent).toContain("Saved for the fixer agent at ");
  expect(b.main.textContent).toContain("'Wait for <tests>'. It reads it when it next acts.");
});

it("rewrites old suggestions only in displayed text and keeps code paths intact",async () => {
  const a = {name:"fixer",repo:"shop",state:"working",doing:"muninn suggested .codex/hooks.json",at:new Date().toISOString()};
  const b = browser("home",{board:{agents:[a],waiting:[],tasks:[],last:[],asks:[]}});
  await b.load();
  expect(b.main.textContent).toContain("Tracehare Crew suggested .codex/hooks.json");
  expect(a.doing).toBe("muninn suggested .codex/hooks.json");
});

it("limits Review shortcuts to the active card and leaves text fields alone",async () => {
  const b = browser("review",{"lessons/added":[{id:"a",agent_name:"fixer",added:{tool:"codex"},triggers:[],text:"Check this"}]});
  await b.load();
  const card = b.main.querySelector("article.sn-card");
  const press = (target:Element,key:string) => {
    const preventDefault = vi.fn();
    b.document.onkeydown({target,key,preventDefault});
    return preventDefault;
  };
  const input = b.document.createElement("input");
  card.append(input);
  for (const key of ["k","e","d","ArrowRight"]) {
    expect(press(b.main,key)).not.toHaveBeenCalled();
    expect(press(input,key)).not.toHaveBeenCalled();
  }
  expect(press(card,"e")).toHaveBeenCalled();
  expect(b.main.querySelector("textarea").value).toBe("Check this");
});

it("waits for counts and a second press before forgetting the named repo",async () => {
  let finish!: (counts:object) => void;
  const b = browser("settings/repos",{repos:[{id:"scratch/shop"}],"repo-data":new Promise(resolve => finish = resolve)});
  await b.load();
  const create = b.document.createElement.bind(b.document);
  b.document.createElement = (name:string) => {
    const element = create(name);
    if (name === "dialog") Object.assign(element,{showModal:vi.fn(),close:vi.fn()});
    return element;
  };
  const forget = b.main.querySelector('[data-action="forget"]');
  await b.act("forget",forget.dataset.value,forget);
  const dialog = b.document.querySelector("dialog"), confirm = dialog.querySelector(".th-btn--danger");
  expect(dialog.showModal).toHaveBeenCalledOnce();
  expect(dialog.textContent).toContain("scratch/shop");
  expect(dialog.textContent).toContain("cannot be undone");
  expect(confirm.disabled).toBe(true);
  finish({lessons:2,planNotes:1,planItems:0,sessions:3,records:0,tasks:0,threads:0});
  await vi.waitFor(() => expect(confirm.disabled).toBe(false));
  expect(dialog.textContent).toContain("2 lessons, 1 plan note, 0 plan items, 3 sessions read");
  const deletes = () => b.fetch.mock.calls.filter(([url]:string[]) => url.startsWith("/api/repo-data/delete?"));
  expect(deletes()).toHaveLength(0);
  await confirm.onclick();
  expect(deletes()).toHaveLength(1);
  expect(JSON.parse(deletes()[0][1].body)).toEqual({repo:"scratch/shop",forget:true});
});

it("keeps task filters in the link and sends an answer to the exact question",async () => {
  const at = new Date().toISOString();
  const question = {name:"fixer",who:"Fixer",repo:"shop",noteBranch:"fix/a",at,doing:"Ship?",options:["<wait>"]};
  const task = {id:"t",title:"Fix totals",repo:"shop",branch:"fix/a",name:"fixer",tool:"codex",status:"waiting",
    notes:[],expires:at,question,run:"r"};
  const tasks = {counts:{total:1},groups:[{status:"waiting",tasks:[task]}],roles:{shop:["fixer"]}};
  const b = browser("tasks?branch=fix%2Fa&agent=fixer",{tasks,"tasks/count":1,answers:{created_at:at}});
  await b.load();
  expect(b.fetch.mock.calls.some(([url]:string[]) => url.includes("/api/tasks?repo=&branch=fix%2Fa&agent=fixer"))).toBe(true);
  expect(b.main.textContent).toContain("Fix totals");
  expect(b.main.querySelector('a[href="#branches/shop/fix%2Fa"]')).toBeTruthy();
  expect(b.document.querySelector('a[href="#tasks"] .sn-flag').textContent).toBe("1");
  expect(b.main.querySelector('[data-action="pick-answer"]').textContent).toBe("<wait>");
  b.main.querySelector("textarea").value = "Wait";
  b.replies["tasks/count"] = 0;
  b.replies.tasks = {...tasks,groups:[{status:"claimed",tasks:[{...task,status:"claimed",question:null}]}]};
  await b.act("send-answer","",b.main.querySelector('[data-action="send-answer"]'));
  const sent = b.fetch.mock.calls.find(([url]:string[]) => url.startsWith("/api/answers?"));
  expect(JSON.parse(sent[1].body)).toEqual({repo:"shop",branch:"fix/a",who:"Fixer",at,text:"Wait"});
  expect(b.main.textContent).toContain("Saved for the fixer agent at ");
  expect(b.document.querySelector('a[href="#tasks"] .sn-flag')).toBeNull();
  expect(b.main.querySelector('[data-action="send-answer"]')).toBeNull();
});

it("offers retry on Tasks and shows the sitting hare when there are no tasks",async () => {
  const b = browser("tasks",{tasks:() => { throw Error("offline"); }});
  await b.load();
  expect(b.main.textContent).toContain("This page could not load.");
  b.replies.tasks = {counts:{total:0},groups:[]};
  await b.act("retry-part","tasks");
  expect(b.main.textContent).toContain("No tasks yet");
  expect(b.main.querySelector('[data-pose="sit"]')).toBeTruthy();
});

it.each(["release","hand","done"])("shows a receipt for the task and agent after %s",async action => {
  const task = {id:"t",title:"Check <totals>",repo:"shop",branch:"main",name:"fixer",tool:"codex",
    status:"claimed",notes:[],expires:new Date(Date.now()+12*60000).toISOString()};
  const tasks = {counts:{total:1},groups:[{status:"claimed",tasks:[task]}],roles:{shop:["review"]}};
  const b = browser("tasks",{tasks});
  await b.load();
  expect(b.main.textContent).toContain("Its agent has 12 min left to check in");
  expect(b.main.querySelector(".sn-tool b").textContent).toBe("CX");
  expect(b.main.querySelector("datalist option").value).toBe("review");
  const button = b.main.querySelector(`[data-action="task-${action}"]`);
  const body = action === "hand" ? {id:"t",role:"review",note:"Check the sums."} : {id:"t"};
  if (action === "hand") {
    b.main.querySelector("details input").value = "review";
    b.main.querySelector("details textarea").value = "Check the sums.";
  }
  await b.act("task-"+action,"t",button);
  const call = b.fetch.mock.calls.find(([url]:string[]) => url.startsWith("/api/tasks/"+action+"?"));
  expect(JSON.parse(call[1].body)).toEqual(body);
  const receipt = b.main.querySelector(".sn-toast").textContent;
  expect(receipt).toContain("Check <totals>");
  expect(receipt).toContain(action === "hand" ? "the review agent" : "the fixer agent");
});

it("shows removed words and lets you find another kept lesson and save in one click",async () => {
  const base = {status:"live",id:"a",text:"Test first. For example, try zero.",triggers:[],evidence:[],scope:"global"};
  const other = {...base,id:"b",text:"Keep the build green."};
  const edit = {id:"e",after:"Test first. Check the totals.",quotes:[],at:"old"};
  const b = browser("review",{batch:[{...base,edit}],"kept-options":[base,other],lesson:other,
    "review-words":{at:"saved"}, review:{undo:"u"}});
  await b.load();
  expect(b.main.querySelector("del")?.textContent).toContain("For");
  expect(b.main.querySelector("ins")?.textContent).toContain("Check");
  const input = b.main.querySelector("#target");
  expect(input.value).toBe(base.text);
  input.value = "green build";
  input.oninput();
  expect(b.main.querySelectorAll('[role="option"]')).toHaveLength(1);
  input.onkeydown({key:"Enter",preventDefault(){}});
  await vi.waitFor(() => expect(input.value).toBe(other.text));
  await b.act("e");
  expect(b.main.querySelector('[data-action="save"]').textContent).toBe("Save and keep");
  b.main.querySelector("#words").value = "Check the build twice.";
  await b.act("save");
  const posts = b.fetch.mock.calls.filter(([,init]) => init.body).map(([url,init]) => [url.split("?")[0],JSON.parse(String(init.body))]);
  expect(posts).toMatchObject([
    ["/api/review-words",{id:"a",edit:"e",text:"Check the build twice."}],
    ["/api/review",{id:"a",into:"b",action:"keep",at:"saved",text:"Check the build twice."}],
  ]);
  expect(b.main.textContent).toContain("Updated the kept lesson.");
});

it("says the words were saved when keeping fails and keeps them available to retry", async () => {
  const l = {id:"p",text:"Test first.",triggers:[],evidence:[],defaults:{route:"none",keywords:[]}};
  const b = browser("review",{batch:[l],"review-words":{at:"saved"}, review:() => {throw Error("Every session is full.")}});
  await b.load();
  await b.act("e");
  b.main.querySelector("#words").value = "Test twice.";
  await b.perform(() => b.act("save"));
  expect(b.document.querySelector("#error").textContent).toContain("Your words were saved.");
  expect(b.main.querySelector("#words").value).toBe("Test twice.");
});

it("links the short source to its session and the session to the run",async () => {
  const source = {n:1,where:"shop",text:"…refunds…",destination:["session","s","chunk"]};
  const b = browser("ask/t",{thread:{turns:[{q:"Refunds?",a:"Yes",sources:[source]}]},
    session:{exchange:{ts:"2026-12-18",tool:"codex",text:"ENGINEER: Refunds?\nAGENT: Yes"},run:{id:"r",repo_id:"shop"}}});
  await b.load();
  const link = b.main.querySelector('a[href="#session/s/chunk"]');
  expect(link.textContent).toContain("…refunds…");
  b.location.hash = link.getAttribute("href");
  await b.load();
  expect(b.main.textContent).toContain("A Codex agent");
  expect(b.main.querySelector('a[href="#run/r/shop"]')).toBeTruthy();
});

it.each(["home","agents"])("rechecks and resolves a warning on %s",async page => {
  const clash = {repo:"shop",id:"id",pair:"pair",branch:"main",first:"the review agent",second:"a Codex agent",file:"a.ts"};
  const b = browser(page,{worktrees:{clashes:[clash]},clash:{resolved:true}});
  await b.load();
  expect(b.main.textContent).toContain("Not a problem");
  expect(b.main.textContent).toContain("Ask the coordinator agent to merge");
  await b.act("check-clash","id");
  expect(b.main.textContent).toContain("1 resolved");
  expect(b.main.querySelector(".sn-warning")).toBeNull();
});

it("opens an editable search draft without saving, then closes it only on save", async () => {
  const group = {id:"g",repo:"shop",query:"How to test orders",count:2,last:"2026-02-01",agents:["the review agent"]};
  const b = browser("lessons",{"empty-searches":[group]});
  await b.load();
  expect(b.main.textContent).toContain("the review agent");
  await b.act("write-search","g");
  expect(b.main.querySelector("#words").value).toBe("About " + group.query + ": ");
  expect(b.main.querySelector("#keywords").value).toBe(group.query.toLowerCase());
  await b.act("cancel");
  expect(b.main.querySelector("#words")).toBeNull();
  expect(b.fetch.mock.calls.filter(([,init]) => init.body)).toHaveLength(0);
  await b.act("write-search","g");
  b.main.querySelector("#words").value = "Use test orders.";
  b.replies["empty-searches"] = [];
  await b.act("save");
  const sent = b.fetch.mock.calls.find(([url]) => url.startsWith("/api/lessons/search?"));
  expect(JSON.parse(sent[1].body)).toMatchObject({action:"save",id:"g",text:"Use test orders."});
  expect(b.main.textContent).not.toContain("What agents looked for");
});

it("shows the LLM's counts on kept lessons and edits and links evidence to the exchange",async () => {
  const lesson = {id:"a",text:"Test first.",status:"live",scope:"global",tools:[],triggers:[],history:[],sessionsTold:[],evidence:[],
    checks:{followed:1,ignored:3,often:true},moments:[{session:"abc",chunk_id:"def",verdict:"ignored",quote:"I skipped tests."}]};
  const b = browser("lessons",{lessons:[lesson],lesson,batch:[{...lesson,edit:{id:"e",after:"Check all tests.",quotes:[]}}]});
  await b.load();
  expect(b.main.textContent).toContain("Followed 1 · ignored 3");
  expect(b.main.querySelector('[href="#lesson/a/edit"]')).toBeTruthy();
  b.location.hash = "#lesson/a/edit";
  await b.load();
  expect(b.main.querySelector("#words").value).toBe(lesson.text);
  expect(b.main.querySelector('[href="#session/abc/def"]').closest(".sn-judged").textContent).toContain("I skipped tests.");
  b.location.hash = "#review";
  await b.load();
  expect(b.main.textContent).toContain("Followed 1 · ignored 3");
  expect(b.main.textContent).toContain("judged by the LLM");
});

it("explains paused lesson checks and shows the recent session count",async () => {
  const b = browser("settings/llm");
  Object.assign(b.replies.settings,{checkedSessions:4,writerStates:[{name:"claude",label:"Claude",state:"paused: out of usage until about 14:00"}]});
  await b.load();
  expect(b.main.textContent).toContain("followed your lessons in 4 sessions");
  expect(b.main.textContent).toContain("Lesson checks are waiting");
  expect(b.main.textContent).toContain("out of usage until about 14:00");
});

it("shows a quiet hint without a key and streams lookup steps with the hare when a key is active", async () => {
  const b = browser("ask");
  b.replies.settings.key = {set:false};
  await b.load();
  expect(b.main.textContent).toContain("With an API key");
  b.replies.settings.key.set = true;
  b.replies.settings.writerStates = [{name:"api",state:"in use"}];
  await b.load();
  expect(b.main.textContent).not.toContain("With an API key");
  let feed!: ReadableStreamDefaultController;
  const response = new Response(new ReadableStream({start(controller) { feed = controller; }}));
  b.fetch.mockResolvedValueOnce(response);
  b.main.querySelector("form input").value = "What did we decide?";
  const pending = b.askNow();
  const send = (value:string) => feed.enqueue(new TextEncoder().encode(value));
  send('{"stage":"lookup","words":"Reading the ');
  send('branch plan…"}\n');
  await vi.waitFor(() => expect(b.main.querySelector("#thinking")?.textContent).toContain("Reading the branch plan…"));
  expect(b.main.querySelector("#thinking svg")).toBeTruthy();
  send('{"stage":"done","thread":"t"}\n');
  feed.close();
  await pending;
  expect(b.location.hash).toContain("ask/t");
  expect(b.main.querySelector("#thinking")).toBeNull();
});

it.each([["api",1.21,true],["api",0.001,false],["codex",1.21,false]])("shows monthly savings for %s at %s",async (name,saved,shown) => {
  const b = browser("settings/llm");
  Object.assign(b.replies.settings,{writerStates:[{name,label:"LLM",state:"in use"}],usage:[{provider:"api:anthropic",calls:2,saved}]});
  await b.load();
  expect(b.main.textContent.includes("Saved $1.21 this month by batching and caching")).toBe(shown);
});

it("opens Worktrees from the menu with every worktree, not only clashes, and the plans to link to",async () => {
  const tree = {path:"/u/shop/.worktrees/fix",main:false,branch:"fix",head:"abc12345",checkout:"/u/shop",base:"main",ahead:1,behind:0,
    repo:"shop",off:"main",split:{ahead:1,behind:0},loose:false,committed:1,uncommitted:0,agent:null,command:"git worktree remove fix"};
  const b = browser("worktrees",{worktrees:{trees:[tree],clashes:[]},branches:[{repo_id:"shop",branch:"fix",goal:"Fix it"}]});
  await b.load();
  const urls = b.fetch.mock.calls.map(([url]) => String(url));
  expect(urls.some(u => u.startsWith("/api/worktrees?") && !u.includes("clashes"))).toBe(true);
  expect(urls.some(u => u.startsWith("/api/branches?"))).toBe(true);
  expect(b.document.querySelector('nav a[href="#worktrees"]')?.getAttribute("aria-current")).toBe("page");
  expect(b.main.querySelector('tr[data-tree="/u/shop/.worktrees/fix"] td:last-child')?.textContent).toContain("Safe to remove");
  // On narrow screens each cell carries its column's name.
  expect(b.main.querySelector('tr[data-tree] td:nth-child(3)')?.getAttribute("data-label")).toBe("Changes");
});
