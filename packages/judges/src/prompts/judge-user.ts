import {
  type JudgeCategory,
  type JudgeOutputField,
  NONE_CATEGORY_ID,
  OTHER_CATEGORY_ID,
} from "./types";

/** How evaluation runs should use (or do without) a reference answer. */
export const EVAL_ADDENDUM = `This run is part of an evaluation. Besides the criteria, compare the agent's final answer with the reference answer above:
- Judge whether the meaning matches, not the wording. Different phrasing, order, formatting or units that convert exactly are fine.
- A key fact from the reference that is missing from, or contradicted by, the final answer is a fail. A key fact is one the user would need to act on or that the question directly asks for.
- Extra detail that is correct and does not contradict the reference is not a fail. Extra detail that is wrong is judged like any other false claim.
- If the reference itself looks wrong, still judge against it, and say so in the reason.
- Cite the final answer span as evidence; the reference is not part of the trace and cannot be cited.`;

/** Replaces the reference block when the eval case has none. */
export const NO_REFERENCE_NOTE = `No reference answer was provided for this case. Judge on the criteria alone. If the criteria can only be applied by comparing with an expected answer (for example, "the answer matches the expected result"), return verdict "pass" and say in the reason that the comparison could not be verified because no reference answer was supplied.`;

export interface JudgeUserMessageInput {
  /** The renderer's output, already wrapped in its <trace id=…> boundary. */
  renderedTrace: string;
  /** Whole-run totals, printed in the given order. */
  traceStats: Readonly<Record<string, string | number | boolean>>;
  judge: {
    name: string;
    prompt: string;
    categories: readonly JudgeCategory[];
    outputFields: readonly JudgeOutputField[];
  };
  /** "eval" adds the reference answer (or its absence) and the eval addendum. */
  mode?: "production" | "eval";
  reference?: string | null;
}

/**
 * Builds the judge user message. The trace comes first so every judge run on the same trace
 * shares one cacheable prefix; the judge-specific sections follow it.
 */
export function buildJudgeUserMessage(input: JudgeUserMessageInput): string {
  const { judge } = input;
  const sections = [
    input.renderedTrace.trim(),
    section("TRACE STATS", formatStats(input.traceStats)),
    section("JUDGE", judge.name.trim()),
    section("CRITERIA", judge.prompt.trim()),
    section("CATEGORIES", formatCategories(judge.categories)),
    section("OUTPUT FIELDS", formatOutputFields(judge.outputFields)),
  ];
  if (input.mode === "eval") {
    const reference = input.reference?.trim();
    sections.push(
      section("REFERENCE ANSWER", reference || "(none provided)"),
      section("EVAL ADDENDUM", reference ? EVAL_ADDENDUM : NO_REFERENCE_NOTE),
    );
  }
  return sections.join("\n\n");
}

function section(title: string, body: string): string {
  return `## ${title}\n${body}`;
}

function formatStats(stats: JudgeUserMessageInput["traceStats"]): string {
  const lines = Object.entries(stats).map(([key, value]) => `- ${key}: ${String(value)}`);
  return lines.length > 0 ? lines.join("\n") : "- (none)";
}

/** Lists the judge's categories plus the two that every judge gets. */
export function formatCategories(categories: readonly JudgeCategory[]): string {
  const lines = categories.map((c) => `- ${c.id} — ${c.what} Not for: ${c.notFor}`);
  lines.push(
    `- ${OTHER_CATEGORY_ID} — A real violation of the criteria that none of the categories above describes. Not for: anything a listed category covers.`,
    `- ${NONE_CATEGORY_ID} — No violation (use with pass). Not for: any fail verdict.`,
  );
  return lines.join("\n");
}

function formatOutputFields(fields: readonly JudgeOutputField[]): string {
  if (fields.length === 0) return "None. Omit the data object.";
  const lines = fields.map((f) => {
    const type = f.type === "enum" ? `enum: ${(f.options ?? []).join(" | ")}` : f.type;
    return `- ${f.name} (${type}) — ${f.description.trim()}`;
  });
  lines.push(
    'On pass, fill each field with its sentinel: "" for string, 0 for number, false for boolean, the first option for enum.',
  );
  return lines.join("\n");
}
