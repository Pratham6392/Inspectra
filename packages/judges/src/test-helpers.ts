import type { Span, TraceDetail } from "@inspectra/core";
import type { TraceFacts } from "./triggers";

/** Test-only builders. */

let clock = 0;

export function makeSpan(over: Partial<Span> & { spanId: string }): Span {
  clock += 1;
  return {
    traceId: "trace-1",
    parentSpanId: null,
    name: over.spanId,
    kind: "span",
    status: "ok",
    statusMessage: null,
    startTime: new Date(1_700_000_000_000 + clock),
    endTime: new Date(1_700_000_000_000 + clock + 10),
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
    evalRunId: null,
    evalCaseId: null,
    evalTrial: null,
    attributes: {},
    ...over,
  };
}

export function makeTrace(spans: Span[], over: Partial<TraceDetail> = {}): TraceDetail {
  return {
    traceId: "trace-1",
    name: "agent run",
    sessionId: null,
    userId: null,
    environment: null,
    startTime: new Date(1_700_000_000_000),
    endTime: new Date(1_700_000_002_500),
    status: "ok",
    spanCount: spans.length,
    inputTokens: 0,
    outputTokens: 0,
    totalCost: 0,
    inputPreview: null,
    outputPreview: null,
    tags: [],
    evalRunId: null,
    spans,
    ...over,
  };
}

export function makeFacts(over: Partial<TraceFacts> = {}): TraceFacts {
  return {
    traceId: "trace-1",
    name: "checkout-agent",
    environment: "production",
    status: "error",
    tags: ["beta", "eu"],
    models: ["gpt-4o", "claude-opus-5-5"],
    toolNames: ["search", "refund"],
    userId: "u_1",
    sessionId: null,
    spanCount: 12,
    errorCount: 2,
    cost: 0.05,
    tokens: 4000,
    durationMs: 9000,
    metadata: { plan: "pro", retries: "3" },
    evalRunId: null,
    ...over,
  };
}
