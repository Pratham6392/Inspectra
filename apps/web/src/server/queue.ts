import "server-only";
import { createRedis, JobQueues } from "@inspectra/queue";
import { env } from "./env";

// One producer connection per server process, reused across hot reloads in development.
const globalForQueue = globalThis as unknown as { inspectraQueues?: JobQueues };

export const queues: JobQueues =
  globalForQueue.inspectraQueues ?? new JobQueues(createRedis(env.REDIS_URL));
if (process.env.NODE_ENV !== "production") globalForQueue.inspectraQueues = queues;
