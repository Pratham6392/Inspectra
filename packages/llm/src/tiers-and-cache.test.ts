import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { initialMessages } from "./engine";
import { createLlmClient, type LlmEnv } from "./factory";
import { sdkUsage } from "./test-fixtures";
import type { FullLlmClient } from "./types";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: vi.fn(),
}));
const generateTextMock = vi.mocked(generateText);

const baseEnv: LlmEnv = {
  LLM_PROVIDER: "gemini",
  GOOGLE_GENERATIVE_AI_API_KEY: "google-test-key",
  JUDGE_MODEL: "gemini-3.5-flash",
  JUDGE_FALLBACK_MODEL: "gemini-3.5-flash-lite",
  JUDGE_SCREEN_MODEL: "gemini-3.5-flash-lite",
  EMBEDDING_MODEL: "gemini-embedding-001",
  EMBEDDING_DIMENSIONS: 768,
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_MODEL: "claude-opus-5-5",
  ANTHROPIC_FALLBACK_MODEL: "claude-opus-5",
  ANTHROPIC_SCREEN_MODEL: "claude-haiku-5-5",
};

function client(env: Partial<LlmEnv> = {}): FullLlmClient {
  const setup = createLlmClient({ ...baseEnv, ...env });
  if (!setup.llm) throw new Error("expected a client");
  return setup.llm;
}

const answer = (modelId: string) =>
  ({
    output: { ok: true },
    response: { modelId },
    usage: sdkUsage(100, 5, 0),
  }) as unknown as Awaited<ReturnType<typeof generateText>>;

interface Sent {
  model: { modelId: string };
  instructions: { role: string; content: unknown; providerOptions?: unknown };
  messages: { role: string; content: unknown; providerOptions?: unknown }[];
  providerOptions: { google?: { thinkingConfig?: { thinkingLevel?: string } } };
}
const sent = (i = 0) => generateTextMock.mock.calls[i]?.[0] as unknown as Sent;
const schema = z.object({ ok: z.boolean() });

beforeEach(() => generateTextMock.mockReset());

describe("model tiers", () => {
  it("exposes the screen model only when it differs from the primary", () => {
    expect(client().screenModelId).toBe("gemini-3.5-flash-lite");
    expect(client({ JUDGE_SCREEN_MODEL: "" }).screenModelId).toBeNull();
    expect(client({ JUDGE_SCREEN_MODEL: "gemini-3.5-flash" }).screenModelId).toBeNull();
  });

  it("sends screen calls to the cheap model with low thinking", async () => {
    generateTextMock.mockResolvedValue(answer("gemini-3.5-flash-lite"));
    const result = await client().generateObject({
      system: "s",
      prompt: "p",
      schema,
      task: "judge_check",
      tier: "screen",
    });
    expect(sent().model.modelId).toBe("gemini-3.5-flash-lite");
    expect(sent().providerOptions.google?.thinkingConfig?.thinkingLevel).toBe("low");
    expect(result.model).toBe("gemini-3.5-flash-lite");
  });

  it("sends primary calls to the strong model", async () => {
    generateTextMock.mockResolvedValue(answer("gemini-3.5-flash"));
    await client().generateObject({ system: "s", prompt: "p", schema, task: "judge_confirm" });
    expect(sent().model.modelId).toBe("gemini-3.5-flash");
    expect(sent().providerOptions.google?.thinkingConfig?.thinkingLevel).toBe("medium");
  });

  it("falls back to the primary when screening is disabled", async () => {
    generateTextMock.mockResolvedValue(answer("gemini-3.5-flash"));
    await client({ JUDGE_SCREEN_MODEL: "" }).generateObject({
      system: "s",
      prompt: "p",
      schema,
      task: "judge_check",
      tier: "screen",
    });
    expect(sent().model.modelId).toBe("gemini-3.5-flash");
  });
});

describe("cacheable prefix", () => {
  it("marks the system prompt and the prefix as cache breakpoints", async () => {
    generateTextMock.mockResolvedValue(answer("gemini-3.5-flash"));
    await client().generateObject({
      system: "rules",
      cachePrefix: "<trace>…</trace>",
      prompt: "checks",
      schema,
      task: "judge_check",
    });
    const system = sent().instructions;
    const [user] = sent().messages;
    expect(system).toMatchObject({ role: "system", content: "rules" });
    expect(system.providerOptions).toEqual({ anthropic: { cacheControl: { type: "ephemeral" } } });
    expect(user?.content).toEqual([
      {
        type: "text",
        text: "<trace>…</trace>",
        providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
      },
      { type: "text", text: "checks" },
    ]);
  });

  it("keeps the prefix in front of corrective turns so a retry reuses the cache", () => {
    const messages = initialMessages(
      "checks",
      { previousOutput: { ok: 1 }, problems: ["bad"] },
      { text: "PREFIX" },
    );
    expect(messages).toHaveLength(3);
    expect(messages[0]?.content).toEqual([
      { type: "text", text: "PREFIX" },
      { type: "text", text: "checks" },
    ]);
    expect(messages[1]?.role).toBe("assistant");
  });

  it("sends a plain string prompt when there is no prefix", () => {
    expect(initialMessages("only")[0]?.content).toBe("only");
  });
});
