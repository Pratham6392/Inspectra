import type { EvalSummaryMetrics } from "@inspectra/core";

/** summary_metrics is jsonb written by the eval worker; read it defensively. */
export function readSummary(value: Record<string, unknown> | null): Partial<EvalSummaryMetrics> {
  if (!value) return {};
  const num = (key: keyof EvalSummaryMetrics) =>
    typeof value[key] === "number" ? (value[key] as number) : null;
  return {
    pass_rate: num("pass_rate"),
    pass_at_k: num("pass_at_k"),
    pass_pow_k: num("pass_pow_k"),
    avg_latency_ms: num("avg_latency_ms"),
    total_cost_usd: num("total_cost_usd") ?? 0,
    total_trials: num("total_trials") ?? 0,
    graded_trials: num("graded_trials") ?? 0,
  };
}

export const RUN_STATUS_TONE = {
  running: "accent",
  completed: "ok",
  failed: "danger",
} as const;
