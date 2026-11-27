import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import {
  type Attempt,
  backoffDelay,
  DEFAULT_RETRY_POLICY,
  generateWithRecovery,
  withCorrectiveTurns,
} from "./engine";
import { LlmError } from "./errors";
import { apiError, invalidOutput } from "./test-fixtures";
import type { LlmUsage } from "./types";

const usage = (input: number, output: number): LlmUsage => ({
  inputTokens: input,
  outputTokens: output,
  reasoningTokens: 0,
  cachedInputTokens: 0,
});

/** A fake provider that plays a script of outcomes and records every call. */
function scripted(outcomes: Array<Error | { output: unknown; modelId?: string }>) {
  const calls: Array<{ modelId: string; messages: ModelMessage[] }> = [];
  const attempt: Attempt<unknown> = async ({ modelId, messages }) => {
    calls.push({ modelId, messages });
    const next = outcomes.shift();
    if (!next) throw new Error("script exhausted");
    if (next instanceof Error) throw next;
    return { output: next.output, modelId: next.modelId ?? modelId, usage: usage(10, 5) };
  };
  return { attempt, calls };
}

const sleeps: number[] = [];
const run = (attempt: Attempt<unknown>, extra: { models?: string[] } = {}) =>
  generateWithRecovery({
    models: extra.models ?? ["primary", "fallback"],
    prompt: "judge this",
    timeoutMs: 1_000,
    attempt,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
  });

async function failure(promise: Promise<unknown>): Promise<LlmError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof LlmError) return err;
    throw err;
  }
  throw new Error("expected the call to fail");
}

describe("generateWithRecovery", () => {
  it("returns the output, the model that answered and the usage", async () => {
    const { attempt } = scripted([{ output: { ok: true }, modelId: "primary-002" }]);
    await expect(run(attempt)).resolves.toEqual({
      output: { ok: true },
      model: "primary-002",
      usage: usage(10, 5),
    });
  });

  it("backs off and retries the same model on a per-minute rate limit", async () => {
    sleeps.length = 0;
    const { attempt, calls } = scripted([
      apiError(429, "rate limited", { headers: { "retry-after": "2" } }),
      { output: 1 },
    ]);
    const result = await run(attempt);
    expect(calls.map((c) => c.modelId)).toEqual(["primary", "primary"]);
    expect(sleeps).toEqual([2_000]);
    expect(result.model).toBe("primary");
  });

  it("falls back to the next model on overload and reports it", async () => {
    const { attempt, calls } = scripted([apiError(503, "high demand"), { output: 1 }]);
    const result = await run(attempt);
    expect(calls.map((c) => c.modelId)).toEqual(["primary", "fallback"]);
    expect(result.model).toBe("fallback");
  });

  it("falls back when the server asks for a wait longer than the policy allows", async () => {
    const { attempt, calls } = scripted([
      apiError(429, "slow down", { headers: { "retry-after": "600" } }),
      { output: 1 },
    ]);
    await run(attempt);
    expect(calls.map((c) => c.modelId)).toEqual(["primary", "fallback"]);
  });

  it("raises transient when every model is overloaded", async () => {
    const { attempt } = scripted([apiError(529, "overloaded"), apiError(529, "overloaded")]);
    const err = await failure(run(attempt));
    expect(err).toMatchObject({ kind: "transient", reason: "overloaded", model: "fallback" });
  });

  it("raises terminal when the only model is retired", async () => {
    const { attempt } = scripted([apiError(404, "model not found")]);
    const err = await failure(run(attempt, { models: ["only"] }));
    expect(err).toMatchObject({ kind: "terminal", reason: "model_unavailable" });
  });

  it("raises a bad request immediately as terminal", async () => {
    const { attempt, calls } = scripted([apiError(400, "invalid schema")]);
    const err = await failure(run(attempt));
    expect(err.kind).toBe("terminal");
    expect(calls).toHaveLength(1);
  });

  it("gives up with transient after the same-model retries are spent", async () => {
    const { attempt, calls } = scripted([
      apiError(500, "a"),
      apiError(500, "b"),
      apiError(500, "c"),
    ]);
    const err = await failure(run(attempt));
    expect(err).toMatchObject({ kind: "transient", reason: "server_error" });
    expect(calls).toHaveLength(DEFAULT_RETRY_POLICY.maxBackoffRetries + 1);
  });

  it("makes one corrective retry that quotes the invalid output, and sums usage", async () => {
    const { attempt, calls } = scripted([
      invalidOutput('{"verdict":"maybe"}', "verdict: invalid enum value"),
      { output: { verdict: "pass" } },
    ]);
    const result = await run(attempt);
    expect(result.output).toEqual({ verdict: "pass" });
    // 100+20 billed for the invalid attempt, 10+5 for the good one.
    expect(result.usage).toEqual(usage(110, 25));

    const retry = calls[1]?.messages ?? [];
    expect(retry.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(retry[1]?.content).toBe('{"verdict":"maybe"}');
    expect(String(retry[2]?.content)).toContain("verdict: invalid enum value");
  });

  it("raises invalid_output when the corrective retry is also invalid", async () => {
    const { attempt, calls } = scripted([invalidOutput("{}"), invalidOutput("{}")]);
    const err = await failure(run(attempt));
    expect(err.kind).toBe("invalid_output");
    expect(err.usage).toEqual(usage(200, 40));
    expect(calls).toHaveLength(2);
  });

  it("sends a caller correction as an assistant turn plus a follow-up quoting the problems", async () => {
    const { attempt, calls } = scripted([{ output: 1 }]);
    await generateWithRecovery({
      models: ["m"],
      prompt: "judge this",
      timeoutMs: 1_000,
      attempt,
      correction: {
        previousOutput: { verdict: "fail" },
        problems: ["evidence quote not found in span 3"],
      },
    });
    const messages = calls[0]?.messages ?? [];
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[1]?.content).toBe('{"verdict":"fail"}');
    expect(String(messages[2]?.content)).toContain("- evidence quote not found in span 3");
  });
});

describe("withCorrectiveTurns", () => {
  it("folds the follow-up into the last user turn when there is no text to quote", () => {
    const result = withCorrectiveTurns(
      [{ role: "user", content: "judge this" }],
      "",
      "empty reply",
    );
    expect(result).toHaveLength(1);
    expect(String(result[0]?.content)).toMatch(
      /^judge this\n\nYour previous reply could not be used: empty reply/,
    );
  });
});

describe("backoffDelay", () => {
  it("grows exponentially with jitter, capped, and prefers the server's hint", () => {
    const p = DEFAULT_RETRY_POLICY;
    expect(backoffDelay(0, undefined, p, () => 1)).toBe(1_000);
    expect(backoffDelay(1, undefined, p, () => 1)).toBe(2_000);
    expect(backoffDelay(1, undefined, p, () => 0)).toBe(1_000);
    expect(backoffDelay(10, undefined, p, () => 1)).toBe(p.maxDelayMs);
    expect(backoffDelay(0, 4_000, p)).toBe(4_000);
  });
});

describe("generateWithRecovery with a ready-made conversation", () => {
  const conversation: ModelMessage[] = [
    { role: "user", content: "a" },
    { role: "assistant", content: "b" },
    { role: "user", content: "c" },
  ];

  it("sends the messages unchanged", async () => {
    const { attempt, calls } = scripted([{ output: "text" }]);
    await generateWithRecovery({
      models: ["m"],
      messages: conversation,
      timeoutMs: 1_000,
      attempt,
    });
    expect(calls[0]?.messages).toEqual(conversation);
  });

  it("raises invalid output at once when correction is disabled", async () => {
    const { attempt, calls } = scripted([invalidOutput("{}"), { output: "never" }]);
    const err = await failure(
      generateWithRecovery({
        models: ["m"],
        messages: conversation,
        correctable: false,
        timeoutMs: 1_000,
        attempt,
      }),
    );
    expect(err.kind).toBe("invalid_output");
    expect(calls).toHaveLength(1);
  });

  it("refuses both or neither of prompt and messages", async () => {
    const { attempt } = scripted([]);
    await expect(generateWithRecovery({ models: ["m"], timeoutMs: 1, attempt })).rejects.toThrow(
      /exactly one/,
    );
    await expect(
      generateWithRecovery({
        models: ["m"],
        prompt: "p",
        messages: conversation,
        timeoutMs: 1,
        attempt,
      }),
    ).rejects.toThrow(/exactly one/);
  });
});
