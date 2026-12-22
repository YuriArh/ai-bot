// pnpm label:compare <export folder> [--go] [--models a,b,c] [--days 14]
// Without --go: an estimate of the price, and nothing is sent. With --go (the owner's «го»): the
// last days of the export are labeled by each model in a scratch database, and compare.html is
// written next to the export.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openLabDb } from "@ai-chat/db/lab";
import { ingestUpdate, LABELING_PROMPT_VERSION, labelNextWindow } from "@ai-chat/domain";
import { loadConfig } from "@ai-chat/env";
import { labelingModel, type ReasoningEffort } from "@ai-chat/llm";
import { estimate, parsePrices } from "./estimate.ts";
import { type ModelRun, renderCompare } from "./report.ts";
import {
  botApiChatId,
  lastDays,
  readExport,
  sentAt,
  talk,
  toUpdates,
  voiceShare,
} from "./telegram-export.ts";

// The candidates of D54: each has a zero-data-retention endpoint with structured output on
// OpenRouter (checked 2026-12-21).
// Reasoning is paid and shares the output limit, so it is set per model from what a run showed.
// Haiku reasons by default and labels badly without it (second run: 2 windows of 7 with "none").
// DeepSeek labels all windows with none. GLM cannot turn reasoning off ("low" is its least); at
// its default it spent the whole limit thinking and answered nothing. A model named with
// --models runs at its own default.
const CANDIDATES: { model: string; reasoning?: ReasoningEffort }[] = [
  { model: "anthropic/claude-haiku-5.5" },
  { model: "deepseek/deepseek-v4.1-flash", reasoning: "none" },
  { model: "z-ai/glm-5.3-flash", reasoning: "low" },
];
const MODELS_URL = "https://openrouter.ai/api/v1/models";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    go: { type: "boolean", default: false },
    models: { type: "string" },
    days: { type: "string", default: "14" },
  },
});
const arg = positionals[0];
if (!arg)
  throw new Error("usage: pnpm label:compare <export folder> [--go] [--models a,b] [--days 14]");
// pnpm runs the script in this package; a relative path means the folder the owner typed it in.
const folder = resolve(process.env.INIT_CWD ?? process.cwd(), arg);
const candidates: { model: string; reasoning?: ReasoningEffort }[] = values.models
  ? values.models.split(",").map((m) => ({ model: m.trim() }))
  : CANDIDATES;
const models = candidates.map((c) => c.model);
const effortOf = (model: string) => candidates.find((c) => c.model === model)?.reasoning;
const days = Number(values.days);
if (!Number.isInteger(days) || days < 1) throw new Error("--days must be a whole number of days");

const e = readExport(folder);
const messages = lastDays(talk(e), days);
const firstMessage = messages[0];
const lastMessage = messages.at(-1);
if (!firstMessage || !lastMessage) throw new Error("no messages in that period");

const prices = parsePrices(await (await fetch(MODELS_URL)).json());
const est = estimate(messages, models, prices);
console.log(
  `«${e.name}», last ${days} days: ${est.messages} messages with text, ${est.windows} windows,` +
    ` ~${est.inputTokens.toLocaleString("en")} input and up to ${est.outputTokens.toLocaleString("en")} output tokens per model`,
);
for (const m of est.perModel) {
  const effort = effortOf(m.model);
  console.log(
    `  ${m.model}: ${m.usd === null ? "not on OpenRouter" : `~$${m.usd.toFixed(3)}`}` +
      (effort ? `, reasoning ${effort}` : ""),
  );
}
const unknown = est.perModel.filter((m) => m.usd === null);
if (unknown.length > 0)
  throw new Error(`unknown models: ${unknown.map((m) => m.model).join(", ")}`);
const total = est.perModel.reduce((sum, m) => sum + (m.usd ?? 0), 0);
console.log(
  `  total ~$${total.toFixed(3)} (one call per window; a failed window is not asked again)`,
);
if (!values.go) {
  console.log("Nothing was sent. To run it: pnpm label:compare <folder> --go");
  process.exit(0);
}

const apiKey = loadConfig().OPENROUTER_API_KEY;
if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
const lab = await openLabDb();
// Each model labels its own copy of the chat, under a chat id fixed by the model's place in the
// list, so a later run finds and replaces only the models it runs; the others' results stay.
const known = [...new Set([...CANDIDATES.map((c) => c.model), ...models])];
const chatIdOf = (model: string) =>
  botApiChatId(e) - (known.indexOf(model) + 1) * 1_000_000_000_000;
const runs: ModelRun[] = [];
try {
  for (const model of models) {
    const previous = await lab.groupOfChat(chatIdOf(model));
    if (previous) await lab.dropGroup(previous);
    const addedAt = new Date();
    let groupId: Parameters<typeof lab.report>[0] | undefined;
    for (const u of toUpdates(e, messages, addedAt, chatIdOf(model))) {
      const r = await ingestUpdate(lab.system, u, addedAt);
      if (r.kind === "joined") groupId = r.groupId;
    }
    if (!groupId) throw new Error("the export replay did not create a group");
    const reasoning = effortOf(model);
    const llm = labelingModel({ apiKey, model, ...(reasoning && { reasoning }) });
    for (;;) {
      const r = await labelNextWindow(lab.labeling, llm, () => new Date());
      if (r.kind === "idle") break;
      console.log(
        `  ${model}: ${r.kind}${r.kind === "failed" ? ` (${r.error.slice(0, 200)})` : ""}`,
      );
    }
    // A removed group is not labeled again, so a later model never retries this one's windows.
    await lab.system.markRemoved(groupId, new Date());
  }
  for (const model of known) {
    const groupId = await lab.groupOfChat(chatIdOf(model));
    if (!groupId) continue;
    const report = await lab.report(groupId);
    runs.push({ model, seconds: report.seconds, report, rerun: models.includes(model) });
  }
} finally {
  await lab.close();
}

const out = join(folder, "compare.html");
writeFileSync(
  out,
  renderCompare({
    chat: e.name,
    from: sentAt(firstMessage),
    to: sentAt(lastMessage),
    messages: est.messages,
    voiceShare: voiceShare(messages),
    promptVersion: LABELING_PROMPT_VERSION,
    runs,
  }),
);
console.log(`Written: ${out}`);
