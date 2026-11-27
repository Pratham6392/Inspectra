import {
  type EvalSummaryMetrics,
  type GraderResult,
  NotFoundError,
  newId,
  type ProjectScope,
  stableId,
  ValidationError,
} from "@inspectra/core";
import { type Database, datasetItems, evalRunItems, evalRuns, judges } from "@inspectra/db";
import { and, asc, count, desc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDataset, visibleAt } from "./datasets";
import {
  computeMcNemar,
  computePassAtK,
  computePassPowK,
  computePassRate,
  type McNemarResult,
} from "./stats";

export type EvalRunRow = typeof evalRuns.$inferSelect;
export type EvalRunItemRow = typeof evalRunItems.$inferSelect;

export const MAX_TRIALS_PER_ITEM = 20;

export const createRunInputSchema = z.object({
  /** Dataset id or exact name. */
  dataset: z.string().min(1),
  name: z.string().trim().min(1).max(200),
  versionTag: z.string().trim().max(200).nullable().optional(),
  trials: z.number().int().min(1).max(MAX_TRIALS_PER_ITEM).default(1),
  /** Judge ids or exact names. */
  judges: z.array(z.string().min(1)).max(20).default([]),
  /** Code checks run on every trial; validated by the caller against the code-grader schema. */
  codeChecks: z.array(z.record(z.string(), z.unknown())).max(50).default([]),
});
export type CreateRunInput = z.input<typeof createRunInputSchema>;

const scopedRun = (scope: ProjectScope, runId: string) =>
  and(eq(evalRuns.projectId, scope.projectId), eq(evalRuns.id, runId));

/** Resolves judge references (id or exact name). An ambiguous name lists the matching ids. */
export async function resolveJudgeRefs(
  db: Database,
  scope: ProjectScope,
  refs: readonly string[],
): Promise<string[]> {
  if (refs.length === 0) return [];
  const rows = await db
    .select({ id: judges.id, name: judges.name })
    .from(judges)
    .where(
      and(
        eq(judges.projectId, scope.projectId),
        or(inArray(judges.id, [...refs]), inArray(judges.name, [...refs])),
      ),
    );
  const ids = refs.map((ref) => {
    const byId = rows.find((r) => r.id === ref);
    if (byId) return byId.id;
    const byName = rows.filter((r) => r.name === ref);
    if (byName.length === 0) throw new NotFoundError(`Judge not found: ${ref}`);
    if (byName.length > 1)
      throw new ValidationError(
        `Judge name "${ref}" is ambiguous; use an id: ${byName.map((r) => r.id).join(", ")}`,
      );
    return (byName[0] as { id: string }).id;
  });
  return [...new Set(ids)];
}

/** Creates a run pinned to the dataset's current version. */
export async function createRun(
  db: Database,
  scope: ProjectScope,
  input: CreateRunInput,
): Promise<EvalRunRow> {
  const parsed = createRunInputSchema.parse(input);
  const dataset = await getDataset(db, scope, parsed.dataset);
  if (!dataset) throw new NotFoundError("Dataset not found");
  if (dataset.currentVersion === 0) throw new ValidationError("The dataset has no items yet.");
  const judgeIds = await resolveJudgeRefs(db, scope, parsed.judges);
  const [row] = await db
    .insert(evalRuns)
    .values({
      id: newId("run"),
      projectId: scope.projectId,
      datasetId: dataset.id,
      datasetVersion: dataset.currentVersion,
      name: parsed.name,
      versionTag: parsed.versionTag ?? null,
      trialsPerItem: parsed.trials,
      judgeIds,
      codeChecks: parsed.codeChecks,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return row;
}

export async function getRunRow(
  db: Database,
  scope: ProjectScope,
  runId: string,
): Promise<EvalRunRow | null> {
  const [row] = await db.select().from(evalRuns).where(scopedRun(scope, runId)).limit(1);
  return row ?? null;
}

export const runItemId = (scope: ProjectScope, runId: string, itemId: string, trial: number) =>
  stableId("eri", scope.projectId, runId, itemId, String(trial));

export const registerTrialSchema = z.object({
  datasetItemId: z.string().min(1),
  trialIndex: z.number().int().min(0),
  traceId: z.string().min(1).nullable().optional(),
});
export type RegisterTrialInput = z.input<typeof registerTrialSchema>;

/**
 * Registers one trial (idempotent: the id is stable). Re-registering with a different trace
 * resets the grade so the new trace is graded; the same trace keeps the existing grade.
 */
export async function registerTrial(
  db: Database,
  scope: ProjectScope,
  runId: string,
  input: RegisterTrialInput,
): Promise<EvalRunItemRow> {
  const parsed = registerTrialSchema.parse(input);
  const run = await getRunRow(db, scope, runId);
  if (!run) throw new NotFoundError("Eval run not found");
  if (run.status !== "running") throw new ValidationError(`The eval run is ${run.status}.`);
  if (parsed.trialIndex >= run.trialsPerItem)
    throw new ValidationError(
      `trial_index must be below ${run.trialsPerItem} (the run's trials per item).`,
    );
  const [item] = await db
    .select({ id: datasetItems.id })
    .from(datasetItems)
    .where(
      and(
        eq(datasetItems.projectId, scope.projectId),
        eq(datasetItems.datasetId, run.datasetId),
        eq(datasetItems.id, parsed.datasetItemId),
        visibleAt(run.datasetVersion),
      ),
    )
    .limit(1);
  if (!item)
    throw new ValidationError(
      `Item ${parsed.datasetItemId} is not in version ${run.datasetVersion} of the run's dataset.`,
    );

  const traceId = parsed.traceId ?? null;
  const changed = sql`${evalRunItems.traceId} is distinct from excluded.trace_id`;
  const [row] = await db
    .insert(evalRunItems)
    .values({
      id: runItemId(scope, runId, parsed.datasetItemId, parsed.trialIndex),
      projectId: scope.projectId,
      evalRunId: runId,
      datasetItemId: parsed.datasetItemId,
      trialIndex: parsed.trialIndex,
      traceId,
    })
    .onConflictDoUpdate({
      target: evalRunItems.id,
      setWhere: eq(evalRunItems.projectId, scope.projectId),
      set: {
        traceId: sql`excluded.trace_id`,
        status: sql`case when ${changed} then 'pending' else ${evalRunItems.status} end`,
        passed: sql`case when ${changed} then null else ${evalRunItems.passed} end`,
        graderResults: sql`case when ${changed} then '[]'::jsonb else ${evalRunItems.graderResults} end`,
        error: sql`case when ${changed} then null else ${evalRunItems.error} end`,
        gradedAt: sql`case when ${changed} then null else ${evalRunItems.gradedAt} end`,
      },
    })
    .returning();
  if (!row) throw new NotFoundError("Eval run not found");
  return row;
}

export type GradeInput =
  | {
      status: "graded";
      graderResults: GraderResult[];
      latencyMs?: number | null;
      costUsd?: number | null;
    }
  | { status: "error"; error: string; graderResults?: GraderResult[]; latencyMs?: number | null };

/**
 * Stores a trial's grades. passed = every grader passed; null when there were no graders or
 * grading errored, so the trial stays out of every rate.
 */
export async function recordGrade(
  db: Database,
  scope: ProjectScope,
  runItemIdValue: string,
  grade: GradeInput,
): Promise<EvalRunItemRow> {
  const results = grade.graderResults ?? [];
  const passed =
    grade.status === "graded" && results.length > 0 ? results.every((r) => r.passed) : null;
  const [row] = await db
    .update(evalRunItems)
    .set({
      status: grade.status,
      graderResults: results,
      passed,
      latencyMs: grade.latencyMs == null ? null : Math.round(grade.latencyMs),
      costUsd: grade.status === "graded" ? (grade.costUsd ?? null) : null,
      error: grade.status === "error" ? grade.error.slice(0, 2_000) : null,
      gradedAt: new Date(),
    })
    .where(and(eq(evalRunItems.projectId, scope.projectId), eq(evalRunItems.id, runItemIdValue)))
    .returning();
  if (!row) throw new NotFoundError("Eval run item not found");
  return row;
}

/** Trial outcomes grouped per dataset item (graded trials with a verdict only). */
function trialMatrix(items: readonly EvalRunItemRow[]): Map<string, boolean[]> {
  const byItem = new Map<string, boolean[]>();
  for (const it of items) {
    const list = byItem.get(it.datasetItemId) ?? [];
    if (it.status === "graded" && it.passed !== null) list.push(it.passed);
    byItem.set(it.datasetItemId, list);
  }
  return byItem;
}

/** Pure: the summary metrics of a run's trials. */
export function summarize(items: readonly EvalRunItemRow[], k: number): EvalSummaryMetrics {
  const matrix = [...trialMatrix(items).values()];
  const graded = items.filter((i) => i.status === "graded" && i.passed !== null);
  const latencies = graded.map((i) => i.latencyMs).filter((v): v is number => v !== null);
  return {
    pass_rate: computePassRate(matrix).rate,
    pass_at_k: computePassAtK(matrix).rate,
    pass_pow_k: computePassPowK(matrix).rate,
    avg_latency_ms:
      latencies.length === 0 ? null : latencies.reduce((a, b) => a + b, 0) / latencies.length,
    total_cost_usd: items.reduce((sum, i) => sum + (i.costUsd ?? 0), 0),
    total_trials: items.length,
    graded_trials: graded.length,
    k,
  };
}

async function listRunItems(db: Database, scope: ProjectScope, runId: string) {
  return db
    .select()
    .from(evalRunItems)
    .where(and(eq(evalRunItems.projectId, scope.projectId), eq(evalRunItems.evalRunId, runId)))
    .orderBy(asc(evalRunItems.datasetItemId), asc(evalRunItems.trialIndex));
}

export async function recomputeSummary(
  db: Database,
  scope: ProjectScope,
  runId: string,
): Promise<EvalSummaryMetrics> {
  const run = await getRunRow(db, scope, runId);
  if (!run) throw new NotFoundError("Eval run not found");
  const metrics = summarize(await listRunItems(db, scope, runId), run.trialsPerItem);
  await db
    .update(evalRuns)
    .set({ summaryMetrics: metrics as unknown as Record<string, unknown> })
    .where(scopedRun(scope, runId));
  return metrics;
}

/**
 * Completes the run when every expected trial (items at the pinned version x trials) is
 * registered and none is pending. Runs under a row lock so two graders finishing at once
 * complete it exactly once. Returns true when this call (or an earlier one) completed it.
 */
export async function completeIfDone(
  db: Database,
  scope: ProjectScope,
  runId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(evalRuns).where(scopedRun(scope, runId)).for("update");
    if (!run) throw new NotFoundError("Eval run not found");
    if (run.status === "completed") return true;
    if (run.status !== "running") return false;

    const [expected] = await tx
      .select({ n: count() })
      .from(datasetItems)
      .where(
        and(
          eq(datasetItems.projectId, scope.projectId),
          eq(datasetItems.datasetId, run.datasetId),
          visibleAt(run.datasetVersion),
        ),
      );
    const items = await tx
      .select()
      .from(evalRunItems)
      .where(and(eq(evalRunItems.projectId, scope.projectId), eq(evalRunItems.evalRunId, runId)));
    const pending = items.some((i) => i.status === "pending");
    if (pending || items.length !== (expected?.n ?? 0) * run.trialsPerItem) return false;

    const metrics = summarize(items, run.trialsPerItem);
    await tx
      .update(evalRuns)
      .set({
        status: "completed",
        completedAt: new Date(),
        summaryMetrics: metrics as unknown as Record<string, unknown>,
      })
      .where(scopedRun(scope, runId));
    return true;
  });
}

export async function getRun(
  db: Database,
  scope: ProjectScope,
  runId: string,
): Promise<{ run: EvalRunRow; items: EvalRunItemRow[] } | null> {
  const run = await getRunRow(db, scope, runId);
  if (!run) return null;
  return { run, items: await listRunItems(db, scope, runId) };
}

export async function listRuns(
  db: Database,
  scope: ProjectScope,
  options: { datasetId?: string; limit?: number } = {},
): Promise<EvalRunRow[]> {
  return db
    .select()
    .from(evalRuns)
    .where(
      and(
        eq(evalRuns.projectId, scope.projectId),
        options.datasetId ? eq(evalRuns.datasetId, options.datasetId) : undefined,
      ),
    )
    .orderBy(desc(evalRuns.createdAt))
    .limit(Math.min(Math.max(options.limit ?? 50, 1), 200));
}

// ---------------------------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------------------------

/**
 * An item's outcome across its trials: passed when more trials passed than failed. A tie
 * counts as failed (no majority for passing). Null when no trial produced a verdict.
 */
export function majorityPassed(trials: readonly boolean[]): boolean | null {
  if (trials.length === 0) return null;
  const passes = trials.filter(Boolean).length;
  return passes > trials.length - passes;
}

export type CompareChange =
  | "improved"
  | "regressed"
  | "unchanged_pass"
  | "unchanged_fail"
  | "unpaired";

export interface CompareRow {
  datasetItemId: string;
  baselinePassed: boolean | null;
  candidatePassed: boolean | null;
  change: CompareChange;
  baselineTraceIds: string[];
  candidateTraceIds: string[];
}

export interface MetricDelta {
  baseline: number | null;
  candidate: number | null;
  /** candidate - baseline; null when either side is null. */
  delta: number | null;
}

export interface RunComparison {
  baseline: EvalRunRow;
  candidate: EvalRunRow;
  /** False when the runs used different datasets: the numbers are not comparable. */
  valid: boolean;
  warnings: string[];
  mcnemar: McNemarResult;
  deltas: Record<
    "pass_rate" | "pass_at_k" | "pass_pow_k" | "avg_latency_ms" | "total_cost_usd",
    MetricDelta
  >;
  rows: CompareRow[];
}

function changeOf(b: boolean | null, c: boolean | null): CompareChange {
  if (b === null || c === null) return "unpaired";
  if (b && c) return "unchanged_pass";
  if (!b && !c) return "unchanged_fail";
  return c ? "improved" : "regressed";
}

/** Pure: compares two runs' items. Exported for tests; compareRuns loads and calls it. */
export function compareItems(
  baseline: { run: EvalRunRow; items: EvalRunItemRow[] },
  candidate: { run: EvalRunRow; items: EvalRunItemRow[] },
): RunComparison {
  const warnings: string[] = [];
  const valid = baseline.run.datasetId === candidate.run.datasetId;
  if (!valid) warnings.push("The runs used different datasets; the comparison is not valid.");
  else if (baseline.run.datasetVersion !== candidate.run.datasetVersion)
    warnings.push(
      `Dataset versions differ (v${baseline.run.datasetVersion} vs v${candidate.run.datasetVersion}); only items in both are paired.`,
    );
  if (baseline.run.trialsPerItem !== candidate.run.trialsPerItem)
    warnings.push("Trials per item differ; pass@k and pass^k are not directly comparable.");

  const bMatrix = trialMatrix(baseline.items);
  const cMatrix = trialMatrix(candidate.items);
  const traceIds = (items: EvalRunItemRow[], id: string) =>
    items.filter((i) => i.datasetItemId === id && i.traceId).map((i) => i.traceId as string);

  const ids = [...new Set([...bMatrix.keys(), ...cMatrix.keys()])].sort();
  const rows: CompareRow[] = ids.map((id) => {
    const b = majorityPassed(bMatrix.get(id) ?? []);
    const c = majorityPassed(cMatrix.get(id) ?? []);
    return {
      datasetItemId: id,
      baselinePassed: b,
      candidatePassed: c,
      change: changeOf(b, c),
      baselineTraceIds: traceIds(baseline.items, id),
      candidateTraceIds: traceIds(candidate.items, id),
    };
  });
  const paired = rows.flatMap((r) =>
    r.baselinePassed === null || r.candidatePassed === null
      ? []
      : [{ baselinePassed: r.baselinePassed, candidatePassed: r.candidatePassed }],
  );
  const unpaired = rows.length - paired.length;
  if (unpaired > 0) warnings.push(`${unpaired} item(s) lack a verdict in one run and are skipped.`);

  const bSum = summarize(baseline.items, baseline.run.trialsPerItem);
  const cSum = summarize(candidate.items, candidate.run.trialsPerItem);
  const delta = (key: keyof RunComparison["deltas"]): MetricDelta => {
    const bv = bSum[key];
    const cv = cSum[key];
    return { baseline: bv, candidate: cv, delta: bv === null || cv === null ? null : cv - bv };
  };

  return {
    baseline: baseline.run,
    candidate: candidate.run,
    valid,
    warnings,
    mcnemar: computeMcNemar(paired),
    deltas: {
      pass_rate: delta("pass_rate"),
      pass_at_k: delta("pass_at_k"),
      pass_pow_k: delta("pass_pow_k"),
      avg_latency_ms: delta("avg_latency_ms"),
      total_cost_usd: delta("total_cost_usd"),
    },
    rows,
  };
}

export async function compareRuns(
  db: Database,
  scope: ProjectScope,
  baselineId: string,
  candidateId: string,
): Promise<RunComparison> {
  const [baseline, candidate] = await Promise.all([
    getRun(db, scope, baselineId),
    getRun(db, scope, candidateId),
  ]);
  if (!baseline || !candidate) throw new NotFoundError("Eval run not found");
  return compareItems(baseline, candidate);
}
