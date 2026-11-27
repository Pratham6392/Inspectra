import { NotFoundError, projectScope } from "@inspectra/core";
import type { DatasetItemRow, DatasetRow, EvalRunItemRow, EvalRunRow } from "@inspectra/evals";
import type { JobQueues } from "@inspectra/queue";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { createIngestApp } from "../app";
import type { EvalsService } from "../evals-service";

const SCOPE = projectScope("ws_1", "prj_1");
const KEY = "insp_valid";
const NOW = new Date("2026-11-28T00:00:00Z");

const dataset: DatasetRow = {
  projectId: SCOPE.projectId,
  id: "ds_1",
  name: "support",
  description: "",
  currentVersion: 2,
  createdAt: NOW,
  updatedAt: NOW,
};

const item: DatasetItemRow = {
  projectId: SCOPE.projectId,
  id: "dsi_1",
  datasetId: "ds_1",
  versionAdded: 1,
  versionRemoved: null,
  input: { question: "hi" },
  expectedOutput: { must_contain: ["hello"] },
  notes: "",
  sourceTraceId: null,
  sourcePatternId: null,
  createdAt: NOW,
};

const run: EvalRunRow = {
  projectId: SCOPE.projectId,
  id: "run_1",
  datasetId: "ds_1",
  datasetVersion: 2,
  name: "v2",
  versionTag: "v2",
  trialsPerItem: 3,
  judgeIds: [],
  codeChecks: [],
  status: "running",
  summaryMetrics: null,
  createdAt: NOW,
  completedAt: null,
};

function runItem(trialIndex: number, traceId: string | null): EvalRunItemRow {
  return {
    projectId: SCOPE.projectId,
    id: `eri_${trialIndex}`,
    evalRunId: "run_1",
    datasetItemId: "dsi_1",
    trialIndex,
    traceId,
    passed: null,
    latencyMs: null,
    costUsd: null,
    graderResults: [],
    status: "pending",
    error: null,
    createdAt: NOW,
    gradedAt: null,
  };
}

function setup() {
  const added: { name: string; payload: Record<string, unknown>; opts: unknown }[] = [];
  const calls: { fn: string; args: unknown[] }[] = [];
  const queues = {
    add: async (name: string, payload: Record<string, unknown>, opts: unknown) => {
      added.push({ name, payload, opts });
    },
  } as unknown as JobQueues;
  const evals: EvalsService = {
    getDataset: async (scope, nameOrId) => {
      calls.push({ fn: "getDataset", args: [scope, nameOrId] });
      return nameOrId === "support" || nameOrId === "ds_1" ? { dataset, items: [item] } : null;
    },
    createDataset: async (_scope, input) => ({ ...dataset, name: input.name, currentVersion: 0 }),
    addItems: async (_scope, _id, items) => ({ version: 3, items: items.map(() => item) }),
    createRun: async (scope, input) => {
      calls.push({ fn: "createRun", args: [scope, input] });
      return run;
    },
    registerTrial: async (scope, runId, input) => {
      calls.push({ fn: "registerTrial", args: [scope, runId, input] });
      return runItem(input.trialIndex, input.traceId ?? null);
    },
    getRun: async (_scope, runId) =>
      runId === "run_1" ? { run, items: [runItem(0, "t0")] } : null,
    compareRuns: async () => {
      throw new NotFoundError("Eval run not found");
    },
  };
  const app = createIngestApp({
    queues,
    resolveKey: async (key) => (key === KEY ? SCOPE : null),
    maxBodyBytes: 1024,
    logger: pino({ level: "silent" }),
    evals,
    maxJsonBytes: 2048,
  });
  return { app, added, calls };
}

const auth = { authorization: `Bearer ${KEY}`, "content-type": "application/json" };

describe("dataset routes", () => {
  it("requires an API key", async () => {
    const { app } = setup();
    expect((await app.request("/v1/datasets/support")).status).toBe(401);
  });

  it("returns the dataset at its current version with snake_case fields", async () => {
    const { app, calls } = setup();
    const res = await app.request("/v1/datasets/support", { headers: auth });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.current_version).toBe(2);
    expect(body.items).toEqual([
      expect.objectContaining({
        id: "dsi_1",
        input: { question: "hi" },
        expected_output: { must_contain: ["hello"] },
      }),
    ]);
    expect(calls[0]?.args[0]).toEqual(SCOPE);
  });

  it("gives 404 for an unknown dataset", async () => {
    const { app } = setup();
    const res = await app.request("/v1/datasets/nope", { headers: auth });
    expect(res.status).toBe(404);
  });

  it("rejects an invalid expected_output with 400", async () => {
    const { app } = setup();
    const res = await app.request("/v1/datasets/support/items", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ items: [{ input: "x", expected_output: { bogus: 1 } }] }),
    });
    expect(res.status).toBe(400);
  });
});

describe("eval run routes", () => {
  it("creates a run from snake_case input", async () => {
    const { app, calls } = setup();
    const res = await app.request("/v1/eval-runs", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ dataset: "support", version_tag: "v2", trials: 3 }),
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as Record<string, unknown>).trials_per_item).toBe(3);
    expect(calls.find((c) => c.fn === "createRun")?.args[1]).toMatchObject({
      dataset: "support",
      name: "v2",
      versionTag: "v2",
      trials: 3,
    });
  });

  it("rejects an invalid code check with 400", async () => {
    const { app } = setup();
    const res = await app.request("/v1/eval-runs", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ dataset: "support", code_checks: [{ type: "nope" }] }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid");
  });

  it("rejects malformed JSON with 400", async () => {
    const { app } = setup();
    const res = await app.request("/v1/eval-runs", { method: "POST", headers: auth, body: "{" });
    expect(res.status).toBe(400);
  });

  it("rejects bodies over the JSON limit with 413", async () => {
    const { app } = setup();
    const res = await app.request("/v1/eval-runs", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ dataset: "x".repeat(4096) }),
    });
    expect(res.status).toBe(413);
  });

  it("registers trials and queues one grade job each, keyed by run item and trace", async () => {
    const { app, added } = setup();
    const res = await app.request("/v1/eval-runs/run_1/items", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        items: [
          { dataset_item_id: "dsi_1", trial_index: 0, trace_id: "t0" },
          {
            dataset_item_id: "dsi_1",
            trial_index: 1,
            trace_id: "t1",
            grader_results: [{ name: "has_greeting", passed: false, reason: "no greeting" }],
          },
        ],
      }),
    });
    expect(res.status).toBe(202);
    expect(added).toHaveLength(2);
    expect(added[0]).toMatchObject({
      name: "eval-grade",
      payload: { scope: SCOPE, evalRunId: "run_1", runItemId: "eri_0", localResults: [] },
      opts: { jobId: "eval__eri_0__t0" },
    });
    expect(added[1]?.payload.localResults).toEqual([
      { name: "has_greeting", passed: false, reason: "no greeting" },
    ]);
  });

  it("returns a run with its items", async () => {
    const { app } = setup();
    const res = await app.request("/v1/eval-runs/run_1", { headers: auth });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; items: { trace_id: string }[] };
    expect(body.status).toBe("running");
    expect(body.items[0]?.trace_id).toBe("t0");
  });

  it("compare needs a baseline and maps not-found to 404", async () => {
    const { app } = setup();
    expect((await app.request("/v1/eval-runs/run_1/compare", { headers: auth })).status).toBe(400);
    const res = await app.request("/v1/eval-runs/run_1/compare?baseline=run_x", { headers: auth });
    expect(res.status).toBe(404);
  });
});
