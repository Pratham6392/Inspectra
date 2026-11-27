import type { Span, TraceDetail } from "@inspectra/core";
import { describe, expect, it } from "vitest";
import { compactTrace } from "./compact";
import { shouldJudge } from "./sampling";

describe("shouldJudge (deterministic sampling)", () => {
  it("always or never judges at the extremes", () => {
    expect(shouldJudge("t1", "j1", 100)).toBe(true);
    expect(shouldJudge("t1", "j1", 0)).toBe(false);
  });

  it("gives the same answer every time for the same trace and judge", () => {
    const first = shouldJudge("trace-abc", "judge-1", 50);
    for (let i = 0; i < 10; i++) expect(shouldJudge("trace-abc", "judge-1", 50)).toBe(first);
  });

  it("samples roughly the requested share of traces", () => {
    let judged = 0;
    for (let i = 0; i < 2000; i++) if (shouldJudge(`trace-${i}`, "judge-1", 25)) judged++;
    expect(judged / 2000).toBeGreaterThan(0.2);
    expect(judged / 2000).toBeLessThan(0.3);
  });
});

function span(over: Partial<Span>): Span {
  return {
    traceId: "t",
    spanId: "s",
    parentSpanId: null,
    name: "step",
    kind: "span",
    status: "ok",
    statusMessage: null,
    startTime: new Date(0),
    endTime: new Date(10),
    durationMs: 10,
    model: null,
    provider: null,
    inputTokens: null,
    outputTokens: null,
    cost: null,
    input: null,
    output: null,
    sessionId: null,
    userId: null,
    environment: null,
    tags: [],
    attributes: {},
    ...over,
  };
}

function trace(spans: Span[]): TraceDetail {
  return {
    traceId: "t",
    name: "agent",
    sessionId: null,
    userId: null,
    environment: null,
    startTime: new Date(0),
    endTime: new Date(100),
    status: "error",
    spanCount: spans.length,
    inputTokens: 0,
    outputTokens: 0,
    totalCost: 0,
    inputPreview: null,
    outputPreview: null,
    tags: [],
    spans,
  };
}

describe("compactTrace", () => {
  it("renders steps as a nested outline with errors and I/O", () => {
    const text = compactTrace(
      trace([
        span({ spanId: "root", name: "support_agent", kind: "agent", input: "Where is A1?" }),
        span({
          spanId: "tool",
          parentSpanId: "root",
          name: "lookup_order",
          kind: "tool",
          status: "error",
          statusMessage: "Order A1 not found",
          startTime: new Date(5),
        }),
      ]),
    );
    expect(text).toContain("- [agent] support_agent");
    expect(text).toContain("  - [tool] lookup_order");
    expect(text).toContain("ERROR: Order A1 not found");
    expect(text).toContain("input: Where is A1?");
  });

  it("clips very long inputs and caps the total size", () => {
    const huge = "x".repeat(20_000);
    const spans = Array.from({ length: 30 }, (_, i) =>
      span({ spanId: `s${i}`, name: `step${i}`, input: huge, startTime: new Date(i) }),
    );
    const text = compactTrace(trace(spans));
    expect(text).toContain("[truncated");
    expect(text).toContain("remaining steps omitted");
    expect(text.length).toBeLessThan(70_000);
  });
});
