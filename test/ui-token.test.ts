import { afterEach, expect, it, vi } from "vitest";
import { statSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uiToken } from "../src/ui/server.js";
import { useHome } from "./helpers.js";

afterEach(() => vi.unstubAllEnvs());

it("keeps the page's access code between runs, readable only by you", () => {
  const home = useHome();
  const first = uiToken();
  expect(uiToken()).toBe(first);
  const file = join(home, "ui-token");
  expect(readFileSync(file, "utf8").trim()).toBe(first);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});

it("makes a new code when the saved one is damaged", () => {
  const home = useHome();
  writeFileSync(join(home, "ui-token"), "x");
  const made = uiToken();
  expect(made).toMatch(/^[\w-]{24,}$/);
  expect(uiToken()).toBe(made);
});
