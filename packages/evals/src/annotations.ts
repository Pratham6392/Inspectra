import { NotFoundError, type ProjectScope, stableId } from "@inspectra/core";
import { type Database, findings, humanAnnotations, judges, traces } from "@inspectra/db";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { CalibrationPair } from "./stats";

export type AnnotationRow = typeof humanAnnotations.$inferSelect;

export const MAX_ANNOTATION_NOTE_CHARS = 2_000;

export const annotationInputSchema = z.object({
  traceId: z.string().min(1),
  /** null = the overall verdict on the trace; otherwise agreement with that judge. */
  judgeId: z.string().min(1).nullable(),
  failed: z.boolean(),
  note: z.string().max(MAX_ANNOTATION_NOTE_CHARS).default(""),
  createdBy: z.string().nullable().optional(),
});
export type AnnotationInput = z.input<typeof annotationInputSchema>;

/** One row per (trace, judge-or-overall): retries and edits upsert the same id. */
export const annotationId = (scope: ProjectScope, traceId: string, judgeId: string | null) =>
  stableId("ann", scope.projectId, traceId, judgeId ?? "overall");

async function assertTraceInScope(db: Database, scope: ProjectScope, traceId: string) {
  const [row] = await db
    .select({ id: traces.traceId })
    .from(traces)
    .where(and(eq(traces.projectId, scope.projectId), eq(traces.traceId, traceId)))
    .limit(1);
  if (!row) throw new NotFoundError("Trace not found");
}

async function assertJudgeInScope(db: Database, scope: ProjectScope, judgeId: string) {
  const [row] = await db
    .select({ id: judges.id })
    .from(judges)
    .where(and(eq(judges.projectId, scope.projectId), eq(judges.id, judgeId)))
    .limit(1);
  if (!row) throw new NotFoundError("Judge not found");
}

/** Creates or replaces the human verdict. Not-found and not-yours raise the same NotFoundError. */
export async function upsertAnnotation(
  db: Database,
  scope: ProjectScope,
  input: AnnotationInput,
): Promise<AnnotationRow> {
  const parsed = annotationInputSchema.parse(input);
  await assertTraceInScope(db, scope, parsed.traceId);
  if (parsed.judgeId) await assertJudgeInScope(db, scope, parsed.judgeId);

  const now = new Date();
  const values = {
    id: annotationId(scope, parsed.traceId, parsed.judgeId),
    projectId: scope.projectId,
    traceId: parsed.traceId,
    judgeId: parsed.judgeId,
    failed: parsed.failed,
    note: parsed.note,
    createdBy: parsed.createdBy ?? null,
    updatedAt: now,
  };
  const [row] = await db
    .insert(humanAnnotations)
    .values(values)
    .onConflictDoUpdate({
      target: humanAnnotations.id,
      // The id embeds the project, but guard anyway so no other tenant's row is ever touched.
      setWhere: eq(humanAnnotations.projectId, scope.projectId),
      set: { failed: values.failed, note: values.note, updatedAt: now },
    })
    .returning();
  if (!row) throw new NotFoundError("Trace not found");
  return row;
}

export async function deleteAnnotation(
  db: Database,
  scope: ProjectScope,
  traceId: string,
  judgeId: string | null,
): Promise<boolean> {
  const deleted = await db
    .delete(humanAnnotations)
    .where(
      and(
        eq(humanAnnotations.projectId, scope.projectId),
        eq(humanAnnotations.traceId, traceId),
        judgeId === null ? isNull(humanAnnotations.judgeId) : eq(humanAnnotations.judgeId, judgeId),
      ),
    )
    .returning({ id: humanAnnotations.id });
  return deleted.length > 0;
}

export async function listAnnotationsForTrace(
  db: Database,
  scope: ProjectScope,
  traceId: string,
): Promise<AnnotationRow[]> {
  return db
    .select()
    .from(humanAnnotations)
    .where(
      and(eq(humanAnnotations.projectId, scope.projectId), eq(humanAnnotations.traceId, traceId)),
    );
}

export interface AnnotationPair extends CalibrationPair {
  traceId: string;
  findingId: string;
  note: string;
  judgeReason: string;
}

/**
 * Human verdicts for one judge paired with that judge's finding on the same trace. Judge
 * errors are not grades and are left out, as are traces the judge never graded.
 */
export async function listAnnotationPairsForJudge(
  db: Database,
  scope: ProjectScope,
  judgeId: string,
): Promise<AnnotationPair[]> {
  const rows = await db
    .select({
      traceId: humanAnnotations.traceId,
      humanFailed: humanAnnotations.failed,
      note: humanAnnotations.note,
      findingId: findings.id,
      verdict: findings.verdict,
      judgeReason: findings.reason,
    })
    .from(humanAnnotations)
    .innerJoin(
      findings,
      and(
        eq(findings.projectId, humanAnnotations.projectId),
        eq(findings.traceId, humanAnnotations.traceId),
        eq(findings.judgeId, humanAnnotations.judgeId),
      ),
    )
    .where(
      and(eq(humanAnnotations.projectId, scope.projectId), eq(humanAnnotations.judgeId, judgeId)),
    );
  return rows
    .filter((r) => r.verdict !== "error")
    .map((r) => ({
      traceId: r.traceId,
      findingId: r.findingId,
      humanFailed: r.humanFailed,
      judgeFailed: r.verdict === "fail",
      note: r.note,
      judgeReason: r.judgeReason,
    }));
}
