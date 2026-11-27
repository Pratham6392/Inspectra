import { NotFoundError, ValidationError } from "@inspectra/core";
import { codeCheckSchema, MAX_TRIALS_PER_ITEM } from "@inspectra/evals";
import { type JobQueues, jobId, QUEUES } from "@inspectra/queue";
import type { Hono } from "hono";
import { z } from "zod";
import type { EvalsService } from "../evals-service";
import { jsonBodyLimit, type ResolveKey, readJson, requireScope } from "../http";
import { comparisonJson, runItemJson, runJson } from "./serialize";

export interface EvalRouteDeps {
  evals: EvalsService;
  queues: JobQueues;
  resolveKey: ResolveKey;
  maxJsonBytes: number;
}

const createRunBody = z.object({
  dataset: z.string().min(1),
  name: z.string().trim().min(1).max(200).optional(),
  version_tag: z.string().trim().max(200).nullable().optional(),
  trials: z.number().int().min(1).max(MAX_TRIALS_PER_ITEM).optional(),
  judges: z.array(z.string().min(1)).max(20).optional(),
  code_checks: z.array(codeCheckSchema).max(20).optional(),
});

const localResult = z.object({
  name: z.string().trim().min(1).max(200),
  passed: z.boolean(),
  reason: z.string().max(2_000).default(""),
});

const registerItemsBody = z.object({
  items: z
    .array(
      z.object({
        dataset_item_id: z.string().min(1),
        trial_index: z.number().int().min(0),
        trace_id: z.string().min(1).max(64).nullable().optional(),
        grader_results: z.array(localResult).max(20).optional(),
      }),
    )
    .min(1)
    .max(500),
});

export function registerEvalRoutes(app: Hono, deps: EvalRouteDeps) {
  const limit = jsonBodyLimit(deps.maxJsonBytes);

  app.post("/v1/eval-runs", limit, async (c) => {
    const scope = await requireScope(c, deps.resolveKey);
    const body = createRunBody.parse(await readJson(c));
    const run = await deps.evals.createRun(scope, {
      dataset: body.dataset,
      name: body.name ?? body.version_tag ?? `eval ${new Date().toISOString()}`,
      versionTag: body.version_tag ?? null,
      trials: body.trials,
      judges: body.judges,
      codeChecks: body.code_checks,
    });
    return c.json(runJson(run), 201);
  });

  /**
   * Registers finished trials and queues their grading. Idempotent: the run item id is stable,
   * and the job id includes the trace so a trial re-posted with a new trace is graded again.
   */
  app.post("/v1/eval-runs/:runId/items", limit, async (c) => {
    const scope = await requireScope(c, deps.resolveKey);
    const runId = c.req.param("runId");
    const body = registerItemsBody.parse(await readJson(c));
    const registered = [];
    for (const item of body.items) {
      const row = await deps.evals.registerTrial(scope, runId, {
        datasetItemId: item.dataset_item_id,
        trialIndex: item.trial_index,
        traceId: item.trace_id ?? null,
      });
      if (row.status === "pending") {
        await deps.queues.add(
          QUEUES.evalGrade,
          { scope, evalRunId: runId, runItemId: row.id, localResults: item.grader_results ?? [] },
          { jobId: jobId("eval", row.id, row.traceId ?? "none") },
        );
      }
      registered.push({ id: row.id, status: row.status });
    }
    return c.json({ items: registered }, 202);
  });

  app.get("/v1/eval-runs/:runId", async (c) => {
    const scope = await requireScope(c, deps.resolveKey);
    const found = await deps.evals.getRun(scope, c.req.param("runId"));
    if (!found) throw new NotFoundError("Eval run not found");
    return c.json({ ...runJson(found.run), items: found.items.map(runItemJson) });
  });

  app.get("/v1/eval-runs/:runId/compare", async (c) => {
    const scope = await requireScope(c, deps.resolveKey);
    const baseline = c.req.query("baseline");
    if (!baseline) throw new ValidationError("baseline query parameter is required");
    const comparison = await deps.evals.compareRuns(scope, baseline, c.req.param("runId"));
    return c.json(comparisonJson(comparison));
  });
}
