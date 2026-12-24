import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./src/testing/setup.ts"],
    // The end-to-end tests share one database and empty it between tests.
    fileParallelism: false,
    // `pnpm coverage`: what the end-to-end tests reach, across the packages they run.
    coverage: {
      provider: "v8",
      allowExternal: true,
      include: ["src/**/*.ts", "../../packages/*/src/**/*.ts"],
      exclude: [
        "**/*.test.ts",
        "**/test-*.ts",
        "**/testing/**",
        "**/testing.ts",
        "**/*-cli.ts",
        "**/fixtures.ts",
        "**/lab.ts",
      ],
      reporter: ["text-summary", "html"],
    },
  },
});
