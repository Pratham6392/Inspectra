import { gunzipSync } from "node:zlib";
import { PayloadTooLargeError, ValidationError } from "@inspectra/core";
import { type JobQueues, QUEUES } from "@inspectra/queue";
import type { Hono } from "hono";
import { type ResolveKey, requireScope } from "../http";

export interface OtlpDeps {
  queues: JobQueues;
  resolveKey: ResolveKey;
  maxBodyBytes: number;
}

function contentTypeOf(headers: Headers): "protobuf" | "json" {
  const type = (headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("application/x-protobuf") || type.includes("application/protobuf"))
    return "protobuf";
  if (type.includes("application/json")) return "json";
  throw new ValidationError("Content-Type must be application/x-protobuf or application/json");
}

/**
 * OTLP/HTTP trace ingest does as little as possible: authenticate, validate size, enqueue.
 * Decoding and storage happen in the worker so ingest stays fast.
 */
export function registerOtlpRoutes(app: Hono, deps: OtlpDeps) {
  app.post("/v1/traces", async (c) => {
    const scope = await requireScope(c, deps.resolveKey);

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
}
