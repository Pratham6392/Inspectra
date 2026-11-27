# Milestone 3: Evals and closed-loop verification

This plan replaces the earlier `evals-judges-patterns.md` for everything about evals. It is
implemented **one phase at a time**, with a stop for review after each phase.

**Decisions (2026-11-28):**

- **Judges are strictly binary.** Every verdict is `failed` plus a `reason`. `unclear` is removed:
  when evidence is missing, the run passes. Severity, category and custom extraction fields stay
  as metadata that never feeds a score. Human annotations and code graders are binary too.
- **Deferred to after this milestone:** the grouping improvements (covers and excludes,
  validation, the stricter reopen rule, merge) and the v1-vs-v2 prompt benchmark run. The harness
  in `packages/judges/bench` stays.
- **Replay uses Inspectra's own models** through `LlmClient` (Gemini, or Claude when configured).
  The UI says clearly when the replay model differs from the recorded one. No customer keys are
  stored.
- **`@inspectra/db` (Drizzle) counts as infrastructure.** Feature-package repositories take
  `Database` the same way `judges` and `patterns` already do, and never call a Postgres driver or
  Gemini directly.
- **`compactTrace` has been replaced** by `renderTrace` (Phase 1 of the earlier plan). Eval
  grading uses `judgeTrace` and `renderTrace`.

**Already built (earlier plan, Phases 0–1, uncommitted on `feat/evals-judges-patterns`):**

- `LlmClient` v2: error taxonomy, real model and usage, and the Anthropic provider.
- Judge renderer, schema builder, gate, triggers, versions, v2 prompts and the bench harness.

**Gate after each phase:** `pnpm typecheck --force` (turbo's cache misses dependency changes),
`pnpm lint`, `pnpm test`, and the SDK `unittest` suite. Migrations must also apply to the local
database.

---

## Phase 1: Schema, pure eval maths, human annotations

**Cleanup first:**

- Strict binary:
  - `packages/judges/src/schema.ts`: the verdict becomes `pass|fail`.
  - `validate-output.ts`, `prompts/judge-system.ts`, `prompts/judge-user.ts`, the templates and
    the bench: `unclear` is removed.
  - Findings with `verdict='unclear'` in the database become `pass` in the backfill.
- Fix the review findings left over from the interrupted earlier run:
  - `findings.verdict` defaults to `fail`, so a writer that omits it stores a wrong verdict. Fix:
    derive the verdict from `failed`, using a `CHECK`-safe backfill and writing it in every path.
  - The pattern-assign job id is not unique across re-judges. Fix: include the judge version and
    a finding revision in the id.
  - `assignPattern` checks and inserts without a lock. Fix: re-check inside the transaction.

| File                                                              | Change                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/db/src/schema/evals.ts` (new)                           | `human_annotations`, `datasets`, `dataset_items`, `eval_runs`, `eval_run_items`, exactly as in the spec. Every table leads with `project_id`. Unique on `(project_id, trace_id, judge_id) NULLS NOT DISTINCT`. `dataset_items` gets a composite FK `(project_id, source_trace_id)` → `traces` and `source_pattern_id` → `patterns` (on delete set null). |
| `packages/db/src/schema/intelligence.ts`                          | `judges.kind text default 'llm'` (`llm` or `code`), `judges.code_config jsonb null`                                                                                                                                                                                                                                                                      |
| `packages/db/src/schema/index.ts`                                 | export `evals`                                                                                                                                                                                                                                                                                                                                           |
| `packages/db/drizzle/0003_*.sql` (generated) + custom backfill    | additive only                                                                                                                                                                                                                                                                                                                                            |
| `packages/core/src/evals.ts` (new, no I/O)                        | shared types: `GraderResult {grader_id, grader_type, name, passed, reason}`, `ExpectedOutput` (null, a structured expectation, or an exact reference), `EvalSummaryMetrics`, `CodeCheckConfig`                                                                                                                                                           |
| `packages/evals` (new package)                                    | `package.json`, `tsconfig.json`, `vitest`                                                                                                                                                                                                                                                                                                                |
| `packages/evals/src/stats.ts`                                     | `computePassAtK`, `computePassPowK`, `computePassRate`, `computeMcNemar` (exact two-sided binomial; `isSignificant` when p < .05 with enough discordant pairs), `computeJudgeCalibration` (TPR, TNR, Cohen's kappa, `needsTuning` below 0.8, Rogan–Gladen clamped to [0,1], `null` when TPR + TNR ≤ 1 or n < 10)                                         |
| `packages/evals/src/stats.test.ts`                                | edge cases: n=0, perfect agreement, TPR + TNR ≤ 1, small-sample McNemar, k=1 vs k=5, hand-checked values                                                                                                                                                                                                                                                 |
| `packages/evals/src/annotations.ts`                               | `upsertAnnotation`, `deleteAnnotation`, `listAnnotationsForTrace`, `listAnnotationPairsForJudge` (pairs a human verdict with the judge's finding on the same traces). Every function takes a `ProjectScope`; the id is `stableId(project, trace, judgeId ?? 'overall')`                                                                                  |
| `packages/evals/src/annotations.test.ts`                          | DB-backed, against local Postgres: idempotent upsert, overall plus per-judge rows, cross-tenant isolation (another project's scope sees nothing and can't overwrite)                                                                                                                                                                                     |
| `apps/web/src/server/actions.ts`                                  | `annotateTraceAction(projectId, traceId, judgeId \| null, failed, note)` and `clearAnnotationAction`. Both use `requireProject`, the zod-validated form and `revalidatePath`                                                                                                                                                                             |
| `apps/web/src/components/annotation-control.tsx` (new)            | compact Pass / Fail toggle plus a note field, built from `ui.tsx` primitives                                                                                                                                                                                                                                                                             |
| `apps/web/src/app/projects/[projectId]/traces/[traceId]/page.tsx` | overall annotation panel; on each finding, "Agree / Disagree" (stored as the human's binary verdict for that judge)                                                                                                                                                                                                                                      |

## Phase 2: Code graders and judge calibration

| File                                                                    | Change                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/evals/src/code-graders.ts` (+ tests)                          | `valid_json`, `max_latency_ms`, `no_error_spans`, `required_tool` (with argument assertions), `text_match` (contains, excludes, regex with a safety guard), `expected_match` (exact or structured). `runCodeChecks(trace, checks, expected?)` returns `GraderResult[]`; a zod `CodeCheckConfig` |
| `packages/judges/src/run-judge.ts`                                      | `kind==='code'` branch: no LLM call; runs `@inspectra/evals` code checks on the rendered facts and upserts the same `findings` row. On failure it still queues pattern-assign. Pattern-assign embeds as usual (the reason text is deterministic but still groupable).                           |
| `packages/judges/src/repository.ts`                                     | create/update for code graders (validates `code_config`)                                                                                                                                                                                                                                        |
| dependency note                                                         | `judges` must not import `evals` (the two would depend on each other). Code graders therefore live in `packages/judges/src/code-graders.ts` and `evals` re-exports them.                                                                                                                        |
| `apps/web/src/components/judge-form.tsx`                                | an "LLM judge / Code grader" switch, and a check builder for code graders                                                                                                                                                                                                                       |
| `apps/web/src/app/projects/[projectId]/judges/[judgeId]/page.tsx` (new) | judge detail page with a calibration `Panel`: n, TPR, TNR, kappa (warning badge below 0.8), observed pass rate next to the Rogan–Gladen corrected rate, and the disagreements listed with links to their traces                                                                                 |

## Phase 3: Versioned datasets and "Save to dataset"

| File                                                              | Change                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/evals/src/datasets.ts` (+ DB tests)                     | create, rename and delete datasets; add, edit and remove items. Each change bumps `current_version` inside a transaction (`SELECT … FOR UPDATE`). An edit is a remove plus an add, so old versions stay reproducible. `itemsAtVersion(v)` returns the items with `version_added ≤ v` and (`version_removed` is null or > v). |
| `packages/evals/src/from-trace.ts`                                | `createItemFromTrace(scope, datasetId, traceId, {expectedOutput?, notes?, sourcePatternId?})` takes the root input from `TraceStore`                                                                                                                                                                                         |
| `apps/web/.../traces/[traceId]/page.tsx` + `save-to-dataset.tsx`  | "Save to dataset": choose or create a dataset, input pre-filled, JSON editor for expected output and notes                                                                                                                                                                                                                   |
| `apps/web/.../patterns/[patternId]/page.tsx`                      | "Save failing traces to dataset": one click creates or extends a regression dataset                                                                                                                                                                                                                                          |
| `apps/web/.../datasets/page.tsx`, `datasets/[datasetId]/page.tsx` | list (name, version, item count) and an item table/editor with a version picker; nav entry added                                                                                                                                                                                                                             |

## Phase 4: SDK runner, async grading, baseline comparison

| File                                                    | Change                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/ingest/src/routes/{otlp,datasets,evals}.ts`       | Split the routes; OTLP behaviour is unchanged. New routes: `GET /v1/datasets/:nameOrId`, `POST /v1/eval-runs`, `POST /v1/eval-runs/:runId/items`, `GET /v1/eval-runs/:runId`, `GET /v1/eval-runs/:runId/compare?baseline=`. All take the scope from `verifyApiKey`, validate with zod, and map ZodError to 400. Bodies are size-limited.                |
| `packages/queue/src/jobs.ts`                            | `eval-grade` job `{scope, evalRunId, runItemId}`                                                                                                                                                                                                                                                                                                        |
| `packages/evals/src/runs.ts`                            | create a run, register a trial (stableId upsert), grade a trial, recompute the summary, complete a run, compare two runs. `compare` uses `computeMcNemar` on paired items, with a trial-level majority per item when k > 1.                                                                                                                             |
| `apps/worker/src/processors/eval-grade.ts`              | Loads the trace. If it is not settled yet, re-delays without using an attempt (`moveToDelayed` + `DelayedError`); after 30 minutes the trial is marked `error: trace never arrived`. Runs code checks plus `judgeTrace` for each LLM judge (eval mode, reference = `expected_output`), upserts the item, and completes the run when nothing is pending. |
| `apps/worker/src/processors/trace-settle.ts`            | an eval trace never triggers production judges (already true)                                                                                                                                                                                                                                                                                           |
| `sdks/python/src/inspectra/_evals.py`, `_http.py`       | `evaluate(dataset, target, *, version_tag, trials, judges, evaluators, baseline_run_id, wait)`, written for Python 3.9 with `urllib`. Stamps `inspectra.eval_run_id` / `dataset_item_id` / `trial_index` / `version_tag` on every span through `_ContextProcessor`, flushes before registering items, polls, and prints a summary table.                |
| `sdks/python/tests/test_evals.py`                       | mocked HTTP and flush, trials=3, local evaluators, a target that raises, Python 3.9                                                                                                                                                                                                                                                                     |
| `sdks/python/examples/run_eval.py`                      | end to end against `demo_support_agent`                                                                                                                                                                                                                                                                                                                 |
| `apps/web/.../evals/page.tsx`, `evals/compare/page.tsx` | runs list; compare view with delta cards, McNemar indicator plus a small-sample warning, and a filterable item diff linking to both traces                                                                                                                                                                                                              |

## Phase 5: LLM span replay

| File                                                       | Change                                                                                                                                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/llm`                                             | `generateText({system, messages, task:'replay', model?})` on `LlmClient` (plain text output, with usage)                                                                             |
| `packages/evals/src/replay.ts`                             | parses the recorded messages out of `spans.input`, applies the edits, calls the LLM and returns `{original, replayed, model, usage}`                                                 |
| `apps/web/.../traces/[traceId]/replay-drawer.tsx` + action | drawer on `llm` spans: edit the messages, pick a model (Inspectra's configured models only, with a notice when it differs from the recorded model), run, and see a side-by-side diff |
