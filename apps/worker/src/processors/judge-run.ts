import { runJudge } from "@inspectra/judges";
import { type JudgeRunJob, jobId, QUEUES } from "@inspectra/queue";
import type { WorkerContext } from "../context";

export async function processJudgeRun(ctx: WorkerContext, job: JudgeRunJob) {
  if (!ctx.llm) return { status: "skipped", reason: "AI disabled" };

  const result = await runJudge(
    { db: ctx.db, traces: ctx.traces, llm: ctx.llm },
    job.scope,
    job.traceId,
    job.judgeId,
  );

  if (result.status === "judged" && result.judgement.failed) {
    await ctx.queues.add(
      QUEUES.patternAssign,
      { scope: job.scope, findingId: result.findingId },
      { jobId: jobId("pattern", result.findingId) },
    );
  }
  return result;
}
