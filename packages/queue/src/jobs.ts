import type { ProjectScope } from "@inspectra/core";

/**
 * Every background job, its queue name and payload type in one place.
 * Payloads must be JSON-serializable and small; large data is referenced, not embedded.
 */
export const QUEUES = {
  ingestBatch: "ingest-batch",
  traceSettle: "trace-settle",
  judgeRun: "judge-run",
  patternAssign: "pattern-assign",
  evalGrade: "eval-grade",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface IngestBatchJob {
  scope: ProjectScope;
  contentType: "protobuf" | "json";
  /** Raw OTLP request body, base64-encoded (already decompressed). */
  body: string;
  receivedAt: string;
}

export interface TraceSettleJob {
  scope: ProjectScope;
  traceId: string;
}

export interface JudgeRunJob {
  scope: ProjectScope;
  traceId: string;
  judgeId: string;
  /**
   * `auto` (post-ingest, sampled) or `manual` ("Run on recent traces", not sampled).
   * Optional so jobs queued before this field existed still run, as `auto`.
   */
  mode?: "auto" | "manual";
}

export interface PatternAssignJob {
  scope: ProjectScope;
  findingId: string;
}

/** A verdict computed in the SDK process (a local evaluator); stored next to server grades. */
export interface LocalGraderResult {
  name: string;
  passed: boolean;
  reason: string;
}

export interface EvalGradeJob {
  scope: ProjectScope;
  evalRunId: string;
  runItemId: string;
  /** Local evaluator verdicts posted with the trial; merged into its grader results. */
  localResults?: LocalGraderResult[];
}

export interface JobPayloads {
  [QUEUES.ingestBatch]: IngestBatchJob;
  [QUEUES.traceSettle]: TraceSettleJob;
  [QUEUES.judgeRun]: JudgeRunJob;
  [QUEUES.patternAssign]: PatternAssignJob;
  [QUEUES.evalGrade]: EvalGradeJob;
}
