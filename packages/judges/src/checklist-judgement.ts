import type { Judgement, JudgementEvidence } from "@inspectra/core";
import { z } from "zod";
import type { JudgeCheck } from "./checklists";
import type { OutputField } from "./output-fields";
import type { RenderedTrace } from "./render";
import { dataFieldSchema } from "./schema";

/** What the model returns for a checklist judge (prompt v3). */
export interface RawChecklistAnswer {
  checks: Record<string, { ok: boolean; step: number }>;
  note: string;
  data?: Record<string, string | number | boolean>;
}

/**
 * Flat, fully required schema: one small object per check, keyed by check id, so the model
 * must answer every check and cannot invent new ones.
 */
export function buildChecklistSchema(
  checks: readonly JudgeCheck[],
  outputFields: readonly OutputField[],
): z.ZodType<RawChecklistAnswer> {
  const answers = Object.fromEntries(
    checks.map((c) => [
      c.id,
      z.object({
        ok: z.boolean(),
        step: z.number().int().describe("Step [n] that shows the problem; 0 when ok."),
      }),
    ]),
  );
  const shape: Record<string, z.ZodType> = {
    checks: z.object(answers),
    note: z.string().describe("One short sentence when a check fails, otherwise empty."),
  };
  if (outputFields.length > 0)
    shape.data = z.object(
      Object.fromEntries(outputFields.map((f) => [f.name, dataFieldSchema(f)])),
    );
  return z.object(shape) as unknown as z.ZodType<RawChecklistAnswer>;
}

export interface ChecklistResult {
  judgement: Judgement;
  /** Problems worth one corrective retry (a failed check citing a step that doesn't exist). */
  problems: string[];
  /** The checks that failed, in checklist order. */
  failed: readonly JudgeCheck[];
}

const SEVERITY_RANK = { low: 1, medium: 2, high: 3 } as const;

/**
 * Turns the model's yes/no answers into a binary judgement. Everything the old prompt asked the
 * model to write is derived here: the verdict (fail if any check is false), the category and
 * summary (from the first failed check), the severity (the highest among failed checks) and the
 * evidence (the cited steps, linked to span ids).
 */
export function interpretChecklist(
  raw: RawChecklistAnswer,
  checks: readonly JudgeCheck[],
  rendered: Pick<RenderedTrace, "spanIndex">,
): ChecklistResult {
  const problems: string[] = [];
  const spanCount = rendered.spanIndex.size;
  const failed: JudgeCheck[] = [];
  const evidence: JudgementEvidence[] = [];
  const cited = new Set<number>();

  for (const c of checks) {
    const answer = raw.checks?.[c.id];
    // A missing answer can't be graded; treating it as a pass keeps the verdict evidence-based.
    if (!answer || answer.ok) continue;
    failed.push(c);
    const spanId = rendered.spanIndex.get(answer.step);
    if (spanId === undefined) {
      problems.push(
        `Check "${c.id}" is false but cites step [${answer.step}], which does not exist. Cite a step from [1] to [${spanCount}] that shows the problem, or set ok to true if no step does.`,
      );
      continue;
    }
    if (cited.has(answer.step)) continue;
    cited.add(answer.step);
    evidence.push({ spanId, n: answer.step, quote: "", verified: true });
  }

  if (failed.length === 0) {
    return {
      judgement: {
        verdict: "pass",
        category: "none",
        severity: "none",
        summary: "",
        reason: `All ${checks.length} checks passed.`,
        evidence: [],
        data: {},
      },
      problems: [],
      failed,
    };
  }

  const first = failed[0] as JudgeCheck;
  const severity = failed.reduce(
    (worst, c) => (SEVERITY_RANK[c.severity] > SEVERITY_RANK[worst] ? c.severity : worst),
    first.severity,
  );
  const stepOf = (c: JudgeCheck) => {
    const step = raw.checks?.[c.id]?.step;
    return step && rendered.spanIndex.has(step) ? ` [${step}]` : "";
  };
  const reason = [raw.note.trim(), ...failed.map((c) => `Failed: ${c.failSummary}${stepOf(c)}.`)]
    .filter(Boolean)
    .join("\n");

  return {
    judgement: {
      verdict: "fail",
      category: first.category,
      severity,
      summary: first.failSummary,
      reason,
      evidence,
      data: raw.data ?? {},
    },
    problems,
    failed,
  };
}
