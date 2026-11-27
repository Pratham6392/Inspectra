import type { Span, TraceDetail } from "@inspectra/core";

const MAX_TOTAL_CHARS = 60_000;
const MAX_FIELD_CHARS = 4_000;

const clip = (value: string | null, max: number) =>
  !value
    ? ""
    : value.length > max
      ? `${value.slice(0, max)}… [truncated ${value.length - max} chars]`
      : value;

/** Orders spans depth-first so the judge reads the run as a nested outline. */
function orderSpans(spans: Span[]): { span: Span; depth: number }[] {
  const children = new Map<string | null, Span[]>();
  const ids = new Set(spans.map((s) => s.spanId));
  for (const s of spans) {
    const parent = s.parentSpanId && ids.has(s.parentSpanId) ? s.parentSpanId : null;
    const list = children.get(parent) ?? [];
    list.push(s);
    children.set(parent, list);
  }
  for (const list of children.values())
    list.sort((a, b) => a.startTime.getTime() - b.startTime.getTime());

  const out: { span: Span; depth: number }[] = [];
  const visit = (parent: string | null, depth: number) => {
    for (const s of children.get(parent) ?? []) {
      out.push({ span: s, depth });
      visit(s.spanId, depth + 1);
    }
  };
  visit(null, 0);
  return out;
}

/**
 * Renders a trace as compact text for an LLM judge. Long inputs and outputs are
 * clipped, and the whole text is capped so large traces stay within context limits.
 */
export function compactTrace(trace: TraceDetail): string {
  const lines: string[] = [
    `Trace: ${trace.name ?? trace.traceId}`,
    `Status: ${trace.status} · ${trace.spanCount} steps · ${trace.inputTokens + trace.outputTokens} tokens`,
    "",
  ];
  let budget = MAX_TOTAL_CHARS;

  for (const { span, depth } of orderSpans(trace.spans)) {
    const indent = "  ".repeat(depth);
    const header = [
      `${indent}- [${span.kind}] ${span.name}`,
      span.model ? `model=${span.model}` : "",
      span.status === "error" ? `ERROR: ${span.statusMessage ?? "unknown"}` : "",
      `${span.durationMs}ms`,
    ]
      .filter(Boolean)
      .join(" · ");
    const body = [
      span.input ? `${indent}  input: ${clip(span.input, MAX_FIELD_CHARS)}` : "",
      span.output ? `${indent}  output: ${clip(span.output, MAX_FIELD_CHARS)}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    const block = body ? `${header}\n${body}` : header;

    if (block.length > budget) {
      lines.push(`${indent}… [remaining steps omitted to fit context]`);
      break;
    }
    lines.push(block);
    budget -= block.length;
  }
  return lines.join("\n");
}
