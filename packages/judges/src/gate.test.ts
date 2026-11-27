import { describe, expect, it } from "vitest";
import { type GateJudge, shouldRunJudge } from "./gate";
import { shouldJudge } from "./sampling";
import { makeFacts } from "./test-helpers";

const judge = (over: Partial<GateJudge> = {}): GateJudge => ({
  id: "j1",
  enabled: true,
  sampleRate: 100,
  triggerConditions: [],
  ...over,
});

describe("shouldRunJudge", () => {
  it("runs an enabled judge on a matching production trace", () => {
    expect(shouldRunJudge({ facts: makeFacts(), judge: judge(), mode: "auto" })).toEqual({
      run: true,
      reason: "ok",
    });
  });

  it("rejects disabled judges, eval traces and trigger mismatches in auto and manual", () => {
    for (const mode of ["auto", "manual"] as const) {
      expect(
        shouldRunJudge({ facts: makeFacts(), judge: judge({ enabled: false }), mode }).reason,
      ).toBe("disabled");
      expect(
        shouldRunJudge({ facts: makeFacts({ evalRunId: "er1" }), judge: judge(), mode }).reason,
      ).toBe("eval_trace");
      expect(
        shouldRunJudge({
          facts: makeFacts(),
          judge: judge({
            triggerConditions: [{ field: "environment", op: "eq", value: "staging" }],
          }),
          mode,
        }).reason,
      ).toBe("trigger_mismatch");
    }
  });

  it("applies sampling only on the automatic path", () => {
    const traceId = Array.from({ length: 100 }, (_, i) => `t${i}`).find(
      (t) => !shouldJudge(t, "j1", 10),
    );
    const facts = makeFacts({ traceId: traceId ?? "t0" });
    const sampled = judge({ sampleRate: 10 });
    expect(shouldRunJudge({ facts, judge: sampled, mode: "auto" })).toEqual({
      run: false,
      reason: "sampled_out",
    });
    expect(shouldRunJudge({ facts, judge: sampled, mode: "manual" })).toEqual({
      run: true,
      reason: "ok",
    });
  });

  it("always runs in eval mode", () => {
    const off = judge({
      enabled: false,
      sampleRate: 0,
      triggerConditions: [{ field: "cost", op: "gt", value: 99 }],
    });
    expect(
      shouldRunJudge({ facts: makeFacts({ evalRunId: "er1" }), judge: off, mode: "eval" }),
    ).toEqual({
      run: true,
      reason: "eval_run",
    });
  });
});
