import { ValidationError } from "@inspectra/core";
import { decodeOtlp, mapOtlpToSpans } from "@inspectra/otel";
import { type IngestBatchJob, jobId, QUEUES } from "@inspectra/queue";
import { UnrecoverableError } from "bullmq";
import type { WorkerContext } from "../context";

/** Decodes an OTLP batch, stores spans, and (re)schedules each trace's settle check. */
export async function processIngestBatch(ctx: WorkerContext, job: IngestBatchJob) {
  let spans: ReturnType<typeof mapOtlpToSpans>;
  try {
    spans = mapOtlpToSpans(decodeOtlp(Buffer.from(job.body, "base64"), job.contentType));
  } catch (err) {
    // A malformed body will never decode; retrying is pointless.
    if (err instanceof ValidationError) throw new UnrecoverableError(err.message);
    throw err;
  }
  if (spans.length === 0) return { spans: 0 };

  const { traceIds } = await ctx.traces.upsertSpans(job.scope, spans);

  const delayMs = ctx.env.TRACE_SETTLE_SECONDS * 1000;
  for (const traceId of traceIds) {
    await ctx.queues.debounce(
      QUEUES.traceSettle,
      jobId("settle", job.scope.projectId, traceId),
      { scope: job.scope, traceId },
      delayMs,
    );
  }
  return { spans: spans.length, traces: traceIds.length };
}
