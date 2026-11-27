# Lesson 01: Traces and Spans

## The problem

An agent run might make three LLM calls and two tool calls, and the final answer is wrong.
Which step went wrong? `print()` statements scattered across five functions will not tell you,
especially in production with hundreds of runs interleaved. You need a structured record of
every step, linked together. That record is a trace.

## Span: one timed step

A **span** is one unit of work with a start time, an end time and some facts attached. Under
the hood it is just a dictionary with a stopwatch:

```
span_id:        "a1b2c3d4e5f60718"        (random 64-bit id, hex)
trace_id:       "4bf92f3577b34da6a3ce929d0e0e4736"   (random 128-bit id, hex)
parent_span_id: "9f8e7d6c5b4a3921"        (the step that called this one; empty for the root)
name:           "lookup_order"
start / end:    12:00:01.020 / 12:00:01.075
status:         ERROR "Order A999 not found"
attributes:     { "input.value": "A999", "openinference.span.kind": "TOOL", ... }
```

## Trace: a tree of spans

A **trace** is all spans that share one `trace_id`. The `parent_span_id` links turn them into
a tree. For the demo support agent (`sdks/python/examples/demo_support_agent.py`):

```
support_agent        [agent]  ████████████████████  410 ms
├─ plan_step         [llm]    ████                   90 ms
├─ lookup_order      [tool]       ██                 50 ms
└─ write_answer      [llm]          ████████        200 ms
```

This is exactly the "span tree with timing bars" the Inspectra trace page draws.

## OpenTelemetry in plain terms

**OpenTelemetry (OTel)** is an open standard, plus libraries in many languages, for producing
traces, metrics and logs. Three parts matter to us:

| Piece                     | What it is                                                                                          | Where Inspectra uses it                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Tracer / TracerProvider   | The factory that creates spans and keeps track of "the current span" so children nest automatically | `sdks/python/src/inspectra/_client.py`                    |
| Span processor + exporter | Buffers finished spans and ships them somewhere                                                     | `BatchSpanProcessor` + `OTLPSpanExporter` in `_client.py` |
| OTLP                      | The wire format ("OpenTelemetry Protocol"): protobuf or JSON over HTTP or gRPC                      | Inspectra accepts OTLP/HTTP at `POST /v1/traces`          |

Because Inspectra speaks OTLP, _any_ OTel-instrumented program can send it traces, not just the
Inspectra SDK.

## OpenInference in plain terms

OTel says _how_ to ship spans, but not _what to call_ the fields of an LLM call. Is the model
name in `model`, `llm.model`, or `ai.model_id`? **OpenInference** is an open-source set of naming
conventions for AI spans (started by Arize AI), built on top of OTel. It defines keys like
`openinference.span.kind` (`LLM`, `TOOL`, `AGENT`, ...), `input.value`, `output.value`,
`llm.model_name` and `llm.token_count.prompt`. It also ships auto-instrumentors that patch
libraries such as the OpenAI client to emit those spans for you.

Inspectra's SDK writes OpenInference keys (`sdks/python/src/inspectra/_attributes.py`), so spans
from its own `@observe` decorator and from an OpenInference instrumentor look identical to the
backend. The backend also understands OTel's own newer `gen_ai.*` conventions. Those are still
marked as in development by the OTel project at the time of writing, so expect them to change.

## Following one function call to Postgres

Here is the real path, step by step.

```
 Python process                         Inspectra
 ───────────────                        ─────────
 @observe wrapper ─▶ span ends
        │
 BatchSpanProcessor (buffers ~2 s)
        │  OTLP protobuf, gzip, Bearer key
        ▼
 apps/ingest  POST /v1/traces ── auth, size check, gunzip ──▶ Redis queue "ingest-batch"
                                                                    │
 apps/worker  ingest-batch: decode ─▶ map ─▶ upsert spans + trace ◀─┘
                                     │
                                     └─▶ debounced "trace-settle" job (30 s)
```

**1. The decorator creates a span.** In `sdks/python/src/inspectra/_decorators.py`, `observe()`
wraps your function. On entry it calls `tracer().start_span(name)`, sets
`openinference.span.kind` and `input.value` (your arguments serialised to JSON, clipped at
32,000 characters). `trace.use_span(span)` makes it the _current_ span, so any `@observe`
function called inside becomes its child. On exit it sets `output.value` and status `OK`; on an
exception it records the exception and sets status `ERROR`, then re-raises.

**2. Context is stamped on.** `_ContextProcessor` in `_client.py` copies `session.id`,
`user.id` and `tag.tags` from `inspectra.trace_context(...)` onto every new span. Under the hood
`trace_context` is just Python `contextvars`.

**3. Spans are batched and exported.** `init()` installs a `BatchSpanProcessor` that flushes
every `flush_interval_ms` (2000 by default) to `{host}/v1/traces` with header
`Authorization: Bearer insp_...` and gzip compression. `inspectra.flush()` forces it, which is
why short scripts call it before exiting.

**4. Ingest authenticates and enqueues.** `apps/ingest/src/app.ts` reads the key, resolves it to
a project (cached for 60 s by `apps/ingest/src/key-cache.ts`), checks the content type and size,
decompresses, and adds an `ingest-batch` job to Redis (BullMQ) with the raw body base64-encoded.
It returns `200 {}` immediately. It never parses the spans. Keeping ingest this thin means it
stays fast and a slow database cannot make your agent's exporter time out.

**5. The worker decodes and maps.** `apps/worker/src/processors/ingest-batch.ts` calls
`decodeOtlp` then `mapOtlpToSpans` (`packages/otel/src/map.ts`). The mapper:

- picks a `kind` from `inspectra.span.kind`, else `openinference.span.kind`, else `gen_ai.*` hints;
- pulls `model`, `inputTokens`, `outputTokens` from whichever convention is present;
- estimates cost from a price table if the span did not report one (`packages/otel/src/pricing.ts`);
- rebuilds chat messages from flattened keys like `llm.input_messages.0.message.content`;
- drops attributes it already "lifted" into columns, keeping the rest in `attributes` (JSONB).

A malformed body is marked `UnrecoverableError`, because retrying would fail forever.

**6. Rows are written.** `PostgresTraceStore.upsertSpans` (`packages/storage/src/postgres-trace-store.ts`)
upserts into `spans` and then _recomputes_ the `traces` row from all of that trace's spans:
start = min, end = max, tokens and cost = sums, status = `error` if any span errored, name and
previews from the root span. Recomputing (instead of incrementing) means batches can arrive
out of order or twice and the result is still correct. The tables live in
`packages/db/src/schema/traces.ts`; both are keyed by `project_id` first so every query is
scoped to a project.

**7. Wait for the trace to go quiet.** A trace has no "I am finished" signal; spans just stop
arriving. So the worker _debounces_ a `trace-settle` job: each new batch pushes its timer back
to `TRACE_SETTLE_SECONDS` (30 by default) in the future (`packages/queue/src/queues.ts`). When
the timer finally fires, judges run. That is lesson 03.

## Key takeaways

- A span is a timed record of one step; a trace is the tree of spans sharing a `trace_id`.
- OpenTelemetry is the transport and SDK standard; OpenInference is the naming convention for AI fields.
- Inspectra's ingest only authenticates and enqueues; the worker does decoding and storage.
- Trace rows are recomputed from spans so duplicate or out-of-order batches stay consistent.
- "Finished" is inferred: a trace is judged after 30 quiet seconds.

## Check yourself

1. In the demo, an unknown order makes `lookup_order` raise, but `support_agent` catches it and returns an apology. What is the trace status, and why?
2. Why does `@observe` call `trace.use_span(span)` rather than just `start_span`?
3. Why does ingest put the raw body on a queue instead of writing spans to Postgres directly?

<details>
<summary>Answers</summary>

1. `error`. The tool span has status `ERROR`, and `recomputeTrace` sets the trace status to `error` if _any_ span errored (`bool_or(status = 'error')`), even though the root agent span ended `OK`.
2. `use_span` makes the new span the current one in the OTel context, so spans started inside the function get it as their parent. Without it, children would become separate root spans, in effect separate traces.
3. Speed and resilience. The exporter gets a quick 200; decoding and database work happen in the worker with retries (5 attempts, exponential backoff), so a slow or briefly unavailable database does not lose data or block the agent.

</details>
