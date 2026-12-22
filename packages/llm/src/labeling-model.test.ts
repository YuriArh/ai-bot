import { describe, expect, it } from "vitest";
import { labelingModel } from "./labeling-model.ts";

const answer = { topics: [], cards: [], updates: [] };

function fakeOpenRouter(content: string, finish = "stop") {
  const bodies: Record<string, unknown>[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({
      id: "gen-1",
      model: "vendor/model-a",
      created: 0,
      choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content } }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0004 },
    });
  };
  return { fetch, bodies };
}

describe("the labeling model over OpenRouter", () => {
  it("asks only private providers that honour the strict schema", async () => {
    const api = fakeOpenRouter(JSON.stringify(answer));
    const model = labelingModel({ apiKey: "k", model: "vendor/model-a", fetch: api.fetch });
    const r = await model.ask({ instructions: "i", prompt: "p" });
    expect(r.output).toEqual(answer);
    expect(r.usage).toMatchObject({
      model: "vendor/model-a",
      inputTokens: 100,
      outputTokens: 20,
      costUsd: 0.0004,
    });
    const body = api.bodies[0];
    expect(body?.provider).toEqual({
      data_collection: "deny",
      zdr: true,
      require_parameters: true,
    });
    // Reasoning shares the output limit: unbounded, it used all of it and left no answer.
    expect(body?.reasoning).toEqual({ effort: "low", exclude: true });
    expect(body?.response_format).toMatchObject({
      type: "json_schema",
      json_schema: { strict: true },
    });
  });

  it("returns an answer that misses the schema as it came, for the labeling check to reject", async () => {
    const api = fakeOpenRouter('{"topics": "oops"}');
    const model = labelingModel({ apiKey: "k", model: "vendor/model-a", fetch: api.fetch });
    const r = await model.ask({ instructions: "i", prompt: "p" });
    expect(r.output).toEqual({ topics: "oops" });
    expect(r.usage).toMatchObject({ inputTokens: 100, costUsd: 0.0004 });
  });

  it("keeps the price of a call cut off before any answer (a model that spent its tokens thinking)", async () => {
    const api = fakeOpenRouter("", "length");
    const model = labelingModel({ apiKey: "k", model: "vendor/model-a", fetch: api.fetch });
    const r = await model.ask({ instructions: "i", prompt: "p" });
    expect(r.output).toBeUndefined();
    expect(r.usage).toMatchObject({ outputTokens: 20, costUsd: 0.0004 });
  });
});
