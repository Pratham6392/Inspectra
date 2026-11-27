import { shouldJudge } from "./sampling";
import { matchesTriggers, type TraceFacts, type TriggerCondition } from "./triggers";

/**
 * - `auto`: the post-ingest path. Every filter applies, including sampling.
 * - `manual`: "Run on recent traces". The user asked explicitly, so sampling is skipped.
 * - `eval`: an eval run pinned a judge version; it must score every eval trace regardless
 *   of the judge's production settings, or the comparison would be biased.
 */
export type GateMode = "auto" | "manual" | "eval";

export interface GateJudge {
  id: string;
  enabled: boolean;
  sampleRate: number;
  triggerConditions: readonly TriggerCondition[];
}

export type GateReason =
  | "ok"
  | "eval_run"
  | "disabled"
  | "eval_trace"
  | "trigger_mismatch"
  | "sampled_out";

export interface GateDecision {
  run: boolean;
  reason: GateReason;
}

/** The single gate every way of running a judge goes through. */
export function shouldRunJudge(args: {
  facts: TraceFacts;
  judge: GateJudge;
  mode: GateMode;
}): GateDecision {
  const { facts, judge, mode } = args;
  if (mode === "eval") return { run: true, reason: "eval_run" };
  if (!judge.enabled) return { run: false, reason: "disabled" };
  // Eval traces are judged by their eval run; judging them again would pollute production patterns.
  if (facts.evalRunId) return { run: false, reason: "eval_trace" };
  if (!matchesTriggers(facts, judge.triggerConditions))
    return { run: false, reason: "trigger_mismatch" };
  if (mode === "auto" && !shouldJudge(facts.traceId, judge.id, judge.sampleRate))
    return { run: false, reason: "sampled_out" };
  return { run: true, reason: "ok" };
}
