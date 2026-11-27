import type { ProjectScope, TraceFacts } from "@inspectra/core";
import { listEnabledJudges, parseStoredTriggers, shouldRunJudge } from "@inspectra/judges";
import { jobId, QUEUES, type TraceSettleJob } from "@inspectra/queue";
import type { WorkerContext } from "../context";

/**
 * Runs once a trace has stopped receiving spans. Marks it settled, then queues only the
 * judges whose gate passes, so trigger filters and sampling cost nothing downstream.
 */
export async function processTraceSettle(ctx: WorkerContext, job: TraceSettleJob) {
  await ctx.traces.markSettled(job.scope, job.traceId);

  const facts = await ctx.traces.getTraceFacts(job.scope, job.traceId);
  if (!facts) return { judges: 0, reason: "trace not found" };

  // Production judges never run on eval traces; their scoring belongs to the eval run.
  if (facts.evalRunId) return scheduleEvalScoring(ctx, job.scope, facts);

  if (!ctx.llm) return { judges: 0, reason: "AI disabled (no LLM provider configured)" };

  const judges = await listEnabledJudges(ctx.db, job.scope);
  let queued = 0;
  const skipped: Record<string, number> = {};
  for (const judge of judges) {
    const triggerConditions = parseStoredTriggers(judge.triggerConditions);
    const gate = triggerConditions
      ? shouldRunJudge({
          facts,
          judge: {
            id: judge.id,
            enabled: judge.enabled,
            sampleRate: judge.sampleRate,
            triggerConditions,
          },
          mode: "auto",
        })
      : { run: false, reason: "invalid_triggers" };
    if (!gate.run) {
      skipped[gate.reason] = (skipped[gate.reason] ?? 0) + 1;
      continue;
    }
    await ctx.queues.add(
      QUEUES.judgeRun,
      { scope: job.scope, traceId: job.traceId, judgeId: judge.id, mode: "auto" },
      // Same trace + judge never queues twice while a run is pending.
      { jobId: jobId("judge", job.scope.projectId, job.traceId, judge.id) },
    );
    queued++;
  }
  return { judges: queued, skipped };
}

/**
 * Eval traces are only marked settled here: the trial's `eval-grade` job (queued when the SDK
 * registers it) waits for settled_at and then grades it with the run's own graders.
 */
async function scheduleEvalScoring(_ctx: WorkerContext, _scope: ProjectScope, facts: TraceFacts) {
  return { judges: 0, reason: "eval trace", evalRunId: facts.evalRunId };
}
