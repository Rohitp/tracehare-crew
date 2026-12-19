# Tracehare Crew — Implementation Plan (Tracker)

Living execution tracker. The spec is `docs/designs/crew.md`. This file lists its steps with status, and the journal is `docs/devlog.md`.

Status legend: ⬜ todo · 🟦 in progress · ✅ done · ⛔ blocked · ⏭️ deferred

## Current status
- **Step:** 1, Stage 1, the learner
- **Next action:** Author runs `crew install`, then works normally and judges whether lessons help.
- **Blockers:** none.

## Pre-build — EGM design
- ✅ Upgrade Claude Code to ≥ 2.1.271 (now 2.1.317) — Goldfish isolation requirement
- ✅ Install + enable EGM plugin (`egm@egm`, local marketplace)
- ✅ `/egm:egm-brainstorm` → `concepts_brief.md`, with `docs/checks/`
- ✅ `/egm:egm-draft` → `docs/designs/crew.md` from `concepts_brief.md`
- ✅ `/egm:egm-review` → reports in `docs/reviews/`. Some findings on lines before the plan stay open

## Done before Stage 1
- ✅ Archive `agents.md`, update tracker and devlog, delete `design_draft.md`, package setup
- ✅ Save logs for the 2 repos used so far, first signal check

## Step 1 — Stage 1, the learner
- 🟦 Items 11-23a
- ✅ Model download prompt: say the size (about 33 MB), where it comes from (Hugging Face, `Xenova/bge-small-en-v1.5`), and show a progress bar while downloading
- ✅ Review prompt: explain the delivery choices with an example, suggest a keyword from the lesson, and say delivery starts in Stage 2
- ✅ Keywords: when choosing one, list the keywords already in use and how many lessons each has. Add `crew keywords` to show them all
- ✅ Shared keywords: warn when a keyword already has 3 lessons, because only 3 are sent per prompt. Show which ones would be left out
- ✅ Similar lessons: at review, offer to combine lessons that say nearly the same thing, such as "explain clearly" and "I don't understand". Never combine automatically
- ✅ Scope: suggest global for lessons that aren't about the repo, such as shell behaviour
- ✅ Writer: phrase lessons as instructions to the agent ("Keep answers brief"), not as notes about "the user"
- ✅ First real run (cb-ai-agents, 2026-11-06): 4 shown, 4 kept, 2 news to the author, both from failure-then-fix

## Step 2 — Stage 2, delivery
- ✅ Claude Code live checks (`docs/checks/client-live-tests.md`)
- ✅ Delivery hook: session start, prompt keywords, failed commands, subagents, with limits and a log of every outcome
- ✅ `crew install`, `uninstall`, `status`, `keywords`
- 🟦 Codex: hooks in `~/.codex/hooks.json` (session start, prompts, failed Bash calls through `PostToolUse`, subagents, session end). Built from the docs and tested offline. Needs a live check: trust in `/hooks`, and the real shape of a Bash result (Tracehare Crew records it in `status`). The Codex writer still needs a working `codex exec`
- ⬜ Interactive-session checks: compaction and subagents
- ✅ Cursor: kept lessons written as `.cursor/rules/crew*.mdc` per repo with `crew cursor on`, kept out of git through `.git/info/exclude`, and rewritten when lessons change
- ⬜ Author judges it from real use

- ✅ Duplicates: moments matched to lessons by their quotes before writing; proposed copies folded into the lesson they repeat (2026-11-15)

## Step 3 — Stage 2, asking and the UI
- ✅ Cursor reader: `~/.cursor/projects/*/agent-transcripts`, typed text, agent text and timestamps. No command results, so no command signals from Cursor
- ✅ Notes: long explanations become proposed notes with suggested keywords. The writer's "no" is remembered. At most 30 per run
- ✅ Handoffs: written when a session ends (Claude Code and Codex hooks) and during learn for recent sessions without one (Cursor). Sent at the next fresh start on the same branch, and written to `.cursor/rules/crew-handoff.mdc`. `crew handoff [--list]`
- ✅ `crew report`: sent counts, and whether each kept lesson's moment came back after it was kept
- ✅ `crew ui`: local page for waiting, kept, handoffs, report and search, on 127.0.0.1 with a per-run token
- ✅ Plain lines and questions: each lesson gets a plain-English line for the engineer and 2-3 questions it answers, written in a separate pass during learn (and after an edit in the UI). Search matches questions to questions. Cards say where each item came from
- ✅ Answer button in the UI: one writer call over the top kept items and recent handoffs, with sources, and "doesn't know" when they don't cover it
- ⬜ More writer providers: an OpenRouter or other API key, and a local model through Ollama for the plain lines and answers. Kept to one place in `writer.ts`
- ✅ `crew setup`: one command from nothing to the review page
- ✅ Review defaults shared by terminal, UI and panel; `crew keep` and `reject`; daily limit on the "waiting" note
- ✅ Claude Code panel mod (`mods/crew-panel`): sent this session and why, handoff, waiting, this week
- ✅ Design language chosen and applied: the console, with restraint (`docs/design-language.md`); the dial, feedback, freshness
- ⬜ Use helped / wrong feedback to tune delivery (thresholds, relevance scoring in place of literal keywords)
- ✅ Running plan per repo from handoffs (goal, open, decisions, done), at session start and on the page, with an opt-in PLAN.md; handoffs no longer expire
- ⬜ Setting: which Claude account Tracehare Crew uses for its own AI calls (e.g. `claude-work` via `CLAUDE_CONFIG_DIR`). Today it's the terminal `claude` (personal), which also summarises sessions from the desktop app (signed into work). Author: fine for now, add as a setting later
- ⬜ Support more than one Claude config folder (`~/.claude-work`): read its logs and install its hooks. Only needed if the author uses `claude-work` again; the desktop app already shares `~/.claude`
- ⬜ Publish: npm package so `npx tracehare-crew setup` works, and the panel as an installable plugin
- ⬜ Author tests all of the above from real use
- ⬜ Items 32-37 not covered above
