import { createJudgeStore, runJudge } from "@inspectra/judges";
import { type JudgeRunJob, QUEUES } from "@inspectra/queue";
import type { WorkerContext } from "../context";
import { patternAssignJobId } from "./pattern-job-id";

export async function processJudgeRun(ctx: WorkerContext, job: JudgeRunJob) {
  if (!ctx.llm) return { status: "skipped", reason: "AI disabled" };

  const result = await runJudge(
    {
      judges: createJudgeStore(ctx.db),
      traces: ctx.traces,
      llm: ctx.llm,
      promptVersion: ctx.env.JUDGE_PROMPT_VERSION,
    },
    job.scope,
    job.traceId,
    job.judgeId,
    { mode: job.mode ?? "auto" },
  );

  if (
    result.status === "judged" &&
    result.needsPatternAssign &&
    result.findingId &&
    result.findingRevision
  ) {
    await ctx.queues.add(
      QUEUES.patternAssign,
      { scope: job.scope, findingId: result.findingId },
      {
        jobId: patternAssignJobId(result.findingId, result.judgeVersion, result.findingRevision),
      },
    );
  }
  if (result.status === "judged") {
    const { judgement, ...rest } = result;
    return { ...rest, verdict: judgement.verdict, category: judgement.category };
  }
  return result;
}
