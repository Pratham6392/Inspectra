import type { Span, TraceSummary } from "./types";

/**
 * The cheap, queryable facts about a trace that judge triggers filter on. Computed
 * without reading span inputs/outputs, so the gate can run before any rendering or LLM call.
 */
export interface TraceFacts {
  traceId: string;
  name: string | null;
  environment: string | null;
  status: string;
  tags: string[];
  /** Distinct models used by any span. */
  models: string[];
  /** Distinct tool names used by any span. */
  toolNames: string[];
  userId: string | null;
  sessionId: string | null;
  spanCount: number;
  errorCount: number;
  /** USD. */
  cost: number;
  tokens: number;
  durationMs: number;
  /** `metadata.*` merged across spans, keyed without the `metadata.` prefix, values stringified. */
  metadata: Record<string, string>;
  /** Set when the trace was produced by an eval run; production judges skip these. */
  evalRunId: string | null;
}

const TOOL_NAME_KEYS = ["tool.name", "gen_ai.tool.name", "tool_call.function.name"];
const METADATA_PREFIX = "metadata.";

const asString = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  return typeof v === "string" ? v : JSON.stringify(v);
};

/**
 * `metadata.*` attributes, plus OpenInference's single `metadata` JSON attribute
 * expanded into the same dotted keys, so both instrumentation styles read the same.
 * Dotted attributes win over the JSON blob when both set a key.
 */
export function spanMetadata(attributes: Record<string, unknown>): Map<string, string> {
  const out = new Map<string, string>();
  const blob = attributes.metadata;
  let parsed: unknown = blob;
  if (typeof blob === "string") {
    try {
      parsed = JSON.parse(blob);
    } catch {
      parsed = undefined;
    }
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
    for (const [k, v] of Object.entries(parsed)) {
      const s = asString(v);
      if (s !== null) out.set(`${METADATA_PREFIX}${k}`, s);
    }
  for (const [k, v] of Object.entries(attributes)) {
    if (!k.startsWith(METADATA_PREFIX)) continue;
    const s = asString(v);
    if (s !== null) out.set(k, s);
  }
  return out;
}

/** The tool a span called, from the attributes the common instrumentors set. */
export function spanToolName(attributes: Record<string, unknown>): string | null {
  for (const key of TOOL_NAME_KEYS) {
    const v = asString(attributes[key]);
    if (v) return v;
  }
  return null;
}

/** The span fields facts need: no inputs or outputs, so the query stays small. */
export type FactSpan = Pick<
  Span,
  "name" | "kind" | "model" | "status" | "startTime" | "attributes"
>;

/**
 * Derives trigger facts from a trace summary and its spans. Spans are read in start
 * order and the first value of a metadata key wins, so the root's context (set first
 * by most SDKs) is what triggers see.
 */
export function deriveTraceFacts(summary: TraceSummary, spans: readonly FactSpan[]): TraceFacts {
  const ordered = [...spans].sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
  const models = new Set<string>();
  const toolNames = new Set<string>();
  const metadata: Record<string, string> = {};
  let errorCount = 0;
  for (const span of ordered) {
    if (span.model) models.add(span.model);
    // Tool spans without a tool-name attribute are usually named after the tool.
    const tool = spanToolName(span.attributes) ?? (span.kind === "tool" ? span.name : null);
    if (tool) toolNames.add(tool);
    if (span.status === "error") errorCount++;
    for (const [key, value] of spanMetadata(span.attributes)) {
      const bare = key.slice(METADATA_PREFIX.length);
      if (!Object.hasOwn(metadata, bare)) metadata[bare] = value;
    }
  }
  return {
    traceId: summary.traceId,
    name: summary.name,
    environment: summary.environment,
    status: summary.status,
    tags: summary.tags,
    models: [...models],
    toolNames: [...toolNames],
    userId: summary.userId,
    sessionId: summary.sessionId,
    spanCount: summary.spanCount,
    errorCount,
    cost: summary.totalCost,
    tokens: summary.inputTokens + summary.outputTokens,
    durationMs: Math.max(0, summary.endTime.getTime() - summary.startTime.getTime()),
    metadata,
    evalRunId: summary.evalRunId,
  };
}
