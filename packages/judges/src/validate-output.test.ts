import { describe, expect, it } from "vitest";
import type { RawJudgement } from "./schema";
import { validateJudgement } from "./validate-output";

const rendered = {
  spanIndex: new Map([
    [1, "root"],
    [2, "tool"],
  ]),
  spanTexts: new Map([
    [1, "[1] agent · AGENT · OK\n  output: Refunded"],
    [2, "[2] refund · TOOL · ERROR\n  status: order\n    not   found"],
  ]),
};

const fail = (over: Partial<RawJudgement> = {}): RawJudgement => ({
  evidence: [{ span: 2, quote: "order not found" }],
  reason: "the tool failed",
  verdict: "fail",
  category: "tool_error",
  severity: "high",
  summary: "Refund tool failed",
  data: { retries: 1 },
  ...over,
});

describe("validateJudgement", () => {
  it("accepts a well-formed fail and verifies quotes with whitespace normalised", () => {
    const r = validateJudgement(fail(), rendered, ["tool_error"]);
    expect(r.problems).toEqual([]);
    expect(r.judgement.evidence).toEqual([
      { spanId: "tool", n: 2, quote: "order not found", verified: true },
    ]);
    expect(r.judgement.data).toEqual({ retries: 1 });
  });

  it("flags out-of-range spans and missing quotes", () => {
    const r = validateJudgement(
      fail({
        evidence: [
          { span: 9, quote: "x" },
          { span: 1, quote: "Refund failed" },
        ],
      }),
      rendered,
      ["tool_error"],
    );
    expect(r.problems).toHaveLength(2);
    expect(r.problems[0]).toContain("[9], which does not exist. Valid spans are [1] to [2]");
    expect(r.problems[1]).toContain('"Refund failed" does not appear in span [1]');
    expect(r.judgement.evidence.map((e) => [e.spanId, e.verified])).toEqual([
      ["", false],
      ["root", false],
    ]);
  });

  it("requires evidence and a real category on a fail, normalising to other", () => {
    const r = validateJudgement(
      fail({ evidence: [], category: "none", severity: "none" }),
      rendered,
      ["tool_error"],
    );
    expect(r.problems).toHaveLength(3);
    expect(r.judgement.category).toBe("other");
    expect(r.judgement.severity).toBe("low");
  });

  it("maps unknown categories to other", () => {
    const r = validateJudgement(fail({ category: "made_up" }), rendered, ["tool_error"]);
    expect(r.problems[0]).toContain('"made_up"');
    expect(r.judgement.category).toBe("other");
  });

  it("normalises a pass silently and drops data", () => {
    const r = validateJudgement(
      fail({
        verdict: "pass",
        category: "tool_error",
        severity: "high",
        evidence: [{ span: 7, quote: "?" }],
      }),
      rendered,
      ["tool_error"],
    );
    expect(r.problems).toEqual([]);
    expect(r.judgement).toMatchObject({
      verdict: "pass",
      category: "none",
      severity: "none",
      data: {},
    });
    expect(r.judgement.evidence[0]?.verified).toBe(false);
  });

  it("accepts a pass without evidence when the decisive part was not visible", () => {
    const r = validateJudgement(
      fail({
        verdict: "pass",
        evidence: [],
        summary: "",
        reason: "The final answer at [1] was cut, so delivery could not be verified.",
      }),
      rendered,
      ["tool_error"],
    );
    expect(r.problems).toEqual([]);
    expect(r.judgement).toMatchObject({ verdict: "pass", category: "none", severity: "none" });
    expect(r.judgement.reason).toContain("could not be verified");
  });
});
