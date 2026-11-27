import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { judges, patterns } from "./intelligence";
import { projects } from "./tenancy";
import { traces } from "./traces";

/** Stored grader verdict on one eval trial; mirrors GraderResult in @inspectra/core. */
export interface StoredGraderResult {
  grader_id: string;
  grader_type: "llm" | "code" | "human" | "local";
  name: string;
  passed: boolean;
  reason: string;
}

/**
 * A human's binary verdict on a trace: overall (judge_id null) or agreeing/disagreeing with one
 * judge. One row per (trace, judge) including the overall row, enforced with NULLS NOT DISTINCT.
 */
export const humanAnnotations = pgTable(
  "human_annotations",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    id: text("id").primaryKey(),
    traceId: text("trace_id").notNull(),
    judgeId: text("judge_id").references(() => judges.id, { onDelete: "cascade" }),
    failed: boolean("failed").notNull(),
    note: text("note").notNull().default(""),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("human_annotations_trace_judge_uq")
      .on(t.projectId, t.traceId, t.judgeId)
      .nullsNotDistinct(),
    index("human_annotations_project_judge_idx").on(t.projectId, t.judgeId),
    foreignKey({
      name: "human_annotations_trace_fk",
      columns: [t.projectId, t.traceId],
      foreignColumns: [traces.projectId, traces.traceId],
    }).onDelete("cascade"),
  ],
);

/** A named, versioned set of inputs. Every item change bumps current_version. */
export const datasets = pgTable(
  "datasets",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    currentVersion: integer("current_version").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("datasets_project_name_uq").on(t.projectId, t.name)],
);

/**
 * One input of a dataset. Rows are never edited in place: an edit removes the old row (sets
 * version_removed) and adds a new one, so every past version stays reproducible.
 * Visible at version v when version_added <= v and (version_removed is null or > v).
 *
 * The (project_id, source_trace_id) FK to traces is added in a custom migration so it can use
 * ON DELETE SET NULL (source_trace_id): project_id is part of the key and must stay set.
 */
export const datasetItems = pgTable(
  "dataset_items",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    id: text("id").primaryKey(),
    datasetId: text("dataset_id")
      .notNull()
      .references(() => datasets.id, { onDelete: "cascade" }),
    versionAdded: integer("version_added").notNull(),
    versionRemoved: integer("version_removed"),
    input: jsonb("input").$type<unknown>().notNull(),
    expectedOutput: jsonb("expected_output").$type<unknown>(),
    notes: text("notes").notNull().default(""),
    sourceTraceId: text("source_trace_id"),
    sourcePatternId: text("source_pattern_id").references(() => patterns.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("dataset_items_dataset_version_idx").on(t.projectId, t.datasetId, t.versionAdded),
    index("dataset_items_source_trace_idx")
      .on(t.projectId, t.sourceTraceId)
      .where(sql`${t.sourceTraceId} is not null`),
  ],
);

export const EVAL_RUN_STATUSES = ["running", "completed", "failed"] as const;
export const EVAL_RUN_ITEM_STATUSES = ["pending", "graded", "error"] as const;

/** One evaluation of a dataset version: trials_per_item trials of every item. */
export const evalRuns = pgTable(
  "eval_runs",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    id: text("id").primaryKey(),
    datasetId: text("dataset_id")
      .notNull()
      .references(() => datasets.id, { onDelete: "cascade" }),
    datasetVersion: integer("dataset_version").notNull(),
    name: text("name").notNull(),
    versionTag: text("version_tag"),
    trialsPerItem: integer("trials_per_item").notNull().default(1),
    judgeIds: jsonb("judge_ids").$type<string[]>().notNull().default([]),
    codeChecks: jsonb("code_checks").$type<unknown[]>().notNull().default([]),
    status: text("status").$type<(typeof EVAL_RUN_STATUSES)[number]>().notNull().default("running"),
    summaryMetrics: jsonb("summary_metrics").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("eval_runs_project_created_idx").on(t.projectId, t.createdAt.desc()),
    index("eval_runs_project_dataset_idx").on(t.projectId, t.datasetId),
    check("eval_runs_status_ck", sql`${t.status} in ('running', 'completed', 'failed')`),
    check("eval_runs_trials_ck", sql`${t.trialsPerItem} between 1 and 20`),
  ],
);

/** One trial of one dataset item in a run. Id = stableId(project, run, item, trial). */
export const evalRunItems = pgTable(
  "eval_run_items",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    id: text("id").primaryKey(),
    evalRunId: text("eval_run_id")
      .notNull()
      .references(() => evalRuns.id, { onDelete: "cascade" }),
    datasetItemId: text("dataset_item_id")
      .notNull()
      .references(() => datasetItems.id, { onDelete: "cascade" }),
    trialIndex: integer("trial_index").notNull(),
    traceId: text("trace_id"),
    passed: boolean("passed"),
    latencyMs: integer("latency_ms"),
    costUsd: doublePrecision("cost_usd"),
    graderResults: jsonb("grader_results").$type<StoredGraderResult[]>().notNull().default([]),
    status: text("status")
      .$type<(typeof EVAL_RUN_ITEM_STATUSES)[number]>()
      .notNull()
      .default("pending"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    gradedAt: timestamp("graded_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("eval_run_items_trial_uq").on(
      t.projectId,
      t.evalRunId,
      t.datasetItemId,
      t.trialIndex,
    ),
    index("eval_run_items_run_status_idx").on(t.projectId, t.evalRunId, t.status),
    check("eval_run_items_status_ck", sql`${t.status} in ('pending', 'graded', 'error')`),
  ],
);
