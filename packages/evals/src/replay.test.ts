import type { GenerateTextArgs, GenerateTextResult } from "@inspectra/llm";
import { describe, expect, it } from "vitest";
import { parseRecordedMessages, replayRequestSchema, replaySpan, sameModel } from "./replay";

describe("parseRecordedMessages", () => {
  it("returns no messages for an empty input", () => {
    expect(parseRecordedMessages(null)).toEqual({ messages: [] });
    expect(parseRecordedMessages("  ")).toEqual({ messages: [] });
  });

  it("turns plain text into one user message", () => {
    expect(parseRecordedMessages("What is 2+2?")).toEqual({
      messages: [{ role: "user", content: "What is 2+2?" }],
    });
    expect(parseRecordedMessages('"quoted"')).toEqual({
      messages: [{ role: "user", content: "quoted" }],
    });
    expect(parseRecordedMessages('{"query":"x"}')).toEqual({
      messages: [{ role: "user", content: '{"query":"x"}' }],
    });
  });

  it("reads an OpenInference message array and lifts system turns", () => {
    const input = JSON.stringify([
      { role: "system", content: "Be terse." },
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" },
      { role: "user", content: "Bye" },
    ]);
    expect(parseRecordedMessages(input)).toEqual({
      system: "Be terse.",
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
        { role: "user", content: "Bye" },
      ],
    });
  });

  it("reads an OpenAI-style request with content parts, tool calls and tool results", () => {
    const input = JSON.stringify({
      model: "gpt-4o",
      messages: [
        { role: "developer", content: "Rules A" },
        { role: "system", content: [{ type: "text", text: "Rules B" }] },
        {
          role: "user",
          content: [
            { type: "text", text: "Look this up" },
            { type: "image_url", image_url: { url: "x" } },
          ],
        },
        { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "s" } }] },
        { role: "tool", content: "42" },
      ],
    });
    const parsed = parseRecordedMessages(input);
    expect(parsed.system).toBe("Rules A\n\nRules B");
    expect(parsed.messages).toEqual([
      { role: "user", content: 'Look this up\n{"type":"image_url","image_url":{"url":"x"}}' },
      { role: "assistant", content: 'Tool call: [{"id":"c1","function":{"name":"s"}}]' },
      { role: "user", content: "Tool result:\n42" },
    ]);
  });

  it("reads an Anthropic-style top-level system field", () => {
    const input = JSON.stringify({
      system: [{ type: "text", text: "You are helpful." }],
      messages: [{ role: "user", content: "Hi" }],
    });
    expect(parseRecordedMessages(input)).toEqual({
      system: "You are helpful.",
      messages: [{ role: "user", content: "Hi" }],
    });
  });

  it("maps unknown roles to user and other assistant spellings to assistant", () => {
    const input = JSON.stringify([
      { role: "human", content: "a" },
      { role: "AI", content: "b" },
      { role: "model", content: "c" },
      "bare string",
      42,
    ]);
    expect(parseRecordedMessages(input).messages).toEqual([
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "assistant", content: "c" },
      { role: "user", content: "bare string" },
    ]);
  });
});

/** A text client that answers from a script and records the requests it got. */
function fakeLlm(answer: GenerateTextResult) {
  const requests: GenerateTextArgs[] = [];
  return {
    requests,
    llm: {
      generateText: async (args: GenerateTextArgs) => {
        requests.push(args);
        return answer;
      },
    },
  };
}

const usage = { inputTokens: 12, outputTokens: 3, reasoningTokens: 0, cachedInputTokens: 0 };

describe("replaySpan", () => {
  it("sends the edited conversation and returns both outputs", async () => {
    const { llm, requests } = fakeLlm({ text: "4", model: "gemini-3.5-flash", usage });
    const result = await replaySpan(llm, {
      system: "Math only.",
      messages: [{ role: "user", content: "2+2?" }],
      model: "gemini-3.5-flash",
      original: "four",
      recordedModel: "models/Gemini-3.5-Flash",
    });
    expect(requests).toEqual([
      {
        system: "Math only.",
        messages: [{ role: "user", content: "2+2?" }],
        task: "replay",
        model: "gemini-3.5-flash",
      },
    ]);
    expect(result).toEqual({
      original: "four",
      replayed: "4",
      model: "gemini-3.5-flash",
      usage,
      modelDiffers: false,
    });
  });

  it("flags a different or unknown recorded model", async () => {
    const { llm } = fakeLlm({ text: "x", model: "gemini-3.5-flash", usage });
    const messages = [{ role: "user" as const, content: "hi" }];
    const differs = await replaySpan(llm, { messages, recordedModel: "gpt-4o" });
    expect(differs.modelDiffers).toBe(true);
    expect(differs).not.toHaveProperty("original");
    expect((await replaySpan(llm, { messages, recordedModel: null })).modelDiffers).toBe(true);
  });

  it("refuses an empty conversation without calling the model", async () => {
    const { llm, requests } = fakeLlm({ text: "x", model: "m", usage });
    await expect(replaySpan(llm, { messages: [] })).rejects.toThrow(/at least one message/);
    expect(requests).toHaveLength(0);
  });
});

describe("sameModel", () => {
  it("ignores case and provider prefixes only", () => {
    expect(sameModel("google/gemini-3.5-flash", "gemini-3.5-flash")).toBe(true);
    expect(sameModel("gemini-3.5-flash", "gemini-3.5-flash-lite")).toBe(false);
  });
});

describe("replayRequestSchema", () => {
  it("accepts an edited conversation and rejects bad roles or empty ones", () => {
    expect(
      replayRequestSchema.safeParse({ messages: [{ role: "user", content: "hi" }] }).success,
    ).toBe(true);
    expect(
      replayRequestSchema.safeParse({ messages: [{ role: "system", content: "hi" }] }).success,
    ).toBe(false);
    expect(replayRequestSchema.safeParse({ messages: [] }).success).toBe(false);
  });
});
