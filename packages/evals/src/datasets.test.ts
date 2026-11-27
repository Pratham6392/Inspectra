import { NotFoundError, newId, type TraceDetail, ValidationError } from "@inspectra/core";
import { findings, patternHits, patterns } from "@inspectra/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addItem,
  createDataset,
  getDataset,
  itemsAtVersion,
  listDatasets,
  removeItem,
  updateItem,
} from "./datasets";
import { addTracesFromPattern, createItemFromTrace } from "./from-trace";
import {
  createTestTenant,
  hasDatabase,
  insertJudge,
  insertTrace,
  type TestTenant,
} from "./test-db";

function fakeTrace(traceId: string, input: string): TraceDetail {
  const at = new Date();
  return {
    traceId,
    spans: [
      { traceId, spanId: "child", parentSpanId: "root", input: "nope", startTime: at },
      { traceId, spanId: "root", parentSpanId: null, input, startTime: at },
    ],
  } as unknown as TraceDetail;
}

describe.skipIf(!hasDatabase)("datasets (DB)", () => {
  let t: TestTenant;
  beforeAll(async () => {
    t = await createTestTenant();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("versions every change; old versions stay reproducible", async () => {
    const db = t.handle.db;
    const ds = await createDataset(db, t.scope, { name: "versions" });
    expect(ds.currentVersion).toBe(0);

    const a = await addItem(db, t.scope, ds.id, { input: { q: "a" } });
    const b = await addItem(db, t.scope, ds.id, { input: { q: "b" } });
    expect([a.version, b.version]).toEqual([1, 2]);

    const edited = await updateItem(db, t.scope, ds.id, a.item.id, { notes: "edited" });
    expect(edited.version).toBe(3);
    expect(edited.item.input).toEqual({ q: "a" });
    const removed = await removeItem(db, t.scope, ds.id, b.item.id);
    expect(removed.version).toBe(4);

    const at = async (v: number) =>
      (await itemsAtVersion(db, t.scope, ds.id, v)).map(
        (i) => `${(i.input as { q: string }).q}:${i.notes}`,
      );
    expect(await at(1)).toEqual(["a:"]);
    expect(await at(2)).toEqual(["a:", "b:"]);
    expect(await at(3)).toEqual(["b:", "a:edited"]);
    expect(await at(4)).toEqual(["a:edited"]);

    const [summary] = (await listDatasets(db, t.scope)).filter((d) => d.id === ds.id);
    expect(summary).toMatchObject({ currentVersion: 4, itemCount: 1 });
    await expect(removeItem(db, t.scope, ds.id, b.item.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("serialises concurrent adds into distinct versions", async () => {
    const db = t.handle.db;
    const ds = await createDataset(db, t.scope, { name: "concurrent" });
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => addItem(db, t.scope, ds.id, { input: i })),
    );
    expect(results.map((r) => r.version).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("enforces unique names and resolves by id or name", async () => {
    const db = t.handle.db;
    const ds = await createDataset(db, t.scope, { name: "named" });
    await expect(createDataset(db, t.scope, { name: "named" })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect((await getDataset(db, t.scope, "named"))?.id).toBe(ds.id);
    expect((await getDataset(db, t.scope, ds.id))?.id).toBe(ds.id);
  });

  it("isolates tenants", async () => {
    const db = t.handle.db;
    const ds = await createDataset(db, t.scope, { name: "private" });
    expect(await getDataset(db, t.other, ds.id)).toBeNull();
    expect(await getDataset(db, t.other, "private")).toBeNull();
    expect(await listDatasets(db, t.other)).toEqual([]);
    await expect(addItem(db, t.other, ds.id, { input: 1 })).rejects.toBeInstanceOf(NotFoundError);
    expect(await itemsAtVersion(db, t.other, ds.id, 10)).toEqual([]);
  });

  it("creates items from traces and from a pattern's failing traces, without duplicates", async () => {
    const db = t.handle.db;
    const judgeId = await insertJudge(t, t.scope);
    const failing: [string, string] = [
      await insertTrace(t, t.scope),
      await insertTrace(t, t.scope),
    ];
    const passing = await insertTrace(t, t.scope);
    const patternId = newId("pat");
    await db.insert(patterns).values({
      id: patternId,
      projectId: t.scope.projectId,
      judgeId,
      title: "p",
      description: "d",
      embedding: Array.from({ length: 768 }, () => 0),
    });
    for (const [traceId, verdict] of [
      [failing[0], "fail"],
      [failing[1], "fail"],
      [passing, "pass"],
    ] as const) {
      const id = newId("fnd");
      await db.insert(findings).values({
        id,
        projectId: t.scope.projectId,
        traceId,
        judgeId,
        failed: verdict === "fail",
        verdict,
        summary: "",
        reason: "",
        model: "m",
      });
      await db.insert(patternHits).values({ patternId, findingId: id });
    }
    const store = {
      getTrace: async (_s: unknown, id: string) => fakeTrace(id, JSON.stringify({ q: id })),
    };
    const deps = { db, traces: store };
    const ds = await createDataset(db, t.scope, { name: "regressions" });

    const one = await createItemFromTrace(deps, t.scope, ds.id, failing[0], {
      expectedOutput: { must_contain: ["ok"] },
    });
    expect(one.item).toMatchObject({
      input: { q: failing[0] },
      sourceTraceId: failing[0],
      expectedOutput: { must_contain: ["ok"] },
    });

    const fromPattern = await addTracesFromPattern(deps, t.scope, ds.id, patternId);
    expect(fromPattern).toEqual({ version: 2, added: 1, skipped: 1 });
    const again = await addTracesFromPattern(deps, t.scope, ds.id, patternId);
    expect(again).toEqual({ version: null, added: 0, skipped: 2 });
    expect((await getDataset(db, t.scope, ds.id))?.currentVersion).toBe(2);

    await expect(addTracesFromPattern(deps, t.other, ds.id, patternId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
