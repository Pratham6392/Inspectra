import { gunzipSync } from "node:zlib";
import {
  AppError,
  PayloadTooLargeError,
  type ProjectScope,
  UnauthorizedError,
  ValidationError,
} from "@inspectra/core";
import { type JobQueues, QUEUES } from "@inspectra/queue";
import { Hono } from "hono";
import type { Logger } from "pino";

export interface IngestDeps {
  queues: JobQueues;
  resolveKey: (key: string) => Promise<ProjectScope | null>;
  maxBodyBytes: number;
  logger: Logger;
}

function readApiKey(headers: Headers): string | null {
  const auth = headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return headers.get("x-api-key");
}

function contentTypeOf(headers: Headers): "protobuf" | "json" {
  const type = (headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("application/x-protobuf") || type.includes("application/protobuf"))
    return "protobuf";
  if (type.includes("application/json")) return "json";
  throw new ValidationError("Content-Type must be application/x-protobuf or application/json");
}

/**
 * The ingest service does as little as possible: authenticate, validate size,
 * enqueue. Decoding and storage happen in the worker so ingest stays fast.
 */
export function createIngestApp(deps: IngestDeps) {
  const app = new Hono();

  app.get("/health", (c) => c.json({ status: "ok" }));

  app.post("/v1/traces", async (c) => {
    const key = readApiKey(c.req.raw.headers);
    if (!key) throw new UnauthorizedError("Missing API key");
    const scope = await deps.resolveKey(key);
    if (!scope) throw new UnauthorizedError("Invalid API key");

    const contentType = contentTypeOf(c.req.raw.headers);
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > deps.maxBodyBytes) throw new PayloadTooLargeError();

    let body = Buffer.from(await c.req.arrayBuffer());
    if (body.length > deps.maxBodyBytes) throw new PayloadTooLargeError();
    if ((c.req.header("content-encoding") ?? "").toLowerCase() === "gzip") {
      body = gunzipSync(body, { maxOutputLength: deps.maxBodyBytes * 4 });
    }
    if (body.length === 0) return c.json({}, 200);

    await deps.queues.add(QUEUES.ingestBatch, {
      scope,
      contentType,
      body: body.toString("base64"),
      receivedAt: new Date().toISOString(),
    });

    // OTLP/HTTP exporters treat any 2xx as success; an empty object is a valid response.
    return c.json({}, 200);
  });

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ error: err.code, message: err.message }, err.status as 400);
    }
    if (err instanceof RangeError) {
      return c.json({ error: "too_large", message: "Decompressed body too large" }, 413);
    }
    deps.logger.error({ err }, "ingest request failed");
    return c.json({ error: "internal", message: "Internal error" }, 500);
  });

  return app;
}
