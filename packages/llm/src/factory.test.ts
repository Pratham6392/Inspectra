import { embed, generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createLlmClient, type LlmEnv } from "./factory";
import { apiError, sdkUsage } from "./test-fixtures";

// Only our calls into the AI SDK are faked; the real provider factories still
// build their model objects, so we can see which provider each call targets.
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: vi.fn(),
  embed: vi.fn(),
}));

const generateTextMock = vi.mocked(generateText);
const embedMock = vi.mocked(embed);

const baseEnv: LlmEnv = {
  LLM_PROVIDER: "gemini",
  GOOGLE_GENERATIVE_AI_API_KEY: "google-test-key",
  JUDGE_MODEL: "gemini-3.5-flash",
  JUDGE_FALLBACK_MODEL: "gemini-3.5-flash-lite",
  JUDGE_SCREEN_MODEL: "",
  EMBEDDING_MODEL: "gemini-embedding-001",
  EMBEDDING_DIMENSIONS: 768,
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_MODEL: "claude-opus-5-5",
  ANTHROPIC_FALLBACK_MODEL: "claude-opus-5",
  ANTHROPIC_SCREEN_MODEL: "",
};

const schema = z.object({ ok: z.boolean() });

/** The fields of the first `generateText` call that the tests inspect. */
function callArgs(index = 0) {
  const args = generateTextMock.mock.calls[index]?.[0] as unknown as {
    model: { provider: string; modelId: string };
    providerOptions: Record<string, Record<string, unknown>>;
    temperature?: number;
    maxRetries: number;
  };
  return args;
}

function answer(modelId: string) {
  return {
    output: { ok: true },
    response: { modelId },
    usage: sdkUsage(50, 10, 4),
  } as unknown as Awaited<ReturnType<typeof generateText>>;
}

beforeEach(() => {
  generateTextMock.mockReset();
  embedMock.mockReset();
});

describe("createLlmClient", () => {
  it("defaults to Gemini with a named thinking level per task", async () => {
    const setup = createLlmClient(baseEnv);
    expect(setup.provider).toBe("gemini");
    if (!setup.llm) throw new Error("expected a client");
    expect(setup.llm.modelId).toBe("gemini-3.5-flash");

    generateTextMock.mockResolvedValue(answer("gemini-3.5-flash"));
    const result = await setup.llm.generateObject({
      system: "s",
      prompt: "p",
      schema,
      task: "group",
    });

    expect(result).toEqual({
      output: { ok: true },
      model: "gemini-3.5-flash",
      usage: { inputTokens: 50, outputTokens: 10, reasoningTokens: 4, cachedInputTokens: 0 },
    });
    const args = callArgs();
    expect(args.model.provider).toMatch(/google/);
    expect(args.providerOptions).toEqual({ google: { thinkingConfig: { thinkingLevel: "low" } } });
    expect(args.temperature).toBeUndefined();
    expect(args.maxRetries).toBe(0);
  });

  it("uses Anthropic for generation with explicit effort and refusal fallbacks", async () => {
    const setup = createLlmClient({
      ...baseEnv,
      LLM_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-test",
    });
    expect(setup.provider).toBe("anthropic");
    if (!setup.llm) throw new Error("expected a client");
    expect(setup.llm.modelId).toBe("claude-opus-5-5");

    generateTextMock.mockResolvedValue(answer("claude-opus-5-5"));
    await setup.llm.generateObject({ system: "s", prompt: "p", schema, task: "judge" });

    const args = callArgs();
    expect(args.model.provider).toMatch(/anthropic/);
    expect(args.model.modelId).toBe("claude-opus-5-5");
    expect(args.providerOptions).toEqual({ anthropic: { effort: "medium", fallbacks: "default" } });
    expect(args.temperature).toBeUndefined();
  });

  it("falls back to the configured Anthropic fallback model on overload", async () => {
    const setup = createLlmClient({
      ...baseEnv,
      LLM_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-test",
    });
    if (!setup.llm) throw new Error("expected a client");

    generateTextMock
      .mockRejectedValueOnce(apiError(529, "overloaded_error"))
      .mockResolvedValueOnce(answer("claude-opus-5"));
    const result = await setup.llm.generateObject({
      system: "s",
      prompt: "p",
      schema,
      task: "validate",
    });

    expect(result.model).toBe("claude-opus-5");
    expect(callArgs(1).model.modelId).toBe("claude-opus-5");
    expect(callArgs(1).providerOptions).toEqual({
      anthropic: { effort: "low", fallbacks: "default" },
    });
  });

  it("always embeds with Gemini, even when Anthropic generates", async () => {
    const setup = createLlmClient({
      ...baseEnv,
      LLM_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-test",
    });
    if (!setup.llm) throw new Error("expected a client");

    embedMock.mockResolvedValue({ embedding: [0.1, 0.2] } as Awaited<ReturnType<typeof embed>>);
    await expect(setup.llm.embed("text")).resolves.toEqual([0.1, 0.2]);

    const args = embedMock.mock.calls[0]?.[0] as unknown as {
      model: { provider: string; modelId: string };
      dimensions: number;
    };
    expect(args.model.provider).toMatch(/google/);
    expect(args.model.modelId).toBe("gemini-embedding-001");
    expect(args.dimensions).toBe(768);
  });

  it("pauses AI (null client) when a required key is missing", () => {
    const noGoogle = createLlmClient({ ...baseEnv, GOOGLE_GENERATIVE_AI_API_KEY: "" });
    expect(noGoogle.llm).toBeNull();

    const anthropicNoKey = createLlmClient({ ...baseEnv, LLM_PROVIDER: "anthropic" });
    expect(anthropicNoKey).toMatchObject({ llm: null, provider: "anthropic" });
    if (anthropicNoKey.llm === null) expect(anthropicNoKey.reason).toContain("ANTHROPIC_API_KEY");

    const anthropicNoGoogle = createLlmClient({
      ...baseEnv,
      LLM_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-test",
      GOOGLE_GENERATIVE_AI_API_KEY: "",
    });
    expect(anthropicNoGoogle.llm).toBeNull();
    if (anthropicNoGoogle.llm === null) expect(anthropicNoGoogle.reason).toContain("embeddings");
  });
});
