import { AppError, type ProjectScope } from "@inspectra/core";
import type { JobQueues } from "@inspectra/queue";
import { Hono } from "hono";
import type { Logger } from "pino";
import { ZodError } from "zod";
import type { EvalsService } from "./evals-service";
import { registerDatasetRoutes } from "./routes/datasets";
import { registerEvalRoutes } from "./routes/evals";
import { registerOtlpRoutes } from "./routes/otlp";

export interface IngestDeps {
  queues: JobQueues;
  resolveKey: (key: string) => Promise<ProjectScope | null>;
  /** Limit for OTLP trace bodies. */
  maxBodyBytes: number;
  logger: Logger;
  /** Dataset and eval-run API. Omitted, those routes are not mounted (OTLP-only ingest). */
  evals?: EvalsService;
  /** Limit for JSON API bodies; defaults to 1 MiB. */
  maxJsonBytes?: number;
}

const DEFAULT_MAX_JSON_BYTES = 1024 * 1024;

export function createIngestApp(deps: IngestDeps) {
  const app = new Hono();

  app.get("/health", (c) => c.json({ status: "ok" }));

  registerOtlpRoutes(app, deps);
  if (deps.evals) {
    const shared = {
      evals: deps.evals,
      resolveKey: deps.resolveKey,
      maxJsonBytes: deps.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES,
    };
    registerDatasetRoutes(app, shared);
    registerEvalRoutes(app, { ...shared, queues: deps.queues });
  }

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ error: err.code, message: err.message }, err.status as 400);
    }
    if (err instanceof ZodError) {
      return c.json(
        {
          error: "invalid",
          message: "Invalid request",
          issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
        400,
      );
    }
    if (err instanceof RangeError) {
      return c.json({ error: "too_large", message: "Decompressed body too large" }, 413);
    }
    deps.logger.error({ err }, "ingest request failed");
    return c.json({ error: "internal", message: "Internal error" }, 500);
  });

  return app;
}
