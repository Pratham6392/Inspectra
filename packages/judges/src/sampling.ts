import { hashToPercent } from "@inspectra/core";

/**
 * Deterministic sampling: the same trace + judge always gets the same decision,
 * so retries and re-runs never change which traces are judged.
 */
export function shouldJudge(traceId: string, judgeId: string, sampleRate: number): boolean {
  if (sampleRate >= 100) return true;
  if (sampleRate <= 0) return false;
  return hashToPercent(traceId, judgeId) < sampleRate;
}
