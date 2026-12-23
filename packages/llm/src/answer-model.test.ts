import { AnswerFailed } from "@ai-chat/domain";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { answerModel } from "./answer-model.ts";

type Reply = { content?: string; toolCall?: { name: string; args: unknown }; status?: number };

/** OpenRouter answering each request with the next reply. */
function fakeOpenRouter(replies: Reply[]) {
  const bodies: Record<string, unknown>[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    const r = replies[bodies.length - 1] ?? { content: "" };
    if (r.status)
      return Response.json({ error: { message: "down", code: r.status } }, { status: r.status });
    const message = r.toolCall
      ? {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: `call-${bodies.length}`,
              type: "function",
              function: { name: r.toolCall.name, arguments: JSON.stringify(r.toolCall.args) },
            },
          ],
        }
      : { role: "assistant", content: r.content };
    return Response.json({
      id: `gen-${bodies.length}`,
      model: "vendor/model-a",
      created: 0,
      choices: [{ index: 0, finish_reason: r.toolCall ? "tool_calls" : "stop", message }],
      usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cost: 0.001 },
    });
  };
  return { fetch, bodies };
}

const answer = { kind: "chat", text: "Берём у Сидорова.", sources: [2] };

describe("the answer model over OpenRouter", () => {
  it("runs the tools the model calls, then returns its answer and the usage of every step", async () => {
    const api = fakeOpenRouter([
      { toolCall: { name: "search", args: { query: "Сидоров" } } },
      { content: JSON.stringify(answer) },
    ]);
    const ran: unknown[] = [];
    const model = answerModel({ apiKey: "k", model: "vendor/model-a", fetch: api.fetch });
    const r = await model.run({
      instructions: "i",
      prompt: "p",
      maxToolCalls: 6,
      tools: [
        {
          name: "search",
          description: "d",
          input: z.object({ query: z.string() }),
          run: async (input) => {
            ran.push(input);
            return "found: 2";
          },
        },
      ],
    });
    expect(ran).toEqual([{ query: "Сидоров" }]);
    expect(r.output).toEqual(answer);
    expect(r.usage).toMatchObject({ inputTokens: 200, outputTokens: 20 });
    expect(r.usage.costUsd).toBeCloseTo(0.002);
    expect(api.bodies[0]?.provider).toEqual({
      data_collection: "deny",
      zdr: true,
      require_parameters: true,
    });
    // The tool's result went back to the model.
    expect(JSON.stringify(api.bodies[1]?.messages)).toContain("found: 2");
  });

  it("lets the last step answer only, without tools", async () => {
    const api = fakeOpenRouter([
      { toolCall: { name: "search", args: { query: "a" } } },
      { content: JSON.stringify(answer) },
    ]);
    const model = answerModel({ apiKey: "k", model: "vendor/model-a", fetch: api.fetch });
    await model.run({
      instructions: "i",
      prompt: "p",
      maxToolCalls: 1,
      tools: [
        {
          name: "search",
          description: "d",
          input: z.object({ query: z.string() }),
          run: async () => "x",
        },
      ],
    });
    expect(api.bodies[0]?.tool_choice).not.toBe("none");
    expect(api.bodies[1]?.tool_choice).toBe("none");
  });

  it("returns no output for an answer that misses the schema, with its usage", async () => {
    const api = fakeOpenRouter([{ content: '{"answer": "x"}' }]);
    const model = answerModel({ apiKey: "k", model: "vendor/model-a", fetch: api.fetch });
    const r = await model.run({ instructions: "i", prompt: "p", maxToolCalls: 6, tools: [] });
    expect(r.output).toBeUndefined();
    expect(r.usage.inputTokens).toBe(100);
  });

  it("keeps the usage of the steps before a failure", async () => {
    const api = fakeOpenRouter([
      { toolCall: { name: "search", args: { query: "a" } } },
      { status: 502 },
    ]);
    const model = answerModel({ apiKey: "k", model: "vendor/model-a", fetch: api.fetch });
    const failed = await model
      .run({
        instructions: "i",
        prompt: "p",
        maxToolCalls: 6,
        tools: [
          {
            name: "search",
            description: "d",
            input: z.object({ query: z.string() }),
            run: async () => "x",
          },
        ],
      })
      .catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(AnswerFailed);
    expect((failed as AnswerFailed).usage[0]).toMatchObject({ inputTokens: 100 });
    expect((failed as AnswerFailed).usage[0]?.costUsd).toBeCloseTo(0.001);
  });
});
