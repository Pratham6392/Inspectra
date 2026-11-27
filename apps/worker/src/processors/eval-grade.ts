import type { ExpectedOutput, GraderResult, ProjectScope } from "@inspectra/core";
import {
  type CodeCheck,
  codeCheckSchema,
  completeIfDone,
  type GradeInput,
  getRunRow,
  parseExpectedOutput,
  recordGrade,
  runCodeChecks,
} from "@inspectra/evals";
import { createJudgeStore, judgeForEval } from "@inspectra/judges";
import { LlmError } from "@inspectra/llm";
import type { EvalGradeJob, LocalGraderResult } from "@inspectra/queue";
import { DelayedError, type Job } from "bullmq";
import type { WorkerContext } from "../context";

/** How long a registered trial waits for its trace to arrive and settle. */
export const TRACE_WAIT_MS = 30 * 60_000;
/** Poll interval while waiting for the trace. */
export const TRACE_POLL_MS = 15_000;

/** Job lifecycle hooks the processor needs; built from the BullMQ job in production. */
export interface GradeControl {
  /** Milliseconds since the job was first queued (re-delays do not reset it). */
  ageMs: number;
  /** True on the last retry: a failure now would leave the trial pending forever. */
  isLastAttempt: boolean;
  /** Re-runs this job after `delayMs` without using an attempt. Never returns. */
  defer(delayMs: number): Promise<never>;
}

export function bullmqControl(job: Job, token: string | undefined): GradeControl {
  return {
    ageMs: Date.now() - job.timestamp,
    isLastAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
    async defer(delayMs) {
      await job.moveToDelayed(Date.now() + delayMs, token);
      throw new DelayedError();
    },
  };
}

/** Pure: keep waiting for the trace (and for how long), or give up. */
export function traceWait(ageMs: number): { wait: true; delayMs: number } | { wait: false } {
  const remaining = TRACE_WAIT_MS - ageMs;
  if (remaining <= 0) return { wait: false };
  return { wait: true, delayMs: Math.min(TRACE_POLL_MS, remaining) };
}

export const localResultsToGraders = (local: readonly LocalGraderResult[]): GraderResult[] =>
  local.map((r) => ({
    grader_id: `local:${r.name}`,
    grader_type: "local",
    name: r.name,
    passed: r.passed,
    reason: r.reason,
  }));

/** Parses the run's stored code checks; one that no longer validates is reported, not run. */
export function parseRunChecks(stored: readonly unknown[]): {
  checks: CodeCheck[];
  invalid: number;
} {
  const checks: CodeCheck[] = [];
  let invalid = 0;
  for (const raw of stored) {
    const parsed = codeCheckSchema.safeParse(raw);
    if (parsed.success) checks.push(parsed.data);
    else invalid++;
  }
  return { checks, invalid };
}

/**
 * Grades one eval trial once its trace has settled: the run's code checks, every judge of the
 * run (eval mode, no findings written), and the local verdicts posted by the SDK. Then
 * completes the run if this was the last pending trial.
 */
export async function processEvalGrade(
  ctx: WorkerContext,
  job: EvalGradeJob,
  control: GradeControl,
) {
  const { scope } = job;
  const run = await getRunRow(ctx.db, scope, job.evalRunId);
  if (!run) return { status: "skipped", reason: "run not found" };
  if (run.status !== "running") return { status: "skipped", reason: `run ${run.status}` };

  const item = await ctx.db.query.evalRunItems.findFirst({
    where: (t, { and, eq }) =>
      and(eq(t.projectId, scope.projectId), eq(t.evalRunId, run.id), eq(t.id, job.runItemId)),
  });
  if (!item) return { status: "skipped", reason: "run item not found" };
  if (item.status !== "pending") return { status: "skipped", reason: `item ${item.status}` };

  const local = localResultsToGraders(job.localResults ?? []);
  const finish = async (grade: GradeInput) => {
    await recordGrade(ctx.db, scope, item.id, grade);
    const completed = await completeIfDone(ctx.db, scope, run.id);
    return { status: grade.status, completed };
  };

  if (!item.traceId) return finish({ status: "graded", graderResults: local });

  const traceId = item.traceId;
  const traceRow = await ctx.db.query.traces.findFirst({
    columns: { settledAt: true },
    where: (t, { and, eq }) => and(eq(t.projectId, scope.projectId), eq(t.traceId, traceId)),
  });
  if (!traceRow?.settledAt) {
    const wait = traceWait(control.ageMs);
    if (wait.wait) return control.defer(wait.delayMs);
    return finish({ status: "error", error: "trace never arrived", graderResults: local });
  }

  const trace = await ctx.traces.getTrace(scope, traceId);
  if (!trace) return finish({ status: "error", error: "trace not found", graderResults: local });

  const datasetItem = await ctx.db.query.datasetItems.findFirst({
    columns: { expectedOutput: true },
    where: (t, { and, eq }) => and(eq(t.projectId, scope.projectId), eq(t.id, item.datasetItemId)),
  });
  const expected = safeExpected(datasetItem?.expectedOutput ?? null);

  const { checks, invalid } = parseRunChecks(run.codeChecks);
  const results: GraderResult[] = [...runCodeChecks(trace, checks, expected)];
  const errors: string[] = invalid > 0 ? [`${invalid} invalid code check(s) skipped`] : [];
  let gradingCost = 0;

  try {
    for (const judgeId of run.judgeIds) {
      const outcome = await gradeWithJudge(ctx, scope, judgeId, traceId, expected);
      if (outcome.status === "graded") {
        results.push(outcome.result);
        gradingCost += outcome.costUsd;
      } else errors.push(`judge ${judgeId}: ${outcome.error}`);
    }
  } catch (err) {
    // A retryable failure retries the whole trial; once retries run out (or the error is
    // terminal) the trial is recorded as an error so the run can still complete.
    const terminal = err instanceof LlmError && err.kind === "terminal";
    if (!terminal && !control.isLastAttempt) throw err;
    errors.push(err instanceof Error ? err.message : String(err));
  }

  results.push(...local);
  const latencyMs = trace.endTime.getTime() - trace.startTime.getTime();
  if (errors.length > 0)
    return finish({ status: "error", error: errors.join("; "), graderResults: results, latencyMs });
  const outcome = await finish({
    status: "graded",
    graderResults: results,
    latencyMs,
    costUsd: trace.totalCost,
  });
  return { ...outcome, graders: results.length, gradingCostUsd: gradingCost };
}

function safeExpected(stored: unknown): ExpectedOutput {
  try {
    return parseExpectedOutput(stored);
  } catch {
    return null;
  }
}

/** LLM judges need a provider; code graders run without one. */
async function gradeWithJudge(
  ctx: WorkerContext,
  scope: ProjectScope,
  judgeId: string,
  traceId: string,
  expectedOutput: ExpectedOutput,
) {
  const judges = createJudgeStore(ctx.db);
  if (!ctx.llm) {
    const row = await judges.getJudge(scope, judgeId);
    if (!row) return { status: "error" as const, error: "judge not found" };
    if (row.kind !== "code") return { status: "error" as const, error: "AI disabled" };
  }
  return judgeForEval(
    {
      judges,
      traces: ctx.traces,
      // Only reached without a provider for code graders, which never call the LLM.
      llm: ctx.llm ?? noLlm,
      promptVersion: ctx.env.JUDGE_PROMPT_VERSION,
    },
    scope,
    { judgeId, traceId, expectedOutput },
  );
}

const noLlm = new Proxy({} as NonNullable<WorkerContext["llm"]>, {
  get() {
    throw new Error("AI disabled (no LLM provider configured)");
  },
});
