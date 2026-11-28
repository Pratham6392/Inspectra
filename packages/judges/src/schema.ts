import { z } from "zod";
import type { CategoryConfig, OutputField } from "./output-fields";

/** Strictly binary. Severity, category, evidence and data are metadata and never score. */
export const VERDICTS = ["pass", "fail"] as const;
export const SEVERITIES = ["none", "low", "medium", "high"] as const;

export type Verdict = (typeof VERDICTS)[number];
export type Severity = (typeof SEVERITIES)[number];

export interface JudgementSchemaInput {
  categories: readonly Pick<CategoryConfig, "id">[];
  outputFields: readonly OutputField[];
}

/** The raw object the model returns, before validate-output normalises it. */
export interface RawJudgement {
  evidence: { span: number; quote: string }[];
  reason: string;
  verdict: Verdict;
  category: string;
  severity: Severity;
  summary: string;
  data?: Record<string, string | number | boolean>;
}

export function dataFieldSchema(field: OutputField): z.ZodType {
  const base =
    field.type === "string"
      ? z.string()
      : field.type === "number"
        ? z.number()
        : field.type === "boolean"
          ? z.boolean()
          : z.enum((field.options ?? []) as [string, ...string[]]);
  // Every field is required (providers reject optional keys in strict mode), so the
  // description tells the model which sentinel to use when the field does not apply.
  const sentinel =
    field.type === "string"
      ? ' Use "" if not applicable.'
      : field.type === "number"
        ? " Use 0 if not applicable."
        : "";
  const text = `${field.description}${sentinel}`.trim();
  return text ? base.describe(text) : base;
}

/**
 * Builds the structured-output schema for one judge.
 *
 * Flat and fully required on purpose: Gemini and Anthropic structured output both
 * choke on unions, optional keys and free-form maps. Key order is the reading order
 * we want the model to generate in: evidence first, so the verdict follows from quotes
 * instead of being rationalised after the fact.
 */
export function buildJudgementSchema(judge: JudgementSchemaInput): z.ZodType<RawJudgement> {
  const categoryIds = [...judge.categories.map((c) => c.id), "other", "none"];
  const shape: Record<string, z.ZodType> = {
    evidence: z
      .array(
        z.object({
          span: z.number().int().describe("The [n] number of the span the quote comes from."),
          quote: z.string().describe("Exact text copied from that span."),
        }),
      )
      .describe("Short exact quotes that support the verdict. At least one for a fail."),
    reason: z.string().describe("Step-by-step reasoning from the evidence to the verdict."),
    verdict: z.enum(VERDICTS),
    category: z
      .enum(categoryIds as [string, ...string[]])
      .describe('The failure category. "none" for a pass.'),
    severity: z.enum(SEVERITIES).describe('"none" for a pass.'),
    summary: z.string().describe("One sentence a developer can scan."),
  };
  if (judge.outputFields.length > 0) {
    shape.data = z.object(
      Object.fromEntries(judge.outputFields.map((f) => [f.name, dataFieldSchema(f)])),
    );
  }
  return z.object(shape) as unknown as z.ZodType<RawJudgement>;
}
