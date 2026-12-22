import type { LabQuote, LabReport } from "@ai-chat/db/lab";

// compare.html: the candidate models' labeling of the same messages, side by side, for the owner
// to pick one by eye (D36, D54). One self-contained file, no scripts, no network.

export type ModelRun = {
  model: string;
  seconds: number;
  report: LabReport;
  /** Labeled in this run; false: kept from an earlier run. */
  rerun: boolean;
};

export type CompareInput = {
  chat: string;
  from: Date;
  to: Date;
  messages: number;
  voiceShare: number;
  promptVersion: string;
  runs: ModelRun[];
};

const CARD_LABELS: Record<string, string> = {
  decision: "Решение",
  task: "Задача",
  dispute: "Спор",
  fact: "Факт",
  open_question: "Открытый вопрос",
};

const esc = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const day = (d: Date) => d.toISOString().slice(0, 10);
const time = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
const usd = (n: number) => `$${n.toFixed(n < 0.01 ? 4 : 3)}`;

function quotes(list: LabQuote[]): string {
  return list
    .map(
      (q) =>
        `<blockquote><b>${esc(q.author)}</b> <small>${esc(time(q.sentAt))}</small><br>${esc(q.text)}</blockquote>`,
    )
    .join("");
}

function column(run: ModelRun): string {
  const { report } = run;
  const sections = new Map<string, LabReport["topics"]>();
  for (const t of report.topics) sections.set(t.section, [...(sections.get(t.section) ?? []), t]);
  const body = [...sections]
    .map(([section, topics]) => {
      const items = topics
        .map((t) => {
          const cards = report.cards
            .filter((c) => c.topicId === t.id)
            .map((c) => {
              const extra = [
                c.due && `срок ${c.due}`,
                c.sharpness && `резкость ${c.sharpness}`,
                c.taskStatus === "done" && "выполнена",
                c.replaced && "заменено",
              ].filter(Boolean);
              return `<div class="card ${esc(c.type)}"><span class="tag">${esc(CARD_LABELS[c.type] ?? c.type)}</span>${extra.length ? ` <small>${esc(extra.join(", "))}</small>` : ""}<p>${esc(c.summary)}</p><details><summary>${c.quotes.length} сообщ.</summary>${quotes(c.quotes)}</details></div>`;
            })
            .join("");
          return `<article><h4>${esc(t.title)}</h4><p>${esc(t.summary)}</p>${t.entities.length ? `<p class="entities">${t.entities.map(esc).join(" · ")}</p>` : ""}${cards}<details><summary>${t.messages.length} сообщений темы</summary>${quotes(t.messages)}</details></article>`;
        })
        .join("");
      return `<section><h3>${esc(section)}</h3>${items}</section>`;
    })
    .join("");
  return `<div class="col"><h2>${esc(run.model)}</h2>${body || "<p>Ничего не размечено.</p>"}</div>`;
}

function summaryRow(run: ModelRun): string {
  const r = run.report;
  const byType = Object.keys(CARD_LABELS)
    .map((type) => r.cards.filter((c) => c.type === type).length)
    .join(" / ");
  return `<tr><td>${esc(run.model)}</td><td>${r.windows.done} / ${r.windows.failed}</td><td>${r.topics.length}</td><td>${new Set(r.topics.map((t) => t.section)).size}</td><td>${r.cards.length} <small>(${byType})</small></td><td>${usd(r.usage.costUsd)}</td><td>${r.usage.inputTokens.toLocaleString("ru")} / ${r.usage.outputTokens.toLocaleString("ru")} / ${r.usage.cachedTokens.toLocaleString("ru")}</td><td>${Math.round(run.seconds)} с${run.rerun ? "" : " <small>(прошлый прогон)</small>"}</td></tr>`;
}

export function renderCompare(input: CompareInput): string {
  const errors = input.runs
    .filter((r) => r.report.windows.errors.length > 0)
    .map(
      (r) =>
        `<li><b>${esc(r.model)}</b>: ${r.report.windows.errors.map((e) => esc(e.slice(0, 300))).join("; ")}</li>`,
    )
    .join("");
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><title>Сравнение моделей разметки: ${esc(input.chat)}</title>
<style>
body{font:14px/1.45 system-ui,sans-serif;margin:24px;color:#1d1d1f;background:#fafafa}
table{border-collapse:collapse;margin:12px 0}td,th{border:1px solid #ddd;padding:6px 10px;text-align:left;background:#fff}
.cols{display:grid;grid-template-columns:repeat(${input.runs.length},minmax(320px,1fr));gap:16px;align-items:start}
.col{background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px}
h3{margin:16px 0 6px;border-bottom:1px solid #eee}article{margin:10px 0 14px}h4{margin:4px 0}
.entities{color:#666;font-size:12px}.card{border-left:3px solid #999;padding:4px 8px;margin:6px 0;background:#f6f6f6}
.card p{margin:2px 0}.tag{font-weight:600}.decision{border-color:#2a7}.task{border-color:#27c}.dispute{border-color:#c33}
.fact{border-color:#888}.open_question{border-color:#c80}blockquote{margin:4px 0;padding:4px 8px;background:#fff;border:1px solid #eee}
small{color:#777}
</style></head><body>
<h1>Сравнение моделей разметки</h1>
<p>Чат «${esc(input.chat)}», ${day(input.from)} — ${day(input.to)}: ${input.messages} сообщений с текстом. Голосовых и видео-кружков: ${Math.round(input.voiceShare * 100)}% (разметка их не видит). Промпт: ${esc(input.promptVersion)}. Время — UTC.</p>
<table><tr><th>Модель</th><th>Окна: готово / сбой</th><th>Темы</th><th>Разделы</th><th>Карточки <small>(решения / задачи / споры / факты / вопросы)</small></th><th>Цена</th><th>Токены: вход / выход / из кэша</th><th>Время</th></tr>
${input.runs.map(summaryRow).join("\n")}
</table>
${errors ? `<h2>Сбои окон</h2><ul>${errors}</ul>` : ""}
<div class="cols">${input.runs.map(column).join("")}</div>
</body></html>
`;
}
