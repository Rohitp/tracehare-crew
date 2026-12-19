import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { setupFiles: ["./test/isolate.ts"], include: ["test/**/*.test.ts"], pool: "forks", testTimeout: 20000 },
});
