import { parseEnv, workerEnvSchema } from "@inspectra/config";
import { createDb } from "@inspectra/db";
import { createGeminiClient } from "@inspectra/llm";
import { createRedis, type JobPayloads, JobQueues, QUEUES, type QueueName } from "@inspectra/queue";
import { PostgresTraceStore } from "@inspectra/storage";
import { Worker } from "bullmq";
import pino from "pino";
import type { WorkerContext } from "./context";
import { processIngestBatch } from "./processors/ingest-batch";
import { processJudgeRun } from "./processors/judge-run";
import { processPatternAssign } from "./processors/pattern-assign";
import { processTraceSettle } from "./processors/trace-settle";

const env = parseEnv(workerEnvSchema);
const logger = pino({ name: "worker" });

const { db, close: closeDb } = createDb(env.DATABASE_URL, { max: 10 });
const redis = createRedis(env.REDIS_URL);

const llm = env.GOOGLE_GENERATIVE_AI_API_KEY
  ? createGeminiClient({
      apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
      judgeModel: env.JUDGE_MODEL,
      fallbackModel: env.JUDGE_FALLBACK_MODEL,
      embeddingModel: env.EMBEDDING_MODEL,
      embeddingDimensions: env.EMBEDDING_DIMENSIONS,
    })
  : null;
if (!llm)
  logger.warn(
    "GOOGLE_GENERATIVE_AI_API_KEY not set: traces are stored, judges and patterns are paused",
  );

const ctx: WorkerContext = {
  env,
  db,
  traces: new PostgresTraceStore(db),
  queues: new JobQueues(redis),
  llm,
  logger,
};

type Processor<N extends QueueName> = (
  ctx: WorkerContext,
  payload: JobPayloads[N],
) => Promise<unknown>;

/**
 * One BullMQ worker per queue, each with its own concurrency:
 * ingest is CPU-bound and plentiful; LLM queues are limited by provider rate limits.
 * Pattern assignment runs one at a time so two similar failures can't create duplicate patterns.
 */
const registrations: { [N in QueueName]: { processor: Processor<N>; concurrency: number } } = {
  [QUEUES.ingestBatch]: { processor: processIngestBatch, concurrency: 8 },
  [QUEUES.traceSettle]: { processor: processTraceSettle, concurrency: 8 },
  [QUEUES.judgeRun]: { processor: processJudgeRun, concurrency: 2 },
  [QUEUES.patternAssign]: { processor: processPatternAssign, concurrency: 1 },
};

const workers = (Object.keys(registrations) as QueueName[]).map((name) => {
  const { processor, concurrency } = registrations[name] as {
    processor: Processor<typeof name>;
    concurrency: number;
  };
  const worker = new Worker(
    name,
    async (job) => processor(ctx, job.data as JobPayloads[typeof name]),
    { connection: createRedis(env.REDIS_URL), concurrency },
  );
  worker.on("completed", (job, result) =>
    logger.info({ queue: name, jobId: job.id, result }, "job done"),
  );
  worker.on("failed", (job, err) =>
    logger.error(
      { queue: name, jobId: job?.id, attempts: job?.attemptsMade, err: err.message },
      "job failed",
    ),
  );
  return worker;
});

logger.info(`Worker started: ${workers.length} queues`);

async function shutdown() {
  logger.info("Shutting down worker");
  await Promise.all(workers.map((w) => w.close()));
  await ctx.queues.close();
  redis.disconnect();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
