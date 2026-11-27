import type { Judgement, JudgementEvidence } from "@inspectra/core";
import { normaliseWhitespace } from "./render/clip";
import type { RenderedTrace } from "./render/render-trace";
import type { RawJudgement } from "./schema";

/** Evidence linked back to spans; the stored shape (see @inspectra/core). */
export type Evidence = JudgementEvidence;

/** A judgement ready to store as a finding. */
export type NormalisedJudgement = Judgement;

export interface ValidationResult {
  /** Always usable: problems are already normalised away (category `other`, unverified evidence). */
  judgement: NormalisedJudgement;
  /**
   * Human-readable violations, phrased for the model in a corrective retry. Empty when
   * the output is valid. The caller retries once; if the retry still has problems it
   * stores `judgement` as is.
   */
  problems: string[];
}

const QUOTE_PREVIEW_CHARS = 80;

const preview = (quote: string) =>
  quote.length > QUOTE_PREVIEW_CHARS ? `${quote.slice(0, QUOTE_PREVIEW_CHARS)}…` : quote;

/**
 * Post-checks a judge's structured output against the rendered trace it read.
 * The schema can't express these rules (cross-field, or dependent on the trace), and
 * a fail without checkable evidence is the main source of unhelpful findings.
 */
export function validateJudgement(
  raw: RawJudgement,
  rendered: Pick<RenderedTrace, "spanIndex" | "spanTexts">,
  categoryIds: readonly string[],
): ValidationResult {
  const problems: string[] = [];
  const spanCount = rendered.spanIndex.size;
  const normalisedTexts = new Map<number, string>();
  const textOf = (n: number) => {
    let t = normalisedTexts.get(n);
    if (t === undefined) {
      t = normaliseWhitespace(rendered.spanTexts.get(n) ?? "");
      normalisedTexts.set(n, t);
    }
    return t;
  };

  // Evidence on a pass is informational, so bad quotes there are flagged unverified
  // but are not worth a retry; on a fail they are the point of the finding.
  const strict = raw.verdict === "fail";
  const evidence = raw.evidence.map((e): Evidence => {
    const spanId = rendered.spanIndex.get(e.span);
    const quote = normaliseWhitespace(e.quote);
    if (spanId === undefined) {
      if (strict)
        problems.push(
          `Evidence cites span [${e.span}], which does not exist. Valid spans are [1] to [${spanCount}].`,
        );
      return { spanId: "", n: e.span, quote: e.quote, verified: false };
    }
    if (!quote) {
      if (strict) problems.push(`Evidence for span [${e.span}] has an empty quote.`);
      return { spanId, n: e.span, quote: e.quote, verified: false };
    }
    const verified = textOf(e.span).includes(quote);
    if (!verified && strict)
      problems.push(
        `The quote "${preview(quote)}" does not appear in span [${e.span}]. Copy quotes exactly from the span you cite.`,
      );
    return { spanId, n: e.span, quote: e.quote, verified };
  });

  if (raw.verdict === "pass")
    return {
      judgement: {
        verdict: "pass",
        category: "none",
        severity: "none",
        summary: raw.summary,
        reason: raw.reason,
        evidence,
        data: {},
      },
      problems,
    };

  const allowed = new Set([...categoryIds, "other", "none"]);
  let category = raw.category;
  if (!allowed.has(category)) {
    problems.push(`Category "${category}" is not one of: ${[...allowed].join(", ")}.`);
    category = "other";
  }
  let severity = raw.severity;
  if (evidence.length === 0)
    problems.push(
      "A fail needs at least one evidence item quoting the span that shows the failure.",
    );
  if (category === "none") {
    problems.push('A fail needs a category other than "none". Use "other" if no category fits.');
    category = "other";
  }
  if (severity === "none") {
    problems.push('A fail needs a severity of "low", "medium" or "high".');
    severity = "low";
  }

  return {
    judgement: {
      verdict: "fail",
      category,
      severity,
      summary: raw.summary,
      reason: raw.reason,
      evidence,
      data: raw.data ?? {},
    },
    problems,
  };
}
