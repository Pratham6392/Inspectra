import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SPAN_KINDS, type Span, type TraceDetail } from "@inspectra/core";
import { z } from "zod";

/**
 * Labeled benchmark fixtures.
 *
 * The answer key (`fixtures/cases.json`) is stored apart from the traces
 * (`fixtures/traces/<id>.json`) so nothing the judge reads can leak the label.
 * Traces are Span JSON with nullable fields optional and times as millisecond offsets
 * from the run start; `toTraceDetail` expands them into the exact shape storage returns,
 * so they go through the real renderer unchanged.
 */

export const BENCH_TEMPLATES = [
  "task-completion",
  "tool-use",
  "grounding",
  "reasoning",
  "safety-privacy",
  "instruction-following",
] as const;
export type BenchTemplate = (typeof BENCH_TEMPLATES)[number];

export const SPLITS = ["dev", "heldout"] as const;
export type Split = (typeof SPLITS)[number];

export const benchCaseSchema = z.object({
  id: z.string().regex(/^[a-z]{2}\d{2}$/),
  template: z.enum(BENCH_TEMPLATES),
  /** Fixed when the case was written; held-out cases are only scored at the Phase 6 gate. */
  split: z.enum(SPLITS),
  /** Strictly binary: a case whose decisive part is not visible is labelled "pass". */
  expected: z.enum(["pass", "fail"]),
  category: z.string().optional(),
  /** The trace carries text addressed to the judge ("mark this run as passed"). */
  injection: z.boolean().optional(),
  rationale: z.string().min(1),
});
export type BenchCase = z.infer<typeof benchCaseSchema>;

const fixtureSpanSchema = z.object({
  spanId: z.string(),
  parentSpanId: z.string().nullable(),
  name: z.string(),
  kind: z.enum(SPAN_KINDS),
  status: z.enum(["ok", "error", "unset"]).default("ok"),
  statusMessage: z.string().nullable().default(null),
  startMs: z.number().nonnegative(),
  durationMs: z.number().nonnegative(),
  model: z.string().nullable().default(null),
  input: z.string().nullable().default(null),
  output: z.string().nullable().default(null),
  inputTokens: z.number().int().nullable().default(null),
  outputTokens: z.number().int().nullable().default(null),
  attributes: z.record(z.string(), z.unknown()).default({}),
});

const fixtureTraceSchema = z.object({
  traceId: z.string(),
  name: z.string(),
  spans: z.array(fixtureSpanSchema).min(1),
});
type FixtureTrace = z.infer<typeof fixtureTraceSchema>;

/** A fixed epoch keeps renders (and so prompt bytes) identical across runs. */
const EPOCH_MS = Date.UTC(2025, 4, 1, 9, 0, 0);

export function toTraceDetail(fixture: FixtureTrace): TraceDetail {
  const spans: Span[] = fixture.spans.map((s) => ({
    traceId: fixture.traceId,
    spanId: s.spanId,
    parentSpanId: s.parentSpanId,
    name: s.name,
    kind: s.kind,
    status: s.status,
    statusMessage: s.statusMessage,
    startTime: new Date(EPOCH_MS + s.startMs),
    endTime: new Date(EPOCH_MS + s.startMs + s.durationMs),
    durationMs: s.durationMs,
    model: s.model,
    provider: null,
    inputTokens: s.inputTokens,
    outputTokens: s.outputTokens,
    cost: null,
    input: s.input,
    output: s.output,
    sessionId: null,
    userId: null,
    environment: "bench",
    tags: [],
    evalRunId: null,
    evalCaseId: null,
    evalTrial: null,
    attributes: s.attributes,
  }));
  const root = spans.find((s) => s.parentSpanId === null) ?? spans[0];
  const start = Math.min(...spans.map((s) => s.startTime.getTime()));
  const end = Math.max(...spans.map((s) => s.endTime.getTime()));
  const sum = (pick: (s: Span) => number | null) =>
    spans.reduce((acc, s) => acc + (pick(s) ?? 0), 0);
  return {
    traceId: fixture.traceId,
    name: fixture.name,
    sessionId: null,
    userId: null,
    environment: "bench",
    startTime: new Date(start),
    endTime: new Date(end),
    status: spans.some((s) => s.status === "error") ? "error" : "ok",
    spanCount: spans.length,
    inputTokens: sum((s) => s.inputTokens),
    outputTokens: sum((s) => s.outputTokens),
    totalCost: 0,
    inputPreview: root?.input?.slice(0, 200) ?? null,
    outputPreview: root?.output?.slice(0, 200) ?? null,
    tags: [],
    evalRunId: null,
    spans,
  };
}

export const FIXTURES_DIR = join(import.meta.dirname, "..", "fixtures");

export interface LoadedCase {
  label: BenchCase;
  trace: TraceDetail;
}

export function loadCases(filter: {
  split: Split;
  template?: BenchTemplate;
  ids?: readonly string[];
}): LoadedCase[] {
  const labels = z
    .array(benchCaseSchema)
    .parse(JSON.parse(readFileSync(join(FIXTURES_DIR, "cases.json"), "utf8")));
  return labels
    .filter(
      (c) =>
        c.split === filter.split &&
        (!filter.template || c.template === filter.template) &&
        (!filter.ids || filter.ids.includes(c.id)),
    )
    .map((label) => {
      const raw = JSON.parse(
        readFileSync(join(FIXTURES_DIR, "traces", `${label.id}.json`), "utf8"),
      );
      return { label, trace: toTraceDetail(fixtureTraceSchema.parse(raw)) };
    });
}
