import { describe, expect, it } from "vitest";
import { EMBEDDING_MODEL, embedder } from "./embedder.ts";

function fakeOpenRouter(vectors: number[][]) {
  const fetch: typeof globalThis.fetch = async () => {
    return Response.json({
      object: "list",
      model: EMBEDDING_MODEL,
      data: vectors.map((embedding, index) => ({ object: "embedding", embedding, index })),
      usage: { prompt_tokens: 12, total_tokens: 12, cost: 0.00000012 },
    });
  };
  return { fetch };
}

describe("the embedder over OpenRouter", () => {
  it("refuses vectors of another size, which the columns could not hold", async () => {
    const api = fakeOpenRouter([[0.1, 0.2]]);
    await expect(embedder({ apiKey: "k", fetch: api.fetch }).embed(["раз"])).rejects.toThrow();
  });
});
