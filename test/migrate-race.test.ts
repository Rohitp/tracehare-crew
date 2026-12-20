import { afterEach, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../src/store/db.js";
import { useHome } from "./helpers.js";

afterEach(() => vi.unstubAllEnvs());
const built = join(process.cwd(), "dist", "store", "db.js");

// Separate processes, as in real use: the page, the scan and agents' hooks all open the database after an update.
it.skipIf(!existsSync(built))("lets several processes bring a new database up to date at once without 'already exists' errors", async () => {
  const home = useHome();
  const run = () => new Promise<{ code: number | null; err: string }>((ok) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e",
      `const { openDb } = await import(${JSON.stringify("file://" + built)}); (await openDb({ lockWaitMs: 20000 })).close();`],
      { env: { ...process.env, MUNINN_HOME: home } });
    let err = ""; p.stderr.on("data", (d) => { err += d; });
    p.on("exit", (code) => ok({ code, err }));
  });
  const results = await Promise.all(Array.from({ length: 4 }, run));
  for (const r of results) expect(r.err).toBe("");
  expect(results.map((r) => r.code)).toEqual([0, 0, 0, 0]);
  const db = await openDb();
  const version = Number((await db.execute("SELECT value FROM meta WHERE key='schema_version'")).rows[0]?.value);
  expect(version).toBeGreaterThan(30);
  db.close();
}, 60000);
