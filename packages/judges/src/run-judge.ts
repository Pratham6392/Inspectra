import type { Judgement, ProjectScope } from "@inspectra/core";
import type { Database } from "@inspectra/db";
import type { LlmClient } from "@inspectra/llm";
import type { TraceStore } from "@inspectra/storage";
import { z } from "zod";
import { compactTrace } from "./compact";
import { getJudge, upsertFinding } from "./repository";

const judgementSchema = z.object({
  failed: z.boolean().describe("true if the agent run fails the criteria"),
  summary: z
    .string()
    .describe(
      "One short sentence naming the failure in general terms, e.g. 'Refunded the wrong order'. Empty if passed.",
    ),
  reason: z.string().describe("2-4 sentences explaining the verdict, citing specific steps."),
  severity: z
    .enum(["low", "medium", "high"])
    .describe("Impact on the user if failed; 'low' if passed."),
});

const SYSTEM_PROMPT = `You are an expert evaluator of AI agent runs.
You receive one agent run (a trace) as a nested outline of steps: LLM calls, tool calls, and their inputs and outputs.
Judge it ONLY against the given criteria. Be strict but fair: if the trace lacks the information needed to decide, mark it as passed.
Write the summary so that similar failures in other runs would get a similar summary (name the kind of failure, not run-specific details).`;

export interface RunJudgeDeps {
  db: Database;
  traces: TraceStore;
  llm: LlmClient;
}

export type RunJudgeResult =
  | { status: "judged"; findingId: string; judgement: Judgement }
  | { status: "skipped"; reason: string };

/** Evaluates one trace with one judge and stores the finding. Safe to retry. */
export async function runJudge(
  deps: RunJudgeDeps,
  scope: ProjectScope,
  traceId: string,
  judgeId: string,
): Promise<RunJudgeResult> {
  const judge = await getJudge(deps.db, scope, judgeId);
  if (!judge?.enabled) return { status: "skipped", reason: "judge missing or disabled" };

  const trace = await deps.traces.getTrace(scope, traceId);
  if (!trace) return { status: "skipped", reason: "trace not found" };

  const judgement = await deps.llm.generateObject({
    system: SYSTEM_PROMPT,
    prompt: `Criteria:\n${judge.prompt}\n\nAgent run:\n${compactTrace(trace)}`,
    schema: judgementSchema,
  });

  const findingId = await upsertFinding(deps.db, scope, {
    traceId,
    judgeId,
    judgement,
    model: deps.llm.modelId,
  });
  return { status: "judged", findingId, judgement };
}
