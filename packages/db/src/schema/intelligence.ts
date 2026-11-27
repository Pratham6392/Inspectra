import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";
import { projects } from "./tenancy";

/**
 * Embedding size is fixed by the column. It must match EMBEDDING_DIMENSIONS.
 * Changing it requires a migration.
 */
export const EMBEDDING_DIMENSIONS = 768;

export const severity = pgEnum("severity", ["low", "medium", "high"]);
export const patternStatus = pgEnum("pattern_status", ["open", "resolved", "dismissed"]);

/** An LLM judge: a prompt that grades sampled traces. */
export const judges = pgTable(
  "judges",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prompt: text("prompt").notNull(),
    /** Percent of traces to judge, 0–100. */
    sampleRate: integer("sample_rate").notNull().default(100),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("judges_project_idx").on(t.projectId)],
);

/** A judge's verdict on one trace. Id is deterministic (trace + judge), so retries upsert. */
export const findings = pgTable(
  "findings",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    traceId: text("trace_id").notNull(),
    judgeId: text("judge_id")
      .notNull()
      .references(() => judges.id, { onDelete: "cascade" }),
    failed: boolean("failed").notNull(),
    summary: text("summary").notNull(),
    reason: text("reason").notNull(),
    severity: severity("severity").notNull().default("low"),
    model: text("model").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("findings_trace_judge_uq").on(t.projectId, t.traceId, t.judgeId),
    index("findings_project_created_idx").on(t.projectId, t.createdAt.desc()),
  ],
);

/** A recurring failure: similar failed findings grouped together. */
export const patterns = pgTable(
  "patterns",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    judgeId: text("judge_id")
      .notNull()
      .references(() => judges.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    status: patternStatus("status").notNull().default("open"),
    hitCount: integer("hit_count").notNull().default(0),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("patterns_project_judge_idx").on(t.projectId, t.judgeId)],
);

export const patternHits = pgTable(
  "pattern_hits",
  {
    patternId: text("pattern_id")
      .notNull()
      .references(() => patterns.id, { onDelete: "cascade" }),
    findingId: text("finding_id")
      .notNull()
      .references(() => findings.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.patternId, t.findingId] }),
    uniqueIndex("pattern_hits_finding_uq").on(t.findingId),
  ],
);
