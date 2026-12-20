import { aiOutWords } from "../src/learn/writer.js";
import { agentName } from "../src/actor.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

/** The page is one file with one big script: a name declared twice stops all of it, leaving a blank page. */
describe("the Tracehare Crew page's script", () => {
  it("parses, so the page can run at all", () => {
    const html = readFileSync(join(import.meta.dirname, "..", "src", "ui", "public", "index.html"), "utf8");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!.replace(/__REPO__|__TOKEN__/g, "null"));
    expect(scripts.length).toBeGreaterThan(0);
    for (const code of scripts) expect(() => new Script(code)).not.toThrow();
  });
});

// Exercise the actual renderers without starting the page's background polling.
function render(expression: string) {
  const html = readFileSync(join(import.meta.dirname, "../src/ui/public/index.html"), "utf8");
  const source = html.replace("/* agentName */", () => agentName.toString()).split("<script>")[1]!.split("onhashchange =")[0]!;
  return new Script(source + `
    data = {
      added: [{ id: "abcdef", agent_name: "<builder>", text: "Use <test>", why: "Avoid <prod>",
        triggers: ["<push>"], added: { tool: "codex", quote: "Use <fake>", created_at: "2026-12-18" } }],
      working: [], recent: [], impact: { counts: {} }
    };
    ${expression}
  `).runInNewContext({
    URLSearchParams, location: { search: "" }, localStorage: {}, sessionStorage: {},
    document: { addEventListener() {}, querySelector: () => null, documentElement: { dataset: {} } }, matchMedia: () => ({}),
  });
}

it("counts both Review queues on Home and puts waiting agents first", () => {
  expect(render("queue = [{}]; home()")).toContain("1 suggestion to review and 1 lesson added by agents to check.");
  expect(render('data.working = [{ state: "waiting", from: "note", doing: "Which repo?" }]; home()'))
    .toContain('is asking you</h1><p class="sn-next__note">Which repo?</p>');
  expect(render("data.added = []; home()")).toContain("Nothing needs you.");
});

it("escapes the agent card and only shows it while lessons need checking", () => {
  const card = render("review()");
  expect(card).toContain("Added by agents · waiting for you to check");
  expect(card).toContain("Codex");
  for (const value of ["builder", "test", "prod", "push", "fake"])
    expect(card).toContain("&lt;" + value + "&gt;");
  expect(render("data.added = []; review()")).not.toContain("Added by agents");
  expect(render('working([{ name: "builder", from: "log", doing: "Private chat" }])'))
    .toContain("The builder agent: working, hasn't reported yet");
});

it("keeps the question on Home and Agents, escapes picks and shows the delivery receipt", () => {
  const setup = `
    const a = {state:"waiting", name:"<fixer>", tool:"codex", doing:"<question>", at:"2026-12-18", options:["<fake>"], repo:"shop", branch:"main"};
    data.board = { agents:[a], waiting:[a], last:[], tasks:[], asks:[] };
  `;
  for (const view of ["homeNext()", "agents()"]) {
    const html = render(setup + view);
    expect(html).toContain("Send to the &lt;fixer&gt; agent");
    expect(html).toContain("&lt;fake&gt;");
    expect(html).not.toMatch(/<fake>|<question>|<fixer>/);
  }
  expect(render(setup + 'a.options = []; agents()')).not.toContain('data-action="pick-answer"');
  expect(render(setup + 'a.sent = a.at; agents()')).toContain("Not read yet");
  expect(render(setup + 'a.sent = a.delivered = a.at; a.state = "working"; data.board.waiting = []; agents()')).toContain("It read your answer at");
});

it("renders run steps with escaped session and step references for corrections", () => {
  const html = render(`data.run = {start:"2026-12-18",end:"2026-12-19",agents:1,subs:0,problems:[],records:[],told:[],asks:[],
    lanes:[{role:"<builder>",steps:[{session:'"<id>',at:"2026-12-18",text:"Ran <test>"}],segments:[]}]};run()`);
  expect(html).toContain('data-wrong="&quot;&lt;id&gt;"');
  expect(html).toContain('data-step="2026-12-18 · Ran &lt;test&gt;"');
  expect(html).not.toMatch(/<test>|<builder>/);
});

it("names the coding agent on Review and the LLM in the paused notice", () => {
  for (const [provider, tool, label] of [["claude", "claude-code", "Claude Code"], ["codex", "codex", "Codex"]] as const) {
    const card = render(`data.added[0].agent_name = "${provider}"; data.added[0].added.tool = "${tool}"; review()`);
    expect(card).toContain(`A ${label} agent ·`);
    const words = aiOutWords({ provider, kind: "auth", at: "", until: "", reason: "" });
    const notice = render(`page = "home"; notice({blocked:true, words:${JSON.stringify(words)}}, false)`);
    expect(notice).toContain("The LLM that writes lessons is paused");
    expect(notice).toContain(label.split(" ")[0] + "&#39;s login has expired");
    for (const html of [card, notice])
      expect(html.replace(/<[^>]+>/g, "")).not.toMatch(/\b(?:Claude(?: Code)?|Codex) (?:added|wrote|is|has|failed)\b/i);
  }
  expect(render('data.added[0].agent_name = "reviewer"; review()')).toContain("The review agent ·");
});

it("reports quiet agents accurately on Home and hides them after two hours",() => {
  const html = render(`working([30,121].map(min => ({state:"quiet",name:"builder" + min,from:"log",
    at:new Date(Date.now()-min*60000).toISOString()})))`);
  expect(html).toContain("No news for 30 min");
  expect(html).not.toMatch(/working|builder121/i);
});

it("folds repeated roles in the timeline and step lists, keeping each step available", () => {
  const html = render(`
    const lanes = Array.from({length:72},(_,i) => ({role:i ? "search" : "coordinator",steps:i === 1 ?
      [...Array.from({length:14},(_,j) => ({at:"2026-12-18",text:"Read file"+j+"."})),
      {at:"2026-12-18",text:"Edited a."},{at:"2026-12-18",text:"Read more."}] : []}));
    data.run = {start:"2026-12-18",end:"2026-12-19",agents:72,subs:0,problems:[],records:[],told:[],asks:[],lanes,
      timeline:{from:0,to:1000,rows:lanes.map(l=>({name:l.role,start:0,end:1000,depth:0,marks:[]}))}};
    run()`);
  expect(html.match(/<summary>the search agents · 71<\/summary>/g)).toHaveLength(2);
  expect(html).toContain("The coordinator agent and 71 others worked");
  expect(html).toContain("<summary>Read 14 files</summary>");
  expect(html).toContain("Read file13.");
  expect(html).toContain("Read more.");
  expect(html).not.toContain("coordinator agents");
});

it("shows each repo's worktrees: who is there, how far each moved, and which are safe to remove", () => {
  const setup = `
    const now = new Date().toISOString(), shop = "github.com/me/shop";
    const tree = (o) => ({main:false, branch:null, head:"abc12345", checkout:"/u/shop", base:"main", ahead:0, behind:0, repo:shop,
      off:"<work>", split:{ahead:0,behind:0}, loose:false, committed:0, uncommitted:0, agent:null, command:null, ...o});
    data.branches = [{repo_id:shop, branch:"<work>", goal:"Ship <refunds>"}];
    data.worktrees = {clashes:[], trees:[
      tree({path:"/u/shop", main:true, branch:"<work>", off:null, split:null, ahead:3, agent:{role:"builder", tool:"codex", at:now, active:true}}),
      tree({path:"/u/shop/.worktrees/<fix>", branch:"fix", split:{ahead:2,behind:1}, uncommitted:4, agent:{role:"agent", tool:"claude-code", at:now, active:false}}),
      tree({path:"/u/shop/.worktrees/old", branch:"old", split:{ahead:0,behind:5}, command:"git worktree remove <old>"}),
      tree({path:"/u/shop/.worktrees/dirty", branch:"dirty", uncommitted:1, command:"git worktree remove dirty"}),
      tree({path:"/u/shop/.worktrees/lost", loose:true, split:{ahead:1,behind:0}, command:"git worktree remove lost"}),
      tree({path:"/u/pets", main:true, branch:"main", repo:"github.com/me/pets", off:null, split:null}),
    ]};
  `;
  const html = render(setup + "worktrees()");
  expect(html).toContain("An agent is working in 1 folder right now. 1 more folder had one in the last day.");
  expect(html).toContain("3 worktrees had no agent in the last day: 1 safe to remove, 2 to check first.");
  // The plan's branch links to its plan, and its goal shows under it.
  expect(html).toContain('href="#branches/github.com%2Fme%2Fshop/%3Cwork%3E"');
  expect(html).toContain("Plan: Ship &lt;refunds&gt;");
  expect(html).toContain("3 ahead");
  expect(html).toContain("2 ahead, 1 behind");
  expect(html).toContain("4 files not committed");
  expect(html).toContain("Working now");
  // Left over: grouped by the branch they split from, each saying whether removing it loses anything.
  expect(html).toContain("Split from &lt;work&gt;");
  expect(html).toContain("Everything in it is already in &lt;work&gt;.");
  expect(html).toContain("1 file not committed. Git won’t remove the folder until it’s committed or thrown away.");
  expect(html).toContain("Its commits are on no branch, so they’d be lost.");
  expect(html).toContain('data-value="git worktree remove &lt;old&gt;"');
  // Three left over show without folding; one safe one needs no "copy all" button.
  expect(html).toContain("<h3>3 left-over worktrees: 1 safe to remove, 2 to check first</h3>");
  expect(html).not.toContain("Copy the commands for all");
  expect(html).toContain("No worktrees, only the main folder: pets.");
  expect(html).not.toMatch(/<work>|<fix>|<refunds>|<old>/);
  // A clash names the file under both worktrees.
  const clash = render(setup + `data.worktrees.clashes = [{id:"c", pair:"p", repo:shop, branch:"<work>", file:"<a.ts>", count:1, first:"the builder agent",
    second:"the fixer agent", paths:["/u/shop","/u/shop/.worktrees/<fix>"]}]; worktrees()`);
  expect(clash).toContain("&lt;a.ts&gt; also changed in &lt;fix&gt;");
  expect(clash).toContain("&lt;a.ts&gt; also changed in the main folder");
  expect(render('data.worktrees = {trees:[], clashes:[]}; worktrees()')).toContain("No folders found.");
});
