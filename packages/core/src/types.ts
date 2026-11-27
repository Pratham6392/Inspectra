export const SPAN_KINDS = [
  "agent",
  "llm",
  "tool",
  "retriever",
  "embedding",
  "chain",
  "span",
] as const;
export type SpanKind = (typeof SPAN_KINDS)[number];

export type SpanStatus = "ok" | "error" | "unset";

/** A single step of an agent run, normalized from OpenTelemetry. */
export interface Span {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: SpanKind;
  status: SpanStatus;
  statusMessage: string | null;
  startTime: Date;
  endTime: Date;
  durationMs: number;
  model: string | null;
  provider: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** USD */
  cost: number | null;
  input: string | null;
  output: string | null;
  sessionId: string | null;
  userId: string | null;
  environment: string | null;
  tags: string[];
  attributes: Record<string, unknown>;
}

/** Summary row for a whole agent run. */
export interface TraceSummary {
  traceId: string;
  name: string | null;
  sessionId: string | null;
  userId: string | null;
  environment: string | null;
  startTime: Date;
  endTime: Date;
  status: SpanStatus;
  spanCount: number;
  inputTokens: number;
  outputTokens: number;
  totalCost: number;
  inputPreview: string | null;
  outputPreview: string | null;
  tags: string[];
}

export interface TraceDetail extends TraceSummary {
  spans: Span[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** Result of an LLM judge evaluating one trace. */
export interface Judgement {
  failed: boolean;
  summary: string;
  reason: string;
  severity: "low" | "medium" | "high";
}
