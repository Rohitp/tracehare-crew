import { lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RuleFile } from "./cursor.js";

// A prefix alone could also match a rule the engineer wrote.
function generated(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return false;
  const text = readFileSync(path, "utf8");
  return text.startsWith("---\n") && /(?:Written by (?:muninn|Tracehare Crew) from (?:earlier coding sessions|that session's log)|kept by (?:muninn|Tracehare Crew) from agents' notes on this branch)/.test(text);
}

export function syncRules(dir: string, extension: ".md" | ".mdc", files: RuleFile[]) {
  const keep = new Set<string>();
  for (const file of files) {
    const path = join(dir, file.name);
    if (lstatSync(path, { throwIfNoEntry: false }) && !generated(path)) {
      throw new Error(`${path} already exists and doesn't look like a Crew rule. Crew left it alone.`);
    }
    writeFileSync(path, file.body);
    keep.add(file.name);
  }
  for (const name of readdirSync(dir)) {
    if (!/^(crew|muninn)(-|\.)/.test(name) || !name.endsWith(extension) || keep.has(name)) continue;
    const path = join(dir, name);
    if (generated(path)) rmSync(path);
  }
  return [...keep];
}
