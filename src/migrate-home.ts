import { randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { crewEnv, homePaths } from "./config.js";
import { takeLock } from "./commands/auto.js";
import { migrateSchedule } from "./commands/schedule.js";

async function backup(folder: string) {
  const file = join(folder, "muninn.db");
  if (!existsSync(file)) return;
  const tmp = join(folder, `.crew-${randomUUID()}.tmp`);
  const { createClient } = await import("@libsql/client");
  const db = createClient({ url: pathToFileURL(file).href });
  try {
    // Include committed WAL pages even when another client still has the database open.
    await db.execute({ sql: "VACUUM INTO ?", args: [tmp] });
    for (let n = 1; ; n++) {
      const name = "muninn.db.bak-before-crew-rename" + (n === 1 ? "" : "-" + n);
      const dest = join(folder, name);
      // Reserve the name exclusively so rename can only replace our own placeholder.
      try { closeSync(openSync(dest, "wx", 0o600)); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") continue; throw e; }
      renameSync(tmp, dest);
      return name;
    }
  } finally { db.close(); rmSync(tmp, { force: true }); }
}

export async function migrateHome() {
  if (crewEnv("HOME") !== undefined) return;
  const { old, current } = homePaths();
  const previous = lstatSync(old, { throwIfNoEntry: false });
  if (existsSync(current)) {
    if (previous?.isDirectory()) console.error("Both ~/.muninn and ~/.tracehare-crew exist. Tracehare Crew uses ~/.tracehare-crew and leaves ~/.muninn alone.");
    else if (!previous) symlinkSync(current, old, "dir");
  } else if (previous?.isDirectory()) {
    if (!takeLock(Date.now(), join(old, "auto.lock"))) return;
    let folder = old;
    try {
      const copy = await backup(old);
      if (lstatSync(current, { throwIfNoEntry: false })) return;
      renameSync(old, current);
      folder = current;
      symlinkSync(current, old, "dir");
      console.error(`Tracehare Crew moved ~/.muninn to ~/.tracehare-crew. ${copy ? "Backup at ~/.tracehare-crew/" + copy + "." : "There was no database to back up."} ~/.muninn now points to ~/.tracehare-crew.`);
    } catch (e) {
      console.error(`Tracehare Crew couldn't finish moving your data. Using ${folder}. ${String(e)}`);
      return;
    } finally { rmSync(join(folder, "auto.lock"), { force: true }); }
  }
  migrateSchedule();
}
