import { listEnabledJudges, shouldJudge } from "@inspectra/judges";
import { jobId, QUEUES, type TraceSettleJob } from "@inspectra/queue";
import type { WorkerContext } from "../context";

/** Runs once a trace has stopped receiving spans: fans out to the sampled judges. */
export async function processTraceSettle(ctx: WorkerContext, job: TraceSettleJob) {
  if (!ctx.llm) return { judges: 0, reason: "AI disabled (no GOOGLE_GENERATIVE_AI_API_KEY)" };

  const judges = await listEnabledJudges(ctx.db, job.scope);
  let queued = 0;
  for (const judge of judges) {
    if (!shouldJudge(job.traceId, judge.id, judge.sampleRate)) continue;
    await ctx.queues.add(
      QUEUES.judgeRun,
      { scope: job.scope, traceId: job.traceId, judgeId: judge.id },
      // Same trace + judge never queues twice while a run is pending.
      { jobId: jobId("judge", job.scope.projectId, job.traceId, judge.id) },
    );
    queued++;
  }
  return { judges: queued };
}
