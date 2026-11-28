import type { GenerateObjectArgs, GenerateObjectResult, LlmClient, LlmUsage } from "@inspectra/llm";
import { LlmError } from "@inspectra/llm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildChecklistSchema, interpretChecklist } from "./checklist-judgement";
import { CRITERIA_CHECK, checklistFor } from "./checklists";
import { JUDGE_SYSTEM_PROMPT_V3 } from "./prompts/judge-v3";
import { renderTrace } from "./render";
import { type JudgeSpec, judgeTrace } from "./run-judge";
import { getJudgeTemplateV2 } from "./templates-v2";
import { makeSpan, makeTrace } from "./test-helpers";

// --- fixtures ------------------------------------------------------------------------------

/** An agent that looks up the wrong order: [1] agent, [2] plan, [3] lookup, [4] answer. */
function wrongOrderTrace() {
  return makeTrace([
    makeSpan({
      spanId: "root",
      name: "support_agent",
      kind: "agent",
      input: "Status of my order A100 please",
      output: "Order A200 is processing.",
    }),
    makeSpan({
      spanId: "plan",
      parentSpanId: "root",
      name: "plan_step",
      kind: "llm",
      input: "PLANNING PROMPT ".repeat(50),
      output: "I will call lookup_order with A200 because that is what the user wants.",
    }),
    makeSpan({
      spanId: "lookup",
      parentSpanId: "root",
      name: "lookup_order",
      kind: "tool",
      input: '{"order_id":"A200"}',
      output: '{"status":"processing"}',
    }),
    makeSpan({
      spanId: "answer",
      parentSpanId: "root",
      name: "write_answer",
      kind: "llm",
      input: "ANSWER PROMPT ".repeat(50),
      output: "Order A200 is processing.",
    }),
  ]);
}

const usage = (n: number): LlmUsage => ({
  inputTokens: n,
  outputTokens: 5,
  reasoningTokens: 0,
  cachedInputTokens: 0,
});

type Reply = { output: unknown; model?: string } | { error: unknown };

class FakeLlm implements LlmClient {
  readonly provider = "gemini" as const;
  readonly modelId = "strong";
  readonly calls: GenerateObjectArgs<z.ZodType>[] = [];
  constructor(
    private readonly replies: Reply[],
    readonly screenModelId: string | null = null,
  ) {}
  async generateObject<S extends z.ZodType>(
    args: GenerateObjectArgs<S>,
  ): Promise<GenerateObjectResult<z.infer<S>>> {
    this.calls.push(args);
    const reply = this.replies.shift();
    if (!reply) throw new Error("unexpected LLM call");
    if ("error" in reply) throw reply.error;
    const model = reply.model ?? (args.tier === "screen" ? "cheap" : "strong");
    return { output: reply.output as z.infer<S>, model, usage: usage(100) };
  }
  async embed(): Promise<number[]> {
    return [];
  }
}

const template = getJudgeTemplateV2("task-completion");
if (!template) throw new Error("template missing");

const taskJudge = (over: Partial<JudgeSpec> = {}): JudgeSpec => ({
  id: "jdg_1",
  name: template.name,
  version: 1,
  template: template.id,
  prompt: template.prompt,
  categories: [...template.categories],
  outputFields: [],
  ...over,
});

/** Every task-completion check true, except the listed ones (failed at the given step). */
function answers(failed: Record<string, number> = {}, note = "") {
  const checks = checklistFor({ template: template?.id ?? null, prompt: template?.prompt ?? "" });
  return {
    checks: Object.fromEntries(
      checks.checks.map((c) => [
        c.id,
        c.id in failed ? { ok: false, step: failed[c.id] ?? 0 } : { ok: true, step: 0 },
      ]),
    ),
    note,
  };
}

const transient = () =>
  new LlmError({ message: "overloaded", kind: "transient", reason: "overloaded", model: "x" });

// --- trace views ---------------------------------------------------------------------------

describe("trace views", () => {
  it("keeps every step header and number in every view", () => {
    const trace = wrongOrderTrace();
    for (const view of ["full", "outcome", "grounding", "tools"] as const) {
      const r = renderTrace(trace, { view });
      expect([...r.spanIndex.keys()]).toEqual([1, 2, 3, 4]);
      for (const n of [1, 2, 3, 4]) expect(r.text).toContain(`[${n}] `);
      expect(r.stats.view).toBe(view);
    }
  });

  it("outcome view drops intermediate LLM text but keeps request, tools and final answer", () => {
    const full = renderTrace(wrongOrderTrace(), { view: "full" });
    const outcome = renderTrace(wrongOrderTrace(), { view: "outcome" });
    expect(outcome.text).toContain("Status of my order A100 please");
    expect(outcome.text).toContain('{"order_id":"A200"}');
    expect(outcome.text).toContain("Order A200 is processing.");
    expect(outcome.text).not.toContain("PLANNING PROMPT");
    expect(outcome.text).not.toContain("ANSWER PROMPT");
    expect(outcome.text.length).toBeLessThan(full.text.length / 2);
    expect(outcome.stats.hiddenFields).toBeGreaterThan(0);
  });

  it("tools view keeps tool calls in full and an excerpt of each model decision", () => {
    const tools = renderTrace(wrongOrderTrace(), { view: "tools" });
    expect(tools.text).toContain('{"order_id":"A200"}');
    expect(tools.text).toContain("I will call lookup_order with A200");
    expect(tools.text).not.toContain("PLANNING PROMPT");
  });

  it("never points a duplicate marker at text the view hid", () => {
    // The root's input equals a hidden child's input: it must be printed, not referenced.
    const trace = makeTrace([
      makeSpan({ spanId: "root", kind: "agent", input: "same question", output: "answer" }),
      makeSpan({ spanId: "llm", parentSpanId: "root", kind: "llm", input: "same question" }),
    ]);
    const r = renderTrace(trace, { view: "outcome" });
    expect(r.text).toContain("same question");
    expect(r.text).not.toContain("(same as input of [2])");
  });
});

// --- checklists ----------------------------------------------------------------------------

describe("checklistFor", () => {
  it("uses the template's checks and narrow view while the criteria are unchanged", () => {
    const c = checklistFor({ template: "task-completion", prompt: template.prompt });
    expect(c.view).toBe("outcome");
    expect(c.checks.map((x) => x.id)).toContain("right_target");
    expect(c.checks.every((x) => x.category !== "other")).toBe(true);
  });

  it("adds a catch-all check and the full view when the criteria were edited", () => {
    const c = checklistFor({ template: "task-completion", prompt: `${template.prompt}\nAlso X.` });
    expect(c.view).toBe("full");
    expect(c.checks.at(-1)?.id).toBe("criteria_other");
  });

  it("gives a custom judge one catch-all check over the full trace", () => {
    expect(checklistFor({ template: null, prompt: "Fail if rude." })).toEqual({
      view: "full",
      checks: [CRITERIA_CHECK],
    });
  });

  it("has unique check ids and known categories for every template", () => {
    for (const id of [
      "task-completion",
      "tool-use",
      "grounding",
      "reasoning",
      "safety-privacy",
      "instruction-following",
    ]) {
      const t = getJudgeTemplateV2(id);
      if (!t) throw new Error(id);
      const c = checklistFor({ template: id, prompt: t.prompt });
      const ids = c.checks.map((x) => x.id);
      expect(new Set(ids).size).toBe(ids.length);
      const categories = new Set(t.categories.map((x) => x.id));
      for (const x of c.checks) expect(categories.has(x.category)).toBe(true);
    }
  });
});

// --- verdict in code -----------------------------------------------------------------------

describe("interpretChecklist", () => {
  const checks = checklistFor({ template: "task-completion", prompt: template.prompt }).checks;
  const rendered = renderTrace(wrongOrderTrace(), { view: "outcome" });

  it("passes when every check is true", () => {
    const r = interpretChecklist(answers(), checks, rendered);
    expect(r.judgement).toMatchObject({ verdict: "pass", category: "none", severity: "none" });
    expect(r.problems).toEqual([]);
  });

  it("derives category, severity, summary and evidence from the failed checks", () => {
    const r = interpretChecklist(
      answers({ right_target: 3, constraints: 4 }, "Looked up A200 instead of A100 [3]."),
      checks,
      rendered,
    );
    expect(r.judgement.verdict).toBe("fail");
    expect(r.judgement.category).toBe("wrong_target");
    expect(r.judgement.severity).toBe("high");
    expect(r.judgement.summary).toBe("Answered about a different entity than the user asked for");
    expect(r.judgement.reason).toContain("Looked up A200 instead of A100 [3].");
    expect(r.judgement.evidence.map((e) => e.n)).toEqual([3, 4]);
    expect(r.judgement.evidence[0]?.spanId).toBe("lookup");
  });

  it("asks for a correction when a failed check cites a step that doesn't exist", () => {
    const r = interpretChecklist(answers({ right_target: 9 }), checks, rendered);
    expect(r.judgement.verdict).toBe("fail");
    expect(r.problems[0]).toContain("step [9]");
  });

  it("treats a missing answer as a pass rather than inventing a failure", () => {
    const r = interpretChecklist({ checks: {}, note: "" }, checks, rendered);
    expect(r.judgement.verdict).toBe("pass");
  });

  it("builds a flat, fully required schema that providers accept", () => {
    const schema = buildChecklistSchema(checks, []);
    const json = JSON.stringify(z.toJSONSchema(schema));
    expect(json).not.toMatch(/anyOf|oneOf|propertyNames/);
    expect(schema.safeParse(answers()).success).toBe(true);
  });
});

// --- judgeTrace v3: prompt layout and cascade ----------------------------------------------

const run = (llm: FakeLlm, judge = taskJudge()) =>
  judgeTrace(llm, wrongOrderTrace(), judge, { promptVersion: "v3", mode: "production" });

describe("judgeTrace v3", () => {
  it("sends the trace as the cacheable prefix and leaves template criteria out", async () => {
    const llm = new FakeLlm([{ output: answers() }]);
    await run(llm);
    const call = llm.calls[0];
    expect(call?.system).toBe(JUDGE_SYSTEM_PROMPT_V3);
    expect(call?.cachePrefix).toContain("<trace id=");
    expect(call?.cachePrefix).toContain("TRACE STATS");
    expect(call?.prompt).toContain("CHECKS:");
    expect(call?.prompt).not.toContain("CRITERIA:");
    expect(call?.prompt).not.toContain("<trace");
  });

  it("includes the criteria for a custom judge", async () => {
    const llm = new FakeLlm([
      { output: { checks: { criteria: { ok: true, step: 0 } }, note: "" } },
    ]);
    await run(llm, taskJudge({ template: null, prompt: "Fail if rude." }));
    expect(llm.calls[0]?.prompt).toContain("CRITERIA:\nFail if rude.");
  });

  it("without a screen model, grades once on the primary at low thinking", async () => {
    const llm = new FakeLlm([{ output: answers({ right_target: 3 }) }]);
    const out = await run(llm);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]).toMatchObject({ tier: "primary", task: "judge_check" });
    expect(out.stage).toBe("direct");
    expect("judgement" in out && out.judgement.verdict).toBe("fail");
  });

  it("stops at the cheap model when it passes the run", async () => {
    const llm = new FakeLlm([{ output: answers() }], "cheap");
    const out = await run(llm);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]).toMatchObject({ tier: "screen", task: "judge_check" });
    expect(out).toMatchObject({ stage: "screen_pass", model: "cheap" });
  });

  it("re-checks a fail with the strong model, which confirms it", async () => {
    const llm = new FakeLlm(
      [{ output: answers({ right_target: 3 }) }, { output: answers({ right_target: 3 }) }],
      "cheap",
    );
    const out = await run(llm);
    expect(llm.calls.map((c) => [c.tier, c.task])).toEqual([
      ["screen", "judge_check"],
      ["primary", "judge_confirm"],
    ]);
    expect(out).toMatchObject({ stage: "confirmed", model: "strong" });
    expect(out.usage.inputTokens).toBe(200);
  });

  it("lets the strong model overturn a false alarm", async () => {
    const llm = new FakeLlm([{ output: answers({ complete: 1 }) }, { output: answers() }], "cheap");
    const out = await run(llm);
    expect(out.stage).toBe("overturned");
    expect("judgement" in out && out.judgement.verdict).toBe("pass");
  });

  it("keeps the screen's fail, marked unconfirmed, when the strong model can't answer", async () => {
    const llm = new FakeLlm(
      [{ output: answers({ right_target: 3 }) }, { error: transient() }],
      "cheap",
    );
    const out = await run(llm);
    expect(out.stage).toBe("unconfirmed");
    expect("judgement" in out && out.judgement.verdict).toBe("fail");
  });

  it("grades directly with the strong model when the screen call fails", async () => {
    const llm = new FakeLlm([{ error: transient() }, { output: answers() }], "cheap");
    const out = await run(llm);
    expect(llm.calls.map((c) => c.tier)).toEqual(["screen", "primary"]);
    expect(out.stage).toBe("direct");
  });

  it("sends one corrective retry when a fail cites a step that doesn't exist", async () => {
    const llm = new FakeLlm([
      { output: answers({ right_target: 42 }) },
      { output: answers({ right_target: 3 }) },
    ]);
    const out = await run(llm);
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]?.correction?.problems[0]).toContain("step [42]");
    expect(out.corrected).toBe(true);
    expect("judgement" in out && out.judgement.evidence[0]?.n).toBe(3);
  });
});
