import {
  type FindingVerdict,
  type Judgement,
  newId,
  type ProjectScope,
  stableId,
  ValidationError,
} from "@inspectra/core";
import {
  type Database,
  findings,
  judges,
  judgeVersions,
  patternHits,
  patterns,
} from "@inspectra/db";
import { estimateCost } from "@inspectra/otel";
import { and, desc, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { type CodeCheckConfig, checkName, codeCheckConfigSchema } from "./code-graders";
import {
  type CategoryConfig,
  categoriesSchema,
  type OutputField,
  outputFieldsSchema,
} from "./output-fields";
import { type TriggerCondition, triggerConditionsSchema } from "./triggers";

export type JudgeRow = typeof judges.$inferSelect;
export type JudgeVersionRow = typeof judgeVersions.$inferSelect;
export type FindingRow = typeof findings.$inferSelect;

/** Upper bound on a judge's criteria text (the v2 templates run to ~4k). */
export const MAX_JUDGE_PROMPT_CHARS = 12_000;

export async function listJudges(db: Database, scope: ProjectScope): Promise<JudgeRow[]> {
  return db
    .select()
    .from(judges)
    .where(eq(judges.projectId, scope.projectId))
    .orderBy(desc(judges.createdAt));
}

export async function listEnabledJudges(db: Database, scope: ProjectScope): Promise<JudgeRow[]> {
  return db
    .select()
    .from(judges)
    .where(and(eq(judges.projectId, scope.projectId), eq(judges.enabled, true)));
}

export async function getJudge(db: Database, scope: ProjectScope, judgeId: string) {
  const [row] = await db
    .select()
    .from(judges)
    .where(and(eq(judges.projectId, scope.projectId), eq(judges.id, judgeId)))
    .limit(1);
  return row ?? null;
}

export async function getJudgeVersion(
  db: Database,
  scope: ProjectScope,
  judgeId: string,
  version: number,
): Promise<JudgeVersionRow | null> {
  const [row] = await db
    .select()
    .from(judgeVersions)
    .where(
      and(
        eq(judgeVersions.projectId, scope.projectId),
        eq(judgeVersions.judgeId, judgeId),
        eq(judgeVersions.version, version),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The parts of a judge that change what it asks. Editing any of them creates a new version. */
export interface JudgeDefinition {
  prompt: string;
  categories: CategoryConfig[];
  outputFields: OutputField[];
}

export const JUDGE_KINDS = ["llm", "code"] as const;
export type JudgeKind = (typeof JUDGE_KINDS)[number];

export interface CreateJudgeInput {
  name: string;
  /** Required for LLM judges; optional description for code graders. */
  prompt: string;
  /** Defaults to `llm`. A `code` grader needs `codeConfig` and never calls an LLM. */
  kind?: JudgeKind;
  codeConfig?: unknown;
  sampleRate: number;
  template?: string | null;
  categories?: unknown;
  outputFields?: unknown;
  triggerConditions?: unknown;
}

export interface UpdateJudgeInput {
  name?: string;
  prompt?: string;
  /** Code graders only; replaces the checks (and bumps the version). */
  codeConfig?: unknown;
  sampleRate?: number;
  categories?: unknown;
  outputFields?: unknown;
  triggerConditions?: unknown;
}

const clampRate = (rate: number) => Math.min(100, Math.max(0, Math.round(rate)));

/** Zod at the edge: a bad field/category/trigger is a 400, never a stored judge that fails later. */
function parseOrThrow<S extends z.ZodType>(schema: S, value: unknown, what: string): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
    throw new ValidationError(`Invalid ${what}${path}: ${issue?.message ?? "invalid"}`);
  }
  return result.data;
}

function parsePrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (trimmed.length < 10 || trimmed.length > MAX_JUDGE_PROMPT_CHARS)
    throw new ValidationError(
      `The criteria must be 10 to ${MAX_JUDGE_PROMPT_CHARS.toLocaleString("en")} characters.`,
    );
  return trimmed;
}

/** Validates a code grader's checks; a bad config is a 400, never a stored grader. */
export function parseCodeConfig(value: unknown): CodeCheckConfig {
  return parseOrThrow(codeCheckConfigSchema, value, "code checks");
}

/** A code grader's prompt column holds a readable description, defaulting to its checks. */
function codeGraderPrompt(prompt: string | undefined, config: CodeCheckConfig): string {
  const trimmed = prompt?.trim() ?? "";
  const text = trimmed || `Code checks: ${config.checks.map(checkName).join("; ")}`;
  return text.slice(0, MAX_JUDGE_PROMPT_CHARS);
}

/** Creates a judge and its v1 snapshot together, so every judge has a version row. */
export async function createJudge(db: Database, scope: ProjectScope, input: CreateJudgeInput) {
  const kind: JudgeKind = input.kind ?? "llm";
  if (!JUDGE_KINDS.includes(kind)) throw new ValidationError(`Unknown judge kind: ${kind}`);
  const codeConfig = kind === "code" ? parseCodeConfig(input.codeConfig) : null;
  const prompt = codeConfig
    ? codeGraderPrompt(input.prompt, codeConfig)
    : parsePrompt(input.prompt);
  const categories = parseOrThrow(categoriesSchema, input.categories ?? [], "categories");
  const outputFields = parseOrThrow(outputFieldsSchema, input.outputFields ?? [], "output fields");
  const triggerConditions = parseOrThrow(
    triggerConditionsSchema,
    input.triggerConditions ?? [],
    "trigger conditions",
  );
  const id = newId("jdg");
  await db.transaction(async (tx) => {
    await tx.insert(judges).values({
      id,
      projectId: scope.projectId,
      name: input.name,
      prompt,
      kind,
      codeConfig,
      sampleRate: clampRate(input.sampleRate),
      template: input.template ?? null,
      categories,
      outputFields,
      triggerConditions,
      version: 1,
    });
    await tx.insert(judgeVersions).values({
      judgeId: id,
      version: 1,
      projectId: scope.projectId,
      prompt,
      categories,
      outputFields,
    });
  });
  return id;
}

/** Stable comparison for jsonb values (key order from Postgres can differ from ours). */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );

/**
 * Edits a judge. The version is bumped (and a judge_versions snapshot written) only when
 * the prompt, categories or output fields change, under a row lock so two concurrent
 * edits can't both claim the same version number. Name, sample rate and triggers decide
 * which traces get judged, not how, so they don't create versions.
 */
export async function updateJudge(
  db: Database,
  scope: ProjectScope,
  judgeId: string,
  input: UpdateJudgeInput,
): Promise<{ version: number; bumped: boolean } | null> {
  const parsedCodeConfig =
    input.codeConfig === undefined ? undefined : parseCodeConfig(input.codeConfig);
  const categories =
    input.categories === undefined
      ? undefined
      : parseOrThrow(categoriesSchema, input.categories, "categories");
  const outputFields =
    input.outputFields === undefined
      ? undefined
      : parseOrThrow(outputFieldsSchema, input.outputFields, "output fields");
  const triggerConditions =
    input.triggerConditions === undefined
      ? undefined
      : parseOrThrow(triggerConditionsSchema, input.triggerConditions, "trigger conditions");

  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(judges)
      .where(and(eq(judges.projectId, scope.projectId), eq(judges.id, judgeId)))
      .for("update")
      .limit(1);
    if (!current) return null;
    if (current.kind !== "code" && parsedCodeConfig !== undefined)
      throw new ValidationError("Only code graders have code checks.");
    const codeConfig =
      current.kind === "code"
        ? (parsedCodeConfig ?? parseCodeConfig(current.codeConfig))
        : undefined;
    const prompt =
      input.prompt === undefined
        ? undefined
        : codeConfig
          ? codeGraderPrompt(input.prompt, codeConfig)
          : parsePrompt(input.prompt);

    const next: JudgeDefinition = {
      prompt: prompt ?? current.prompt,
      categories: categories ?? current.categories,
      outputFields: outputFields ?? (current.outputFields as OutputField[]),
    };
    const bumped =
      next.prompt !== current.prompt ||
      canonical(next.categories) !== canonical(current.categories) ||
      canonical(next.outputFields) !== canonical(current.outputFields) ||
      (parsedCodeConfig !== undefined &&
        canonical(parsedCodeConfig) !== canonical(current.codeConfig));
    const version = bumped ? current.version + 1 : current.version;

    if (bumped)
      await tx
        .insert(judgeVersions)
        .values({ judgeId, version, projectId: scope.projectId, ...next })
        .onConflictDoNothing();

    await tx
      .update(judges)
      .set({
        ...next,
        version,
        ...(parsedCodeConfig !== undefined && { codeConfig: parsedCodeConfig }),
        ...(input.name !== undefined && { name: input.name }),
        ...(input.sampleRate !== undefined && { sampleRate: clampRate(input.sampleRate) }),
        ...(triggerConditions !== undefined && { triggerConditions }),
        updatedAt: new Date(),
      })
      .where(and(eq(judges.projectId, scope.projectId), eq(judges.id, judgeId)));
    return { version, bumped };
  });
}

export async function setJudgeEnabled(
  db: Database,
  scope: ProjectScope,
  judgeId: string,
  enabled: boolean,
) {
  await db
    .update(judges)
    .set({ enabled, updatedAt: new Date() })
    .where(and(eq(judges.projectId, scope.projectId), eq(judges.id, judgeId)));
}

export async function deleteJudge(db: Database, scope: ProjectScope, judgeId: string) {
  await db.delete(judges).where(and(eq(judges.projectId, scope.projectId), eq(judges.id, judgeId)));
}

/**
 * Stored trigger conditions were validated on write; re-parsing on read normalises
 * shorthand and guards against rows written by older code. Null means unreadable.
 */
export function parseStoredTriggers(value: unknown): TriggerCondition[] | null {
  const result = triggerConditionsSchema.safeParse(value);
  return result.success ? result.data : null;
}

export const findingId = (scope: ProjectScope, traceId: string, judgeId: string) =>
  stableId("fnd", scope.projectId, traceId, judgeId);

export interface FindingUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

export type FindingInput = {
  traceId: string;
  judgeId: string;
  judgeVersion: number;
  /** The model that actually answered (or was last tried, for an error). */
  model: string;
  usage: FindingUsage;
} & ({ judgement: Judgement } | { error: string });

export interface UpsertFindingResult {
  findingId: string;
  verdict: FindingVerdict;
  /** False when an error was not stored because a real verdict already exists. */
  written: boolean;
  /** The pattern the finding was detached from because its verdict or version changed. */
  detachedFrom: string | null;
  /**
   * Changes on every write of the finding (the write time, base 36). Downstream job ids
   * include it so a re-judged finding is never deduplicated against an older job.
   */
  revision: string;
}

const revisionOf = (writtenAt: Date) => writtenAt.getTime().toString(36);

/**
 * Idempotent: re-judging a trace replaces the previous verdict.
 *
 * When the verdict or judge version changes, the finding leaves its pattern (hit count
 * decremented) so grouping reflects the new judgement; the caller re-queues grouping if
 * it still fails. An `error` never overwrites a real verdict: a flaky provider should not
 * erase a finding someone may be looking at.
 */
export async function upsertFinding(
  db: Database,
  scope: ProjectScope,
  input: FindingInput,
): Promise<UpsertFindingResult> {
  const id = findingId(scope, input.traceId, input.judgeId);
  const isError = "error" in input;
  const j = isError ? null : input.judgement;
  const verdict: FindingVerdict = j ? j.verdict : "error";
  // Written together and from one value on every path: the CHECK constraint
  // findings_verdict_ck rejects a row where they disagree.
  const failed = verdict === "fail";
  const writtenAt = new Date();
  const cost =
    estimateCost(
      input.model,
      input.usage.inputTokens,
      // Reasoning tokens are already included in outputTokens (LlmUsage contract).
      input.usage.outputTokens,
    ) ?? 0;
  const values = {
    id,
    projectId: scope.projectId,
    traceId: input.traceId,
    judgeId: input.judgeId,
    verdict,
    failed,
    summary: j?.summary ?? "",
    reason: j?.reason ?? "",
    // The legacy enum column has no "none"; the verdict says it was a pass.
    severity: j && j.severity !== "none" ? j.severity : ("low" as const),
    category: j?.category ?? "",
    evidence: j?.evidence ?? [],
    data: j?.data ?? {},
    error: isError ? input.error : "",
    judgeVersion: input.judgeVersion,
    model: input.model,
    inputTokens: input.usage.inputTokens,
    outputTokens: input.usage.outputTokens,
    reasoningTokens: input.usage.reasoningTokens,
    cost,
    // Doubles as "last judged at": every upsert resets it.
    createdAt: writtenAt,
  };
  const { id: _id, projectId: _p, traceId: _t, judgeId: _j, ...updatable } = values;

  return db.transaction(async (tx) => {
    const [previous] = await tx
      .select({
        verdict: findings.verdict,
        judgeVersion: findings.judgeVersion,
        createdAt: findings.createdAt,
      })
      .from(findings)
      .where(and(eq(findings.projectId, scope.projectId), eq(findings.id, id)))
      .for("update")
      .limit(1);

    if (isError && previous && previous.verdict !== "error")
      return {
        findingId: id,
        verdict: previous.verdict as FindingVerdict,
        written: false,
        detachedFrom: null,
        revision: revisionOf(previous.createdAt),
      };

    await tx
      .insert(findings)
      .values(values)
      .onConflictDoUpdate({ target: findings.id, set: updatable });

    const changed =
      !!previous && (previous.verdict !== verdict || previous.judgeVersion !== input.judgeVersion);
    const detachedFrom = changed
      ? await detachFromPattern(tx as unknown as Database, scope, id)
      : null;
    return { findingId: id, verdict, written: true, detachedFrom, revision: revisionOf(writtenAt) };
  });
}

/** Removes a finding's pattern hit, if any, and keeps the pattern's hit count in step. */
async function detachFromPattern(
  db: Database,
  scope: ProjectScope,
  findingIdValue: string,
): Promise<string | null> {
  const [hit] = await db
    .delete(patternHits)
    .where(eq(patternHits.findingId, findingIdValue))
    .returning({ patternId: patternHits.patternId });
  if (!hit) return null;
  await db
    .update(patterns)
    .set({ hitCount: sql`greatest(${patterns.hitCount} - 1, 0)` })
    .where(and(eq(patterns.projectId, scope.projectId), eq(patterns.id, hit.patternId)));
  return hit.patternId;
}

export async function getFinding(db: Database, scope: ProjectScope, id: string) {
  const [row] = await db
    .select()
    .from(findings)
    .where(and(eq(findings.projectId, scope.projectId), eq(findings.id, id)))
    .limit(1);
  return row ?? null;
}

export async function listFindingsForTrace(db: Database, scope: ProjectScope, traceId: string) {
  return db
    .select({ finding: findings, judgeName: judges.name })
    .from(findings)
    .innerJoin(judges, eq(judges.id, findings.judgeId))
    .where(and(eq(findings.projectId, scope.projectId), eq(findings.traceId, traceId)))
    .orderBy(desc(findings.createdAt));
}
