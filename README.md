# Inspectra

Observability and automatic failure detection for AI agents.

Inspectra records every step an agent takes (LLM calls, tool calls, inputs, outputs, tokens, cost),
lets an LLM **judge** grade each finished run against your criteria, and groups failures into
recurring **patterns** so you fix a problem once instead of reading every trace.

```
 Your agent + SDK ──OTLP/HTTP──▶ ingest ──queue──▶ worker ──▶ Postgres (+pgvector)
                                (Hono)   (Redis)   decode, store,        ▲
                                                   judge, group          │
                                                                    web (Next.js)
```

## What works today (MVP)

- **Tracing:** Python SDK on OpenTelemetry + OpenInference; any OTLP/HTTP exporter (protobuf or JSON) is accepted.
- **Trace explorer:** searchable list, span tree with timing bars, inputs/outputs, tokens and cost per step.
- **Judges:** prompt-based LLM judges with templates and deterministic sampling; run automatically once a trace finishes.
- **Patterns:** failed judgements are embedded, shortlisted by vector similarity and grouped by an LLM; resolve, reopen, dismiss.
- **Multi-tenant:** accounts, workspaces, projects, hashed project API keys; every query is scoped to a project.

Next up: evals with versioned datasets, trace replay, a TypeScript SDK, deployment.

## Repository layout

```
apps/
  ingest/    OTLP endpoint: authenticate, size-check, enqueue (stateless)
  worker/    BullMQ processors: ingest-batch → trace-settle → judge-run → pattern-assign
  web/       Next.js dashboard (Better Auth, server actions)
packages/
  config/    env parsing (zod), fails fast on bad config
  core/      domain types, ProjectScope, ids, typed errors (no I/O)
  db/        Drizzle schema + migrations
  storage/   TraceStore interface + Postgres implementation (ClickHouse-ready)
  queue/     typed job definitions, debounced jobs
  otel/      OTLP decoding (protobuf/JSON) → spans, cost estimation
  llm/       LlmClient interface + Gemini implementation
  judges/    judge repository, sampling, trace compaction, runJudge
  patterns/  embedding shortlist + LLM grouping
  auth/      API keys, workspace/project access checks
sdks/python/ Python SDK (`import inspectra`)
```

Dependency direction: `apps → feature packages → infrastructure → core`. Feature code depends on
interfaces (`TraceStore`, `LlmClient`), never on Postgres or Gemini directly.

## Run it locally

Requirements: Node 22+, pnpm, Docker, Python 3.9+.

```bash
pnpm install
cp .env.example .env            # then set BETTER_AUTH_SECRET and GOOGLE_GENERATIVE_AI_API_KEY
pnpm infra:up                   # Postgres (pgvector) + Redis
pnpm db:migrate                 # create tables
pnpm dev                        # web :3000, ingest :4318, worker
```

1. Open http://localhost:3000, sign up, create a project, create an API key.
2. Create a judge (e.g. the **Task failure** template) on the Judges page.
3. Send demo traces (no LLM key needed for the agent itself):

```bash
cd sdks/python
python3 -m venv .venv && .venv/bin/pip install -e .
INSPECTRA_API_KEY=insp_... .venv/bin/python examples/demo_support_agent.py
```

Traces appear immediately. About 30 seconds after a trace stops receiving spans
(`TRACE_SETTLE_SECONDS`), judges run; failures show on the trace page and are grouped on the Patterns page.

Without `GOOGLE_GENERATIVE_AI_API_KEY`, tracing works and judges/patterns pause.

## Development

```bash
pnpm typecheck     # all packages
pnpm test          # unit tests
pnpm lint          # biome
pnpm db:generate   # after changing packages/db/src/schema
```
