import { afterEach, expect, it, vi } from "vitest";
import { createClient } from "@libsql/client";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compact, openDb, pruneBackups } from "../src/store/db.js";
import { tmp, useHome } from "./helpers.js";

afterEach(() => vi.unstubAllEnvs());

it("backs up the newest changes too, keeps two backups, and leaves other copies alone", async () => {
  const home = useHome(), file = join(home, "muninn.db");
  const db = await openDb();
  // Pretend the last update hasn't happened yet. The open connection keeps these changes in the -wal file.
  await db.execute("UPDATE meta SET value='39' WHERE key='schema_version'");
  await db.executeMultiple("DROP TABLE settled; DROP TABLE settled_told; DROP TABLE checks_closed;");
  await db.execute("INSERT INTO meta (key,value) VALUES ('written','just now')");
  expect(statSync(`${file}-wal`).size).toBeGreaterThan(0);
  for (const f of ["v9", "v37", "v37-wal", "v38", "before-tidy"]) writeFileSync(`${file}.bak-${f}`, "old");
  const updated = await openDb();
  expect((await updated.execute("SELECT value FROM meta WHERE key='schema_version'")).rows[0]?.value).not.toBe("39");
  const left = readdirSync(home).filter((f) => f.includes(".bak-") && !/-(wal|shm)$/.test(f)).sort();
  expect(left).toEqual(["muninn.db.bak-before-tidy", "muninn.db.bak-v38", "muninn.db.bak-v39"]);
  expect(existsSync(`${file}.bak-v37-wal`)).toBe(false);
  const backup = createClient({ url: `file:${file}.bak-v39` });
  expect((await backup.execute("SELECT key,value FROM meta WHERE key IN ('schema_version','written') ORDER BY key")).rows.map((r) => r.value)).toEqual(["39", "just now"]);
  backup.close(); updated.close(); db.close();
});

it("orders backups by number, not by name", () => {
  const dir = tmp(), file = join(dir, "muninn.db");
  for (const v of [8, 9, 10, 100]) writeFileSync(`${file}.bak-v${v}`, "x");
  pruneBackups(file);
  expect(readdirSync(dir).sort()).toEqual(["muninn.db.bak-v10", "muninn.db.bak-v100"]);
});

it("gives space back once most of the file is free, and otherwise leaves it", async () => {
  const home = useHome(), db = await openDb();
  await db.execute("CREATE TABLE big (t TEXT)");
  await db.execute("INSERT INTO big SELECT hex(randomblob(500000)) FROM (SELECT 1 UNION SELECT 2 UNION SELECT 3)");
  expect(await compact(db, 1_000_000)).toBe(false);
  await db.execute("DROP TABLE big");
  expect(await compact(db)).toBe(false); // too little to be worth it
  expect(await compact(db, 1_000_000)).toBe(true);
  expect(statSync(join(home, "muninn.db")).size).toBeLessThan(2_000_000);
  db.close();
});

it("waits for a lock on every connection, not only the first", async () => {
  useHome(); const db = await openDb();
  const tx = await db.transaction("write");
  expect(Number(Object.values((await tx.execute("PRAGMA busy_timeout")).rows[0]!)[0])).toBe(5000);
  expect(Number(Object.values((await db.execute("PRAGMA busy_timeout")).rows[0]!)[0])).toBe(5000);
  await tx.rollback(); db.close();
});
