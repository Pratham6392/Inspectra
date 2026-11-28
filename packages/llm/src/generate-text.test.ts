import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LlmError } from "./errors";
import { createLlmClient, type LlmEnv } from "./factory";
import { apiError, sdkUsage } from "./test-fixtures";
import type { FullLlmClient } from "./types";

// Only our calls into the AI SDK are faked; the provider factories still build real model objects.
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: vi.fn(),
}));

const generateTextMock = vi.mocked(generateText);

const env: LlmEnv = {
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

function client(): FullLlmClient {
  const setup = createLlmClient(env);
  if (!setup.llm) throw new Error("expected a client");
  return setup.llm;
}

function reply(text: string, modelId: string) {
  return {
    text,
    response: { modelId },
    usage: sdkUsage(30, 7, 0),
  } as unknown as Awaited<ReturnType<typeof generateText>>;
}

interface SentArgs {
  model: { modelId: string };
  system?: string;
  messages: unknown[];
  output?: unknown;
  maxRetries: number;
  providerOptions: unknown;
}
const sent = (index = 0) => generateTextMock.mock.calls[index]?.[0] as unknown as SentArgs;

beforeEach(() => generateTextMock.mockReset());

describe("generateText", () => {
  it("lists the configured models, primary first", () => {
    expect(client().listModels()).toEqual(["gemini-3.5-flash", "gemini-3.5-flash-lite"]);
  });

  it("sends the conversation as-is and returns the text, model and usage", async () => {
    generateTextMock.mockResolvedValue(reply("Paris.", "gemini-3.5-flash"));
    const messages = [
      { role: "user" as const, content: "Capital of France?" },
      { role: "assistant" as const, content: "Let me check." },
      { role: "user" as const, content: "Well?" },
    ];
    const result = await client().generateText({ system: "Be brief.", messages, task: "replay" });

    expect(result).toEqual({
      text: "Paris.",
      model: "gemini-3.5-flash",
      usage: { inputTokens: 30, outputTokens: 7, reasoningTokens: 0, cachedInputTokens: 0 },
    });
    const args = sent();
    expect(args.system).toBe("Be brief.");
    expect(args.messages).toEqual(messages);
    expect(args.output).toBeUndefined();
    expect(args.maxRetries).toBe(0);
    expect(args.providerOptions).toEqual({ google: { thinkingConfig: { thinkingLevel: "low" } } });
  });

  it("falls back to the next configured model on overload when no model was picked", async () => {
    generateTextMock
      .mockRejectedValueOnce(apiError(503, "high demand"))
      .mockResolvedValueOnce(reply("ok", "gemini-3.5-flash-lite"));
    const result = await client().generateText({
      messages: [{ role: "user", content: "hi" }],
      task: "replay",
    });
    expect(result.model).toBe("gemini-3.5-flash-lite");
    expect(sent(0).model.modelId).toBe("gemini-3.5-flash");
    expect(sent(1).model.modelId).toBe("gemini-3.5-flash-lite");
    expect(result.usage.inputTokens).toBe(30);
  });

  it("uses a picked model without falling back to another", async () => {
    generateTextMock.mockRejectedValueOnce(apiError(503, "high demand"));
    await expect(
      client().generateText({
        messages: [{ role: "user", content: "hi" }],
        task: "replay",
        model: "gemini-3.5-flash-lite",
      }),
    ).rejects.toBeInstanceOf(LlmError);
    expect(generateTextMock).toHaveBeenCalledTimes(1);
    expect(sent(0).model.modelId).toBe("gemini-3.5-flash-lite");
  });

  it("rejects a model that is not configured without calling the provider", async () => {
    const err = await client()
      .generateText({ messages: [{ role: "user", content: "hi" }], task: "replay", model: "gpt-9" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).kind).toBe("terminal");
    expect((err as LlmError).message).toContain("gemini-3.5-flash");
    expect(generateTextMock).not.toHaveBeenCalled();
  });
});
