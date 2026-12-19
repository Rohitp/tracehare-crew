import { existsSync, readFileSync, writeFileSync } from "node:fs";

// These files can contain years of unrelated settings. Keep their original bytes,
// including whitespace, escaping and numeric literals, outside the changed sections.
export function writeSettings(file: string, next: Record<string, unknown>) {
  const raw = existsSync(file) ? readFileSync(file, "utf8") : "";
  const before = JSON.parse(raw.trim() || "{}");
  const pretty = JSON.stringify(next, null, 2) + "\n";
  if (!raw.trim() || Object.keys(before).some(key => !Object.hasOwn(next, key))) {
    writeFileSync(file, pretty);
    return;
  }

  // JSON.parse has validated the document. Locate top-level values, ignoring
  // punctuation inside strings and nested objects or arrays.
  let depth = 0, start = 0, offset = 0, key = "", out = "";
  for (const token of raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],:]/g)) {
    const word = token[0];
    if (depth === 1 && !start && word.startsWith('"')) key = JSON.parse(word);
    if (depth === 1 && word === ":") start = token.index + 1;
    if (depth === 1 && (word === "," || word === "}")) {
      if (start && JSON.stringify(before[key]) !== JSON.stringify(next[key])) {
        const value = raw.slice(start, token.index);
        out += raw.slice(offset, start) + value.replace(/\S[\s\S]*\S|\S/, () =>
          JSON.stringify(next[key], null, 2).replace(/\n/g, "\n  "));
        offset = token.index;
      }
      start = 0;
      if (word === "}") {
        const extra = Object.keys(next).filter(k => !Object.hasOwn(before, k));
        if (extra.length) {
          const additions = JSON.stringify(Object.fromEntries(extra.map(k => [k, next[k]])), null, 2);
          out += raw.slice(offset, token.index).trimEnd() + (Object.keys(before).length ? "," : "") + additions.slice(1, -1);
          offset = token.index;
        }
      }
    }
    if (word === "{" || word === "[") depth++;
    if (word === "}" || word === "]") depth--;
  }
  out += raw.slice(offset);
  if (JSON.stringify(JSON.parse(out)) !== JSON.stringify(next)) throw new Error(`Couldn't safely update ${file}. Crew left it alone.`);
  writeFileSync(file, out);
}
