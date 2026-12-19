import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const packageRoot = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../.."));

export function ourMarketplace(path: unknown) {
  if (typeof path !== "string" || !existsSync(join(path, ".claude-plugin", "marketplace.json"))) return false;
  return realpathSync(path) === packageRoot;
}

export function migrateClaudePlugin(cfg: any) {
  const markets = cfg.extraKnownMarketplaces;
  const source = markets?.muninn?.source;
  if (source?.source !== "directory" || !ourMarketplace(source.path)) return false;
  if (markets["tracehare-crew"] && !ourMarketplace(markets["tracehare-crew"].source?.path)) return false;
  markets["tracehare-crew"] ??= markets.muninn;
  delete markets.muninn;
  const enabled = cfg.enabledPlugins;
  if (enabled && "muninn-panel@muninn" in enabled) {
    enabled["crew-panel@tracehare-crew"] ??= enabled["muninn-panel@muninn"];
    delete enabled["muninn-panel@muninn"];
  }
  return true;
}
