// pnpm export:import <export folder>: replays a Telegram Desktop JSON export of one chat into the
// local development database, through the ingestion code. The group is added at its first message,
// so it is asleep (D47) and the labeling timer leaves it alone until someone asks it something.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createDb } from "@ai-chat/db";
import { ingestUpdate } from "@ai-chat/domain";
import { loadConfig } from "@ai-chat/env";
import { ChatExport, sentAt, talk, toUpdates } from "./telegram-export.ts";

const arg = process.argv[2];
if (!arg) throw new Error("usage: pnpm export:import <export folder>");
// pnpm runs the script in this package; a relative path means the folder the owner typed it in.
const folder = resolve(process.env.INIT_CWD ?? process.cwd(), arg);
const url = loadConfig().DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost"].includes(host)) throw new Error("only a local database is filled");

const e = ChatExport.parse(JSON.parse(readFileSync(join(folder, "result.json"), "utf8")));
const messages = talk(e);
const first = messages[0];
if (!first) throw new Error("the export has no messages");

const db = createDb(url);
const counts = new Map<string, number>();
try {
  for (const u of toUpdates(e, messages, sentAt(first))) {
    const r = await ingestUpdate(db.system, u, sentAt(first));
    const key = r.kind === "skipped" ? `skipped:${r.reason}` : r.kind;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
} finally {
  await db.close();
}
console.log(`«${e.name}»: ${messages.length} messages in the export`);
for (const [kind, n] of counts) console.log(`  ${kind}: ${n}`);
