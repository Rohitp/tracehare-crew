import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { parseLines, piece } from "../src/logs/types.js";
import { backUp } from "../src/store/db.js";

const dir = mkdtempSync(join(tmpdir(), "crew-logs-"));
const file = (name: string, body: string | Buffer) => { const f = join(dir, name); writeFileSync(f, body); return f; };

it("reads lines longer than a chunk, characters split across chunks, blank lines and an unfinished last line", () => {
  const records = [{ a: "x".repeat(65_530) + "é🐇" }, { b: "é🐇".repeat(60_000) }, { c: 1 }, ...Array.from({ length: 3000 }, (_, i) => ({ i, t: "🐇".repeat(i % 40) }))];
  const body = records.map((r) => JSON.stringify(r)).join("\n\n") + '\nnot json\n{"still":"being wri';
  expect([...parseLines(file("a.jsonl", body))]).toEqual(records);
  expect([...parseLines(file("a.jsonl.gz", gzipSync(body)))]).toEqual(records);
  expect([...parseLines(file("end.jsonl", '{"last":true}'))]).toEqual([{ last: true }]);
  expect([...parseLines(file("empty.jsonl", ""))]).toEqual([]);
});

it("cuts a piece exactly as slice does, even through the middle of an emoji", () => {
  const t = "start 🐇🐇 end";
  for (let n = 1; n <= t.length; n++) { expect(piece(t, 0, n)).toBe(t.slice(0, n)); expect(piece(t, -n)).toBe(t.slice(-n)); }
});

it("doesn't keep a whole output in memory for the sake of its last characters", () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  gc();
  const before = process.memoryUsage().heapUsed;
  const kept = Array.from({ length: 40 }, (_, i) => piece(JSON.parse(JSON.stringify(String(i) + "y".repeat(2_000_000))), -2000));
  gc();
  expect(process.memoryUsage().heapUsed - before).toBeLessThan(20_000_000); // the originals are 80 MB
  expect(kept).toHaveLength(40);
});

it("backs up a file whole, replacing an older backup", () => {
  const from = file("db", "new contents"), to = file("db.bak", "older, longer contents");
  backUp(from, to);
  expect(readFileSync(to, "utf8")).toBe("new contents");
});
