// Test 1, the lint half: only packages/db may reach the driver, Drizzle or the schema, only
// packages/llm may reach the AI SDK and OpenRouter, and @ai-chat/db exports no raw database handle.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as db from "./index.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const biome = `${root}node_modules/.bin/biome`;

/** Lints a one-line file at `dir` and says whether the import restriction fired. */
function restricted(dir: string, importLine: string): boolean {
  const file = `${root}${dir}/zz_boundary_probe_${process.pid}.ts`;
  writeFileSync(file, `${importLine}\nconsole.log(1);\n`);
  try {
    execFileSync(biome, ["lint", file], { cwd: root, stdio: "pipe" });
    return false;
  } catch (e) {
    // Biome prints diagnostics to stderr.
    const { stdout, stderr } = e as { stdout?: Buffer; stderr?: Buffer };
    return `${stdout ?? ""}${stderr ?? ""}`.includes("noRestrictedImports");
  } finally {
    rmSync(file, { force: true });
  }
}

describe("database boundary", () => {
  const forbidden = [
    'import { sql } from "drizzle-orm";',
    'import { pgTable } from "drizzle-orm/pg-core";',
    'import postgres from "postgres";',
    'import { groups } from "../../db/src/schema.ts";',
  ];

  it("blocks the driver, Drizzle and the schema outside packages/db", () => {
    for (const dir of ["apps/server/src", "packages/domain/src/ingest"]) {
      for (const line of forbidden) expect(restricted(dir, line), `${dir}: ${line}`).toBe(true);
    }
  });

  it("allows them inside packages/db", () => {
    for (const line of forbidden) {
      expect(restricted("packages/db/src", line), line).toBe(false);
    }
  });

  it("exports only what the server needs, no query handle", () => {
    // createAnalytics gives the `sql` tool's runner, which takes a group and a query, nothing else.
    expect(Object.keys(db).sort()).toEqual(["createAnalytics", "createDb"]);
  });
});

describe("model boundary", () => {
  const forbidden = [
    'import { generateText } from "ai";',
    'import { createOpenRouter } from "@openrouter/ai-sdk-provider";',
    'import { openRouter } from "../../llm/src/openrouter.ts";',
  ];

  it("blocks the AI SDK and OpenRouter outside packages/llm, packages/db included", () => {
    for (const dir of ["apps/server/src", "packages/domain/src/labeling", "packages/db/src"]) {
      for (const line of forbidden) expect(restricted(dir, line), `${dir}: ${line}`).toBe(true);
    }
  });

  it("allows them inside packages/llm, and keeps the database out of it", () => {
    for (const line of forbidden.slice(0, 2)) {
      expect(restricted("packages/llm/src", line), line).toBe(false);
    }
    expect(restricted("packages/llm/src", 'import postgres from "postgres";')).toBe(true);
  });
});
