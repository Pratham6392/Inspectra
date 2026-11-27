import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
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

/** Stored shapes of a judge's configurable parts. Validated by @inspectra/judges before writing. */
export interface StoredJudgeCategory {
  id: string;
  what: string;
  notFor: string;
}

export interface StoredOutputField {
  name: string;
  type: "string" | "number" | "boolean" | "enum";
  description: string;
  options?: string[];
}

export interface StoredTriggerCondition {
  field: string;
  op: string;
  value: string | number | (string | number)[];
  key?: string;
}

export interface StoredEvidence {
  spanId: string;
  n: number;
  quote: string;
  verified: boolean;
}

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
    /** Bumped when prompt, categories or output fields change; a snapshot lives in judge_versions. */
    version: integer("version").notNull().default(1),
    /** Id of the template the judge was created from, if any. */
    template: text("template"),
    categories: jsonb("categories").$type<StoredJudgeCategory[]>().notNull().default([]),
    outputFields: jsonb("output_fields").$type<StoredOutputField[]>().notNull().default([]),
    /** `llm` asks a model; `code` runs deterministic checks from code_config, no LLM. */
    kind: text("kind").$type<"llm" | "code">().notNull().default("llm"),
    /** Code graders only: the checks to run, validated by @inspectra/judges before writing. */
    codeConfig: jsonb("code_config").$type<unknown>(),
    triggerConditions: jsonb("trigger_conditions")
      .$type<StoredTriggerCondition[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("judges_project_idx").on(t.projectId)],
);

/**
 * Immutable snapshot of what a judge asked at a given version, so findings and eval runs
 * can say exactly which criteria produced them.
 */
export const judgeVersions = pgTable(
  "judge_versions",
  {
    judgeId: text("judge_id")
      .notNull()
      .references(() => judges.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    prompt: text("prompt").notNull(),
    categories: jsonb("categories").$type<StoredJudgeCategory[]>().notNull().default([]),
    outputFields: jsonb("output_fields").$type<StoredOutputField[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.judgeId, t.version] }),
    index("judge_versions_project_idx").on(t.projectId),
  ],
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
    /** The model that actually answered (may be the fallback). */
    model: text("model").notNull(),
    /**
     * pass | fail | error. Strictly binary: 'error' means the judge could not run and is not a
     * grade. `failed` always equals verdict = 'fail' (CHECK below). No default, so a writer
     * that forgets the verdict fails loudly instead of storing a wrong one.
     */
    verdict: text("verdict").notNull(),
    judgeVersion: integer("judge_version").notNull().default(1),
    category: text("category").notNull().default(""),
    evidence: jsonb("evidence").$type<StoredEvidence[]>().notNull().default([]),
    data: jsonb("data").$type<Record<string, string | number | boolean>>().notNull().default({}),
    /** Why the judge could not reach a verdict (verdict = 'error'). */
    error: text("error").notNull().default(""),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    /** USD, estimated from the answering model's price. */
    cost: real("cost").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("findings_trace_judge_uq").on(t.projectId, t.traceId, t.judgeId),
    index("findings_project_created_idx").on(t.projectId, t.createdAt.desc()),
    check(
      "findings_verdict_ck",
      sql`${t.verdict} in ('pass', 'fail', 'error') and (${t.verdict} = 'error' or ${t.failed} = (${t.verdict} = 'fail'))`,
    ),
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
