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
  /** Eval context stamped on every span by the SDK's evaluate(); null for production runs. */
  evalRunId: string | null;
  evalCaseId: string | null;
  evalTrial: number | null;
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
  /** Set when an eval run produced this trace. Eval traces are hidden from production views. */
  evalRunId: string | null;
}

export interface TraceDetail extends TraceSummary {
  spans: Span[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** Judges are strictly binary: missing evidence is a pass whose reason says what could not be checked. */
export type JudgeVerdict = "pass" | "fail";
/** `error` is stored when the judge could not run at all. It is not a grade and is excluded from stats. */
export type FindingVerdict = JudgeVerdict | "error";
export type JudgementSeverity = "none" | "low" | "medium" | "high";

/** A quote the judge cited, linked back to the span it came from. */
export interface JudgementEvidence {
  /** Empty when the judge cited a span number that does not exist. */
  spanId: string;
  /** The span's [n] number in the rendered trace. */
  n: number;
  quote: string;
  /** True when the quote was found in the text the judge was shown for that span. */
  verified: boolean;
}

/** Result of an LLM judge evaluating one trace, after post-validation. */
export interface Judgement {
  verdict: JudgeVerdict;
  /** One of the judge's category ids, `other`, or `none` (always `none` on a pass). */
  category: string;
  severity: JudgementSeverity;
  summary: string;
  reason: string;
  evidence: JudgementEvidence[];
  /** The judge's custom output fields; empty on a pass or when it has none. */
  data: Record<string, string | number | boolean>;
}
