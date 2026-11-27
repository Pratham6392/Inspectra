/**
 * Shared eval types. Field names are snake_case because these shapes are stored as jsonb and
 * exchanged with the SDK as-is, so one spelling is used end to end.
 *
 * Every grader is strictly binary: a result passes or fails, with a reason. Nothing here
 * carries a score, severity or "unclear" state.
 */

export const GRADER_TYPES = ["llm", "code", "human", "local"] as const;
export type GraderType = (typeof GRADER_TYPES)[number];

/** One grader's binary verdict on one eval trial. */
export interface GraderResult {
  grader_id: string;
  grader_type: GraderType;
  name: string;
  passed: boolean;
  reason: string;
}

/** A structured expectation: every field present must hold for the trial to pass. */
export interface StructuredExpectation {
  /** A tool the agent must call at least once. */
  required_tool?: string;
  /** Substrings the final output must contain. */
  must_contain?: string[];
  /** Substrings the final output must not contain. */
  must_not_contain?: string[];
  /** Upper bound on the whole run's wall-clock latency. */
  max_latency_ms?: number;
}

/** An exact reference: the final output must equal this value. */
export interface ExactExpectation {
  exact: unknown;
}

/** What a dataset item expects; null means "no reference, graders decide on their own". */
export type ExpectedOutput = null | StructuredExpectation | ExactExpectation;

/** Aggregates for one eval run. Rates are in [0, 1]; null when nothing was graded. */
export interface EvalSummaryMetrics {
  /** Share of graded trials that passed. */
  pass_rate: number | null;
  /** Share of items with at least one passing trial (pass@k). */
  pass_at_k: number | null;
  /** Share of items whose every trial passed (pass^k). */
  pass_pow_k: number | null;
  avg_latency_ms: number | null;
  total_cost_usd: number;
  total_trials: number;
  graded_trials: number;
  /** Trials per item the run was configured with. */
  k: number;
}
