import { jobId } from "@inspectra/queue";

/**
 * Job id for grouping one write of a finding into a pattern.
 *
 * BullMQ silently drops an add whose id matches a retained (completed) job, so the id must
 * change whenever the finding is re-judged: the judge version covers prompt edits and the
 * revision (which changes on every write) covers re-judges at the same version, including a
 * fail → pass → fail flip. A duplicate for the same write is still deduplicated, and a stray
 * duplicate is harmless because assignPattern re-checks the finding under a row lock.
 */
export function patternAssignJobId(
  findingId: string,
  judgeVersion: number,
  revision: string,
): string {
  return jobId("pattern", findingId, `v${judgeVersion}`, `r${revision}`);
}
