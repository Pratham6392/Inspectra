import type { Page, ProjectScope, Span, TraceDetail, TraceSummary } from "@inspectra/core";

export interface TraceQuery {
  limit?: number;
  /** Opaque cursor from a previous page. */
  cursor?: string | null;
  status?: "ok" | "error";
  search?: string;
}

/**
 * Storage for traces and spans. Feature code depends on this interface only,
 * so the Postgres implementation can be swapped for ClickHouse at scale.
 */
export interface TraceStore {
  /** Insert or update spans, then recompute the affected traces' aggregates. Idempotent. */
  upsertSpans(scope: ProjectScope, spans: Span[]): Promise<{ traceIds: string[] }>;
  getTrace(scope: ProjectScope, traceId: string): Promise<TraceDetail | null>;
  listTraces(scope: ProjectScope, query?: TraceQuery): Promise<Page<TraceSummary>>;
}
