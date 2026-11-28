import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createStructuredClient } from "./structured";

/**
 * Runs our client through the real AI SDK `generateText` (only the model is mocked), so the
 * SDK's own prompt validation applies. Unit tests that mock `generateText` cannot catch a
 * request shape the SDK rejects; this test exists because one slipped through that way.
 */
function mockModel(json: unknown) {
  return new MockLanguageModelV4({
    modelId: "mock-model",
    doGenerate: async () => ({
      content: [{ type: "text" as const, text: JSON.stringify(json) }],
      finishReason: { unified: "stop" as const, raw: undefined },
      usage: {
        inputTokens: { total: 120, noCache: 20, cacheRead: 100, cacheWrite: 0 },
        outputTokens: { total: 9, text: 9, reasoning: 0 },
      },
      warnings: [],
    }),
  });
}

const client = (model: MockLanguageModelV4) =>
  createStructuredClient({
    provider: "anthropic",
    models: ["mock-model"],
    languageModel: () => model,
    providerOptions: () => ({}),
    embed: async () => [],
  });

describe("structured client through the real AI SDK", () => {
  it("sends instructions, a cacheable prefix and the prompt in a shape the SDK accepts", async () => {
    const model = mockModel({ ok: true });
    const result = await client(model).generateObject({
      system: "rules",
      cachePrefix: "<trace>…</trace>",
      prompt: "checks",
      schema: z.object({ ok: z.boolean() }),
      task: "judge_check",
    });

    expect(result.output).toEqual({ ok: true });
    expect(result.usage.cachedInputTokens).toBe(100);
    const [system, user] = model.doGenerateCalls[0]?.prompt ?? [];
    expect(system).toMatchObject({ role: "system", content: "rules" });
    expect(system?.providerOptions).toEqual({ anthropic: { cacheControl: { type: "ephemeral" } } });
    expect(user?.role).toBe("user");
    expect(user?.content).toEqual([
      expect.objectContaining({
        type: "text",
        text: "<trace>…</trace>",
        providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
      }),
      expect.objectContaining({ type: "text", text: "checks" }),
    ]);
  });

  it("works without a prefix and with a corrective retry", async () => {
    const model = mockModel({ ok: false });
    const result = await client(model).generateObject({
      system: "rules",
      prompt: "checks",
      schema: z.object({ ok: z.boolean() }),
      task: "judge_check",
      correction: { previousOutput: { ok: true }, problems: ["step [9] does not exist"] },
    });
    expect(result.output).toEqual({ ok: false });
    expect(model.doGenerateCalls[0]?.prompt.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
  });
});
