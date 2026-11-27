import { type Judgement, newId, type ProjectScope, stableId } from "@inspectra/core";
import { type Database, findings, judges } from "@inspectra/db";
import { and, desc, eq } from "drizzle-orm";

export type JudgeRow = typeof judges.$inferSelect;
export type FindingRow = typeof findings.$inferSelect;

export async function listJudges(db: Database, scope: ProjectScope): Promise<JudgeRow[]> {
  return db
    .select()
    .from(judges)
    .where(eq(judges.projectId, scope.projectId))
    .orderBy(desc(judges.createdAt));
}

export async function listEnabledJudges(db: Database, scope: ProjectScope): Promise<JudgeRow[]> {
  return db
    .select()
    .from(judges)
    .where(and(eq(judges.projectId, scope.projectId), eq(judges.enabled, true)));
}

export async function getJudge(db: Database, scope: ProjectScope, judgeId: string) {
  const [row] = await db
    .select()
    .from(judges)
    .where(and(eq(judges.projectId, scope.projectId), eq(judges.id, judgeId)))
    .limit(1);
  return row ?? null;
}

export async function createJudge(
  db: Database,
  scope: ProjectScope,
  input: { name: string; prompt: string; sampleRate: number },
) {
  const id = newId("jdg");
  await db.insert(judges).values({
    id,
    projectId: scope.projectId,
    name: input.name,
    prompt: input.prompt,
    sampleRate: Math.min(100, Math.max(0, Math.round(input.sampleRate))),
  });
  return id;
}

export async function setJudgeEnabled(
  db: Database,
  scope: ProjectScope,
  judgeId: string,
  enabled: boolean,
) {
  await db
    .update(judges)
    .set({ enabled, updatedAt: new Date() })
    .where(and(eq(judges.projectId, scope.projectId), eq(judges.id, judgeId)));
}

export async function deleteJudge(db: Database, scope: ProjectScope, judgeId: string) {
  await db.delete(judges).where(and(eq(judges.projectId, scope.projectId), eq(judges.id, judgeId)));
}

export const findingId = (scope: ProjectScope, traceId: string, judgeId: string) =>
  stableId("fnd", scope.projectId, traceId, judgeId);

/** Idempotent: re-judging a trace replaces the previous verdict. */
export async function upsertFinding(
  db: Database,
  scope: ProjectScope,
  args: { traceId: string; judgeId: string; judgement: Judgement; model: string },
): Promise<string> {
  const id = findingId(scope, args.traceId, args.judgeId);
  const values = {
    id,
    projectId: scope.projectId,
    traceId: args.traceId,
    judgeId: args.judgeId,
    failed: args.judgement.failed,
    summary: args.judgement.summary,
    reason: args.judgement.reason,
    severity: args.judgement.severity,
    model: args.model,
  };
  await db
    .insert(findings)
    .values(values)
    .onConflictDoUpdate({
      target: findings.id,
      set: {
        failed: values.failed,
        summary: values.summary,
        reason: values.reason,
        severity: values.severity,
        model: values.model,
        createdAt: new Date(),
      },
    });
  return id;
}

export async function getFinding(db: Database, scope: ProjectScope, id: string) {
  const [row] = await db
    .select()
    .from(findings)
    .where(and(eq(findings.projectId, scope.projectId), eq(findings.id, id)))
    .limit(1);
  return row ?? null;
}

export async function listFindingsForTrace(db: Database, scope: ProjectScope, traceId: string) {
  return db
    .select({ finding: findings, judgeName: judges.name })
    .from(findings)
    .innerJoin(judges, eq(judges.id, findings.judgeId))
    .where(and(eq(findings.projectId, scope.projectId), eq(findings.traceId, traceId)))
    .orderBy(desc(findings.createdAt));
}
