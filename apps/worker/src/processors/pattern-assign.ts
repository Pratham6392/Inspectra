import { assignPattern } from "@inspectra/patterns";
import type { PatternAssignJob } from "@inspectra/queue";
import type { WorkerContext } from "../context";

export async function processPatternAssign(ctx: WorkerContext, job: PatternAssignJob) {
  if (!ctx.llm) return { status: "skipped", reason: "AI disabled" };
  return assignPattern({ db: ctx.db, llm: ctx.llm }, job.scope, job.findingId);
}
