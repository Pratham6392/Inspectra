import "server-only";
import type { ProjectScope } from "@inspectra/core";
import { db } from "./db";

/**
 * Read-only queries for the judge detail page that @inspectra/judges does not expose yet.
 * Every query is filtered by the scope's project.
 * TODO: move into the judges repository (listFindingsForJudge, judgePassRate).
 */

/** How many recent graded findings the observed pass rate is computed over. */
export const OBSERVED_WINDOW = 1_000;

export async function listRecentFindingsForJudge(scope: ProjectScope, judgeId: string, limit = 20) {
  return db.query.findings.findMany({
    where: (f, { and, eq }) => and(eq(f.projectId, scope.projectId), eq(f.judgeId, judgeId)),
    orderBy: (f, { desc }) => [desc(f.createdAt)],
    limit,
  });
}

/** The judge's pass rate over its most recent graded findings; errors are not grades. */
export async function observedPassRate(
  scope: ProjectScope,
  judgeId: string,
): Promise<{ rate: number | null; n: number }> {
  const rows = await db.query.findings.findMany({
    columns: { verdict: true },
    where: (f, { and, eq, ne }) =>
      and(eq(f.projectId, scope.projectId), eq(f.judgeId, judgeId), ne(f.verdict, "error")),
    orderBy: (f, { desc }) => [desc(f.createdAt)],
    limit: OBSERVED_WINDOW,
  });
  if (rows.length === 0) return { rate: null, n: 0 };
  return { rate: rows.filter((r) => r.verdict === "pass").length / rows.length, n: rows.length };
}
