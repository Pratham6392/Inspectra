import { describe, expect, it } from "vitest";
import {
  localResultsToGraders,
  parseRunChecks,
  TRACE_POLL_MS,
  TRACE_WAIT_MS,
  traceWait,
} from "./eval-grade";

describe("traceWait", () => {
  it("polls while the trace may still arrive", () => {
    expect(traceWait(0)).toEqual({ wait: true, delayMs: TRACE_POLL_MS });
  });

  it("never waits past the deadline", () => {
    expect(traceWait(TRACE_WAIT_MS - 1_000)).toEqual({ wait: true, delayMs: 1_000 });
  });

  it("gives up after 30 minutes", () => {
    expect(traceWait(TRACE_WAIT_MS)).toEqual({ wait: false });
  });
});

describe("parseRunChecks", () => {
  it("keeps valid checks and counts invalid ones", () => {
    const { checks, invalid } = parseRunChecks([
      { type: "max_latency_ms", threshold_ms: 500 },
      { type: "nope" },
    ]);
    expect(checks).toHaveLength(1);
    expect(invalid).toBe(1);
  });
});

describe("localResultsToGraders", () => {
  it("marks SDK verdicts as local graders", () => {
    expect(localResultsToGraders([{ name: "exact", passed: false, reason: "diff" }])).toEqual([
      {
        grader_id: "local:exact",
        grader_type: "local",
        name: "exact",
        passed: false,
        reason: "diff",
      },
    ]);
  });
});
