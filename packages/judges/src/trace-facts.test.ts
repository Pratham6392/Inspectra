import { deriveTraceFacts } from "@inspectra/core";
import { describe, expect, it } from "vitest";
import { makeSpan, makeTrace } from "./test-helpers";
import { matchesTriggers } from "./triggers";

/** deriveTraceFacts lives in core (pure) so storage can use it; tested here next to its consumer. */
describe("deriveTraceFacts", () => {
  const trace = makeTrace(
    [
      makeSpan({
        spanId: "root",
        kind: "agent",
        attributes: { "metadata.plan": "pro", metadata: '{"region":"eu","plan":"free"}' },
      }),
      makeSpan({ spanId: "llm", parentSpanId: "root", kind: "llm", model: "gpt-4o" }),
      makeSpan({ spanId: "llm2", parentSpanId: "root", kind: "llm", model: "gpt-4o" }),
      makeSpan({
        spanId: "tool",
        parentSpanId: "root",
        kind: "tool",
        name: "search",
        status: "error",
      }),
      makeSpan({
        spanId: "tool2",
        parentSpanId: "root",
        kind: "span",
        attributes: { "tool.name": "refund", "metadata.plan": "enterprise" },
      }),
    ],
    { inputTokens: 100, outputTokens: 50, totalCost: 0.02, evalRunId: null },
  );
  const facts = deriveTraceFacts(trace, trace.spans);

  it("collects distinct models, tool names and the error count", () => {
    expect(facts.models).toEqual(["gpt-4o"]);
    expect(facts.toolNames).toEqual(["search", "refund"]);
    expect(facts.errorCount).toBe(1);
    expect(facts.tokens).toBe(150);
    expect(facts.durationMs).toBe(2500);
  });

  it("merges metadata from both styles; the earliest span wins a key", () => {
    expect(facts.metadata).toEqual({ plan: "pro", region: "eu" });
  });

  it("feeds trigger matching directly", () => {
    expect(
      matchesTriggers(facts, [
        { field: "tool_name", op: "eq", value: "refund" },
        { field: "metadata", key: "region", op: "eq", value: "eu" },
      ]),
    ).toBe(true);
  });
});
