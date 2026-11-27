import type { ProjectScope } from "@inspectra/core";
import { type Database, findings, judges, patternHits, patterns } from "@inspectra/db";
import { and, desc, eq } from "drizzle-orm";

export type PatternStatus = "open" | "resolved" | "dismissed";

export async function listPatterns(db: Database, scope: ProjectScope) {
  return db
    .select({
      id: patterns.id,
      title: patterns.title,
      description: patterns.description,
      status: patterns.status,
      hitCount: patterns.hitCount,
      firstSeen: patterns.firstSeen,
      lastSeen: patterns.lastSeen,
      judgeId: patterns.judgeId,
      judgeName: judges.name,
    })
    .from(patterns)
    .innerJoin(judges, eq(judges.id, patterns.judgeId))
    .where(eq(patterns.projectId, scope.projectId))
    .orderBy(desc(patterns.lastSeen));
}

export async function getPatternWithHits(
  db: Database,
  scope: ProjectScope,
  patternId: string,
  limit = 50,
) {
  const [pattern] = await db
    .select({
      id: patterns.id,
      title: patterns.title,
      description: patterns.description,
      status: patterns.status,
      hitCount: patterns.hitCount,
      firstSeen: patterns.firstSeen,
      lastSeen: patterns.lastSeen,
      judgeName: judges.name,
    })
    .from(patterns)
    .innerJoin(judges, eq(judges.id, patterns.judgeId))
    .where(and(eq(patterns.projectId, scope.projectId), eq(patterns.id, patternId)))
    .limit(1);
  if (!pattern) return null;

  const hits = await db
    .select({
      findingId: findings.id,
      traceId: findings.traceId,
      summary: findings.summary,
      severity: findings.severity,
      createdAt: findings.createdAt,
    })
    .from(patternHits)
    .innerJoin(findings, eq(findings.id, patternHits.findingId))
    .where(and(eq(patternHits.patternId, patternId), eq(findings.projectId, scope.projectId)))
    .orderBy(desc(findings.createdAt))
    .limit(limit);

  return { ...pattern, hits };
}

export async function setPatternStatus(
  db: Database,
  scope: ProjectScope,
  patternId: string,
  status: PatternStatus,
) {
  await db
    .update(patterns)
    .set({ status })
    .where(and(eq(patterns.projectId, scope.projectId), eq(patterns.id, patternId)));
}
