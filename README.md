# Inspectra

Observability and evaluation for AI agents. Inspectra records what your agent does, checks
whether it got it right, groups the failures that keep coming back, and lets you prove a fix
works before you ship it.

## The problem

Building an agent that works in a demo is easy. Keeping it working once real users get hold of
it is hard, and most teams find this out after launch.

**Agents fail without crashing.** A support agent looks up the wrong order, answers
confidently about it, and returns HTTP 200. A booking agent says "your refund has been issued"
when the refund tool returned an error. Nothing throws, nothing gets logged as an error, and your
dashboards stay green. The user finds out, then you find out from the user.

**Logs don't explain what happened.** An agent run is a chain of decisions: the model reads a
message, picks a tool, reads the result, calls the model again. When the answer is wrong, the
mistake is usually several steps back, like a wrong argument passed to a tool or a tool result
the model ignored. Flat logs don't keep that structure, so you end up reconstructing it by hand.

**There is too much to read.** Even a small agent produces thousands of conversations a day.
Nobody reads them all, so teams sample a few, miss most problems, and treat the same bug as a
new incident each time someone reports it.

**Fixes are guesswork.** You change the prompt to fix one complaint. Did it fix that case? Did
it break three others? LLM output changes between runs, so trying it a couple of times by hand
tells you very little. Most teams ship prompt changes on gut feeling.

**Automated grading has its own failure mode.** Using an LLM to grade another LLM is the
obvious way to scale review, but a judge that is wrong 30% of the time just moves the problem.
Few tools tell you how far you can trust the grader.

## How Inspectra approaches it

Inspectra treats agent quality as a loop rather than a dashboard:

```mermaid
flowchart LR
    A[Production traffic] --> B[Record every step<br/>as a trace]
    B --> C[Judges grade<br/>each finished run]
    C --> D[Similar failures<br/>grouped into patterns]
    D --> E[Failing runs saved<br/>as test cases]
    E --> F[Change prompt,<br/>model or code]
    F --> G[Eval: same tests,<br/>compared to baseline]
    G -->|better, nothing broke| H[Ship]
    H --> A
    G -->|regressed| F
    D -.->|failure returns after a fix| D
```

1. **Record.** The SDK turns every run into a trace: a tree of steps (LLM calls, tool calls)
   with inputs, outputs, timing, tokens and cost. It is built on OpenTelemetry, so it adds a
   couple of lines to your code and never blocks or crashes your agent.
2. **Grade.** Once a run finishes, judges check it. LLM judges handle things rules can't
   express ("did it answer about the order the user asked for?", "is every claim backed by a
   tool result?"). Code graders handle what rules can (required tool called, latency limit, valid
   JSON, no errored steps) at no LLM cost. Every verdict is pass or fail, with a reason that
   cites the exact step.
3. **Group.** Failures are embedded and grouped by root cause, so 40 reports of the same bug
   become one pattern with a count. A pattern you mark resolved reopens if the failure comes
   back.
4. **Turn failures into tests.** One click saves a failing run, or every run in a pattern, to a
   versioned dataset.
5. **Evaluate changes.** `inspectra.evaluate()` runs your agent on the dataset, several times per
   case if you want, grades every attempt, and compares the result to a previous run, case by
   case. An exact McNemar test tells you whether the difference is real or noise.
6. **Check the judges.** You can mark runs pass or fail yourself. Inspectra compares your labels
   with each judge and reports agreement (TPR, TNR, Cohen's kappa) and a pass rate corrected
   for the judge's known error rate, so you know when a judge needs work.

## What you can do with it

| Area              | What it does                                                                                                                                                                                                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tracing           | Python SDK on OpenTelemetry and OpenInference. Auto-traces OpenAI, Anthropic, Google GenAI, LangChain and pydantic-ai. `@observe` for your own functions, including async functions, generators and streams. Helpers for threads and for continuing a trace across processes |
| Trace explorer    | Searchable runs, step tree with timing, inputs and outputs, tokens and cost per step. Judge reasons link to the steps they cite                                                                                                                                              |
| LLM judges        | Templates for task completion, tool use, grounding, reasoning, safety and privacy, and instruction following, or your own criteria. Sampling and trigger filters keep cost down. Judges are versioned                                                                        |
| Code graders      | `valid_json`, `max_latency_ms`, `no_error_spans`, `required_tool` (with argument checks), `text_match`, `expected_match`. Deterministic, instant, free                                                                                                                       |
| Patterns          | Embedding shortlist plus an LLM decision to group failures. Resolve, dismiss, reopen                                                                                                                                                                                         |
| Human labels      | Pass or fail on a run, or agree and disagree with a judge's verdict                                                                                                                                                                                                          |
| Judge calibration | TPR, TNR, Cohen's kappa, and a Rogan–Gladen corrected pass rate per judge                                                                                                                                                                                                    |
| Datasets          | Versioned test cases. Old versions stay intact, so past eval runs remain reproducible                                                                                                                                                                                        |
| Evals             | `inspectra.evaluate()` with trials, local Python checks, code graders and LLM judges. Reports pass rate, pass@k and pass^k, latency and cost                                                                                                                                 |
| Run comparison    | Improved, regressed and unchanged cases between two runs, with significance                                                                                                                                                                                                  |
| Replay            | Re-run one recorded LLM step with an edited prompt or a different model and compare outputs side by side                                                                                                                                                                     |

## Architecture

```mermaid
flowchart LR
    subgraph app["Your application"]
        agent["Agent code"] --> sdk["inspectra SDK<br/>(OpenTelemetry)"]
        evalrun["inspectra.evaluate()"] --> sdk
    end

    sdk -- "OTLP/HTTP<br/>protobuf + gzip" --> ingest
    evalrun -- "REST: datasets,<br/>eval runs" --> ingest

    subgraph server["Inspectra"]
        ingest["Ingest API<br/>(Hono)"] -- "enqueue" --> redis[("Redis<br/>BullMQ")]
        redis --> worker["Worker"]
        worker --> pg[("Postgres<br/>+ pgvector")]
        ingest --> pg
        worker -- "judge, embed" --> llm["LLM provider<br/>Gemini or Claude"]
        web["Web dashboard<br/>(Next.js)"] --> pg
        web -- "replay" --> llm
    end
```

The worker runs a small pipeline of queue jobs:

```mermaid
flowchart LR
    A[ingest-batch<br/>decode spans, store,<br/>update trace totals] -->|30s with no new spans| B[trace-settle]
    B -->|per judge that passes<br/>sampling and triggers| C[judge-run]
    C -->|verdict = fail| D[pattern-assign]
    B -->|eval traces| E[eval-grade]
```

A few decisions shape the code:

- **The ingest API does as little as possible.** It checks the API key, checks the size, puts
  the batch on a queue and returns. Decoding and everything slow happens in the worker, so a
  burst of traffic never slows your agent down.
- **A trace is judged once it goes quiet.** Spans arrive in batches, so each new batch pushes
  the trace's settle timer back. Judges never grade a half-finished run.
- **Everything is idempotent.** IDs are derived from content (trace + judge, run + case +
  trial), and writes are upserts behind unique constraints. Queue retries replace rows instead
  of duplicating them.
- **Tenancy is enforced by construction.** Every repository function takes a `ProjectScope`
  that only the auth layer can create, so a query can't forget the project filter.
- **Providers sit behind interfaces.** Feature code talks to `TraceStore` and `LlmClient`, not
  to Postgres or Gemini directly. Gemini is the default because it has a free tier. Set
  `LLM_PROVIDER=anthropic` to grade with Claude.

## Quick start

Requirements: Node 22+, pnpm, Docker, Python 3.9+ and a Google AI Studio API key (free) for
the judges.

```bash
pnpm install
cp .env.example .env      # set BETTER_AUTH_SECRET and GOOGLE_GENERATIVE_AI_API_KEY
pnpm infra:up             # Postgres (pgvector) and Redis in Docker
pnpm db:migrate           # create tables
pnpm dev                  # web on :3000, ingest on :4318, worker
```

Then:

1. Open http://localhost:3000, sign up, create a project, and create an API key in Settings.
2. On the Judges page, create a few judges from the templates.
3. Send some traces from the demo agent. It simulates a support bot and fails on purpose in a
   few known ways (wrong order looked up, invented tracking number, unknown order), so you can
   check what the judges catch. It needs no LLM key.

```bash
cd sdks/python
python3 -m venv .venv && .venv/bin/pip install -e .
INSPECTRA_API_KEY=insp_... .venv/bin/python examples/demo_support_agent.py
```

Traces show up within a couple of seconds. Judges run about 30 seconds after a trace stops
receiving spans. Without a Google key, tracing still works and judging is paused.

## Using the SDK

```python
import inspectra

inspectra.init()  # reads INSPECTRA_API_KEY and INSPECTRA_HOST from the environment or .env

@inspectra.observe(kind="tool")
def lookup_order(order_id: str) -> dict:
    ...

@inspectra.observe(kind="agent")
def support_agent(message: str) -> str:
    order = lookup_order("A100")
    ...  # LLM calls through OpenAI, Anthropic or Gemini are traced automatically

with inspectra.trace_context(session_id="chat-42", user_id="user-7"):
    support_agent("Where is my order A100?")
```

Put `@observe` on your agent's entry point and on each tool. Tool calls made inside the agent
nest under it automatically. Details for async code, streaming, threads and cross-process work
are in [sdks/python/README.md](sdks/python/README.md).

## Running an eval

```python
import inspectra

def mentions_order(input, output, expected):
    return input["order_id"] in output, "answer names the requested order"

result = inspectra.evaluate(
    "support-regressions",          # a dataset built from saved traces
    target=lambda item: support_agent(item["question"]),
    trials=3,                       # run each case three times
    judges=["Task completion"],     # judges you created in the UI
    evaluators=[mentions_order],    # your own checks
    version_tag="prompt-v2",
    baseline_run_id="run_...",      # optional: compare with an earlier run
)
```

It prints the pass rate, pass@3 (passed at least once), pass^3 (passed every time), latency and
cost. The same run appears on the Evals page, where you can compare it with another run case by
case. `examples/run_eval.py` is a complete example against the demo agent.

An eval should call your agent's logic directly. It should not go through anything that talks to
real customers or changes real data.

## Repository layout

```
apps/
  ingest/      OTLP endpoint plus the datasets and eval-runs API
  worker/      queue processors: ingest-batch, trace-settle, judge-run, pattern-assign, eval-grade
  web/         Next.js dashboard
packages/
  core/        domain types, ProjectScope, ids, typed errors (no I/O)
  config/      environment parsing with zod; fails fast on bad config
  db/          Drizzle schema and migrations
  storage/     TraceStore interface and the Postgres implementation
  queue/       typed job definitions, debounced jobs
  otel/        OTLP decoding into spans, token and cost mapping
  llm/         LlmClient interface: Gemini and Anthropic, retries, fallback model
  judges/      trace rendering, judge prompts and templates, code graders, runJudge
  patterns/    failure grouping
  evals/       statistics, annotations, datasets, eval runs, replay
  auth/        API keys, workspace and project access
sdks/python/   the inspectra Python package, examples and tests
docs/learn/    a short course on traces, evals, judges and clustering
```

Dependencies point one way: `apps → feature packages → infrastructure → core`.

## Development

```bash
pnpm typecheck --force   # --force because turbo's cache can miss changes in dependencies
pnpm test                # unit tests; dataset, annotation and run tests use the local Postgres
pnpm lint                # Biome
pnpm db:generate         # after editing packages/db/src/schema

cd sdks/python && .venv/bin/python -m unittest discover -s tests
```

## Current limitations

These are known gaps, not hidden ones:

- One Python SDK. There is no TypeScript SDK yet, though any OpenTelemetry exporter can send
  traces.
- Evals test one input and one output at a time. There is no simulated multi-turn
  conversation, which matters for chat and voice agents.
- Judges grade text. Audio, images and voice-specific metrics are out of scope for now.
- Code graders can check that a tool was called, but not the order of several tool calls.
- An eval run doesn't pin judge versions yet, so editing a judge between two runs affects the
  comparison.
- Self-hosted only, single region, no rate limiting or data retention policy yet.
