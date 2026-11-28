import { createHash } from "node:crypto";
import { checklistFor } from "../../src/checklists";
import { buildJudgeSystemPrompt } from "../../src/prompts/judge-system";
import { JUDGE_SYSTEM_PROMPT_V3 } from "../../src/prompts/judge-v3";
import { V1_JUDGE_SYSTEM_PROMPT, V1_JUDGE_TEMPLATES } from "../../src/prompts/v1";
import { TRACE_FORMAT_NOTE } from "../../src/render";
import type { JudgePromptVersion, JudgeSpec } from "../../src/run-judge";
import { getJudgeTemplateV2 } from "../../src/templates-v2";
import type { BenchTemplate } from "./fixtures";

/**
 * The closest v1 template for each v2 template. v1 had no reasoning or
 * instruction-following judge, so those fall back to the generic task-failure prompt.
 */
export const V1_TEMPLATE_FOR: Record<BenchTemplate, string> = {
  "task-completion": "task-failure",
  reasoning: "task-failure",
  "instruction-following": "task-failure",
  "tool-use": "tool-errors",
  grounding: "hallucination",
  "safety-privacy": "safety",
};

/** The judge a benchmark case is scored with, as production would build it from the template. */
export function benchJudge(template: BenchTemplate, version: JudgePromptVersion): JudgeSpec {
  if (version === "v1") {
    const id = V1_TEMPLATE_FOR[template];
    const v1 = V1_JUDGE_TEMPLATES.find((t) => t.id === id);
    if (!v1) throw new Error(`v1 template ${id} not found`);
    return {
      id: `bench-${template}`,
      name: v1.name,
      version: 1,
      template: null,
      prompt: v1.prompt,
      categories: [],
      outputFields: [],
    };
  }
  const v2 = getJudgeTemplateV2(template);
  if (!v2) throw new Error(`v2 template ${template} not found`);
  return {
    id: `bench-${template}`,
    name: v2.name,
    version: 1,
    template: v2.id,
    prompt: v2.prompt,
    categories: [...v2.categories],
    outputFields: [],
  };
}

/**
 * Hash of everything prompt-side that a version sends (system prompt and every judge's
 * criteria and categories), so result files from different prompt revisions never get
 * compared as if they were the same prompt.
 */
export function promptHash(
  version: JudgePromptVersion,
  templates: readonly BenchTemplate[],
): string {
  const system =
    version === "v1"
      ? V1_JUDGE_SYSTEM_PROMPT
      : version === "v2"
        ? buildJudgeSystemPrompt(TRACE_FORMAT_NOTE)
        : JUDGE_SYSTEM_PROMPT_V3;
  const judges = [...templates].sort().map((t) => benchJudge(t, version));
  // v3 grades with checklists and trace views, so they are part of what a hash identifies.
  const checklists = version === "v3" ? judges.map((j) => checklistFor(j)) : null;
  return createHash("sha256")
    .update(JSON.stringify({ version, system, judges, checklists }))
    .digest("hex")
    .slice(0, 12);
}
