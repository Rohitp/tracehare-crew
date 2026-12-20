import { randomUUID } from "node:crypto";
import type { Client } from "@libsql/client";
import type { ChatCompletion } from "openai/resources/chat/completions";
import { settings } from "../config.js";
import type { Embed } from "../embed/model.js";
import { anthropicParams, apiError, apiUsage, openParams, request, type Request } from "./api.js";
import { currentProvider, keyFor, redactKeys } from "./keys.js";
import { learnRepo, momentKey } from "./pipeline.js";
import type { Moment } from "./signals.js";
import { buildPrompt, lessonsPerRequest, parseReply, pause, pausedWriters, saveUsage, type Near, type Runner, type Writer, type Written } from "./writer.js";

type Results = Map<string, { text?: string; usage: ReturnType<typeof apiUsage> }>;
type Item = { custom_id: string; repo: string; moments: Moment[]; near: Near[][] };
type ScanWriter = Writer & { runner: Runner };
const timeout = 25 * 3600_000;
function batchLimit(code?: string, status?: number): "auth" | "rate" | "usage" | undefined {
  if (status === 401 || status === 403 || code === "authentication_error" || code === "permission_error" || code === "invalid_api_key") return "auth";
  if (status === 402 || code === "billing_error" || code === "insufficient_quota") return "usage";
  if (status === 429 || code === "rate_limit_error" || code === "rate_limit_exceeded") return "rate";
}
const prompt = (i: Item) => request("judge", buildPrompt(i.moments, i.near), false, "DATA:\n");

async function send(r: Request, items: Item[], apiKey: string) {
  if (r.provider === "anthropic") {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    const client = new Anthropic({ apiKey, logLevel: "off", maxRetries: 0 });
    return (await client.messages.batches.create({ requests: items.map(i => ({
      custom_id: i.custom_id, params: anthropicParams({ ...prompt(i), model: r.model }, true)
    })) })).id;
  }
  const { default: OpenAI, toFile } = await import("openai");
  const client = new OpenAI({ apiKey, logLevel: "off", maxRetries: 0 });
  const endpoint = "/v1/chat/completions";
  const lines = items.map(i => JSON.stringify({ custom_id: i.custom_id, method: "POST", url: endpoint,
    body: openParams({ ...prompt(i), model: r.model }) })).join("\n");
  const file = await client.files.create({ purpose: "batch", file: await toFile(Buffer.from(lines + "\n"), "lessons.jsonl") });
  return (await client.batches.create({ input_file_id: file.id, endpoint, completion_window: "24h" })).id;
}

// A missing entry in a finished batch needs a normal call. A null map means wait.
async function receive(r: Request, id: string, apiKey: string) {
  const replies: Results = new Map();
  let limit: ReturnType<typeof batchLimit>;
  if (r.provider === "anthropic") {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    const client = new Anthropic({ apiKey, logLevel: "off" });
    const batches = client.messages.batches;
    if ((await batches.retrieve(id)).processing_status !== "ended") return null;
    for await (const { custom_id, result } of await batches.results(id)) {
      if (result.type === "errored") limit ??= batchLimit(result.error?.error?.type);
      if (result.type !== "succeeded") continue;
      const m = result.message;
      const text = m.stop_reason === "end_turn" ? m.content.map(b => b.type === "text" ? b.text : "").join("") : undefined;
      replies.set(custom_id, { text, usage: apiUsage(r, m.model, m.usage, true) });
    }
  } else {
    const { default: OpenAI } = await import("openai");
    const client = new OpenAI({ apiKey, logLevel: "off" });
    const b = await client.batches.retrieve(id);
    if (!["completed","expired","failed","cancelled"].includes(b.status)) return null;
    for (const error of b.errors?.data ?? []) limit ??= batchLimit(error.code);
    for (const fileId of [b.output_file_id, b.error_file_id]) {
      if (!fileId) continue;
      const file = await client.files.content(fileId);
      for (const line of (await file.text()).split("\n")) {
        if (!line.trim()) continue;
        const { custom_id, response, error } = JSON.parse(line) as {
          custom_id: string; error?: { code?: string }; response?: { status_code: number; body: ChatCompletion & { error?: { code?: string } } }
        };
        if (response?.status_code !== 200) {
          limit ??= batchLimit(error?.code ?? response?.body?.error?.code, response?.status_code);
          continue;
        }
        const m = response.body, c = m.choices[0];
        replies.set(custom_id, { text: c?.finish_reason === "stop" ? c.message.content ?? undefined : undefined,
          usage: apiUsage(r, m.model, m.usage, true) });
      }
    }
  }
  return { replies, limit };
}

async function handleError(r: Request, e: unknown, key: string) {
  const { kind, until } = await apiError(r.provider, e, key);
  if (kind !== "error") pause("api", kind, "The LLM could not finish the batch.", until);
}

/** One queue for the whole scan. Collect before discovering moments so evidence and noise prevent resubmission. */
export async function lessonBatches(db: Client, writer: ScanWriter | null, auto: boolean, embed: Embed, cutoff: number,
  include: (repo: string) => boolean = () => true, retries = new Map<string, number>()) {
  if (!writer || writer.name !== "api" || currentProvider() === "openrouter" || pausedWriters().api) return;
  const r = request("judge", ""), key = keyFor(r.provider);
  const active = writer;
  const noteLimit = settings().notesPerRun;
  const ready = () => key && active.name === "api" && currentProvider() === r.provider && !pausedWriters().api && keyFor(r.provider) === key;
  const pending = await db.execute({ sql: "SELECT * FROM lesson_batches WHERE provider=? ORDER BY created_at", args: [r.provider] });
  for (const row of pending.rows) {
    if (!ready()) break;
    const id = String(row.id);
    const requests = await db.execute({ sql: "SELECT * FROM lesson_requests WHERE batch_id=?", args: [id] });
    if (!requests.rows.some(i => include(String(i.repo_id)))) continue;
    const stale = Date.now() - Date.parse(String(row.created_at)) > timeout;
    if (row.status === "submitting" && !stale) continue;
    let results: Results = new Map();
    if (!stale && row.status !== "retry") {
      try {
        const finished = await receive({ ...r, model: String(row.model) }, id, key);
        if (!finished) continue;
        // The same terminal error is returned on every download. Pause once, then retry missing ids.
        if (finished.limit && row.status !== "limited") {
          pause("api", finished.limit, "The LLM could not finish the batch.");
          await db.execute({ sql: "UPDATE lesson_batches SET status='limited' WHERE id=?", args: [id] });
          break;
        }
        results = finished.replies;
      } catch (e) { await handleError(r, e, key); continue; }
    }
    const items = requests.rows.map(row => ({ custom_id: String(row.custom_id), repo: String(row.repo_id),
      ...JSON.parse(String(row.input)) as Pick<Item, "moments" | "near"> }));
    await apply(id, items, results);
  }

  async function apply(id: string, items: Item[], results: Results) {
    for (const item of items) {
      if (!include(item.repo) || !ready()) continue;
      const { repo, moments, near, custom_id } = item;
      // Do not replay in two scans, or after a repo was forgotten while polling.
      const claim = await db.execute({ sql: "UPDATE lesson_requests SET claimed_at=? WHERE custom_id=? AND (claimed_at IS NULL OR claimed_at<?) RETURNING logged",
        args: [Date.now(), custom_id, Date.now() - 3600_000] });
      if (!claim.rows.length) continue;
      const reply = results.get(item.custom_id);
      let parsed: Written[] | undefined;
      if (reply) {
        if (!claim.rows[0]!.logged) {
          (active.runner.calls ??= []).push(reply.usage);
          await saveUsage(db, active.runner, "lesson writing");
          await db.execute({ sql: "UPDATE lesson_requests SET logged=1 WHERE custom_id=?", args: [custom_id] });
        }
        try { if (reply.text) parsed = parseReply(redactKeys(reply.text), moments.length, near); }
        catch { /* malformed response: retry this request alone */ }
      }
      // A manual scan may have already handled some of these moments.
      const indexes = new Map(moments.map((m, i) => [momentKey(m), i]));
      let deferred = false;
      const allowed = Math.max(0, noteLimit - (retries.get(repo) ?? 0));
      let notes = 0;
      const work = parsed ? moments : moments.filter(m => {
        if (m.signal !== "explained" || notes++ < allowed) return true;
        deferred = true;
        return false;
      });
      const replay: Writer = { name: "api", write: async remaining => {
        const indices = remaining.map(m => indexes.get(momentKey(m))!);
        if (parsed) return indices.map(i => parsed![i]!);
        retries.set(repo, (retries.get(repo) ?? 0) + remaining.filter(m => m.signal === "explained").length);
        return active.write(remaining, indices.map(i => near[i]!));
      } };
      try {
        const outcome = await learnRepo(db, repo, [], { embed, cutoff, minSessions: 1, extra: work, writer: replay, replay: true });
        if (deferred && !outcome.skippedNoWriter) {
          const remaining = moments.filter(m => !work.includes(m));
          const input = { moments: remaining, near: remaining.map(m => near[indexes.get(momentKey(m))!]) };
          await db.execute({ sql: "UPDATE lesson_requests SET input=? WHERE custom_id=?", args: [redactKeys(JSON.stringify(input)), custom_id] });
        } else if (!outcome.skippedNoWriter) {
          await db.batch([{ sql: "DELETE FROM pending_moments WHERE custom_id=?", args: [custom_id] },
            { sql: "DELETE FROM lesson_requests WHERE custom_id=?", args: [custom_id] }], "write");
        }
      } catch {
        // Leave failed normal calls for another scan. Do not mark their moments as noise.
      } finally {
        await db.execute({ sql: "UPDATE lesson_requests SET claimed_at=NULL WHERE custom_id=?", args: [custom_id] });
        await saveUsage(db, active.runner, "lesson writing");
      }
    }
    await db.execute({ sql: "DELETE FROM lesson_batches WHERE id=? AND NOT EXISTS (SELECT 1 FROM lesson_requests WHERE batch_id=?)", args: [id,id] });
  }
  if (!auto || !ready()) return;
  const items: Item[] = [];
  return {
    enqueue(repo: string, moments: Moment[], near: Near[][]) {
      for (let i = 0; i < moments.length; i += lessonsPerRequest)
        items.push({ repo, custom_id: randomUUID(), moments: moments.slice(i, i + lessonsPerRequest), near: near.slice(i, i + lessonsPerRequest) });
    },
    async submit() {
      if (!items.length || !ready()) return;
      const id = randomUUID();
      try {
        await db.batch([{ sql: "INSERT INTO lesson_batches VALUES (?,?,?,?,'submitting')",
          args: [id, r.provider, r.model, new Date().toISOString()] },
          ...items.map(({custom_id,repo,moments,near}) => ({
            sql: "INSERT INTO lesson_requests (custom_id,batch_id,repo_id,input) VALUES (?,?,?,?)",
            args: [custom_id,id,repo,redactKeys(JSON.stringify({moments, near}, (k,v) => k === "vector" ? undefined : v))]
          })),
          ...items.flatMap(i => i.moments.map(m => ({ sql: "INSERT INTO pending_moments VALUES (?,?,?)", args: [i.repo, momentKey(m), i.custom_id] })))], "write");
      } catch (e) {
        if (String(e).includes("UNIQUE constraint failed: pending_moments")) return;
        throw e;
      }
      let remote;
      try { remote = await send(r, items, key); }
      catch (e) {
        await handleError(r, e, key);
        await db.execute({ sql: "UPDATE lesson_batches SET status='retry' WHERE id=?", args: [id] });
        if (ready()) await apply(id, items, new Map());
        return;
      }
      await db.batch([{ sql: "UPDATE lesson_batches SET id=?, status='pending' WHERE id=?", args: [remote, id] },
        { sql: "UPDATE lesson_requests SET batch_id=? WHERE batch_id=?", args: [remote, id] }], "write");
    }
  };
}
