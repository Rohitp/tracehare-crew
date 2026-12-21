import { createClient, type Client } from "@libsql/client";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureHome } from "../config.js";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "migrations");

export async function openDb(opts: { migrate?: boolean; lockWaitMs?: number } = {}): Promise<Client> {
  const file = join(ensureHome(), "muninn.db");
  const existed = existsSync(file);
  // The client keeps several connections, so the lock wait is set here: a PRAGMA would reach only one of them.
  const db = createClient({ url: `file:${file}`, timeout: opts.lockWaitMs ?? 5000 });
  await db.execute("PRAGMA journal_mode=WAL");
  if (opts.migrate !== false) await migrate(db, file, existed);
  return db;
}

const versionOf = async (db: Pick<Client, "execute">) => {
  const hasMeta = (await db.execute("SELECT 1 FROM sqlite_master WHERE name='meta'")).rows.length > 0;
  return hasMeta ? Number((await db.execute("SELECT value FROM meta WHERE key='schema_version'")).rows[0]?.value ?? 0) : 0;
};

/** How many of the backups made before database updates are kept. */
const KEEP_BACKUPS = 2;

/**
 * Copies one file. On a Mac, cp -c makes an instant copy that shares the original's disk space until one of them
 * changes. (Node's own COPYFILE_FICLONE doesn't do this on macOS: it makes a full copy.)
 */
function copy(file: string, to: string) {
  if (process.platform === "darwin") try { execFileSync("/bin/cp", ["-c", file, to], { stdio: "ignore" }); return; } catch { /* a disk that can't: copy it in full */ }
  copyFileSync(file, to);
}

/**
 * Copies the database before an update, with the -wal file that holds its newest changes. Call it while holding the
 * write lock, so nothing is written between the two copies.
 */
export function backUp(file: string, to: string) {
  for (const end of ["-wal", "-shm"]) rmSync(to + end, { force: true });
  copy(file, to);
  if (existsSync(`${file}-wal`) && statSync(`${file}-wal`).size) copy(`${file}-wal`, `${to}-wal`);
}

/** Deletes all but the newest backups made before updates (.bak-vN). Backups with any other name are left alone. */
export function pruneBackups(file: string, keep = KEEP_BACKUPS) {
  const dir = dirname(file), start = `${basename(file)}.bak-v`;
  const versionIn = (f: string) => (f.startsWith(start) ? /^(\d+)(-wal|-shm)?$/.exec(f.slice(start.length))?.[1] : undefined);
  const all = readdirSync(dir).flatMap((f) => { const v = versionIn(f); return v ? [{ f, v: Number(v) }] : []; });
  const kept = new Set([...new Set(all.map((x) => x.v))].sort((a, b) => b - a).slice(0, keep));
  for (const x of all) if (!kept.has(x.v)) rmSync(join(dir, x.f), { force: true });
}

/**
 * Gives disk space back. Deleting data only marks its space as free inside the file, so once most of a file is free it
 * is rewritten without it. Another process using the database can make this fail; the next scan tries again.
 */
export async function compact(db: Client, minFreeBytes = 20_000_000): Promise<boolean> {
  const n = async (name: string) => Number(Object.values((await db.execute(`PRAGMA ${name}`)).rows[0] ?? {})[0] ?? 0);
  const [size, pages, free] = [await n("page_size"), await n("page_count"), await n("freelist_count")];
  if (free * size < minFreeBytes || free < pages / 4) return false;
  await db.execute("VACUUM");
  await db.execute("PRAGMA wal_checkpoint(TRUNCATE)");
  return true;
}

/**
 * Brings the database up to date. Several Crew processes (the page, the scan, agents' hooks) can start at once after an
 * update, so the changes are applied under one write lock, and the version is read again once the lock is held: a
 * process that waited finds the work done instead of failing with "already exists".
 */
async function migrate(db: Client, file: string, existed: boolean) {
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  const before = await versionOf(db);
  if (!files.some((f) => Number.parseInt(f, 10) > before)) return;
  const tx = await db.transaction("write");
  try {
    const current = await versionOf(tx);
    // Copied under the lock: a process that waited for another one's update must not replace the backup with updated data.
    if (existed && current > 0 && files.some((f) => Number.parseInt(f, 10) > current)) backUp(file, `${file}.bak-v${current}`);
    for (const f of files.filter((f) => Number.parseInt(f, 10) > current)) {
      await tx.executeMultiple(readFileSync(join(migrationsDir, f), "utf8"));
      await tx.execute({ sql: "INSERT OR REPLACE INTO meta (key,value) VALUES ('schema_version',?)", args: [String(Number.parseInt(f, 10))] });
    }
    await tx.commit();
  } catch (e) {
    await tx.rollback().catch(() => {});
    throw e;
  } finally { tx.close(); }
  try { pruneBackups(file); } catch { /* old backups only take space */ }
}
