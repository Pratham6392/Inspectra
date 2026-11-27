import { serve } from "@hono/node-server";
import { verifyApiKey } from "@inspectra/auth";
import { ingestEnvSchema, parseEnv } from "@inspectra/config";
import { createDb } from "@inspectra/db";
import { createRedis, JobQueues } from "@inspectra/queue";
import pino from "pino";
import { createIngestApp } from "./app";
import { createEvalsService } from "./evals-service";
import { KeyCache } from "./key-cache";

const env = parseEnv(ingestEnvSchema);
const logger = pino({ name: "ingest" });

const { db, close: closeDb } = createDb(env.DATABASE_URL, { max: 5 });
const redis = createRedis(env.REDIS_URL);
const queues = new JobQueues(redis);
const keyCache = new KeyCache();

const app = createIngestApp({
  queues,
  resolveKey: (key) => keyCache.resolve(key, (k) => verifyApiKey(db, k)),
  maxBodyBytes: env.INGEST_MAX_BODY_BYTES,
  logger,
  evals: createEvalsService(db),
});

const server = serve({ fetch: app.fetch, port: env.INGEST_PORT }, (info) => {
  logger.info(`Ingest listening on http://localhost:${info.port}`);
});

async function shutdown() {
  logger.info("Shutting down ingest");
  server.close();
  await queues.close();
  redis.disconnect();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
