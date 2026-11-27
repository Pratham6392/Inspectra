import { parseEnv, workerEnvSchema } from "@inspectra/config";
import { createDb } from "@inspectra/db";
import { createLlmClient, LlmError } from "@inspectra/llm";
import { createRedis, type JobPayloads, JobQueues, QUEUES, type QueueName } from "@inspectra/queue";
import { PostgresTraceStore } from "@inspectra/storage";
import { type Job, UnrecoverableError, Worker } from "bullmq";
import pino from "pino";
import type { WorkerContext } from "./context";
import { bullmqControl, processEvalGrade } from "./processors/eval-grade";
import { processIngestBatch } from "./processors/ingest-batch";
import { processJudgeRun } from "./processors/judge-run";
import { processPatternAssign } from "./processors/pattern-assign";
import { processTraceSettle } from "./processors/trace-settle";

const env = parseEnv(workerEnvSchema);
const logger = pino({ name: "worker" });

const { db, close: closeDb } = createDb(env.DATABASE_URL, { max: 10 });
const redis = createRedis(env.REDIS_URL);

const llmSetup = createLlmClient(env);
if (llmSetup.llm) {
  logger.info({ provider: llmSetup.provider, model: llmSetup.llm.modelId }, "LLM configured");
} else {
  logger.warn(llmSetup.reason);
}

const ctx: WorkerContext = {
  env,
  db,
  traces: new PostgresTraceStore(db),
  queues: new JobQueues(redis),
  llm: llmSetup.llm,
  logger,
};

type Processor<N extends QueueName> = (
  ctx: WorkerContext,
  payload: JobPayloads[N],
  job: Job,
  token: string | undefined,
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
  [QUEUES.evalGrade]: {
    processor: (c, payload, job, token) => processEvalGrade(c, payload, bullmqControl(job, token)),
    concurrency: 2,
  },
};

const workers = (Object.keys(registrations) as QueueName[]).map((name) => {
  const { processor, concurrency } = registrations[name] as {
    processor: Processor<typeof name>;
    concurrency: number;
  };
  const worker = new Worker(
    name,
    async (job, token) => {
      try {
        return await processor(ctx, job.data as JobPayloads[typeof name], job, token);
      } catch (err) {
        // A terminal LLM error (bad request, bad key, model gone) fails the same way
        // on every retry, so skip BullMQ's remaining attempts.
        if (err instanceof LlmError && err.kind === "terminal") {
          throw new UnrecoverableError(`${err.reason}: ${err.message}`);
        }
        throw err;
      }
    },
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
