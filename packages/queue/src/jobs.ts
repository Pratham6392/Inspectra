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
}

export interface PatternAssignJob {
  scope: ProjectScope;
  findingId: string;
}

export interface JobPayloads {
  [QUEUES.ingestBatch]: IngestBatchJob;
  [QUEUES.traceSettle]: TraceSettleJob;
  [QUEUES.judgeRun]: JudgeRunJob;
  [QUEUES.patternAssign]: PatternAssignJob;
}
