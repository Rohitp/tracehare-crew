import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// An exported override must never redirect a test into an existing installation.
for (const key of Object.keys(process.env)) {
  if (/^(MUNINN|TRACEHARE_CREW)_/.test(key)) delete process.env[key];
}
const root = mkdtempSync(join(tmpdir(), "crew-home-"));
process.env.HOME = root;
process.env.MUNINN_LAUNCH_AGENTS = join(root, "LaunchAgents");
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "Test";
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "test@example.org";
afterAll(() => rmSync(root, { recursive: true, force: true }));
