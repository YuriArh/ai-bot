import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./src/test-setup.ts"],
    // The webhook tests share one database and empty it between tests.
    fileParallelism: false,
  },
});
