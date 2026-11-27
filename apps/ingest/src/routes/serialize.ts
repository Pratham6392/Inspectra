import type {
  DatasetItemRow,
  DatasetRow,
  EvalRunItemRow,
  EvalRunRow,
  RunComparison,
} from "@inspectra/evals";

/**
 * The public API speaks snake_case, like the SDK. Mapped field by field: user data (item
 * inputs and expectations) is passed through untouched.
 */
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export const datasetJson = (d: DatasetRow) => ({
  id: d.id,
  name: d.name,
  description: d.description,
  current_version: d.currentVersion,
  created_at: iso(d.createdAt),
  updated_at: iso(d.updatedAt),
});

export const datasetItemJson = (i: DatasetItemRow) => ({
  id: i.id,
  input: i.input,
  expected_output: i.expectedOutput ?? null,
  notes: i.notes,
  version_added: i.versionAdded,
  source_trace_id: i.sourceTraceId,
});

export const runJson = (r: EvalRunRow) => ({
  id: r.id,
  name: r.name,
  status: r.status,
  dataset_id: r.datasetId,
  dataset_version: r.datasetVersion,
  version_tag: r.versionTag,
  trials_per_item: r.trialsPerItem,
  judge_ids: r.judgeIds,
  code_checks: r.codeChecks,
  summary_metrics: r.summaryMetrics ?? null,
  created_at: iso(r.createdAt),
  completed_at: iso(r.completedAt),
});

export const runItemJson = (i: EvalRunItemRow) => ({
  id: i.id,
  dataset_item_id: i.datasetItemId,
  trial_index: i.trialIndex,
  trace_id: i.traceId,
  status: i.status,
  passed: i.passed,
  latency_ms: i.latencyMs,
  cost_usd: i.costUsd,
  grader_results: i.graderResults,
  error: i.error,
  graded_at: iso(i.gradedAt),
});

export const comparisonJson = (c: RunComparison) => ({
  baseline: runJson(c.baseline),
  candidate: runJson(c.candidate),
  valid: c.valid,
  warnings: c.warnings,
  mcnemar: {
    improved: c.mcnemar.improved,
    regressed: c.mcnemar.regressed,
    unchanged_pass: c.mcnemar.unchangedPass,
    unchanged_fail: c.mcnemar.unchangedFail,
    n: c.mcnemar.n,
    discordant: c.mcnemar.discordant,
    p_value: c.mcnemar.pValue,
    is_significant: c.mcnemar.isSignificant,
    note: c.mcnemar.note,
  },
  deltas: c.deltas,
  rows: c.rows.map((r) => ({
    dataset_item_id: r.datasetItemId,
    baseline_passed: r.baselinePassed,
    candidate_passed: r.candidatePassed,
    change: r.change,
    baseline_trace_ids: r.baselineTraceIds,
    candidate_trace_ids: r.candidateTraceIds,
  })),
});
