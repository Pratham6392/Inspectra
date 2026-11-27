import type { Span } from "@inspectra/core";

export interface OrderedSpan {
  span: Span;
  /** 1-based number the judge cites as [n]. */
  n: number;
  /** Number of the parent span, when the parent is part of this trace. */
  parentN: number | null;
}

/**
 * Numbers spans depth-first in start-time order, so [n] follows the run as it unfolded
 * and a parent always precedes its children. Spans whose parent is missing (late or
 * dropped) become roots rather than disappearing.
 */
export function orderSpans(spans: readonly Span[]): OrderedSpan[] {
  const ids = new Set(spans.map((s) => s.spanId));
  const children = new Map<string | null, Span[]>();
  for (const s of spans) {
    const parent = s.parentSpanId && ids.has(s.parentSpanId) ? s.parentSpanId : null;
    const list = children.get(parent) ?? [];
    list.push(s);
    children.set(parent, list);
  }
  const byStart = (a: Span, b: Span) =>
    a.startTime.getTime() - b.startTime.getTime() || a.spanId.localeCompare(b.spanId);
  for (const list of children.values()) list.sort(byStart);

  const out: OrderedSpan[] = [];
  const seen = new Set<string>();
  const visit = (parentId: string | null, parentN: number | null) => {
    for (const span of children.get(parentId) ?? []) {
      // Guards against parent cycles in malformed traces.
      if (seen.has(span.spanId)) continue;
      seen.add(span.spanId);
      const n = out.length + 1;
      out.push({ span, n, parentN });
      visit(span.spanId, n);
    }
  };
  visit(null, null);
  // Spans only reachable through a cycle never hang off a root; render them as roots.
  for (const span of [...spans].sort(byStart)) {
    if (seen.has(span.spanId)) continue;
    seen.add(span.spanId);
    const n = out.length + 1;
    out.push({ span, n, parentN: null });
    visit(span.spanId, n);
  }
  return out;
}
