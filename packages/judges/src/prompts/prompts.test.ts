import { describe, expect, it } from "vitest";
import { JUDGE_TEMPLATES_V2 } from "../templates-v2";
import {
  buildJudgeSystemPrompt,
  JUDGE_SYSTEM_PROMPT_V2,
  TRACE_FORMAT_NOTE_PLACEHOLDER,
} from "./judge-system";
import { buildJudgeUserMessage, EVAL_ADDENDUM, NO_REFERENCE_NOTE } from "./judge-user";

/** Mirrors the judge prompt cap enforced on save. */
const JUDGE_PROMPT_CAP = 12_000;
const SLUG = /^[a-z][a-z0-9_]*$/;

const baseInput = {
  renderedTrace: "<trace id=abc>\n[1] root · AGENT · OK\n</trace id=abc>",
  traceStats: { spans: 1, errors: 0 },
  judge: {
    name: "Task completion",
    prompt: "1. Check it.\n2. Decide.",
    categories: [{ id: "partial_answer", what: "Some items missing.", notFor: "Wrong values." }],
    outputFields: [
      { name: "missed", type: "string" as const, description: "What was missed." },
      { name: "kind", type: "enum" as const, description: "Kind.", options: ["a", "b"] },
    ],
  },
};

describe("judge system prompt v2", () => {
  it("replaces the format-note placeholder exactly once and deterministically", () => {
    expect(JUDGE_SYSTEM_PROMPT_V2.split(TRACE_FORMAT_NOTE_PLACEHOLDER)).toHaveLength(2);
    const note = "Spans are numbered [n]; $& and $1 stay literal.";
    const built = buildJudgeSystemPrompt(note);
    expect(built).toContain(note);
    expect(built).not.toContain(TRACE_FORMAT_NOTE_PLACEHOLDER);
    expect(buildJudgeSystemPrompt(note)).toBe(built);
  });

  it("is strictly binary: missing evidence passes with a reason, never a third verdict", () => {
    expect(JUDGE_SYSTEM_PROMPT_V2).not.toMatch(/unclear/i);
    expect(JUDGE_SYSTEM_PROMPT_V2).toContain("There are exactly two verdicts");
    expect(JUDGE_SYSTEM_PROMPT_V2).toContain("Never fail a run for what you cannot see");
    expect(JUDGE_SYSTEM_PROMPT_V2).toContain("- verdict: pass or fail.");
  });

  it("is within the intended length", () => {
    const words = JUDGE_SYSTEM_PROMPT_V2.split(/\s+/).length;
    expect(words).toBeGreaterThan(1_200);
    expect(words).toBeLessThan(2_000);
  });
});

describe("buildJudgeUserMessage", () => {
  it("puts the trace first so judges on one trace share a prefix", () => {
    const a = buildJudgeUserMessage(baseInput);
    const b = buildJudgeUserMessage({ ...baseInput, judge: { ...baseInput.judge, name: "Other" } });
    expect(a.startsWith(baseInput.renderedTrace)).toBe(true);
    expect(b.startsWith(baseInput.renderedTrace)).toBe(true);
    expect(buildJudgeUserMessage(baseInput)).toBe(a);
  });

  it("lists sections in order, with other/none categories and sentinels", () => {
    const msg = buildJudgeUserMessage(baseInput);
    const order = ["TRACE STATS", "JUDGE", "CRITERIA", "CATEGORIES", "OUTPUT FIELDS"].map((s) =>
      msg.indexOf(`## ${s}\n`),
    );
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    expect(msg).toContain("- partial_answer — Some items missing. Not for: Wrong values.");
    expect(msg).toContain("- other — ");
    expect(msg).toContain("- none — ");
    expect(msg).toContain("kind (enum: a | b)");
    expect(msg).not.toContain("EVAL ADDENDUM");
    expect(msg).not.toMatch(/unclear/i);
  });

  it("adds the reference and addendum in eval mode", () => {
    const msg = buildJudgeUserMessage({ ...baseInput, mode: "eval", reference: "Paris" });
    expect(msg).toContain("## REFERENCE ANSWER\nParis");
    expect(msg).toContain(EVAL_ADDENDUM);
  });

  it("says explicitly when an eval case has no reference", () => {
    const msg = buildJudgeUserMessage({ ...baseInput, mode: "eval", reference: "  " });
    expect(msg).toContain("(none provided)");
    expect(msg).toContain(NO_REFERENCE_NOTE);
    expect(msg).not.toContain(EVAL_ADDENDUM);
    expect(NO_REFERENCE_NOTE).toContain('return verdict "pass"');
  });
});

describe("JUDGE_TEMPLATES_V2", () => {
  it("has unique template ids", () => {
    const ids = JUDGE_TEMPLATES_V2.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  for (const template of JUDGE_TEMPLATES_V2) {
    describe(template.id, () => {
      it("fits the judge prompt cap and ends its procedure with a decide step", () => {
        expect(template.prompt.length).toBeLessThanOrEqual(JUDGE_PROMPT_CAP);
        expect(template.prompt).toMatch(/\d\. Decide/);
      });

      it("has unique slug category ids that do not collide with other/none", () => {
        const ids = template.categories.map((c) => c.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const id of ids) {
          expect(id).toMatch(SLUG);
          expect(["other", "none"]).not.toContain(id);
        }
        if (template.id !== "blank") {
          expect(ids.length).toBeGreaterThanOrEqual(3);
          expect(ids.length).toBeLessThanOrEqual(6);
        }
      });

      it("gives every category a what and a notFor", () => {
        for (const c of template.categories) {
          expect(c.what.length).toBeGreaterThan(10);
          expect(c.notFor.length).toBeGreaterThan(10);
        }
      });
    });
  }
});
