import {
  deriveTraceFacts,
  type Page,
  type ProjectScope,
  type Span,
  type TraceDetail,
  type TraceFacts,
  type TraceSummary,
} from "@inspectra/core";
import { type Database, spans, traces } from "@inspectra/db";
import { and, asc, desc, eq, ilike, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { TraceQuery, TraceStore } from "./trace-store";

const PREVIEW_CHARS = 300;
const MAX_IO_CHARS = 64_000;

const truncate = (value: string | null, max: number) =>
  value === null ? null : value.length > max ? `${value.slice(0, max)}…` : value;

export class PostgresTraceStore implements TraceStore {
  constructor(private readonly db: Database) {}

  async upsertSpans(scope: ProjectScope, input: Span[]): Promise<{ traceIds: string[] }> {
    if (input.length === 0) return { traceIds: [] };

    // Postgres rejects an upsert that touches the same row twice, so keep the last copy of each span.
    const unique = [...new Map(input.map((s) => [`${s.traceId}:${s.spanId}`, s])).values()];

    const rows = unique.map((s) => ({
      projectId: scope.projectId,
      traceId: s.traceId,
      spanId: s.spanId,
      parentSpanId: s.parentSpanId,
      name: s.name,
      kind: s.kind,
      status: s.status,
      statusMessage: s.statusMessage,
      startTime: s.startTime,
      endTime: s.endTime,
      durationMs: s.durationMs,
      model: s.model,
      provider: s.provider,
      inputTokens: s.inputTokens,
      outputTokens: s.outputTokens,
      cost: s.cost,
      input: truncate(s.input, MAX_IO_CHARS),
      output: truncate(s.output, MAX_IO_CHARS),
      attributes: s.attributes,
    }));

    const traceIds = [...new Set(input.map((s) => s.traceId))];

    await this.db.transaction(async (tx) => {
      await tx
        .insert(spans)
        .values(rows)
        .onConflictDoUpdate({
          target: [spans.projectId, spans.traceId, spans.spanId],
          set: {
            parentSpanId: sql`excluded.parent_span_id`,
            name: sql`excluded.name`,
            kind: sql`excluded.kind`,
            status: sql`excluded.status`,
            statusMessage: sql`excluded.status_message`,
            startTime: sql`excluded.start_time`,
            endTime: sql`excluded.end_time`,
            durationMs: sql`excluded.duration_ms`,
            model: sql`excluded.model`,
            provider: sql`excluded.provider`,
            inputTokens: sql`excluded.input_tokens`,
            outputTokens: sql`excluded.output_tokens`,
            cost: sql`excluded.cost`,
            input: sql`excluded.input`,
            output: sql`excluded.output`,
            attributes: sql`excluded.attributes`,
          },
        });

      for (const traceId of traceIds) {
        await this.recomputeTrace(tx as unknown as Database, scope, traceId, input);
      }
    });

    return { traceIds };
  }

  /** Rebuilds a trace row from all of its stored spans. */
  private async recomputeTrace(
    db: Database,
    scope: ProjectScope,
    traceId: string,
    batch: Span[],
  ): Promise<void> {
    const [agg] = await db
      .select({
        startTime: sql<Date>`min(${spans.startTime})`,
        endTime: sql<Date>`max(${spans.endTime})`,
        spanCount: sql<number>`count(*)::int`,
        inputTokens: sql<number>`coalesce(sum(${spans.inputTokens}), 0)::int`,
        outputTokens: sql<number>`coalesce(sum(${spans.outputTokens}), 0)::int`,
        totalCost: sql<number>`coalesce(sum(${spans.cost}), 0)::float8`,
        hasError: sql<boolean>`bool_or(${spans.status} = 'error')`,
      })
      .from(spans)
      .where(and(eq(spans.projectId, scope.projectId), eq(spans.traceId, traceId)));
    if (!agg) return;

    const [root] = await db
      .select({ name: spans.name, input: spans.input, output: spans.output })
      .from(spans)
      .where(
        and(
          eq(spans.projectId, scope.projectId),
          eq(spans.traceId, traceId),
          sql`${spans.parentSpanId} is null`,
        ),
      )
      .limit(1);

    // Trace-level context (session, user, tags) comes from whichever span carried it.
    const traceSpans = batch.filter((s) => s.traceId === traceId);
    const pick = <K extends keyof Span>(key: K) =>
      traceSpans.find((s) => s[key] !== null && s[key] !== undefined)?.[key] ?? null;
    const tags = [...new Set(traceSpans.flatMap((s) => s.tags))];

    const values = {
      projectId: scope.projectId,
      traceId,
      name: root?.name ?? null,
      sessionId: pick("sessionId") as string | null,
      userId: pick("userId") as string | null,
      environment: pick("environment") as string | null,
      evalRunId: pick("evalRunId") as string | null,
      startTime: new Date(agg.startTime),
      endTime: new Date(agg.endTime),
      status: agg.hasError ? ("error" as const) : ("ok" as const),
      spanCount: agg.spanCount,
      inputTokens: agg.inputTokens,
      outputTokens: agg.outputTokens,
      totalCost: agg.totalCost,
      inputPreview: truncate(root?.input ?? null, PREVIEW_CHARS),
      outputPreview: truncate(root?.output ?? null, PREVIEW_CHARS),
      tags,
      updatedAt: new Date(),
    };

    await db
      .insert(traces)
      .values(values)
      .onConflictDoUpdate({
        target: [traces.projectId, traces.traceId],
        set: {
          name: sql`coalesce(excluded.name, ${traces.name})`,
          sessionId: sql`coalesce(excluded.session_id, ${traces.sessionId})`,
          userId: sql`coalesce(excluded.user_id, ${traces.userId})`,
          environment: sql`coalesce(excluded.environment, ${traces.environment})`,
          // Like session_id: once any batch says this is an eval trace, it stays one.
          evalRunId: sql`coalesce(excluded.eval_run_id, ${traces.evalRunId})`,
          startTime: values.startTime,
          endTime: values.endTime,
          status: values.status,
          spanCount: values.spanCount,
          inputTokens: values.inputTokens,
          outputTokens: values.outputTokens,
          totalCost: values.totalCost,
          inputPreview: sql`coalesce(excluded.input_preview, ${traces.inputPreview})`,
          outputPreview: sql`coalesce(excluded.output_preview, ${traces.outputPreview})`,
          tags: sql`(select array(select distinct unnest(${traces.tags} || excluded.tags)))`,
          updatedAt: values.updatedAt,
        },
      });
  }

  async getTrace(scope: ProjectScope, traceId: string): Promise<TraceDetail | null> {
    const [row] = await this.db
      .select()
      .from(traces)
      .where(and(eq(traces.projectId, scope.projectId), eq(traces.traceId, traceId)))
      .limit(1);
    if (!row) return null;

    const spanRows = await this.db
      .select()
      .from(spans)
      .where(and(eq(spans.projectId, scope.projectId), eq(spans.traceId, traceId)))
      .orderBy(asc(spans.startTime));

    return {
      ...toSummary(row),
      spans: spanRows.map((s) => ({
        traceId: s.traceId,
        spanId: s.spanId,
        parentSpanId: s.parentSpanId,
        name: s.name,
        kind: s.kind,
        status: s.status,
        statusMessage: s.statusMessage,
        startTime: s.startTime,
        endTime: s.endTime,
        durationMs: s.durationMs,
        model: s.model,
        provider: s.provider,
        inputTokens: s.inputTokens,
        outputTokens: s.outputTokens,
        cost: s.cost,
        input: s.input,
        output: s.output,
        sessionId: null,
        userId: null,
        environment: null,
        tags: [],
        evalRunId: row.evalRunId,
        evalCaseId: attrString(s.attributes, "inspectra.eval.case_id"),
        evalTrial: attrInt(s.attributes, "inspectra.eval.trial"),
        attributes: s.attributes,
      })),
    };
  }

  async listTraces(scope: ProjectScope, query: TraceQuery = {}): Promise<Page<TraceSummary>> {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const conditions = [eq(traces.projectId, scope.projectId)];

    if (!query.includeEval) conditions.push(isNull(traces.evalRunId));
    if (query.status) conditions.push(eq(traces.status, query.status));
    if (query.search) {
      const term = `%${query.search}%`;
      const match = or(
        ilike(traces.name, term),
        ilike(traces.traceId, term),
        ilike(traces.sessionId, term),
        ilike(traces.userId, term),
      );
      if (match) conditions.push(match);
    }
    const cursor = decodeCursor(query.cursor);
    if (cursor) {
      const before = or(
        lt(traces.startTime, cursor.startTime),
        and(eq(traces.startTime, cursor.startTime), lt(traces.traceId, cursor.traceId)),
      );
      if (before) conditions.push(before);
    }

    const rows = await this.db
      .select()
      .from(traces)
      .where(and(...conditions))
      .orderBy(desc(traces.startTime), desc(traces.traceId))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map(toSummary);
    const last = items.at(-1);
    return {
      items,
      nextCursor: hasMore && last ? encodeCursor(last.startTime, last.traceId) : null,
    };
  }

  async getTraceFacts(scope: ProjectScope, traceId: string): Promise<TraceFacts | null> {
    const [row] = await this.db
      .select()
      .from(traces)
      .where(and(eq(traces.projectId, scope.projectId), eq(traces.traceId, traceId)))
      .limit(1);
    if (!row) return null;
    const spanRows = await this.db
      .select({
        name: spans.name,
        kind: spans.kind,
        model: spans.model,
        status: spans.status,
        startTime: spans.startTime,
        attributes: spans.attributes,
      })
      .from(spans)
      .where(and(eq(spans.projectId, scope.projectId), eq(spans.traceId, traceId)));
    return deriveTraceFacts(toSummary(row), spanRows);
  }

  async markSettled(scope: ProjectScope, traceId: string): Promise<void> {
    await this.db
      .update(traces)
      .set({ settledAt: new Date() })
      .where(and(eq(traces.projectId, scope.projectId), eq(traces.traceId, traceId)));
  }

  /** Fetch several traces at once (used by judges and findings views). */
  async getSummaries(scope: ProjectScope, traceIds: string[]): Promise<TraceSummary[]> {
    if (traceIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(traces)
      .where(and(eq(traces.projectId, scope.projectId), inArray(traces.traceId, traceIds)));
    return rows.map(toSummary);
  }
}

function toSummary(row: typeof traces.$inferSelect): TraceSummary {
  return {
    traceId: row.traceId,
    name: row.name,
    sessionId: row.sessionId,
    userId: row.userId,
    environment: row.environment,
    startTime: row.startTime,
    endTime: row.endTime,
    status: row.status,
    spanCount: row.spanCount,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    totalCost: row.totalCost,
    inputPreview: row.inputPreview,
    outputPreview: row.outputPreview,
    tags: row.tags,
    evalRunId: row.evalRunId,
  };
}

const attrString = (attrs: Record<string, unknown>, key: string): string | null => {
  const v = attrs[key];
  return typeof v === "string" && v !== "" ? v : null;
};

const attrInt = (attrs: Record<string, unknown>, key: string): number | null => {
  const n = Number(attrs[key]);
  return attrs[key] !== undefined && Number.isInteger(n) && n >= 0 ? n : null;
};

function encodeCursor(startTime: Date, traceId: string): string {
  return Buffer.from(JSON.stringify([startTime.toISOString(), traceId])).toString("base64url");
}

function decodeCursor(cursor?: string | null): { startTime: Date; traceId: string } | null {
  if (!cursor) return null;
  try {
    const [iso, traceId] = JSON.parse(Buffer.from(cursor, "base64url").toString()) as [
      string,
      string,
    ];
    return { startTime: new Date(iso), traceId };
  } catch {
    return null;
  }
}
