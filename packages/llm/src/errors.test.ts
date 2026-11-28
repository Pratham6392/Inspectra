import { InvalidPromptError, LoadAPIKeyError, RetryError } from "ai";
import { describe, expect, it } from "vitest";
import { classifyLlmError, LlmError, parseRetryAfterMs } from "./errors";
import { apiError, invalidOutput } from "./test-fixtures";

const pick = (err: unknown) => {
  const { kind, reason, action } = classifyLlmError(err);
  return { kind, reason, action };
};

describe("classifyLlmError", () => {
  it("retries a per-minute 429 on the same model, honouring retry-after", () => {
    const c = classifyLlmError(
      apiError(429, "rate_limit_error", { headers: { "retry-after": "7" } }),
    );
    expect(c).toMatchObject({ kind: "transient", reason: "rate_limited", action: "backoff" });
    expect(c.retryAfterMs).toBe(7_000);
  });

  it("switches model on a daily quota 429", () => {
    const body = '{"error":{"details":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel"}]}}';
    expect(pick(apiError(429, "You exceeded your current quota", { body }))).toEqual({
      kind: "transient",
      reason: "quota_exhausted",
      action: "fallback",
    });
  });

  it("switches model when the provider is overloaded", () => {
    const overloaded = { kind: "transient", reason: "overloaded", action: "fallback" };
    expect(pick(apiError(503, "The model is experiencing high demand"))).toEqual(overloaded);
    expect(pick(apiError(529, "overloaded_error"))).toEqual(overloaded);
  });

  it("switches model when the model is retired, terminal if none is left", () => {
    const retired = { kind: "terminal", reason: "model_unavailable", action: "fallback" };
    expect(pick(apiError(404, "models/gemini-x is not found"))).toEqual(retired);
    expect(pick(apiError(400, "This model is no longer available to new users"))).toEqual(retired);
  });

  it("raises bad requests and auth failures as terminal", () => {
    expect(pick(apiError(400, "Invalid JSON schema: unsupported keyword"))).toEqual({
      kind: "terminal",
      reason: "bad_request",
      action: "raise",
    });
    expect(pick(apiError(401, "invalid x-api-key"))).toMatchObject({
      kind: "terminal",
      reason: "auth",
    });
    expect(pick(apiError(403, "permission denied"))).toMatchObject({
      kind: "terminal",
      reason: "auth",
    });
    expect(pick(new LoadAPIKeyError({ message: "missing key" }))).toMatchObject({
      kind: "terminal",
      reason: "auth",
    });
  });

  it("raises a prompt the SDK rejects as terminal, never retrying it", () => {
    const err = new InvalidPromptError({ prompt: {}, message: "System messages are not allowed" });
    expect(classifyLlmError(err)).toMatchObject({ kind: "terminal", reason: "bad_request" });
  });

  it("backs off on 5xx, timeouts and network failures", () => {
    expect(pick(apiError(500, "internal error"))).toEqual({
      kind: "transient",
      reason: "server_error",
      action: "backoff",
    });
    expect(pick(apiError(undefined, "fetch failed"))).toMatchObject({
      reason: "network",
      action: "backoff",
    });
    const timeout = new DOMException("The operation timed out.", "TimeoutError");
    expect(pick(timeout)).toEqual({ kind: "transient", reason: "timeout", action: "backoff" });
  });

  it("asks for a correction on schema-invalid output and keeps text and usage", () => {
    const c = classifyLlmError(
      invalidOutput('{"verdict": "maybe"}', "verdict: invalid enum value"),
    );
    expect(c).toMatchObject({
      kind: "invalid_output",
      action: "correct",
      rawText: '{"verdict": "maybe"}',
    });
    expect(c.message).toContain("verdict: invalid enum value");
    expect(c.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      reasoningTokens: 0,
      cachedInputTokens: 0,
    });
  });

  it("unwraps the SDK's RetryError", () => {
    const wrapped = new RetryError({
      message: "failed after 3 attempts",
      reason: "maxRetriesExceeded",
      errors: [apiError(500, "boom"), apiError(529, "overloaded")],
    });
    expect(pick(wrapped)).toMatchObject({ reason: "overloaded", action: "fallback" });
  });

  it("raises unknown errors as transient without in-client retries", () => {
    expect(pick(new Error("something odd"))).toEqual({
      kind: "transient",
      reason: "unknown",
      action: "raise",
    });
  });

  it("passes an existing LlmError through unchanged", () => {
    const err = new LlmError({ message: "x", kind: "terminal", reason: "auth", model: "m" });
    expect(pick(err)).toEqual({ kind: "terminal", reason: "auth", action: "raise" });
  });
});

describe("parseRetryAfterMs", () => {
  it("reads milliseconds, seconds, HTTP dates and Gemini's retryDelay", () => {
    expect(parseRetryAfterMs({ "retry-after-ms": "250" }, undefined)).toBe(250);
    expect(parseRetryAfterMs({ "Retry-After": "3" }, undefined)).toBe(3_000);
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(
      parseRetryAfterMs({ "retry-after": "Thu, 01 Jan 2026 00:00:10 GMT" }, undefined, now),
    ).toBe(10_000);
    expect(parseRetryAfterMs(undefined, '{"retryDelay": "31s"}')).toBe(31_000);
    expect(parseRetryAfterMs(undefined, undefined)).toBeUndefined();
  });
});
