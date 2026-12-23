import { EMBEDDING_DIMENSIONS } from "@ai-chat/domain";
import { describe, expect, it } from "vitest";
import { EMBEDDING_MODEL, embedder } from "./embedder.ts";

function fakeOpenRouter(vectors: number[][]) {
  const bodies: Record<string, unknown>[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({
      object: "list",
      model: EMBEDDING_MODEL,
      data: vectors.map((embedding, index) => ({ object: "embedding", embedding, index })),
      usage: { prompt_tokens: 12, total_tokens: 12, cost: 0.00000012 },
    });
  };
  return { fetch, bodies };
}

const vector = (x: number) => new Array<number>(EMBEDDING_DIMENSIONS).fill(x);

describe("the embedder over OpenRouter", () => {
  it("asks only private providers and returns one vector per text with the price", async () => {
    const api = fakeOpenRouter([vector(0.1), vector(0.2)]);
    const r = await embedder({ apiKey: "k", fetch: api.fetch }).embed(["раз", "два"]);
    expect(r.vectors).toEqual([vector(0.1), vector(0.2)]);
    expect(r.usage).toMatchObject({ model: EMBEDDING_MODEL, inputTokens: 12, costUsd: 0.00000012 });
    expect(api.bodies[0]).toMatchObject({
      model: EMBEDDING_MODEL,
      input: ["раз", "два"],
      provider: { data_collection: "deny", zdr: true, require_parameters: true },
    });
  });

  it("refuses vectors of another size, which the columns could not hold", async () => {
    const api = fakeOpenRouter([[0.1, 0.2]]);
    await expect(embedder({ apiKey: "k", fetch: api.fetch }).embed(["раз"])).rejects.toThrow();
  });
});
