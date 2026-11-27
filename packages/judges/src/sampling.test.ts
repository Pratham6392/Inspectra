import { describe, expect, it } from "vitest";
import { shouldJudge } from "./sampling";

describe("shouldJudge (deterministic sampling)", () => {
  it("always or never judges at the extremes", () => {
    expect(shouldJudge("t1", "j1", 100)).toBe(true);
    expect(shouldJudge("t1", "j1", 0)).toBe(false);
  });

  it("gives the same answer every time for the same trace and judge", () => {
    const first = shouldJudge("trace-abc", "judge-1", 50);
    for (let i = 0; i < 10; i++) expect(shouldJudge("trace-abc", "judge-1", 50)).toBe(first);
  });

  it("samples roughly the requested share of traces", () => {
    let judged = 0;
    for (let i = 0; i < 2000; i++) if (shouldJudge(`trace-${i}`, "judge-1", 25)) judged++;
    expect(judged / 2000).toBeGreaterThan(0.2);
    expect(judged / 2000).toBeLessThan(0.3);
  });
});
