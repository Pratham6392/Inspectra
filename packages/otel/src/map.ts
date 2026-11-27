import type { Span, SpanKind, SpanStatus } from "@inspectra/core";
import type { OtlpAnyValue, OtlpKeyValue, OtlpRequest, OtlpSpan } from "./decode";
import { estimateCost } from "./pricing";

type Attrs = Record<string, unknown>;

function anyValue(v: OtlpAnyValue | undefined): unknown {
  if (!v) return null;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.intValue !== undefined) return Number(v.intValue);
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.arrayValue) return (v.arrayValue.values ?? []).map(anyValue);
  if (v.kvlistValue) return flatten(v.kvlistValue.values);
  if (v.bytesValue !== undefined) return v.bytesValue;
  return null;
}

function flatten(list: OtlpKeyValue[] | undefined): Attrs {
  const out: Attrs = {};
  for (const kv of list ?? []) out[kv.key] = anyValue(kv.value);
  return out;
}

const str = (a: Attrs, ...keys: string[]): string | null => {
  for (const k of keys) {
    const v = a[k];
    if (v !== null && v !== undefined && v !== "")
      return typeof v === "string" ? v : JSON.stringify(v);
  }
  return null;
};

const num = (a: Attrs, ...keys: string[]): number | null => {
  for (const k of keys) {
    const v = a[k];
    if (v === null || v === undefined || v === "") continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

const OPENINFERENCE_KINDS: Record<string, SpanKind> = {
  LLM: "llm",
  TOOL: "tool",
  AGENT: "agent",
  CHAIN: "chain",
  RETRIEVER: "retriever",
  EMBEDDING: "embedding",
  RERANKER: "retriever",
};

function detectKind(a: Attrs): SpanKind {
  const own = str(a, "inspectra.span.kind");
  if (own && ["agent", "llm", "tool", "retriever", "embedding", "chain", "span"].includes(own)) {
    return own as SpanKind;
  }
  const oi = str(a, "openinference.span.kind");
  if (oi && OPENINFERENCE_KINDS[oi.toUpperCase()])
    return OPENINFERENCE_KINDS[oi.toUpperCase()] as SpanKind;
  const op = str(a, "gen_ai.operation.name");
  if (op === "execute_tool") return "tool";
  if (op === "invoke_agent" || op === "create_agent") return "agent";
  if (op === "embeddings") return "embedding";
  if (op || str(a, "gen_ai.request.model", "gen_ai.system", "llm.model_name")) return "llm";
  return "span";
}

/** Rebuilds `llm.input_messages.{i}.message.role/content` into a JSON array. */
function collectMessages(a: Attrs, prefix: string): string | null {
  const byIndex = new Map<number, { role?: string; content?: string }>();
  const pattern = new RegExp(
    `^${prefix.replace(/\./g, "\\.")}\\.(\\d+)\\.message\\.(role|content)$`,
  );
  for (const [key, value] of Object.entries(a)) {
    const m = pattern.exec(key);
    if (!m) continue;
    const i = Number(m[1]);
    const entry = byIndex.get(i) ?? {};
    entry[m[2] as "role" | "content"] = String(value);
    byIndex.set(i, entry);
  }
  if (byIndex.size === 0) return null;
  const messages = [...byIndex.entries()].sort(([x], [y]) => x - y).map(([, m]) => m);
  return JSON.stringify(messages);
}

/** Attributes already lifted into dedicated columns; dropped to save space. */
const LIFTED =
  /^(input\.value|output\.value|llm\.(input|output)_messages\..*|inspectra\.(input|output))$/;

/** Stamped on every span of an eval case by the SDK's evaluate(). */
const EVAL_ATTRS = {
  runId: "inspectra.eval.run_id",
  caseId: "inspectra.eval.case_id",
  trial: "inspectra.eval.trial",
} as const;

/** A trial is a small non-negative integer; anything else is ignored rather than stored wrong. */
function evalTrial(a: Attrs): number | null {
  const n = num(a, EVAL_ATTRS.trial);
  return n !== null && Number.isInteger(n) && n >= 0 ? n : null;
}

function toStatus(code: number | undefined): SpanStatus {
  if (code === 2) return "error";
  if (code === 1) return "ok";
  return "unset";
}

const nanosToDate = (nanos: string) => new Date(Number(BigInt(nanos) / 1_000_000n));

function mapSpan(span: OtlpSpan, resource: Attrs): Span {
  const a = flatten(span.attributes);
  const kind = detectKind(a);
  const model = str(a, "llm.model_name", "gen_ai.response.model", "gen_ai.request.model");
  const inputTokens = num(
    a,
    "llm.token_count.prompt",
    "gen_ai.usage.input_tokens",
    "gen_ai.usage.prompt_tokens",
  );
  const outputTokens = num(
    a,
    "llm.token_count.completion",
    "gen_ai.usage.output_tokens",
    "gen_ai.usage.completion_tokens",
  );
  const explicitCost = num(a, "llm.cost.total", "inspectra.cost");

  const exceptionEvent = span.events?.find((e) => e.name === "exception");
  const exceptionMessage = exceptionEvent
    ? str(flatten(exceptionEvent.attributes), "exception.message")
    : null;

  const startTime = nanosToDate(span.startTimeUnixNano);
  const endTime = nanosToDate(span.endTimeUnixNano);

  const tagsValue = a["tag.tags"] ?? a["inspectra.tags"];
  const tags = Array.isArray(tagsValue) ? tagsValue.map(String) : [];

  const attributes: Attrs = {};
  for (const [k, v] of Object.entries(a)) if (!LIFTED.test(k)) attributes[k] = v;

  return {
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId || null,
    name: span.name || "(unnamed)",
    kind,
    status: toStatus(span.status?.code),
    statusMessage: span.status?.message || exceptionMessage,
    startTime,
    endTime,
    durationMs: Math.max(0, endTime.getTime() - startTime.getTime()),
    model,
    provider: str(a, "llm.provider", "llm.system", "gen_ai.provider.name", "gen_ai.system"),
    inputTokens,
    outputTokens,
    cost: explicitCost ?? estimateCost(model, inputTokens, outputTokens),
    input: str(a, "input.value", "inspectra.input") ?? collectMessages(a, "llm.input_messages"),
    output: str(a, "output.value", "inspectra.output") ?? collectMessages(a, "llm.output_messages"),
    sessionId: str(a, "session.id", "inspectra.session_id"),
    userId: str(a, "user.id", "inspectra.user_id"),
    environment:
      str(a, "deployment.environment", "deployment.environment.name") ??
      str(resource, "deployment.environment", "deployment.environment.name"),
    tags,
    evalRunId: str(a, EVAL_ATTRS.runId),
    evalCaseId: str(a, EVAL_ATTRS.caseId),
    evalTrial: evalTrial(a),
    attributes,
  };
}

/** Converts a decoded OTLP request into Inspectra spans. Invalid spans are skipped. */
export function mapOtlpToSpans(req: OtlpRequest): Span[] {
  const out: Span[] = [];
  for (const rs of req.resourceSpans) {
    const resource = flatten(rs.resource?.attributes);
    for (const ss of rs.scopeSpans ?? []) {
      for (const span of ss.spans ?? []) {
        if (!span.traceId || !span.spanId) continue;
        out.push(mapSpan(span, resource));
      }
    }
  }
  return out;
}
