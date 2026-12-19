import { saveSettings, settings } from "../config.js";
import { anthropicModel, callApi, request } from "../learn/api.js";
import { currentProvider, keyFile, keyInfo, modelName, provider, providers, savedKey, variable, writeKey, type Provider } from "../learn/keys.js";
import { clearAiOut, pause } from "../learn/writer.js";

async function readKey() {
  const input = process.stdin;
  let key = "";
  if (!input.isTTY) {
    for await (const chunk of input) key += chunk;
    return key.trim();
  }
  process.stderr.write("Paste your API key and press Enter (it stays hidden): ");
  const raw = input.isRaw;
  input.setRawMode(true);
  try {
    for await (const chunk of input.iterator({ destroyOnReturn: false })) {
      for (const ch of String(chunk)) {
        if (ch === "\u0003" || ch === "\u0004") throw new Error("Cancelled. No key saved.");
        if (ch === "\r" || ch === "\n") return key.trim();
        if (ch === "\u007f" || ch === "\b") key = key.slice(0, -1);
        else key += ch;
      }
    }
    throw new Error("No key entered.");
  } finally { input.setRawMode(raw); input.pause(); process.stderr.write("\n"); }
}
export function changeKey(p: Provider, value: string | null) {
  writeKey(p, value);
  if (p === currentProvider()) clearAiOut("api");
}
export function selectProvider(p: Provider) {
  const changed = p !== currentProvider();
  saveSettings({ apiProvider: p, ...(changed ? { apiModel: "" } : {}) });
  if (changed) clearAiOut("api");
}
export async function testKey() {
  const r = request("background", "Reply with the word ok", true);
  const name = providers[r.provider];
  const reply = await callApi(r);
  if ("error" in reply) {
    const { kind, message, until } = reply.error;
    if (kind !== "error" && currentProvider() === r.provider) pause("api", kind, message, until);
    return { ok: false, words: kind === "auth" ? `Your ${name} key was refused. Run \`crew key set ${r.provider}\` to replace it.` : message };
  }
  if (currentProvider() === r.provider) clearAiOut("api");
  return { ok: true, words: `Your ${name} key works (${reply.usage.model} replied).` };
}
export async function keyCommand([action, arg, ...extra]: string[]) {
  if (extra.length || (action === "test" && arg !== undefined)) throw new Error("Leave the key off the command line. Paste it when asked or pipe it in.");
  if (action === "test" && !arg) {
    const result = await testKey();
    console.log(result.words);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (action === "model") {
    const apiModel = modelName(arg);
    saveSettings({ apiModel });
    console.log(apiModel ? `Saved the model for ${providers[currentProvider()]}.` : "Cleared the model choice.");
    return;
  }
  if (!["set", "remove", "provider"].includes(action ?? "")) throw new Error("Use crew key set, remove, provider, model or test.");
  const p = provider(arg), name = providers[p];
  if (action === "remove") {
    changeKey(p, null);
    console.log(`Removed the saved ${name} key.` + (keyInfo(p).set ? ` ${variable(p)} still supplies a key.` : ""));
    return;
  }
  if (action === "set") {
    changeKey(p, await readKey());
    const info = keyInfo(p);
    console.log(`Saved your ${name} key in ${keyFile()}, readable only by you.` + (info.from === "env" ? ` ${variable(p)} takes priority.` : ""));
  }
  selectProvider(p);
  console.log(`Using ${name} for API calls.`);
  if (!settings().apiModel) console.log(p === "anthropic" ? `Summaries use ${anthropicModel("background")}. Lessons use ${anthropicModel("judge")}.` : "Choose a model with `crew key model <name>`.");
}

/** Probe exactly the draft shown in Settings. A failed probe must not pause the current LLM. */
export async function testDraft(b: Record<string, unknown>) {
  const p = provider(b.provider ?? currentProvider());
  const model = modelName(b.model ?? (p === currentProvider() ? settings().apiModel : ""));
  if (b.key != null && typeof b.key !== "string") throw Error("Enter an API key.");
  const key = b.key?.trim() || "";
  const name = providers[p];
  if (/\s/.test(key)) throw Error("Enter the key without spaces.");
  const credential = key || savedKey(p);
  if (!credential && !keyInfo(p).set) throw Error(`Enter a key for ${name}.`);
  if (!model && p !== "anthropic") throw Error(`Choose a model for ${name}.`);
  const probe = { ...request("background", "Reply with the word ok", true), provider:p, model:model || anthropicModel("background") };
  // Never relay provider text. Even an error can contain part of a credential.
  const reply = await callApi(probe, credential || undefined).catch(() => { throw Error(`Couldn't reach ${name}. Try again.`); });
  if ("error" in reply) {
    const reasons = {
      auth: `${name} refused the key. Check the key and its permissions.`,
      usage: `Check your billing or remaining credit with ${name}.`,
      rate: `${name} is limiting requests. Try again later.`,
      error: `Couldn't get a reply from ${name}. Check the model and your connection.`,
    };
    return { ok:false, words:reasons[reply.error.kind] };
  }
  if (b.save === true) {
    if (key) changeKey(p, key);
    saveSettings({ apiProvider:p, apiModel:model });
    clearAiOut("api");
  }
  return { ok:true, words:`Your ${name} key works.` + (b.save === true ? " Settings saved." : "") };
}
