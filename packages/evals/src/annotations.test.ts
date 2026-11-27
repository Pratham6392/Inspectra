import { NotFoundError, stableId } from "@inspectra/core";
import { findings } from "@inspectra/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  deleteAnnotation,
  listAnnotationPairsForJudge,
  listAnnotationsForTrace,
  upsertAnnotation,
} from "./annotations";
import {
  createTestTenant,
  hasDatabase,
  insertJudge,
  insertTrace,
  type TestTenant,
} from "./test-db";

describe.skipIf(!hasDatabase)("annotations (DB)", () => {
  let t: TestTenant;
  beforeAll(async () => {
    t = await createTestTenant();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("upserts idempotently, keeping one overall row and one row per judge", async () => {
    const db = t.handle.db;
    const traceId = await insertTrace(t, t.scope);
    const judgeId = await insertJudge(t, t.scope);

    const a = await upsertAnnotation(db, t.scope, { traceId, judgeId: null, failed: true });
    const b = await upsertAnnotation(db, t.scope, {
      traceId,
      judgeId: null,
      failed: false,
      note: "fine after all",
    });
    expect(b.id).toBe(a.id);
    await upsertAnnotation(db, t.scope, { traceId, judgeId, failed: true });

    const rows = await listAnnotationsForTrace(db, t.scope, traceId);
    expect(rows).toHaveLength(2);
    const overall = rows.find((r) => r.judgeId === null);
    expect(overall).toMatchObject({ failed: false, note: "fine after all" });

    expect(await deleteAnnotation(db, t.scope, traceId, null)).toBe(true);
    expect(await deleteAnnotation(db, t.scope, traceId, null)).toBe(false);
    expect(await listAnnotationsForTrace(db, t.scope, traceId)).toHaveLength(1);
  });

  it("pairs human verdicts with the judge's findings, skipping errors", async () => {
    const db = t.handle.db;
    const judgeId = await insertJudge(t, t.scope, "pairs");
    const cases = [
      { human: true, verdict: "fail" },
      { human: false, verdict: "fail" },
      { human: true, verdict: "error" },
    ] as const;
    for (const c of cases) {
      const traceId = await insertTrace(t, t.scope);
      await db.insert(findings).values({
        id: stableId("fnd", t.scope.projectId, traceId, judgeId),
        projectId: t.scope.projectId,
        traceId,
        judgeId,
        failed: c.verdict === "fail",
        verdict: c.verdict,
        summary: "",
        reason: "r",
        model: "m",
      });
      await upsertAnnotation(db, t.scope, { traceId, judgeId, failed: c.human });
    }
    const pairs = await listAnnotationPairsForJudge(db, t.scope, judgeId);
    expect(pairs.map((p) => [p.humanFailed, p.judgeFailed]).sort()).toEqual([
      [false, true],
      [true, true],
    ]);
  });

  it("isolates tenants: another project can neither see nor overwrite", async () => {
    const db = t.handle.db;
    const traceId = await insertTrace(t, t.scope);
    const judgeId = await insertJudge(t, t.scope, "iso");
    await upsertAnnotation(db, t.scope, { traceId, judgeId: null, failed: true });

    expect(await listAnnotationsForTrace(db, t.other, traceId)).toEqual([]);
    await expect(
      upsertAnnotation(db, t.other, { traceId, judgeId: null, failed: false }),
    ).rejects.toBeInstanceOf(NotFoundError);
    // A judge from another project is rejected the same way, even on a trace in scope.
    const otherTrace = await insertTrace(t, t.other);
    await expect(
      upsertAnnotation(db, t.other, { traceId: otherTrace, judgeId, failed: false }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await deleteAnnotation(db, t.other, traceId, null)).toBe(false);

    const [row] = await listAnnotationsForTrace(db, t.scope, traceId);
    expect(row?.failed).toBe(true);
  });
});
