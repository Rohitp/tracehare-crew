import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { settings } from "../config.js";
import { costOf } from "../workflow/prices.js";
import { currentProvider, keyFor, providers, redactKeys, type Provider } from "./keys.js";
import type { Job, Usage } from "./writer.js";

export const SYSTEM = "You follow the instructions in the user's message exactly and reply only in the format it asks for.";
export function anthropicModel(job: Job) {
  const cfg = settings(), name = job === "background" ? cfg.backgroundModel : cfg.judgeModel;
  return name.startsWith("claude-") ? name : `claude-${name === "haiku" || name === "sonnet" ? name : "opus"}-5-5`;
}
export type Request = { fixed?: string; provider: Provider; job: Job; model: string; prompt: string; test: boolean };
export type ApiError = { kind: "auth" | "usage" | "rate" | "error"; message: string; until?: number };
export type Reply = { text: string; usage: Usage } | { error: ApiError };
export function request(job: Job, prompt: string, test = false, splitAt?: string): Request {
  const provider = currentProvider();
  const model = settings().apiModel || (provider === "anthropic" ? anthropicModel(job) : "");
  const at = splitAt ? prompt.indexOf(splitAt) : -1;
  return { provider, job, model, prompt: redactKeys(prompt.slice(Math.max(0, at))), test,
    ...(at > 0 ? { fixed: redactKeys(prompt.slice(0, at)) } : {}) };
}

export function anthropicParams({ model, job, fixed, prompt, test }: Request, batch = false) {
  return { model, max_tokens: test ? 16 : 16000,
    system: fixed ? [{ type: "text" as const, text: SYSTEM }, { type: "text" as const, text: fixed,
      cache_control: { type: "ephemeral" as const, ...(batch ? { ttl: "1h" as const } : {}) } }] : SYSTEM,
    messages: [{ role: "user" as const, content: prompt }],
    ...(job === "background" ? { output_config: { effort: "low" as const } } : {}) };
}
export function openParams({ model, fixed, prompt, test }: Request) {
  return { model, ...(test ? { max_completion_tokens: 16 } : {}), messages: [
    { role: "system" as const, content: fixed ? SYSTEM + "\n" + fixed : SYSTEM }, { role: "user" as const, content: prompt }] };
}

type ClaudeUsage = Pick<import("@anthropic-ai/sdk/resources/messages").Usage,
  "input_tokens" | "output_tokens" | "cache_read_input_tokens" | "cache_creation_input_tokens">;
type ChatUsage = import("openai/resources/completions").CompletionUsage;
export function apiUsage(r: Request, model: string, u?: ClaudeUsage | ChatUsage, batched = false): Usage {
  const cached = u && "prompt_tokens" in u ? u.prompt_tokens_details?.cached_tokens ?? 0 : 0;
  const tokens = u && "input_tokens" in u
    ? { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 }
    : { input: (u?.prompt_tokens ?? 0) - cached, output: u?.completion_tokens ?? 0, cacheRead: cached, cacheWrite: 0 };
  model = redactKeys(model || r.model);
  const base = costOf(model, { ...tokens, input: tokens.input + tokens.cacheWrite + tokens.cacheRead, cacheRead: 0 });
  const price = costOf(model, { ...tokens, input: tokens.input + tokens.cacheWrite * (batched ? 2 : 1.25) });
  const costUsd = u && "cost" in u && typeof u.cost === "number" ? u.cost : price == null ? null : price * (batched ? 0.5 : 1);
  const savedUsd = base != null && costUsd != null && (batched || tokens.cacheRead || tokens.cacheWrite) ? base - costUsd : null;
  return { provider: "api:" + r.provider, job: r.job, model, ...tokens, batched, costUsd, savedUsd };
}

export async function apiError(provider: Provider, e: unknown, apiKey: string): Promise<ApiError> {
  const sdk = provider === "anthropic" ? (await import("@anthropic-ai/sdk")).default : (await import("openai")).default;
  const clean = redactKeys((e instanceof Error ? e.message : String(e)).replaceAll(apiKey, "[key]"));
  const status = e && typeof e === "object" && "status" in e ? e.status : undefined;
  if (status === 401 || status === 403 || (sdk.AuthenticationError && e instanceof sdk.AuthenticationError) || (sdk.PermissionDeniedError && e instanceof sdk.PermissionDeniedError)) return failure(clean, "auth").error;
  if (sdk.RateLimitError && e instanceof sdk.RateLimitError) return failure(clean, "code" in e && e.code === "insufficient_quota" ? "usage" : "rate", e.headers?.get("retry-after")).error;
  if (status === 429) return failure(clean, "rate").error;
  if (status === 402 || (status === 400 && sdk.APIError && e instanceof sdk.APIError && /credit[_ ]balance|billing/i.test(JSON.stringify(e.error)))) return failure(clean, "usage").error;
  return failure(clean).error;
}
function failure(text: string, kind: ApiError["kind"] = "error", retry?: string | null): { error: ApiError } {
  const message = text.slice(0, 300);
  const until = retry && /^\d+(\.\d+)?$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry ?? "");
  return { error: { kind, message, ...(kind === "rate" && until > Date.now() && Number.isFinite(new Date(until).getTime()) ? { until } : {}) } };
}
export async function callApi(r: Request, apiKey = keyFor(r.provider)): Promise<Reply> {
  const { provider, model, test } = r;
  if (!apiKey) return failure(`No API key is set for ${providers[provider]}. Run \`crew key set ${provider}\`.`);
  if (!model) return failure("Choose a model in Settings or run `crew key model <name>`.");
  // The key may have been replaced or removed while this request was in flight.
  const clean = (text: string) => redactKeys(text.replaceAll(apiKey, "[key]"));
  if (provider === "anthropic") {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    try {
      const client = new Anthropic({ apiKey, maxRetries: test ? 0 : 2, ...(test ? {timeout:12000} : {}), logLevel: "off" });
      const options = anthropicParams(r);
      const response = /^claude-(opus|sonnet)-5-5$/.test(model)
        ? await client.beta.messages.create({ ...options, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
        : await client.messages.create(options);
      if (response.stop_reason === "refusal") return failure("Anthropic declined this request.");
      if (response.stop_reason && response.stop_reason !== "end_turn") return failure("The LLM stopped before it finished the reply.");
      const usage = apiUsage(r, clean(response.model), response.usage);
      return { text: clean(response.content.map(b => b.type === "text" ? b.text : "").join("")), usage };
    } catch (e) { return { error: await apiError(provider, e, apiKey) }; }
  }
  const { default: OpenAI } = await import("openai");
  try {
    const client = new OpenAI({ apiKey, ...(test ? {timeout:12000, maxRetries:0} : {}), logLevel: "off", ...(provider === "openrouter" ? { baseURL: "https://openrouter.ai/api/v1" } : {}) });
    const response = await client.chat.completions.create(openParams(r));
    return { text: clean(response.choices[0]?.message.content ?? ""), usage: apiUsage(r, clean(response.model || model), response.usage) };
  } catch (e) { return { error: await apiError(provider, e, apiKey) }; }
}
export function callApiSync(r: Request): Reply {
  const child = fileURLToPath(new URL("../../dist/learn/api-child.js", import.meta.url));
  try {
    return JSON.parse(execFileSync(process.execPath, [child], { input: JSON.stringify(r), encoding: "utf8", timeout: 180_000,
      env: { ...process.env, TRACEHARE_CREW_CHILD_KEY: keyFor(r.provider) }, maxBuffer: 1 << 24, stdio: "pipe" }));
  } catch { throw new Error("The LLM using the API key stopped before it could reply."); }
}
