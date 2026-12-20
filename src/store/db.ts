import { createClient, type Client } from "@libsql/client";
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureHome } from "../config.js";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "migrations");

export async function openDb(opts: { migrate?: boolean; lockWaitMs?: number } = {}): Promise<Client> {
  const file = join(ensureHome(), "muninn.db");
  const existed = existsSync(file);
  const db = createClient({ url: `file:${file}` });
  await db.execute("PRAGMA journal_mode=WAL");
  await db.execute(`PRAGMA busy_timeout=${opts.lockWaitMs ?? 5000}`);
  if (opts.migrate !== false) await migrate(db, file, existed);
  return db;
}

const versionOf = async (db: Pick<Client, "execute">) => {
  const hasMeta = (await db.execute("SELECT 1 FROM sqlite_master WHERE name='meta'")).rows.length > 0;
  return hasMeta ? Number((await db.execute("SELECT value FROM meta WHERE key='schema_version'")).rows[0]?.value ?? 0) : 0;
};

/**
 * Brings the database up to date. Several Crew processes (the page, the scan, agents' hooks) can start at once after an
 * update, so the changes are applied under one write lock, and the version is read again once the lock is held: a
 * process that waited finds the work done instead of failing with "already exists".
 */
async function migrate(db: Client, file: string, existed: boolean) {
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  const before = await versionOf(db);
  if (!files.some((f) => Number.parseInt(f, 10) > before)) return;
  if (existed && before > 0) copyFileSync(file, `${file}.bak-v${before}`);
  const tx = await db.transaction("write");
  try {
    const current = await versionOf(tx);
    for (const f of files.filter((f) => Number.parseInt(f, 10) > current)) {
      await tx.executeMultiple(readFileSync(join(migrationsDir, f), "utf8"));
      await tx.execute({ sql: "INSERT OR REPLACE INTO meta (key,value) VALUES ('schema_version',?)", args: [String(Number.parseInt(f, 10))] });
    }
    await tx.commit();
  } catch (e) {
    await tx.rollback().catch(() => {});
    throw e;
  } finally { tx.close(); }
}
