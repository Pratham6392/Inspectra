import { type GraderResult, NotFoundError, ValidationError } from "@inspectra/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addItem, createDataset, removeItem } from "./datasets";
import {
  compareItems,
  compareRuns,
  completeIfDone,
  createRun,
  type EvalRunItemRow,
  type EvalRunRow,
  getRun,
  listRuns,
  majorityPassed,
  recordGrade,
  registerTrial,
} from "./runs";
import { createTestTenant, hasDatabase, insertJudge, type TestTenant } from "./test-db";

const grade = (passed: boolean): GraderResult[] => [
  { grader_id: "g", grader_type: "code", name: "g", passed, reason: "" },
];

describe("majorityPassed", () => {
  it("needs a strict majority; ties fail; empty is null", () => {
    expect(majorityPassed([])).toBeNull();
    expect(majorityPassed([true])).toBe(true);
    expect(majorityPassed([true, false])).toBe(false);
    expect(majorityPassed([true, true, false])).toBe(true);
  });
});

describe("compareItems", () => {
  const run = (id: string, datasetId = "ds", k = 1) =>
    ({ id, datasetId, datasetVersion: 1, trialsPerItem: k }) as EvalRunRow;
  const item = (datasetItemId: string, passed: boolean, trialIndex = 0) =>
    ({
      datasetItemId,
      trialIndex,
      passed,
      status: "graded",
      traceId: `${datasetItemId}-${trialIndex}`,
      latencyMs: 10,
      costUsd: 0.01,
    }) as EvalRunItemRow;

  it("pairs per-item majorities and counts flips for McNemar", () => {
    const baseline = {
      run: run("b"),
      items: Array.from({ length: 10 }, (_, i) => item(`i${i}`, i >= 8)),
    };
    const candidate = {
      run: run("c"),
      items: Array.from({ length: 10 }, (_, i) => item(`i${i}`, true)),
    };
    const cmp = compareItems(baseline, candidate);
    expect(cmp.valid).toBe(true);
    expect(cmp.mcnemar).toMatchObject({ improved: 8, regressed: 0, n: 10 });
    expect(cmp.mcnemar.pValue).toBeCloseTo(2 / 256, 10);
    expect(cmp.mcnemar.isSignificant).toBe(true);
    expect(cmp.deltas.pass_rate.delta).toBeCloseTo(0.8, 10);
    expect(cmp.rows[0]).toMatchObject({
      change: "improved",
      baselineTraceIds: ["i0-0"],
      candidateTraceIds: ["i0-0"],
    });
  });

  it("uses the trial majority when k > 1 and flags different datasets", () => {
    const baseline = {
      run: run("b", "ds", 3),
      items: [item("x", true, 0), item("x", false, 1), item("x", false, 2)],
    };
    const candidate = {
      run: run("c", "other", 3),
      items: [item("x", true, 0), item("x", true, 1), item("x", false, 2)],
    };
    const cmp = compareItems(baseline, candidate);
    expect(cmp.valid).toBe(false);
    expect(cmp.warnings.join(" ")).toMatch(/different datasets/);
    expect(cmp.rows[0]?.change).toBe("improved");
    expect(cmp.mcnemar.isSignificant).toBe(false);
  });
});

describe.skipIf(!hasDatabase)("eval runs (DB)", () => {
  let t: TestTenant;
  beforeAll(async () => {
    t = await createTestTenant();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("pins the dataset version, registers idempotently, and completes when done", async () => {
    const db = t.handle.db;
    const judgeId = await insertJudge(t, t.scope, "quality");
    const ds = await createDataset(db, t.scope, { name: "run-ds" });
    const a = (await addItem(db, t.scope, ds.id, { input: "a" })).item;
    const b = (await addItem(db, t.scope, ds.id, { input: "b" })).item;

    const run = await createRun(db, t.scope, {
      dataset: "run-ds",
      name: "first",
      trials: 2,
      judges: ["quality"],
    });
    expect(run).toMatchObject({ datasetVersion: 2, judgeIds: [judgeId], status: "running" });

    // Later edits do not change what the run is measured against.
    const c = (await addItem(db, t.scope, ds.id, { input: "c" })).item;
    await expect(
      registerTrial(db, t.scope, run.id, { datasetItemId: c.id, trialIndex: 0 }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      registerTrial(db, t.scope, run.id, { datasetItemId: a.id, trialIndex: 2 }),
    ).rejects.toBeInstanceOf(ValidationError);

    const first = await registerTrial(db, t.scope, run.id, {
      datasetItemId: a.id,
      trialIndex: 0,
      traceId: "t-a0",
    });
    await recordGrade(db, t.scope, first.id, { status: "graded", graderResults: grade(true) });
    const again = await registerTrial(db, t.scope, run.id, {
      datasetItemId: a.id,
      trialIndex: 0,
      traceId: "t-a0",
    });
    expect(again).toMatchObject({ id: first.id, status: "graded", passed: true });
    const retraced = await registerTrial(db, t.scope, run.id, {
      datasetItemId: a.id,
      trialIndex: 0,
      traceId: "t-a0-retry",
    });
    expect(retraced).toMatchObject({ id: first.id, status: "pending", passed: null });

    const trials = [
      [a.id, 0, true],
      [a.id, 1, true],
      [b.id, 0, false],
    ] as const;
    for (const [itemId, trialIndex, passed] of trials) {
      const row = await registerTrial(db, t.scope, run.id, {
        datasetItemId: itemId,
        trialIndex,
        traceId: `t-${itemId}-${trialIndex}`,
      });
      await recordGrade(db, t.scope, row.id, {
        status: "graded",
        graderResults: grade(passed),
        latencyMs: 100,
        costUsd: 0.5,
      });
    }
    expect(await completeIfDone(db, t.scope, run.id)).toBe(false); // b trial 1 missing

    const last = await registerTrial(db, t.scope, run.id, { datasetItemId: b.id, trialIndex: 1 });
    expect(await completeIfDone(db, t.scope, run.id)).toBe(false); // still pending
    await recordGrade(db, t.scope, last.id, { status: "error", error: "trace never arrived" });
    expect(await completeIfDone(db, t.scope, run.id)).toBe(true);

    const loaded = await getRun(db, t.scope, run.id);
    expect(loaded?.run.status).toBe("completed");
    expect(loaded?.run.summaryMetrics).toMatchObject({
      pass_rate: 2 / 3,
      pass_at_k: 0.5,
      pass_pow_k: 0.5,
      total_trials: 4,
      graded_trials: 3,
      k: 2,
    });
    await expect(
      registerTrial(db, t.scope, run.id, { datasetItemId: a.id, trialIndex: 1 }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Removing an item after the run does not change its expected count.
    await removeItem(db, t.scope, ds.id, b.id);
    const second = await createRun(db, t.scope, { dataset: ds.id, name: "second" });
    expect(second.datasetVersion).toBe(4);
    expect((await listRuns(db, t.scope, { datasetId: ds.id })).map((r) => r.id)).toContain(run.id);

    const cmp = await compareRuns(db, t.scope, run.id, second.id);
    expect(cmp.valid).toBe(true);
    expect(cmp.warnings.join(" ")).toMatch(/versions differ/);
  });

  it("rejects ambiguous or unknown judge names and isolates tenants", async () => {
    const db = t.handle.db;
    await insertJudge(t, t.scope, "dup");
    await insertJudge(t, t.scope, "dup");
    const ds = await createDataset(db, t.scope, { name: "judges-ds" });
    await addItem(db, t.scope, ds.id, { input: 1 });
    await expect(
      createRun(db, t.scope, { dataset: ds.id, name: "x", judges: ["dup"] }),
    ).rejects.toThrow(/ambiguous/);
    await expect(
      createRun(db, t.scope, { dataset: ds.id, name: "x", judges: ["missing"] }),
    ).rejects.toBeInstanceOf(NotFoundError);
    const otherJudge = await insertJudge(t, t.other, "theirs");
    await expect(
      createRun(db, t.scope, { dataset: ds.id, name: "x", judges: [otherJudge] }),
    ).rejects.toBeInstanceOf(NotFoundError);

    const run = await createRun(db, t.scope, { dataset: ds.id, name: "mine" });
    await expect(createRun(db, t.other, { dataset: ds.id, name: "x" })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await getRun(db, t.other, run.id)).toBeNull();
    expect(await listRuns(db, t.other)).toEqual([]);
    await expect(
      registerTrial(db, t.other, run.id, { datasetItemId: "x", trialIndex: 0 }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(completeIfDone(db, t.other, run.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});
