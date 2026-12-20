// Test 1, the lint half: only packages/core/src/db may reach the driver, Drizzle or the schema,
// and @ai-chat/core exports no raw database handle.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as core from "../index.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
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
    'import { groups } from "../db/schema.ts";',
  ];

  it("blocks the driver, Drizzle and the schema outside src/db", () => {
    for (const dir of ["apps/server/src", "packages/core/src/ingest"]) {
      for (const line of forbidden) expect(restricted(dir, line), `${dir}: ${line}`).toBe(true);
    }
  });

  it("allows them inside src/db", () => {
    for (const line of forbidden) {
      expect(restricted("packages/core/src/db", line), line).toBe(false);
    }
  });

  it("exports only what the server needs, no query handle", () => {
    expect(Object.keys(core).sort()).toEqual(
      ["createDb", "expiryCutoff", "ingestUpdate", "loadConfig"].sort(),
    );
  });
});
