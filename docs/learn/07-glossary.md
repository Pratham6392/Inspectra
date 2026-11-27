# Glossary

Terms used in this course, alphabetical. Paths point to where the idea lives in Inspectra.

**Accuracy.** Fraction of all items graded correctly: (TP + TN) / total. Misleading when one outcome is rare.

**Agent.** A program that loops: call an LLM, maybe call a tool with its answer, feed the result back, repeat until done. Under the hood, a `while` loop calling functions.

**Attribute.** A key-value fact attached to a span, such as `llm.model_name = "gpt-4o-mini"`. Unlifted ones are kept in `spans.attributes` (JSONB).

**Baseline.** The current version you compare a change against in an eval.

**BullMQ.** A Node.js job-queue library backed by Redis. Inspectra's background jobs use it (`packages/queue/`).

**Calibration (of a judge).** Adjusting judge criteria until its verdicts match human labels on a labelled set.

**Candidate.** The new version (prompt, model, code) being evaluated against the baseline.

**Cohen's kappa.** Agreement between two raters corrected for chance: (p_o - p_e) / (1 - p_e). 1 is perfect, 0 is chance level.

**Compaction.** Rendering a trace as short text for a judge, clipping long fields (`packages/judges/src/compact.ts`).

**Context window.** The maximum amount of text (in tokens) a model can read in one call.

**Cosine distance.** 1 minus cosine similarity. pgvector's `<=>` operator.

**Cosine similarity.** Dot product of two vectors divided by the product of their lengths; measures whether they point the same way. Ranges from -1 to 1.

**Dataset.** A versioned, curated list of test cases used for offline evals. Not built in Inspectra yet.

**Debounce.** Delay an action and restart the timer each time a new event arrives. Inspectra debounces `trace-settle` so judges run only after a trace goes quiet (`packages/queue/src/queues.ts`).

**Deterministic sampling.** Choosing a subset by hashing stable ids instead of random numbers, so the choice never changes on retry (`packages/judges/src/sampling.ts`).

**Embedding.** A fixed-length list of numbers representing the meaning of a text. Inspectra uses 768-number Gemini embeddings.

**Eval (evaluation).** A repeatable measurement of an AI system: run it on a dataset, score each output, summarise into metrics.

**Exact match.** A scorer that passes only if output equals the expected value.

**Exporter.** The OpenTelemetry component that sends finished spans somewhere; Inspectra's SDK uses the OTLP/HTTP exporter.

**F1 score.** Harmonic mean of precision and recall: 2PR / (P + R).

**False negative (FN).** A real failure the detector missed.

**False positive (FP).** A detector flagged a failure that was not real.

**Finding.** One judge's verdict on one trace: failed, summary, reason, severity. Table `findings`.

**Flaky test.** A case whose result changes across identical runs because of randomness.

**Ground truth.** The labels you treat as correct, usually from careful human review.

**Heuristic / code scorer.** Any program that grades an output: regex, schema check, tool-argument check.

**Idempotent.** Safe to repeat: doing it twice has the same effect as once. Inspectra uses stable ids and upserts so retried jobs do not duplicate rows.

**Ingest.** The service that receives OTLP data, authenticates it and enqueues it (`apps/ingest/`).

**Judge (LLM-as-judge).** An LLM prompted to grade an output or trace against criteria and return a structured verdict (`packages/judges/src/run-judge.ts`).

**LLM (large language model).** A model that generates text one token at a time, such as Gemini or GPT.

**Metric.** A number summarising many scores, such as pass rate or recall.

**Offline eval.** An eval on a fixed dataset before shipping, like CI for prompts.

**Online eval.** Grading live production traffic continuously. Inspectra's judges are online evals.

**OpenInference.** Open-source naming conventions (and auto-instrumentors) for AI spans on top of OpenTelemetry, such as `openinference.span.kind` and `llm.token_count.prompt`.

**OpenTelemetry (OTel).** An open standard and set of libraries for producing and shipping traces, metrics and logs.

**OTLP.** OpenTelemetry Protocol: the wire format for telemetry, as protobuf or JSON over HTTP or gRPC. Inspectra accepts OTLP/HTTP at `/v1/traces`.

**Pass rate.** Passed items divided by total items.

**Pattern.** A group of similar failed findings from one judge, with a title, hit count and status (open, resolved, dismissed). Table `patterns`.

**pgvector.** A Postgres extension adding a `vector` column type, distance operators and approximate indexes (HNSW, IVFFlat).

**Position bias.** A judge preferring an answer because of where it appears in the prompt.

**Precision.** Of everything flagged as failed, the fraction that really failed: TP / (TP + FP).

**Recall.** Of all real failures, the fraction that was flagged: TP / (TP + FN).

**Regression.** Something that used to work and now does not.

**Regression testing.** Re-running known cases after every change to catch regressions.

**Replay.** Re-running a recorded LLM step with a changed prompt, model or parameter and comparing outputs. Not built in Inspectra yet.

**Root span.** The span with no parent; it represents the whole run and names the trace.

**Sample rate.** The percentage of traces a judge grades (0 to 100), stored on the judge.

**Schema (structured output).** A description of the JSON shape a model must return. Inspectra uses zod schemas.

**Scorer.** A function that grades one output: exact match, code check, LLM judge or human label.

**Self-preference bias.** A judge rating outputs from its own model family higher.

**Settle.** Inspectra's inference that a trace is finished because no spans arrived for `TRACE_SETTLE_SECONDS` (default 30).

**Shortlist.** The top-k most similar patterns (k = 10) passed to the grouping LLM (`packages/patterns/src/assign.ts`).

**Span.** One timed step (LLM call, tool call, function) with ids, timestamps, status and attributes. Table `spans`.

**Span kind.** The type of step: agent, llm, tool, retriever, embedding, chain or span.

**System prompt.** The fixed instruction message that sets an LLM's role and rules for a call.

**Temperature.** A sampling setting controlling randomness: lower means more predictable outputs.

**Test case (item, example).** One input plus optional expected output and metadata in a dataset.

**Token.** A chunk of text (roughly a word piece) that models read and write; usage and cost are counted in tokens.

**Tool.** A function an agent can ask to have called, such as `lookup_order`.

**Trace.** All spans sharing one trace id, forming a tree: one complete agent run. Table `traces`.

**True negative (TN) / true positive (TP).** Detector correctly said passed / correctly said failed.

**Upsert.** Insert a row, or update it if one with the same key already exists.

**Vector.** An ordered list of numbers; an embedding is one.

**Verbosity bias.** A judge rating longer answers higher regardless of quality.

**Worker.** The background process that runs queue jobs: ingest-batch, trace-settle, judge-run, pattern-assign (`apps/worker/`).
