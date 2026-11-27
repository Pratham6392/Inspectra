import type { WorkerEnv } from "@inspectra/config";
import type { Database } from "@inspectra/db";
import type { LlmClient } from "@inspectra/llm";
import type { JobQueues } from "@inspectra/queue";
import type { TraceStore } from "@inspectra/storage";
import type { Logger } from "pino";

/** Everything a processor needs, built once in main.ts and passed in (no globals). */
export interface WorkerContext {
  env: WorkerEnv;
  db: Database;
  traces: TraceStore;
  queues: JobQueues;
  /** Null when the LLM provider is not configured: tracing still works, AI features pause. */
  llm: LlmClient | null;
  logger: Logger;
}
