# Tracehare Crew

A new coding-agent session doesn't know what you told the last one. Tracehare Crew reads your Claude Code, Codex, Cursor and Antigravity sessions on this machine, finds the things you keep telling your agents, and, once you keep them as lessons, tells the next agent.

For example: if you've told an agent three times to run the tests with `pnpm test`, not `npm test`, Crew suggests a lesson and shows you the three messages it came from. You keep it, and agents are told it when a session starts.

It also keeps your past sessions searchable, writes a short note of where each session left off for the next one, and keeps a plan for each branch.

To try it, see [Install](#install). It takes about 3 minutes.

## What it does

You tell an agent the same things over and over: "explain it step by step", "the benchmarks folder is at the repo root", "use `poetry run python`, not bare `python`". Next session, it's forgotten. Here’s what Tracehare Crew does:

1. **It learns from your sessions.** After you work, Tracehare Crew looks through the session logs on your machine for:
   - rules you state, even once ("from now on…", "let's put every feature on a branch"), marked "said once" until they come up again
   - things you said more than once
   - corrections you made to an agent
   - commands that failed and were then fixed
   - paths agents keep looking for in the wrong place, matched to where the file really is
   - long answers you keep skimming or stopping (measured from how fast you reply, never applied without you)
   - long explanations you gave

   Your own Claude (or Codex) turns each one into a short lesson.
2. **You decide what's kept.** Lessons Tracehare Crew finds arrive as suggestions, and agents aren't told them until you keep them. One exception: when you tell an agent a rule in your own words, it can save it as a lesson for this repo, told only when a keyword comes up or when an agent searches. That lesson works straight away and waits in Review for you to check or remove.
3. **It keeps your sessions searchable.** Every exchange is stored, redacted, so "how did we fix the webhook last month?" has an answer, for you (`crew recall`) and for your agents, who are told they can look.
4. **It tells your agents when it matters.** At the start of a session, when a word you chose comes up, or when a command fails the way it has before. It also hands the next session a short note of where you left off, and keeps a running plan for each branch you work on (goal, what's open, decisions, what's done). Agents keep that plan; you read it, and to change it you tell an agent. If you like, Tracehare Crew also keeps it in the repo as `PLAN.md`.

It also proposes changes to what your agents read, each one waiting for you to apply or dismiss, and undoable:

- **Ask-first rules.** A command you keep stopping before it runs (say `git push --force`) becomes a rule that makes Claude Code ask you first, in every mode including auto mode. It's saved in the repo's `.claude/settings.local.json`, on this machine only.
- **Skills.** The same steps run in the same order across sessions become a drafted Claude Code skill, so the agent follows them in one go.
- **Edits to CLAUDE.md, AGENTS.md and skills.** On request, your Claude reviews those files against your sessions and proposes a few exact edits.
- **Output trims.** A test, build, lint or install command that keeps showing agents far more output than they need becomes a short script, `.tracehare-crew/bin/trim`, and a lesson to run the command through it. The script passes the exit code through, shows every error, failure and warning line and the last lines, shows short output whole, and keeps the full output in `.tracehare-crew/out/`. Tracehare Crew checks the script against those rules before proposing it. For git output it proposes a lesson only.

## Proof that it helped

- **Where tokens go.** `crew insights` lists the commands and file reads that showed agents the most output: runs, tokens, repeats, whether the agent used it, and an estimated cost that counts the prompt cache re-reading it on every later turn.
- **What each fix saved.** `crew report` compares an applied trim's output per run before and after, in tokens and money, and says when agents skip it or keep opening the full output anyway.
- **Which lessons worked.** `crew report` opens with one line: how many kept lessons haven't seen their problem again, how many came back, and how many are too early to tell. A lesson needs 3 sessions since it was kept before it counts. That isn't proof the lesson caused it: some of those sessions may not have touched the problem. It also flags stale lessons: ones naming a file or script that's gone, or that agents were told and the problem came back anyway. `crew report --page` writes the same as one HTML page to send someone, with its method and its misses.

## Lessons for your team

`crew share` puts a repo's kept lessons in the repo, so they're reviewed in pull requests like code: `.tracehare-crew/lessons.md`, plus the same short list in CLAUDE.md, AGENTS.md, `.github/copilot-instructions.md`, a Cursor rule and an Antigravity rule. A teammate's agents read them from those files; a teammate who uses Tracehare Crew gets them kept and measured with `crew share pull` (or the next `crew learn`).

## Teams of agents and long autonomous runs

Tracehare Crew learns from work you don't steer, too: Claude Code subagents, Claude Code agent teams, and Antigravity agent swarms (a builder, a reviewer, a checker and qa, each in its own worktree, posting to a shared board).

- **Runs.** When agents work together (a session that starts others, subagents, or agents in separate worktrees), Crew groups them into one run and gives each one a role, such as builder or reviewer. A run records, per role, the time, tokens and estimated cost at list price, the commands and failures, and every handoff between roles: approvals, work sent back, and fixes made after approval. `crew runs` shows them, and the page shows findings your Claude writes about each run. A session that starts other sessions in the Claude desktop app, or sends instructions to several agents, shows as the **coordinator**, and each session it started shows under the name it was given (such as `m10-foundations`).
- **Agents correcting agents.** When a reviewer sends a builder's work back, or the builder fixes something after it was approved, that becomes a suggested lesson for the role that missed it: the builder ("check edge cases before marking a milestone done"), and the reviewers that approved it ("test malformed input before approving").
- **Lessons per role.** A role's lesson is told only to that role: a Claude Code subagent by its type, an agent by the worktree it works in.
- **Did it work?** For each role lesson, Tracehare Crew compares the runs before it was kept with the runs since, and says whether the role's problems went down, or whether the lesson never reached it. `crew report` shows it.

And two things for you rather than your agents: `crew pr` writes the "why" for a branch's pull request (what was tried, what was decided, how to test) from your sessions, and `crew insights` shows your week: where agents wasted effort, and whether lessons helped.

## Ask it about your work

Ask Tracehare Crew a question about your own work and it answers from everything it keeps: kept lessons, the decisions and finished work in your branch plans, and your past sessions. It cites each source with its date, and you can ask follow-ups.

- **On the page:** the Ask Tracehare Crew box at the top.
- **In any chat with Claude:** run `crew mcp install` once. It adds Tracehare Crew's MCP server (the standard way chat apps call outside tools) to Claude Code, the Claude desktop app, Antigravity, and Cursor and Codex where they're installed. Then ask, in a normal chat:
  - "what did we decide about the npm name?" or "how did we fix the webhook last time?" (searches everything)
  - "where did the last session on this branch leave off?"
  - "how did the agent swarm do today?" (runs, roles, cost, and whether role lessons worked)
  - "what does crew tell agents in this repo?" (kept lessons and waiting suggestions, with why)

  Claude can also suggest a lesson when you say "remember that…", and keep or dismiss a waiting suggestion when you ask it to by name; it quotes your request, and you can change it on the page. For another app, `crew mcp install` prints the command to add.

## What it looks like

`crew ui` opens a page in your browser. The menu on the left has:

- **Home:** what needs you now, the agents working, and recent sessions.
- **Agents:** who is working, what each did in the last 3 hours, and questions agents asked you, which you can answer there.
- **Tasks:** work that several agents split up and took one piece each of. Empty unless agents work together.
- **Review:** suggested lessons, with the messages each came from. Keep, don't keep, edit the words, or skip. Lessons agents added themselves wait here for you to check.
- **Lessons:** what your agents are told, when, and whether the problem has come back since.
- **Branches:** the plan for each branch: goal, where it stands, next steps and decisions.
- **Worktrees:** every extra folder of each repo (a git worktree) with its branch, the agent working there now or in the last day, how far it is ahead of or behind the branch it split from, and files not committed. Worktrees no agent used in the last day are marked safe to remove or to check first, with a command to copy.
- **Connections:** which coding tools are connected, and how each one is told.
- **Settings:** which LLM writes lessons, how many lessons are told every session, which repos are read, privacy and appearance.

The box at the top asks Tracehare Crew about your work.

In Claude Code, a side panel shows what Tracehare Crew told your agent in this session, and why. `crew setup` adds it; open it in a new session with `/crew`. To add it by hand from GitHub instead:

```sh
claude plugin marketplace add secondnaturehq/tracehare-crew
claude plugin install crew-panel@tracehare-crew
```

## How agents are told

| Tool | How |
|---|---|
| Claude Code (terminal and desktop app) | Hooks: session start, your prompt, failed commands, subagents (each told its role's lessons and when to record decisions), and the end of an agent's work (asked once whether it decided anything later agents need). Agent-team hooks record which teammate did which task |
| Codex | The same hooks, in `~/.codex/hooks.json`. Built from Codex's documentation, not yet tested live |
| Cursor | Rules files in `.cursor/rules/`, turned on by themselves once you use Cursor in a repo |
| Antigravity | Rules files in `.agents/rules/`, turned on by themselves once you use Antigravity in a repo, and written into each agent's worktree with that role's lessons. Hooks in `~/.gemini/config/hooks.json` warn an agent mid-run when a command keeps failing the same way, and pass on keyword lessons. Its sessions, and its swarms' board messages, are read from its plain-text transcripts |
| Claude Code, without hooks | Optional, per repo: always-on lessons in `CLAUDE.local.md`, for this machine only and ignored by git (`crew local-file on`, or the switch on the page) |
| Any agent | `crew ask "how do the benchmarks run?"` searches what you've kept |

## Privacy

- What Tracehare Crew keeps stays on your machine, in `~/.tracehare-crew`. What it sends out is below.
- To write lessons and summaries, Tracehare Crew sends **redacted** excerpts of your sessions to the LLM you choose: **your own** Claude Code (or Codex) login, or a provider you add an API key for in Settings. Redaction removes keys and secrets it recognises, but it can miss some. It has no server, and makes no other network calls apart from a one-time download of a small local model (about 33 MB) used to compare text.
- It reads session logs only. It never reads your code unless a session quoted it.
- It keeps your sessions so you and your agents can search them (`crew recall`): each exchange, redacted, with a vector from the local model, in `~/.tracehare-crew/muninn.db`. It also keeps a compressed copy of each Claude Code and Codex log in `~/.tracehare-crew/archive`, because Claude Code deletes its own logs after 30 days, and what it read from each log in `~/.tracehare-crew/read-logs`, so a scan only reads logs that changed. You can delete that folder: the next scan makes it again.
- Wrap anything you type in `<private>…</private>` and Tracehare Crew leaves it out: it isn't searchable, learned from, summarised or kept in its copies of your logs. Your coding tool's own log still has it. `crew ignore-repo` leaves a whole repo alone, and `crew purge --yes` deletes everything Tracehare Crew keeps.

## Install

One command sets it up. It finds your coding tools, reads your past sessions, and shows you what you've been teaching your agents. About 3 minutes.

Use the source checkout until the package is published. You need git and pnpm (`corepack enable` sets pnpm up).

```sh
git clone https://github.com/secondnaturehq/tracehare-crew.git && cd tracehare-crew
corepack enable && pnpm install && pnpm build
npm link && crew setup
```

`npm link` puts the `crew` command on your PATH. Setup shows which coding tools it found and lets you choose which to connect. After setup, run `crew` with no arguments to see what needs you.

**You need**

- A Mac or Linux
- Node 22 or later. Check with `node --version`
- Claude Code (or Codex) signed in, to write lessons

**It works with** Claude Code (in the terminal and the desktop app), Cursor and Antigravity. Codex too, though it isn't checked live yet.

**What it keeps stays on your machine.** No account and no server. The only things sent out are redacted excerpts, to the LLM you choose (your own Claude or Codex login, or an API key you add), to write lessons and summaries.

### What setup does

1. **Finds your tools.** You untick any you want left alone: they get no hooks or rules files, and their logs aren't read.
2. **Says what it will do.** What it reads, sends and changes. Nothing happens until you say yes.
3. **Reads your sessions.** A few minutes. You can close the window; it reads them again on its own later.
4. **Shows what you've taught.** The review page opens. Keep what's useful, one click each.

After that you don't need any commands. Tracehare Crew reads new sessions on its own after they end, and on a Mac a background check runs every few hours too (`crew schedule off` stops it). If something drops off later (a settings file rewritten, a new tool installed), it's put back during the next scan, or run `crew connect` to check now.

### Changed your mind?

`crew uninstall` removes the hooks and keeps your lessons; `crew connect` puts them back. `crew purge --yes` deletes everything Tracehare Crew kept.

## Commands

| Command | What it does |
|---|---|
| `crew` | What needs you, the week in a sentence, and the everyday commands |
| `crew setup` | Set everything up and take a first look |
| `crew connect` | Connect, or re-check, every coding tool on this machine |
| `crew ui` | Open the page |
| `crew learn` | Look for new lessons now (also runs on its own); `--verbose` for detail |
| `crew ask "question"` | An answer from your lessons, plans and past sessions, with sources; `--more` for a follow-up |
| `crew plan` | Where this branch stands: goal, next steps, decisions |
| `crew mcp install` | Ask about your work from any chat with Claude |
| `crew related "what"` | What a decision or piece of work led to, what replaced it, the sessions and commits behind it, the files it changed, and what it changed outside the repo |
| `crew link` / `unlink "decision" "work"` | Say a decision did, or didn't, lead to some work; Tracehare Crew keeps your choice |
| `crew recall "what"` | Search your past sessions: what was asked, said and run (`--all-repos`, `--days 30`) |
| `crew changes` | Proposed rules, skills and instruction edits; `check` reviews CLAUDE.md now |
| `crew pr [--apply]` | Write the "why" for this branch's pull request |
| `crew insights` | Your week with coding agents |
| `crew runs` | Workflow runs: subagents, agent teams and swarms, with roles, handoffs and cost (`--all` for single sessions too) |
| `crew report` | Whether kept lessons and output trims worked, including lessons for one role in a team of agents |
| `crew report --page [file]` | The same as one HTML page to send someone |
| `crew share` / `share pull` / `share off` | Put this repo's lessons in the repo for your team, in each tool's file |
| `crew schedule on` / `off` | A macOS background job that checks for lessons every few hours |
| `crew ignore-repo [name]` | Leave a repo alone: not listed, scanned or told anything (`--undo` to reverse) |
| `crew status` | Check everything is working |
| `crew pause` / `resume` | Stop or restart Tracehare Crew |
| `crew uninstall` | Remove Tracehare Crew's hooks. Your lessons are kept |

Run `crew help` for the full list. Output follows a few rules: the answer comes first, anything you need to do ends with `Next:` and the exact command, every mark (✓ ! ✗ –) comes with words, and `NO_COLOR=1` turns colour off.

## Upgrading from muninn

Tracehare Crew used to be called muninn. The first `crew` command after upgrading backs up your database and moves your data to `~/.tracehare-crew`. The old folder points there, so hooks that still run `muninn` keep working: it does the same as `crew`. If both folders exist, Crew uses the new one and leaves the old one alone.

Then run `crew setup --yes` to reconnect your tools with your saved choices. If the hook commands changed, open `/hooks` in Codex and trust the Crew entries.

## When your Claude runs out of usage

Tracehare Crew uses your own Claude Code (or Codex) for its AI steps. When that runs out of usage or credits, Tracehare Crew notices what it said, pauses its AI steps until the reset time it gave (or for an hour), and says so at the top of `crew ui` and in `crew status`. Paused: writing new lessons, handoffs and plan updates, PR notes, run findings and Ask. Still working: agents are told the lessons you kept, history search, and lessons from things you said word for word more than once. When it's back, the next scan catches up on handoffs it missed. On the page you can **Try again now**, or switch AI steps to the other client if both are installed.

## Status

Early, and built for one person's daily use first. It works day to day with Claude Code and with Antigravity agent swarms. Not yet tested live: Codex delivery, and Claude Code agent teams, whose message format in the logs isn't documented (Tracehare Crew reads it defensively, and relies on the documented team hooks). Cursor's chats are read through an undocumented format. Costs are estimates at Anthropic's list prices; set your own in `~/.tracehare-crew/config.json` under `prices` for other models, such as Gemini.

## For contributors

- `docs/designs/crew.md`: the design
- `docs/design-language.md`: how the interface should look and sound
- `docs/implementation-plan.md`: what's done and what's next
- `docs/devlog.md`: decisions and findings along the way

```sh
pnpm test
pnpm typecheck
```

To publish a new version, run one command in a terminal on `main`:

```sh
pnpm release patch     # fixes: 0.1.0 → 0.1.1 (minor for new features, or an exact version)
```

It checks the repo is committed and up to date with GitHub, runs the types and tests, builds, and publishes to npm (which asks for your authenticator code). Only once npm accepts it does it commit the version, tag it, push, and create the GitHub release with what changed. If anything fails, nothing is released and the version is left as it was. Add `--dry-run` to see all of it without publishing.

## License

MIT. See [LICENSE](LICENSE).
