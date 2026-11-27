import { sql } from "drizzle-orm";
import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { projects } from "./tenancy";

export const spanKind = pgEnum("span_kind", [
  "agent",
  "llm",
  "tool",
  "retriever",
  "embedding",
  "chain",
  "span",
]);
export const spanStatus = pgEnum("span_status", ["ok", "error", "unset"]);

/**
 * One row per agent run. Aggregates (cost, tokens, span count) are recomputed
 * from spans on every ingested batch, so out-of-order batches stay consistent.
 */
export const traces = pgTable(
  "traces",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    traceId: text("trace_id").notNull(),
    name: text("name"),
    sessionId: text("session_id"),
    userId: text("user_id"),
    environment: text("environment"),
    startTime: timestamp("start_time", { withTimezone: true }).notNull(),
    endTime: timestamp("end_time", { withTimezone: true }).notNull(),
    status: spanStatus("status").notNull().default("unset"),
    spanCount: integer("span_count").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    totalCost: doublePrecision("total_cost").notNull().default(0),
    inputPreview: text("input_preview"),
    outputPreview: text("output_preview"),
    tags: text("tags").array().notNull().default([]),
    /** Set when the trace was produced by an eval run; such traces stay out of production views. */
    evalRunId: text("eval_run_id"),
    /** When trace-settle last ran: the trace had stopped receiving spans. */
    settledAt: timestamp("settled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.traceId] }),
    index("traces_project_start_idx").on(t.projectId, t.startTime.desc()),
    index("traces_project_session_idx").on(t.projectId, t.sessionId),
    index("traces_project_eval_run_idx")
      .on(t.projectId, t.evalRunId)
      .where(sql`${t.evalRunId} is not null`),
  ],
);

export const spans = pgTable(
  "spans",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    traceId: text("trace_id").notNull(),
    spanId: text("span_id").notNull(),
    parentSpanId: text("parent_span_id"),
    name: text("name").notNull(),
    kind: spanKind("kind").notNull().default("span"),
    status: spanStatus("status").notNull().default("unset"),
    statusMessage: text("status_message"),
    startTime: timestamp("start_time", { withTimezone: true }).notNull(),
    endTime: timestamp("end_time", { withTimezone: true }).notNull(),
    durationMs: integer("duration_ms").notNull().default(0),
    model: text("model"),
    provider: text("provider"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cost: doublePrecision("cost"),
    input: text("input"),
    output: text("output"),
    attributes: jsonb("attributes").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.traceId, t.spanId] }),
    index("spans_project_start_idx").on(t.projectId, t.startTime.desc()),
  ],
);
